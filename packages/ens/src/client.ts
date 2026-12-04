import { AGENT_WRITABLE_KEYS, ENS_KEYS } from "@darwin/shared";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Account,
  type Address,
  type Chain,
  type Hash,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize, packetToBytes } from "viem/ens";
import {
  AGENTS_INDEX_KEY,
  decodeAgentProfile,
  encodeAgentRecords,
  encodeTreasuryRecords,
  formatAgentList,
  parseAgentList,
  subnameFor,
  type AgentRecordsInput,
  type EnsAgentProfile,
  type TreasuryRecordsInput,
} from "./records.ts";

// Subset of ENSv2 PermissionedResolver proven in S3 (scripts/spikes/ens/README.md).
export const PERMISSIONED_RESOLVER_ABI = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "function multicall(bytes[] calls) returns (bytes[] results)",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
  "error EACCannotGrantRoles(uint256 resource, uint256 roleBitmap, address account)",
]);

export const ROLE_SET_TEXT = 1n << 4n;

export type EnsPublicClient = PublicClient<Transport, Chain>;
export type EnsWalletClient = WalletClient<Transport, Chain, Account>;

export interface EnsEnv {
  rpcUrl: string;
  parentName: string;
  ownerPrivateKey?: Hex;
}

export function normalizePrivateKey(key: string): Hex {
  const trimmed = key.trim();
  const hex = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("invalid EVM private key: expected 32-byte hex string");
  }
  return hex as Hex;
}

export function readEnsEnv(env: Record<string, string | undefined> = process.env): EnsEnv {
  const rpcUrl = env["SEPOLIA_RPC_URL"]?.trim();
  const parentName = env["ENS_PARENT_NAME"]?.trim();
  if (!rpcUrl) throw new Error("SEPOLIA_RPC_URL is not set");
  if (!parentName) throw new Error("ENS_PARENT_NAME is not set");
  const rawKey = env["ENS_OWNER_PRIVATE_KEY"]?.trim();
  return {
    rpcUrl,
    parentName: normalize(parentName),
    ...(rawKey ? { ownerPrivateKey: normalizePrivateKey(rawKey) } : {}),
  };
}

export function createEnsPublicClient(rpcUrl: string): EnsPublicClient {
  return createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
}

export function createEnsWalletClient(rpcUrl: string, privateKey: string): EnsWalletClient {
  return createWalletClient({
    account: privateKeyToAccount(normalizePrivateKey(privateKey)),
    chain: sepolia,
    transport: http(rpcUrl),
  });
}

export function dnsEncodeName(name: string): Hex {
  return toHex(packetToBytes(normalize(name)));
}

// Always resolve dynamically via the Universal Resolver; never hard-code a resolver address.
export async function discoverResolver(publicClient: EnsPublicClient, name: string): Promise<Address> {
  const normalized = normalize(name);
  const resolver = await publicClient.getEnsResolver({ name: normalized });
  if (!resolver || resolver === zeroAddress) {
    throw new Error(`no ENS resolver found via Universal Resolver for ${normalized}`);
  }
  return resolver;
}

function encodeSetTextCall(dnsName: Hex, key: string, value: string): Hex {
  return encodeFunctionData({
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: "setText",
    args: [dnsName, key, value],
  });
}

function encodeGrantTextRoleCall(key: string, account: Address): Hex {
  const setter = encodeFunctionData({
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: "setText",
    args: ["0x", key, ""],
  });
  return encodeFunctionData({
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: "grantSetterRoles",
    args: [setter, account],
  });
}

async function submitMulticall(
  publicClient: EnsPublicClient,
  walletClient: EnsWalletClient,
  resolver: Address,
  calls: Hex[],
): Promise<Hash> {
  const hash = await walletClient.writeContract({
    address: resolver,
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: "multicall",
    args: [calls],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`ENS resolver multicall reverted: ${hash}`);
  }
  return hash;
}

export interface TreasuryWriteResult {
  subname: string;
  resolver: Address;
  txHash: Hash;
  keys: string[];
}

export async function writeTreasuryRecords(options: {
  publicClient: EnsPublicClient;
  walletClient: EnsWalletClient;
  parentName: string;
  label: string;
  records: TreasuryRecordsInput;
  /** If supplied, grants record-scoped write permission for price/metrics/mode in the same tx. */
  agentAddress?: Address;
}): Promise<TreasuryWriteResult> {
  const parentName = normalize(options.parentName);
  const subname = subnameFor(options.label, parentName);
  const resolver = await discoverResolver(options.publicClient, subname);

  const encoded = encodeTreasuryRecords(options.records);
  const dnsSubname = dnsEncodeName(subname);
  const calls: Hex[] = Object.entries(encoded).map(([key, value]) => encodeSetTextCall(dnsSubname, key, value));

  // Keep the parent's `agents` index current so readers can discover all subnames via Universal Resolver.
  const existingIndex = await options.publicClient.getEnsText({ name: parentName, key: AGENTS_INDEX_KEY });
  const existingLabels = parseAgentList(existingIndex);
  const cleanLabel = options.label.trim().toLowerCase();
  if (!existingLabels.includes(cleanLabel)) {
    const nextIndex = formatAgentList([...existingLabels, cleanLabel]);
    calls.push(encodeSetTextCall(dnsEncodeName(parentName), AGENTS_INDEX_KEY, nextIndex));
  }

  if (options.agentAddress) {
    for (const key of AGENT_WRITABLE_KEYS) {
      calls.push(encodeGrantTextRoleCall(key, options.agentAddress));
    }
  }

  const txHash = await submitMulticall(options.publicClient, options.walletClient, resolver, calls);
  return { subname, resolver, txHash, keys: Object.keys(encoded) };
}

