// One-off: before the fresh check waited 15 s for settlement, payments that settled past
// the old 5 s limit were written as "fresh check hbar402 (timeout after payment)",
// UNVERIFIED with no tx id. For each such intent whose latest state is still that, this
// looks for the payment on the mirror and in hbar402's receipt topic and, when exactly
// one unclaimed match exists, re-publishes the intent with the real tx id as PENDING, so
// mirror reconciliation can MATCH it. Anything ambiguous is skipped and reported.
// Agents and ledger topics come from the live API: the local data/fleet.json can lag.
// node --env-file=.env scripts/backfill-fresh-check.ts [--dry-run]

import { HBAR402_PAY_TO } from "../apps/fleet/src/shield.ts";
import { FRESH_CHECK_TIMEOUT_ACTION } from "../apps/api/src/fresh-check.ts";
import {
  createHederaClient,
  getBalanceHbar,
  publishJson,
  readHederaEnv,
  readTopicJson,
  toMirrorTxId,
} from "../packages/hedera/src/index.ts";
import {
  amountsEqual,
  averageCostPerCall,
  latestByIntent,
  readAllLedgerEvents,
  runwayCalls,
} from "../packages/runway/src/index.ts";
import { LedgerEvent } from "../packages/shared/src/index.ts";

const HASHSCAN = "https://hashscan.io/testnet";
const API_URL = process.env["DARWIN_PUBLIC_API_URL"] ?? "https://darwin-api.45.147.46.18.sslip.io";
const RECEIPT_TOPIC = "0.0.9840930"; // hbar402's public receipt topic
const WINDOW_SECONDS = 60; // a payment settles within this long after the check started
const dryRun = process.argv.includes("--dry-run");

const env = readHederaEnv();

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

// Every agent the API knows, retired ones included: their ledgers may hold timed-out checks too.
const { agents } = await getJson<{ agents: { name: string; hederaAccountId: string }[] }>(`${API_URL}/v1/fleet`);

// hbar402's receipts, keyed by the settlement tx in mirror form.
interface Receipt {
  sequence: number;
  payer: string;
  amount: string;
  tx: string;
}
const receipts = new Map<string, Receipt>();
// The mirror rejects sequencenumber=gt:0, so the first page goes without a filter.
for (let after: number | undefined; ; ) {
  const page = await readTopicJson(env.mirrorUrl, RECEIPT_TOPIC, (v) => v as { payer?: string; amount?: string; tx?: string }, { afterSequence: after });
  for (const m of page) {
    if (m.value.tx && m.value.payer && m.value.amount) {
      receipts.set(toMirrorTxId(m.value.tx), { sequence: m.sequenceNumber, payer: m.value.payer, amount: m.value.amount, tx: m.value.tx });
    }
  }
  if (page.length === 0) break;
  after = page.at(-1)!.sequenceNumber;
}

interface MirrorTx {
  transaction_id: string;
  result: string;
  transfers?: { account: string; amount: number }[];
}

// Successful transfers out of `account` paying hbar402 exactly `amount`, in the window.
async function paymentsToHbar402(account: string, amount: number, fromSeconds: number): Promise<string[]> {
  const url =
    `${env.mirrorUrl}/api/v1/transactions?account.id=${account}&transactiontype=CRYPTOTRANSFER&result=success` +
    `&timestamp=gte:${fromSeconds}&timestamp=lte:${fromSeconds + WINDOW_SECONDS}&order=asc&limit=100`;
  const { transactions = [] } = await getJson<{ transactions?: MirrorTx[] }>(url);
  const moved = (tx: MirrorTx, id: string) =>
    (tx.transfers ?? []).filter((t) => t.account === id).reduce((sum, t) => sum + t.amount, 0) / 1e8;
  return transactions
    .filter((tx) => tx.result === "SUCCESS" && amountsEqual(moved(tx, account), -amount) && amountsEqual(moved(tx, HBAR402_PAY_TO), amount))
    .map((tx) => tx.transaction_id);
}

interface Row {
  agent: string;
  ts: string;
  intentId: string;
  receipt: number | null;
  tx: string | null;
  note: string;
}
const rows: Row[] = [];
const fixes: { topic: string; event: LedgerEvent }[] = [];
const claimed = new Set<string>(); // mirror-form tx ids already on some ledger or assigned in this run

const ledgers: { name: string; account: string; topic: string; events: LedgerEvent[] }[] = [];
for (const agent of agents) {
  const { profile } = await getJson<{ profile: { ledgerTopicId?: string } }>(`${API_URL}/v1/ens/profile?name=${encodeURIComponent(agent.name)}`);
  if (!profile.ledgerTopicId) throw new Error(`no ledger topic for ${agent.name}`);
  const events = await readAllLedgerEvents(env.mirrorUrl, profile.ledgerTopicId);
  for (const e of events) if (e.tx_id) claimed.add(toMirrorTxId(e.tx_id));
  ledgers.push({ name: agent.name, account: agent.hederaAccountId, topic: profile.ledgerTopicId, events });
}

for (const { name, account, topic, events } of ledgers) {
  const timedOut = latestByIntent(events).filter(
    (e) => e.action_taken === FRESH_CHECK_TIMEOUT_ACTION && e.reconciliation === "UNVERIFIED" && e.tx_id === null,
  );
  if (timedOut.length === 0) continue;
  // The runway the fleet would write now: the claim's runway comes from the latest cost event.
  const runway = runwayCalls(await getBalanceHbar(env.mirrorUrl, account), averageCostPerCall(events));
  for (const event of timedOut) {
    const row: Row = { agent: name, ts: event.ts, intentId: event.intent_id, receipt: null, tx: null, note: "" };
    rows.push(row);
    const candidates = (await paymentsToHbar402(account, event.settled, Math.floor(Date.parse(event.ts) / 1000)))
      .filter((id) => receipts.get(id)?.payer === account);
    const free = candidates.filter((id) => !claimed.has(id));
    if (candidates.length !== 1 || free.length !== 1) {
      row.note = `skipped: ${candidates.length} candidate(s), ${free.length} unclaimed`;
      continue;
    }
    const receipt = receipts.get(free[0])!;
    claimed.add(free[0]);
    row.receipt = receipt.sequence;
    row.tx = receipt.tx;
    row.note = "match";
    fixes.push({
      topic,
      event: LedgerEvent.parse({
        ...event,
        reconciliation: "PENDING",
        tx_id: receipt.tx,
        action_taken: `fresh check hbar402 (tx backfilled from hbar402 receipt #${receipt.sequence})`,
        runway_calls: runway,
        ts: new Date().toISOString(),
      }),
    });
  }
}

console.log(`${agents.length} agents, ${receipts.size} hbar402 receipts, ${rows.length} timed-out checks`);
console.table(rows.map((r) => ({ agent: r.agent, "event ts": r.ts, receipt: r.receipt === null ? "-" : `#${r.receipt}`, tx: r.tx ?? "-", result: r.note })));
if (dryRun) {
  for (const { topic, event } of fixes) console.log(topic, JSON.stringify(event));
  process.exit(0);
}

const client = createHederaClient(env);
for (const { topic, event } of fixes) {
  const { sequenceNumber, txId } = await publishJson(client, topic, event);
  console.log(`${event.reconciliation} ${event.intent_id} -> ${topic} #${sequenceNumber}  ${HASHSCAN}/transaction/${txId}`);
}
client.close();
