import { test } from "node:test";
import assert from "node:assert/strict";
import { LedgerEvent } from "@darwin/shared";
import {
  amountsEqual,
  buildBlockedCostEvent,
  buildCostEvent,
  buildSaleEvent,
  checkQuote,
} from "./ledger.ts";
import type { BlockedCostInput, CostInput, SaleInput } from "./ledger.ts";

const ts = "2026-12-04T12:00:00Z";

const sale: SaleInput = {
  intentId: "req_sale1",
  agent: "news.darwin.eth",
  counterparty: "0.0.4512",
  counterpartyType: "EXTERNAL",
  quoted: 0.08,
  authorized: 0.08,
  settled: 0.08,
  marginalCost: 0.012,
  allocatedFixedCost: 0.05,
  stale: false,
  runwayCalls: 34,
  mode: "BALANCED",
  txId: "0.0.4512@1733300000.000000001",
  ts,
};

const cost: CostInput = {
  intentId: "req_cost1",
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

test("a sale records its net margin and stays pending", () => {
  const event = buildSaleEvent(sale);
  assert.ok(amountsEqual(event.net_margin, 0.018));
  assert.equal(event.reconciliation, "PENDING");
  assert.equal(event.direction, "INBOUND_SALE");
  assert.equal(event.unit, "HBAR");
  assert.equal(event.action_taken, undefined);
});

test("a price change does not invalidate the quote but flags it stale", () => {
  const quote = checkQuote({
    quoted: 0.08,
    currentPrice: 0.11,
    quoteExpiresAt: "2026-12-04T12:30:00Z",
    now: ts,
  });
  assert.deepEqual(quote, { kind: "valid", price: 0.08, stale: true });
  const event = buildSaleEvent({ ...sale, stale: true, actionTaken: "AUTO_REPRICE 0.05 -> 0.08" });
  assert.equal(event.reconciliation, "QUOTE_STALE");
  assert.equal(event.action_taken, "AUTO_REPRICE 0.05 -> 0.08");
});

test("a fresh quote at the current price is valid and not stale", () => {
  const quote = checkQuote({
    quoted: 0.08,
    currentPrice: 0.08,
    quoteExpiresAt: "2026-12-04T12:30:00Z",
    now: ts,
  });
  assert.deepEqual(quote, { kind: "valid", price: 0.08, stale: false });
});

test("an expired quote is refused", () => {
  const quote = checkQuote({
    quoted: 0.08,
    currentPrice: 0.08,
    quoteExpiresAt: "2026-12-04T11:00:00Z",
    now: ts,
  });
  assert.deepEqual(quote, { kind: "expired" });
});

test("a cost settling above its estimate is flagged as an overrun", () => {
  const event = buildCostEvent({ ...cost, cap: 0.06, settled: 0.06 });
  assert.equal(event.reconciliation, "COST_OVERRUN");
  assert.equal(event.quoted, 0.05);
  assert.equal(event.authorized, 0.06);
  assert.equal(event.net_margin, -0.06);
  assert.equal(event.marginal_cost, 0);
  assert.equal(event.allocated_fixed_cost, 0);
});

test("a cost settling within its estimate stays pending", () => {
  const event = buildCostEvent(cost);
  assert.equal(event.reconciliation, "PENDING");
  assert.equal(event.net_margin, -0.05);
  assert.equal(event.counterparty, "0.0.5001");
  assert.equal(event.counterparty_type, "EXTERNAL");
});

test("blocked and replayed costs were never paid", () => {
  for (const outcome of ["BLOCKED", "REPLAY"] as const) {
    const event = buildBlockedCostEvent({ ...blocked, outcome });
    assert.equal(event.reconciliation, outcome);
    assert.equal(event.settled, 0);
    assert.equal(event.tx_id, null);
    assert.equal(event.net_margin, 0);
    assert.equal(event.action_taken, "PER_CALL_LIMIT");
  }
});

test("every built event passes the shared ledger schema", () => {
  const events = [
    buildSaleEvent(sale),
    buildSaleEvent({ ...sale, counterpartyType: "RECIPROCAL", stale: true, actionTaken: "AUTO_REPRICE" }),
    buildCostEvent(cost),
    buildCostEvent({ ...cost, mode: "SURVIVAL", cap: 0.06, settled: 0.06, actionTaken: "PAID" }),
    buildBlockedCostEvent(blocked),
    buildBlockedCostEvent({ ...blocked, outcome: "REPLAY", reason: "DAILY_LIMIT" }),
  ];
  for (const event of events) assert.deepEqual(LedgerEvent.parse(event), event);
});
