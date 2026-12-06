import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";

export interface HederaEnv {
  operatorId: string;
  operatorKey: string;
  mirrorUrl: string;
}

export function readHederaEnv(env: Record<string, string | undefined> = process.env): HederaEnv {
  const operatorId = env["HEDERA_OPERATOR_ID"];
  const operatorKey = env["HEDERA_OPERATOR_KEY"];
  if (!operatorId || !operatorKey) throw new Error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY");
  const mirrorUrl = (env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com").replace(/\/+$/, "");
  return { operatorId, operatorKey, mirrorUrl };
}

// SEC-01: topics have no submit key, so anyone can publish to them. Readers keep
// only messages paid by these accounts; null (variable unset) means no filter.
export function readAllowedPayers(env: Record<string, string | undefined> = process.env): ReadonlySet<string> | null {
  const list = (env["DARWIN_ALLOWED_PAYERS"] ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  return list.length === 0 ? null : new Set(list);
}

export function createHederaClient(env: HederaEnv): Client {
  return Client.forTestnet().setOperator(AccountId.fromString(env.operatorId), PrivateKey.fromStringECDSA(env.operatorKey));
}
