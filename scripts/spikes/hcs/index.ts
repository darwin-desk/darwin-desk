import { AccountId, Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { LedgerEvent } from "@darwin/shared";

const operatorId = process.env.HEDERA_OPERATOR_ID;
const operatorKey = process.env.HEDERA_OPERATOR_KEY;
const mirror = process.env.HEDERA_MIRROR_TESTNET ?? "https://testnet.mirrornode.hedera.com";
if (!operatorId || !operatorKey) throw new Error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY in .env");

const client = Client.forTestnet().setOperator(AccountId.fromString(operatorId), PrivateKey.fromStringECDSA(operatorKey));

const event = LedgerEvent.parse({
  intent_id: `spike_${Date.now()}`,
  agent: "news",
  direction: "INBOUND_SALE",
  counterparty: operatorId,
  counterparty_type: "INTERNAL",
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

const created = await new TopicCreateTransaction().setTopicMemo("darwin-spike-ledger").execute(client);
const topicId = (await created.getReceipt(client)).topicId;
if (!topicId) throw new Error("topic was not created");
console.log("topic", topicId.toString());

const submittedAt = Date.now();
const submitted = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(JSON.stringify(event)).execute(client);
const receipt = await submitted.getReceipt(client);
const txId = submitted.transactionId.toString();
console.log("submit status", receipt.status.toString(), "sequence", receipt.topicSequenceNumber?.toString(), "tx", txId);

type MirrorMessages = { messages: { sequence_number: number; message: string; consensus_timestamp: string }[] };
let readBack: unknown;
while (!readBack) {
  const res = await fetch(`${mirror}/api/v1/topics/${topicId}/messages?limit=1&order=desc`);
  const body = (await res.json()) as MirrorMessages;
  const message = body.messages[0];
  if (message) readBack = JSON.parse(Buffer.from(message.message, "base64").toString("utf8"));
  else await new Promise((r) => setTimeout(r, 1000));
  if (Date.now() - submittedAt > 60_000) throw new Error("message not on mirror after 60 s");
}
console.log("mirror delay ms", Date.now() - submittedAt);
console.log("read back valid", LedgerEvent.safeParse(readBack).success, "equal", JSON.stringify(readBack) === JSON.stringify(event));

// Mirror transaction IDs use "0.0.x-seconds-nanos" instead of "0.0.x@seconds.nanos".
const mirrorTxId = txId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
const tx = (await (await fetch(`${mirror}/api/v1/transactions/${mirrorTxId}`)).json()) as { transactions?: { charged_tx_fee: number }[] };
const fee = tx.transactions?.[0]?.charged_tx_fee;
console.log("submit fee", fee === undefined ? "unknown" : `${fee} tinybar (${fee / 1e8} HBAR)`);
console.log(`hashscan https://hashscan.io/testnet/topic/${topicId}`);

client.close();
