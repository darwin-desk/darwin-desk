// One-off, labelled proof that the spend shield refuses on testnet: publishes one
// BLOCKED and one REPLAY event (action_taken "demo: ...") to the news ledger. No HBAR moves.
// node --env-file=.env scripts/shield-demo.ts [--dry-run]

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildShieldDemoEvents } from "../apps/fleet/src/shield.ts";
import { createHederaClient, getBalanceHbar, publishJson, readHederaEnv } from "../packages/hedera/src/index.ts";
import { averageCostPerCall, readAllLedgerEvents, runwayCalls } from "../packages/runway/src/index.ts";
import { AgentRecord, LedgerEvent } from "../packages/shared/src/index.ts";

const HASHSCAN = "https://hashscan.io/testnet";
const dryRun = process.argv.includes("--dry-run");

const env = readHederaEnv();
const root = resolve(import.meta.dirname, "..");
const fleet = JSON.parse(await readFile(join(root, "data", "fleet.json"), "utf8")) as {
  agents: { record: unknown; keys: { accountId: string }; ledgerTopicId: string }[];
};
const news = fleet.agents.map((a) => ({ ...a, record: AgentRecord.parse(a.record) })).find((a) => a.record.name === "news");
if (!news || news.record.status !== "alive") throw new Error("no alive news agent in data/fleet.json");

// The runway the fleet loop would write now (the trader checks the ENS claim against
// the runway_calls of the latest ledger event). Agent name and mode come from what the
// running fleet last wrote: the local fleet.json can lag behind the deployed one.
const [balance, ledger] = await Promise.all([
  getBalanceHbar(env.mirrorUrl, news.keys.accountId),
  readAllLedgerEvents(env.mirrorUrl, news.ledgerTopicId),
]);
const runway = runwayCalls(balance, averageCostPerCall(ledger));
const last = ledger.at(-1);
if (!last) throw new Error(`news ledger ${news.ledgerTopicId} is empty`);

const { block, replay } = buildShieldDemoEvents({
  treasury: env.operatorId,
  agent: last.agent,
  ledger,
  blockIntentId: `demo_block_${randomUUID()}`,
  runwayCalls: runway,
  mode: last.mode,
  ts: new Date().toISOString(),
});
const events = [LedgerEvent.parse(block), LedgerEvent.parse(replay)];

console.log(
  `news ledger ${news.ledgerTopicId}: ${ledger.length} events, balance ${balance} HBAR, runway ${runway} calls, mode ${last.mode}, agent ${last.agent}`,
);
if (dryRun) {
  for (const event of events) console.log(JSON.stringify(event, null, 2));
  process.exit(0);
}

const client = createHederaClient(env);
for (const event of events) {
  const { sequenceNumber, txId } = await publishJson(client, news.ledgerTopicId, event);
  console.log(`${event.reconciliation} ${event.intent_id} -> ${news.ledgerTopicId} #${sequenceNumber}`);
  console.log(`  ${HASHSCAN}/topic/${news.ledgerTopicId}  ${HASHSCAN}/transaction/${txId}`);
}
client.close();