export async function grantAgentRecordPermissions(options: {
  publicClient: EnsPublicClient;
  walletClient: EnsWalletClient;
  subname: string;
  agentAddress: Address;
  keys?: readonly string[];
}): Promise<{ resolver: Address; txHash: Hash }> {
  const resolver = await discoverResolver(options.publicClient, options.subname);
  const keys = options.keys ?? AGENT_WRITABLE_KEYS;
  const calls = keys.map((key) => encodeGrantTextRoleCall(key, options.agentAddress));
  const txHash = await submitMulticall(options.publicClient, options.walletClient, resolver, calls);
  return { resolver, txHash };
}

export async function writeAgentRecords(options: {
  publicClient: EnsPublicClient;
  walletClient: EnsWalletClient;
  subname: string;
  records: AgentRecordsInput;
}): Promise<{ resolver: Address; txHash: Hash; keys: string[] }> {
  const resolver = await discoverResolver(options.publicClient, options.subname);
  const encoded = encodeAgentRecords(options.records);
  const dnsSubname = dnsEncodeName(options.subname);
  const calls = Object.entries(encoded).map(([key, value]) => encodeSetTextCall(dnsSubname, key, value));
  const txHash = await submitMulticall(options.publicClient, options.walletClient, resolver, calls);
  return { resolver, txHash, keys: Object.keys(encoded) };
}

// Single text-record write (used by treasury for targeted status updates or negative permission checks).
export async function writeTextRecord(options: {
  publicClient: EnsPublicClient;
  walletClient: EnsWalletClient;
  name: string;
  key: string;
  value: string;
}): Promise<{ resolver: Address; txHash: Hash }> {
  const resolver = await discoverResolver(options.publicClient, options.name);
  const hash = await options.walletClient.writeContract({
    address: resolver,
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: "setText",
    args: [dnsEncodeName(options.name), options.key, options.value],
  });
  const receipt = await options.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`ENS setText(${options.key}) reverted: ${hash}`);
  }
  return { resolver, txHash: hash };
}

export async function hasTextRole(options: {
  publicClient: EnsPublicClient;
  subname: string;
  key: string;
  account: Address;
}): Promise<boolean> {
  const resolver = await discoverResolver(options.publicClient, options.subname);
  const resource = BigInt(keccak256(toHex(options.key)));
  return options.publicClient.readContract({
    address: resolver,
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: "hasRoles",
    args: [resource, ROLE_SET_TEXT, options.account],
  });
}

const ALL_PROFILE_KEYS = Object.values(ENS_KEYS);

export async function readAgentProfileByName(
  publicClient: EnsPublicClient,
  ensName: string,
): Promise<EnsAgentProfile> {
  const normalized = normalize(ensName);
  const label = normalized.split(".")[0] ?? normalized;
  const entries = await Promise.all(
    ALL_PROFILE_KEYS.map(async (key) => {
      const value = await publicClient.getEnsText({ name: normalized, key });
      return [key, value] as const;
    }),
  );
  const raw: Record<string, string | null> = {};
  for (const [key, value] of entries) {
    raw[key] = value;
  }
  return decodeAgentProfile(label, normalized, raw);
}

export async function readAgentProfile(
  publicClient: EnsPublicClient,
  label: string,
  parentName: string,
): Promise<EnsAgentProfile> {
  return readAgentProfileByName(publicClient, subnameFor(label, parentName));
}

export async function listAgentLabels(
  publicClient: EnsPublicClient,
  parentName: string,
): Promise<string[]> {
  const raw = await publicClient.getEnsText({ name: normalize(parentName), key: AGENTS_INDEX_KEY });
  return parseAgentList(raw);
}

export async function listAgents(
  publicClient: EnsPublicClient,
  parentName: string,
): Promise<EnsAgentProfile[]> {
  const labels = await listAgentLabels(publicClient, parentName);
  return Promise.all(labels.map((label) => readAgentProfile(publicClient, label, parentName)));
}

export async function listLiveAgents(
  publicClient: EnsPublicClient,
  parentName: string,
): Promise<EnsAgentProfile[]> {
  const all = await listAgents(publicClient, parentName);
  return all.filter((agent) => agent.status === "alive");
}
