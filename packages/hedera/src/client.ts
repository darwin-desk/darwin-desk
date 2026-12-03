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

export function createHederaClient(env: HederaEnv): Client {
  return Client.forTestnet().setOperator(AccountId.fromString(env.operatorId), PrivateKey.fromStringECDSA(env.operatorKey));
}
