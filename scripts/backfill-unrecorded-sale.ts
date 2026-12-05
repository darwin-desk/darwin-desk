// One-off: an external buyer paid flow at 19:05:55 UTC on 5 Dec while the API restarted for
// deploy 28587dd; the payment settled but no ledger event was written. The buyer's own HCS
// log (Interchange, topic 0.0.11748899) chose darwin-flow for that order at 19:05:41. This checks on the
// mirror that the transaction moved exactly the price from the buyer to flow and that no
// ledger carries it yet, then records it as PAID_NOT_DELIVERED: the buyer paid, delivery
// cannot be proven. It refuses to write when anything does not match, so a rerun is a no-op.
// Agents and ledger topics come from the live API: the local data/fleet.json can lag.
// node --env-file=.env scripts/backfill-unrecorded-sale.ts [--dry-run]

import { createHederaClient, publishJson, readHederaEnv, toMirrorTxId } from "../packages/hedera/src/index.ts";
import { amountsEqual, buildSaleEvent, readAllLedgerEvents } from "../packages/runway/src/index.ts";
import { LedgerEvent } from "../packages/shared/src/index.ts";

const HASHSCAN = "https://hashscan.io/testnet";
const API_URL = process.env["DARWIN_PUBLIC_API_URL"] ?? "https://darwin-api.45.147.46.18.sslip.io";
const AGENT = "flow";
const BUYER = "0.0.11735107";
const TX_ID = "0.0.7162784@1796497549.631182057";
const AMOUNT_HBAR = 0.01;
const ACTION =
  "backfilled: payment settled during API restart (deploy 28587dd); " +
  "buyer order pay_3f3f25a1f4164b2aad864941cb1bce41 (Interchange, HCS 0.0.11748899)";
const dryRun = process.argv.includes("--dry-run");

const env = readHederaEnv();

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

interface FleetAgent {
  name: string;
  ensName: string;
  hederaAccountId: string;
  mode: "SURVIVAL" | "BALANCED" | "SURPLUS";
}
const { agents } = await getJson<{ agents: FleetAgent[] }>(`${API_URL}/v1/fleet`);
const seller = agents.find((a) => a.name === AGENT);
if (!seller) throw new Error(`${AGENT} is not in the live fleet`);
// The API would have classified the payer the same way: not an agent, not the operator.
if (BUYER === env.operatorId || agents.some((a) => a.hederaAccountId === BUYER)) {
  throw new Error(`${BUYER} is one of ours, not an external buyer`);
}

interface MirrorTx {
  transaction_id: string;
  consensus_timestamp: string;
  result: string;
  transfers?: { account: string; amount: number }[];
}
const { transactions = [] } = await getJson<{ transactions?: MirrorTx[] }>(
  `${env.mirrorUrl}/api/v1/transactions/${toMirrorTxId(TX_ID)}`,
);
if (transactions.length !== 1) throw new Error(`${TX_ID}: expected one transaction on the mirror, found ${transactions.length}`);
const tx = transactions[0]!;
const moved = (account: string) =>
  (tx.transfers ?? []).filter((t) => t.account === account).reduce((sum, t) => sum + t.amount, 0) / 1e8;
if (tx.result !== "SUCCESS") throw new Error(`${TX_ID}: result ${tx.result}`);
if (!amountsEqual(moved(BUYER), -AMOUNT_HBAR) || !amountsEqual(moved(seller.hederaAccountId), AMOUNT_HBAR)) {
  throw new Error(
    `${TX_ID}: expected ${AMOUNT_HBAR} HBAR from ${BUYER} to ${seller.hederaAccountId}, ` +
      `mirror shows ${moved(BUYER)} / ${moved(seller.hederaAccountId)}`,
  );
}
const settledAt = new Date(Number(tx.consensus_timestamp) * 1000).toISOString();
console.log(`mirror: ${TX_ID} SUCCESS at ${settledAt}, ${BUYER} ${moved(BUYER)} HBAR -> ${seller.name} ${seller.hederaAccountId} +${moved(seller.hederaAccountId)} HBAR`);

let sellerTopic: string | undefined;
for (const agent of agents) {
  const { profile } = await getJson<{ profile: { ledgerTopicId?: string } }>(
    `${API_URL}/v1/ens/profile?name=${encodeURIComponent(agent.name)}`,
  );
  if (!profile.ledgerTopicId) throw new Error(`no ledger topic for ${agent.name}`);
  if (agent.name === AGENT) sellerTopic = profile.ledgerTopicId;
  const events = await readAllLedgerEvents(env.mirrorUrl, profile.ledgerTopicId);
  const onLedger = events.find((e) => e.tx_id !== null && toMirrorTxId(e.tx_id) === toMirrorTxId(TX_ID));
  if (onLedger) {
    console.log(`already on ${agent.name}'s ledger ${profile.ledgerTopicId} as ${onLedger.reconciliation}; nothing to do`);
    process.exit(0);
  }
}

// Same shape as the API's own PAID_NOT_DELIVERED record, timed at settlement.
const event = LedgerEvent.parse({
  ...buildSaleEvent({
    intentId: TX_ID,
    agent: seller.ensName,
    counterparty: BUYER,
    counterpartyType: "EXTERNAL",
    quoted: AMOUNT_HBAR,
    authorized: AMOUNT_HBAR,
    settled: AMOUNT_HBAR,
    marginalCost: 0,
    allocatedFixedCost: 0,
    stale: false,
    runwayCalls: 0,
    mode: seller.mode,
    txId: TX_ID,
    ts: settledAt,
  }),
  reconciliation: "PAID_NOT_DELIVERED",
  action_taken: ACTION,
});

console.log(sellerTopic, JSON.stringify(event));
if (dryRun) process.exit(0);

const client = createHederaClient(env);
const { sequenceNumber, txId } = await publishJson(client, sellerTopic!, event);
console.log(`${event.reconciliation} ${event.intent_id} -> ${sellerTopic} #${sequenceNumber}  ${HASHSCAN}/transaction/${txId}`);
client.close();
