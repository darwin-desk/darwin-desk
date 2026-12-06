// Publish every local fleet agent to ENSv2. Treasury-owned records and the
// agent-owned claim are read first so an unchanged sync sends no transactions.

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflatedClaimForControl } from "./control.ts";
import { fromAllowedPayers, readTopicJson, type TopicMessage } from "@darwin/hedera";
import {
  AgentRecord,
  LedgerEvent,
  type AgentRecord as AgentRecordType,
  type Claim as ClaimType,
} from "@darwin/shared";
import {
  createEnsPublicClient,
  createEnsWalletClient,
  normalizePrivateKey,
  readAgentProfile,
  readEnsEnv,
  writeAgentRecords,
  writeTreasuryRecords,
  encodeAgentRecords,
  encodeTreasuryRecords,
  subnameFor,
  type AgentRecordsInput,
  type TreasuryRecordsInput,
  type ResolutionSample,
  recomputeClaim,
} from "@darwin/ens";
import { parseEther, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const MIN_AGENT_GAS = parseEther("0.001");
const AGENT_GAS_TOP_UP = parseEther("0.002");
const DEFAULT_MIRROR_URL = "https://testnet.mirrornode.hedera.com";
const DEFAULT_PUBLIC_API_URL = "http://localhost:4021";

const DESCRIPTIONS: Record<string, string> = {
  news: "News-driven HBAR/SAUCE signal agent",
  flow: "Mainnet pool-flow HBAR/SAUCE signal agent",
  control: "Deliberately misconfigured control agent with an inflated ENS claim",
};

export interface SyncAgent {
  record: AgentRecordType;
  ledgerTopicId: string;
}

interface FleetAgentWithKeys extends SyncAgent {
  keys: { privateKey: string };
}

export interface AgentSyncPlan {
  subname: string;
  agentAddress: Address;
  treasury: TreasuryRecordsInput;
  agent: AgentRecordsInput;
  treasuryRecords: Record<string, string>;
  agentRecords: Record<string, string>;
}

export function planAgentRecords(
  agent: SyncAgent,
  options: {
    parentName: string;
    publicApiUrl: string;
    agentAddress: Address;
    actualClaim: ClaimType;
  },
): AgentSyncPlan {
  const { record } = agent;
  const description = DESCRIPTIONS[record.name] ?? `${record.name} ${record.role} agent`;
  const treasury: TreasuryRecordsInput = {
    context: `role=${record.role}; ${description}; data: mainnet SaucerSwap pool via mirror node`,
    endpoint: options.publicApiUrl,
    ledgerTopicId: agent.ledgerTopicId,
    hederaAccount: record.hederaAccountId,
    status: record.status,
    generation: record.generation,
    parent: record.parent,
    role: record.role,
  };
  const metrics = record.name === "control" || record.role === "control"
    ? inflatedClaimForControl(options.actualClaim)
    : options.actualClaim;
  // A retired agent keeps the price, claim and mode it retired with; only the treasury
  // records (status among them) stay in sync.
  const retired = record.status === "retired";
  const agentRecords: AgentRecordsInput = retired ? {} : { price: record.price, mode: record.mode, metrics };

  return {
    subname: subnameFor(record.name, options.parentName),
    agentAddress: options.agentAddress,
    treasury,
    agent: agentRecords,
    treasuryRecords: encodeTreasuryRecords(treasury),
    agentRecords: retired ? {} : encodeAgentRecords(agentRecords),
  };
}

export interface RecordDiff {
  changed: Record<string, string>;
  unchanged: string[];
}

export function diffRecords(
  target: Record<string, string>,
  current: Record<string, string | null | undefined>,
): RecordDiff {
  const changed: Record<string, string> = {};
  const unchanged: string[] = [];
  for (const [key, value] of Object.entries(target)) {
    // An empty text record reads back as null (e.g. `parent` of a first-generation agent).
    if ((current[key] ?? "") === value) unchanged.push(key);
    else changed[key] = value;
  }
  return { changed, unchanged };
}

async function readAllTopic<T>(
  mirrorUrl: string,
  topicId: string,
  parse: (value: unknown) => T,
): Promise<TopicMessage<T>[]> {
  const items: TopicMessage<T>[] = [];
  let afterSequence: number | undefined;
  for (;;) {
    const page = await readTopicJson(mirrorUrl, topicId, parse, { afterSequence, limit: 100 });
    items.push(...fromAllowedPayers(topicId, page));
    if (page.length < 100) return items;
    const last = page[page.length - 1];
    if (!last || last.sequenceNumber === afterSequence) return items;
    afterSequence = last.sequenceNumber;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const dryRun = args.includes("--dry-run");

  const env = readEnsEnv();
  if (!env.ownerPrivateKey) throw new Error("ENS_OWNER_PRIVATE_KEY is not set");
  const mirrorUrl = (process.env["HEDERA_MIRROR_TESTNET"]?.trim() || DEFAULT_MIRROR_URL).replace(/\/+$/, "");
  const publicApiUrl = process.env["DARWIN_PUBLIC_API_URL"]?.trim() || DEFAULT_PUBLIC_API_URL;
  const root = resolve(import.meta.dirname, "../../..");
  const fleet = JSON.parse(await readFile(join(root, "data", "fleet.json"), "utf8")) as {
    agents: FleetAgentWithKeys[];
    resolutionsTopicId?: string;
  };
  if (!Array.isArray(fleet.agents)) throw new Error("data/fleet.json: agents must be an array");
  // Buyers score accuracy from the resolutions topic (packages/ens verify.ts); a claim
  // computed without it reads 0% and fails every check once signals resolve.
  const resolutions = fleet.resolutionsTopicId
    ? (await readAllTopic(mirrorUrl, fleet.resolutionsTopicId, (value) => value as ResolutionSample)).map((m) => m.value)
    : [];

  const publicClient = createEnsPublicClient(env.rpcUrl);
  const ownerWallet = createEnsWalletClient(env.rpcUrl, env.ownerPrivateKey);

  for (const entry of fleet.agents) {
    const record = AgentRecord.parse(entry.record);
    if (typeof entry.keys?.privateKey !== "string" || entry.keys.privateKey === "") {
      throw new Error(`data/fleet.json: missing private key for ${record.name}`);
    }
    if (typeof entry.ledgerTopicId !== "string" || entry.ledgerTopicId === "") {
      throw new Error(`data/fleet.json: missing ledgerTopicId for ${record.name}`);
    }

    // Derive independently of the cached fleet evmAddress field.
    const agentAddress = privateKeyToAccount(normalizePrivateKey(entry.keys.privateKey)).address;
    const [profile, ledger, gasBalance] = await Promise.all([
      readAgentProfile(publicClient, record.name, env.parentName),
      readAllTopic(mirrorUrl, entry.ledgerTopicId, (value) => LedgerEvent.parse(value)),
      publicClient.getBalance({ address: agentAddress }),
    ]);
    const plan = planAgentRecords(
      { record, ledgerTopicId: entry.ledgerTopicId },
      {
        parentName: env.parentName,
        publicApiUrl,
        agentAddress,
        // Pinned to the last ledger message read, so buyers recompute up to the same point.
        actualClaim: {
          ...recomputeClaim(
            ledger.map((m) => m.value),
            { resolutions: resolutions.filter((r) => r.agent === record.name) },
          ),
          ...(ledger.length > 0 ? { asOfSeq: ledger[ledger.length - 1]!.sequenceNumber } : {}),
        },
      },
    );
    const treasuryDiff = diffRecords(plan.treasuryRecords, profile.raw);
    const agentDiff = diffRecords(plan.agentRecords, profile.raw);
    // Gas pays for the agent's own writes; with none planned there is nothing to fund.
    const needsGas = Object.keys(plan.agentRecords).length > 0 && gasBalance < MIN_AGENT_GAS;

    if (dryRun) {
      console.log(
        `${plan.subname} ` +
          `treasury=${JSON.stringify({ action: Object.keys(treasuryDiff.changed).length > 0 ? "write" : "skip", records: plan.treasuryRecords })} ` +
          `gas=${needsGas ? "fund:0.002 ETH" : "skip"} ` +
          `agent=${JSON.stringify({ action: Object.keys(agentDiff.changed).length > 0 ? "write" : "skip", records: plan.agentRecords })}`,
      );
      continue;
    }

    let treasurySummary: string;
    if (Object.keys(treasuryDiff.changed).length === 0) {
      treasurySummary = `skipped:${Object.keys(plan.treasuryRecords).join(",")}`;
    } else {
      const written = await writeTreasuryRecords({
        publicClient,
        walletClient: ownerWallet,
        parentName: env.parentName,
        label: record.name,
        agentAddress,
        records: plan.treasury,
      });
      treasurySummary = `written:${written.keys.join(",")} tx=${written.txHash}`;
    }

    let gasSummary = "skipped";
    if (needsGas) {
      const hash = await ownerWallet.sendTransaction({ to: agentAddress, value: AGENT_GAS_TOP_UP });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`gas funding reverted for ${plan.subname}: ${hash}`);
      gasSummary = `funded:0.002 ETH tx=${hash}`;
      // Public RPCs are load-balanced: the next call can land on a node that has
      // not seen the funding block yet and estimate gas against a zero balance.
      for (let i = 0; i < 30 && (await publicClient.getBalance({ address: agentAddress })) < MIN_AGENT_GAS; i++) {
        await new Promise((done) => setTimeout(done, 2000));
      }
      // One more block so every node behind the load balancer has it.
      await new Promise((done) => setTimeout(done, 15_000));
    }

    let agentSummary: string;
    if (Object.keys(agentDiff.changed).length === 0) {
      agentSummary = `skipped:${Object.keys(plan.agentRecords).join(",")}`;
    } else {
      const agentWallet = createEnsWalletClient(env.rpcUrl, entry.keys.privateKey);
      const written = await writeAgentRecords({
        publicClient,
        walletClient: agentWallet,
        subname: plan.subname,
        records: plan.agent,
      });
      agentSummary = `written:${written.keys.join(",")} tx=${written.txHash}`;
    }

    console.log(`${plan.subname} treasury=${treasurySummary} gas=${gasSummary} agent=${agentSummary}`);
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`ENS sync failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
