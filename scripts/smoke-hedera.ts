import {
  createAgentAccount,
  createHederaClient,
  createTopic,
  getTransaction,
  hbarReceivedBy,
  publishJson,
  readHederaEnv,
  readTopicJson,
  transferHbar,
  type MirrorTransaction,
} from "../packages/hedera/src/index.ts";
import { LedgerEvent } from "../packages/shared/src/index.ts";

const env = readHederaEnv();
const client = createHederaClient(env);

const agent = await createAgentAccount(client, 1);
console.log("agent account", agent.accountId, "evm address", agent.evmAddress);

const topicId = await createTopic(client, "darwin-smoke-ledger");
const event = LedgerEvent.parse({
  intent_id: `smoke_${Date.now()}`,
  agent: "news",
  direction: "INBOUND_SALE",
  counterparty: agent.accountId,
  counterparty_type: "EXTERNAL",
  quoted: 0.08,
  authorized: 0.08,
  settled: 0.08,
  unit: "HBAR",
  marginal_cost: 0.012,
  allocated_fixed_cost: 0.05,
  net_margin: 0.018,
  reconciliation: "PENDING",
  runway_calls: 34,
  mode: "BALANCED",
  tx_id: null,
  ts: new Date().toISOString(),
});
const published = await publishJson(client, topicId, event);
console.log("topic", topicId, "published sequence", published.sequenceNumber);

const readDeadline = Date.now() + 30_000;
for (;;) {
  try {
    const messages = await readTopicJson(env.mirrorUrl, topicId, LedgerEvent.parse);
    const read = messages.find((message) => message.sequenceNumber === published.sequenceNumber);
    if (read) {
      console.log("read back sequence", read.sequenceNumber, "equal", JSON.stringify(read.value) === JSON.stringify(event));
      break;
    }
  } catch {
    // The mirror can briefly 404 a topic that was just created; keep polling.
  }
  if (Date.now() > readDeadline) throw new Error("message not on mirror after 30 s");
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

const transferTxId = await transferHbar(client, env.operatorId, 0.1, agent);
console.log("transfer tx", transferTxId);

let tx: MirrorTransaction | null = null;
const txDeadline = Date.now() + 30_000;
while (tx === null) {
  tx = await getTransaction(env.mirrorUrl, transferTxId);
  if (tx !== null) break;
  if (Date.now() > txDeadline) throw new Error("transfer not on mirror after 30 s");
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
console.log("transfer result", tx.result, "operator received", hbarReceivedBy(tx, env.operatorId), "HBAR");

client.close();
