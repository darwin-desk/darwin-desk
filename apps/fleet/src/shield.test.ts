import assert from "node:assert/strict";
import test from "node:test";
import { recomputeClaim } from "@darwin/ens";
import { averageCostPerCall, buildCostEvent, summarize } from "@darwin/runway";
import { LedgerEvent, type LedgerEvent as LedgerEventType } from "@darwin/shared";
import { buildShieldDemoEvents } from "./shield.ts";

const TREASURY = "0.0.5005";

function ledger(): LedgerEventType[] {
  const cost = (intentId: string, txId: string, ts: string) =>
    buildCostEvent({
      intentId,
      agent: "news.darwin.eth",
      vendor: TREASURY,
      estimated: 0.001,
      cap: 0.001,
      settled: 0.001,
      runwayCalls: 900,
      mode: "BALANCED",
      txId,
      ts,
    });
  return [
    cost("model_a", "0.0.7@1.1", "2026-12-05T10:00:00.000Z"),
    LedgerEvent.parse({
      intent_id: "sale_1",
      agent: "news.darwin.eth",
      direction: "INBOUND_SALE",
      counterparty: "0.0.9001",
      counterparty_type: "EXTERNAL",
      quoted: 0.08,
      authorized: 0.08,
      settled: 0.08,
      unit: "HBAR",
      marginal_cost: 0.001,
      allocated_fixed_cost: 0,
      net_margin: 0.079,
      reconciliation: "MATCH",
      runway_calls: 900,
      mode: "BALANCED",
      tx_id: "0.0.9001@1.2",
      ts: "2026-12-05T10:05:00.000Z",
    }),
    cost("model_b", "0.0.7@1.3", "2026-12-05T10:10:00.000Z"),
  ];
}

const input = {
  treasury: TREASURY,
  agent: "news.darwin.eth",
  blockIntentId: "demo_block_1",
  runwayCalls: 812,
  mode: "BALANCED" as const,
  ts: "2026-12-05T12:00:00.000Z",
};

test("demo events: a per-call BLOCK and a REPLAY of the last paid model call on the ledger", () => {
  const { block, replay } = buildShieldDemoEvents({ ...input, ledger: ledger() });
  assert.equal(block.reconciliation, "BLOCKED");
  assert.match(block.action_taken ?? "", /^demo: PER_CALL_LIMIT/);
  assert.equal(replay.reconciliation, "REPLAY");
  assert.match(replay.action_taken ?? "", /^demo: REPLAY of model_b /);
  assert.equal(replay.intent_id, "demo_replay_model_b");
  for (const event of [block, replay]) {
    assert.equal(event.settled, 0);
    assert.equal(event.tx_id, null);
    assert.equal(event.runway_calls, 812);
    LedgerEvent.parse(event);
  }
});

test("demo events: no paid model call on the ledger means nothing to replay", () => {
  assert.throws(() => buildShieldDemoEvents({ ...input, ledger: ledger().filter((e) => e.direction === "INBOUND_SALE") }));
});

test("demo events change neither summarize nor the recomputed ENS claim, apart from the current runway", () => {
  const before = ledger();
  const { block, replay } = buildShieldDemoEvents({ ...input, ledger: before });
  const after = [...before, block, replay];
  assert.deepEqual(summarize(after), summarize(before));
  assert.equal(averageCostPerCall(after), averageCostPerCall(before));
  assert.deepEqual(recomputeClaim(after), { ...recomputeClaim(before), runwayCalls: 812 });
});
