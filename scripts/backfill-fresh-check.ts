// One-off: flow's first fresh check (5 Dec, 20:06 UTC) settled 5.1 s after its payment
// went out, past the old single 5 s limit, so the ledger holds it as UNVERIFIED with no
// tx id. hbar402's receipt #66 names the settlement; this re-publishes the same intent
// with that tx id as PENDING, so mirror reconciliation can MATCH it. Checks the tx on
// the mirror (flow -> hbar402, 0.01 HBAR) and the receipt first; refuses to run twice.
// node --env-file=.env scripts/backfill-fresh-check.ts [--dry-run]

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HBAR402_PAY_TO } from "../apps/fleet/src/shield.ts";
import { FRESH_CHECK_TIMEOUT_ACTION } from "../apps/api/src/fresh-check.ts";
import { createHederaClient, getBalanceHbar, getTransaction, publishJson, readHederaEnv } from "../packages/hedera/src/index.ts";
import { amountsEqual, averageCostPerCall, readAllLedgerEvents, runwayCalls } from "../packages/runway/src/index.ts";
import { AgentRecord, LedgerEvent } from "../packages/shared/src/index.ts";

const HASHSCAN = "https://hashscan.io/testnet";
const TX_ID = "0.0.9185802@1796501164.227656621";
const RECEIPT_TOPIC = "0.0.9840930"; // hbar402's public receipt topic
const RECEIPT_SEQUENCE = 66;
const AMOUNT = 0.01;
const dryRun = process.argv.includes("--dry-run");

const env = readHederaEnv();
const root = resolve(import.meta.dirname, "..");
const fleet = JSON.parse(await readFile(join(root, "data", "fleet.json"), "utf8")) as {
  agents: { record: unknown; keys: { accountId: string }; ledgerTopicId: string }[];
};
const flow = fleet.agents.map((a) => ({ ...a, record: AgentRecord.parse(a.record) })).find((a) => a.record.name === "flow");
if (!flow) throw new Error("no flow agent in data/fleet.json");
const account = flow.keys.accountId;

const tx = await getTransaction(env.mirrorUrl, TX_ID);
if (tx === null || tx.result !== "SUCCESS") throw new Error(`${TX_ID} is not a successful transaction on the mirror`);
const moved = (id: string) => tx.transfers.filter((t) => t.account === id).reduce((sum, t) => sum + t.amountTinybar, 0) / 1e8;
if (!amountsEqual(moved(account), -AMOUNT) || !amountsEqual(moved(HBAR402_PAY_TO), AMOUNT)) {
  throw new Error(`${TX_ID} does not move ${AMOUNT} HBAR from ${account} to ${HBAR402_PAY_TO}`);
}

const receiptRes = await fetch(`${env.mirrorUrl}/api/v1/topics/${RECEIPT_TOPIC}/messages/${RECEIPT_SEQUENCE}`);
if (!receiptRes.ok) throw new Error(`hbar402 receipt #${RECEIPT_SEQUENCE}: HTTP ${receiptRes.status}`);
const receipt = JSON.parse(Buffer.from(((await receiptRes.json()) as { message: string }).message, "base64").toString("utf8")) as {
  payer?: string;
  tx?: string;
  amount?: string;
};
if (receipt.payer !== account || receipt.tx !== TX_ID || receipt.amount !== "1000000") {
  throw new Error(`hbar402 receipt #${RECEIPT_SEQUENCE} does not name ${account} paying ${TX_ID}`);
}

const [balance, ledger] = await Promise.all([
  getBalanceHbar(env.mirrorUrl, account),
  readAllLedgerEvents(env.mirrorUrl, flow.ledgerTopicId),
]);
const unverified = ledger.filter(
  (e) =>
    e.action_taken === FRESH_CHECK_TIMEOUT_ACTION &&
    e.reconciliation === "UNVERIFIED" &&
    e.tx_id === null &&
    e.ts.startsWith("2026-12-05T20:06"),
);
if (unverified.length !== 1) throw new Error(`expected one 20:06 UTC timed-out fresh check on flow, found ${unverified.length}`);
const original = unverified[0];
if (ledger.some((e) => e.intent_id === original.intent_id && e.tx_id === TX_ID)) {
  throw new Error(`${original.intent_id} already carries ${TX_ID}; nothing to do`);
}

// The runway the fleet would write now: the claim's runway comes from the latest cost event.
const runway = runwayCalls(balance, averageCostPerCall(ledger));
const fixed = LedgerEvent.parse({
  ...original,
  settled: AMOUNT,
  net_margin: -AMOUNT,
  reconciliation: "PENDING",
  tx_id: TX_ID,
  action_taken: `fresh check hbar402 (tx backfilled from hbar402 receipt #${RECEIPT_SEQUENCE})`,
  runway_calls: runway,
  ts: new Date().toISOString(),
});

console.log(`flow ledger ${flow.ledgerTopicId}: ${ledger.length} events, balance ${balance} HBAR, runway ${runway} calls`);
console.log(`mirror: ${TX_ID} SUCCESS, ${account} -${AMOUNT} HBAR, ${HBAR402_PAY_TO} +${AMOUNT} HBAR; receipt #${RECEIPT_SEQUENCE} matches`);
if (dryRun) {
  console.log(JSON.stringify(fixed, null, 2));
  process.exit(0);
}

const client = createHederaClient(env);
const { sequenceNumber, txId } = await publishJson(client, flow.ledgerTopicId, fixed);
console.log(`${fixed.reconciliation} ${fixed.intent_id} -> ${flow.ledgerTopicId} #${sequenceNumber}`);
console.log(`  ${HASHSCAN}/topic/${flow.ledgerTopicId}  ${HASHSCAN}/transaction/${txId}`);
client.close();
