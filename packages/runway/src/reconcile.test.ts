import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBlockedCostEvent, buildCostEvent, buildSaleEvent, TINYBAR } from "./ledger.ts";
import type { BlockedCostInput, CostInput, SaleInput } from "./ledger.ts";
import { reconcile, shouldFailClosed } from "./reconcile.ts";

const ts = "2026-12-04T12:00:00Z";

const cost: CostInput = {
  intentId: "req_rec1",
  agent: "news.darwin.eth",
  vendor: "0.0.5001",
  estimated: 0.05,
  cap: 0.05,
  settled: 0.05,
  runwayCalls: 34,
  mode: "BALANCED",
  txId: "0.0.901@1733300000.000000002",
  ts,
};

const blocked: BlockedCostInput = {
  intentId: "req_blocked1",
  agent: "news.darwin.eth",
  vendor: "0.0.5001",
  estimated: 0.05,
  cap: 0.05,
  outcome: "BLOCKED",
  reason: "PER_CALL_LIMIT",
  runwayCalls: 34,
  mode: "BALANCED",
  ts,
};

const staleSale: SaleInput = {
  intentId: "req_stale1",
  agent: "news.darwin.eth",
  counterparty: "0.0.4512",
  counterpartyType: "EXTERNAL",
  quoted: 0.08,
  authorized: 0.08,
  settled: 0.08,
  marginalCost: 0.012,
  allocatedFixedCost: 0.05,
  stale: true,
  runwayCalls: 34,
  mode: "BALANCED",
  txId: "0.0.4512@1733300000.000000001",
  ts,
};

test("a pending event whose mirror amount matches becomes MATCH", () => {
  const pending = buildCostEvent(cost);
  const next = reconcile(pending, { kind: "found", amount: 0.05 });
  assert.equal(next.reconciliation, "MATCH");
  assert.equal(next.intent_id, pending.intent_id);
  assert.equal(next.action_taken, undefined);
  // The input event is untouched.
  assert.equal(pending.reconciliation, "PENDING");
});

test("a differing mirror amount becomes MISMATCH and fails closed", () => {
  const next = reconcile(buildCostEvent(cost), { kind: "found", amount: 0.05 + 10 * TINYBAR });
  assert.equal(next.reconciliation, "MISMATCH");
  assert.equal(shouldFailClosed(next), true);
  assert.equal(shouldFailClosed(buildCostEvent(cost)), false);
});

test("a mirror miss or outage is UNVERIFIED, not a ledger error", () => {
  for (const observation of [{ kind: "not_found" }, { kind: "unreachable" }] as const) {
    const next = reconcile(buildCostEvent(cost), observation);
    assert.equal(next.reconciliation, "UNVERIFIED");
    assert.equal(shouldFailClosed(next), false);
  }
});

test("an unverified event can still match on retry", () => {
  const unverified = reconcile(buildCostEvent(cost), { kind: "not_found" });
  const next = reconcile(unverified, { kind: "found", amount: 0.05 });
  assert.equal(next.reconciliation, "MATCH");
});

test("a blocked event is not reconciled", () => {
  const event = buildBlockedCostEvent(blocked);
  const next = reconcile(event, { kind: "found", amount: 0.05 });
  assert.deepEqual(next, event);
  assert.equal(shouldFailClosed(next), false);
});

test("a stale sale that later matches keeps QUOTE_STALE in action_taken", () => {
  const flagged = buildSaleEvent({ ...staleSale, actionTaken: "AUTO_REPRICE 0.05 -> 0.08" });
  const next = reconcile(flagged, { kind: "found", amount: 0.08 });
  assert.equal(next.reconciliation, "MATCH");
  assert.equal(next.action_taken, "QUOTE_STALE; AUTO_REPRICE 0.05 -> 0.08");
  // Without an earlier action_taken the earlier state is still kept visible.
  const bare = reconcile(buildSaleEvent(staleSale), { kind: "found", amount: 0.08 });
  assert.equal(bare.reconciliation, "MATCH");
  assert.equal(bare.action_taken, "QUOTE_STALE");
});

test("a cost overrun that later matches keeps COST_OVERRUN in action_taken", () => {
  const overrun = buildCostEvent({ ...cost, cap: 0.06, settled: 0.06 });
  assert.equal(overrun.reconciliation, "COST_OVERRUN");
  const next = reconcile(overrun, { kind: "found", amount: 0.06 });
  assert.equal(next.reconciliation, "MATCH");
  assert.equal(next.action_taken, "COST_OVERRUN");
});
