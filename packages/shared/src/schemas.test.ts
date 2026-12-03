import { test } from "node:test";
import assert from "node:assert/strict";
import { LedgerEvent, LlmSignal, Signal, ledgerTopic } from "./index.ts";

const sale = {
  intent_id: "req_01JF8X",
  agent: "news",
  direction: "INBOUND_SALE",
  counterparty: "0.0.4512",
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
  tx_id: "0.0.4512@1733300000.000000001",
  ts: "2026-12-05T14:20:00Z",
};

test("accepts a well-formed ledger event", () => {
  assert.equal(LedgerEvent.safeParse(sale).success, true);
});

test("rejects a ledger event with a negative amount, unknown state or bad account", () => {
  assert.equal(LedgerEvent.safeParse({ ...sale, quoted: -1 }).success, false);
  assert.equal(LedgerEvent.safeParse({ ...sale, reconciliation: "OK" }).success, false);
  assert.equal(LedgerEvent.safeParse({ ...sale, counterparty: "alice" }).success, false);
});

test("a blocked cost has no transaction", () => {
  const blocked = { ...sale, direction: "OUTBOUND_COST", reconciliation: "BLOCKED", settled: 0, tx_id: null };
  assert.equal(LedgerEvent.safeParse(blocked).success, true);
});

test("rejects malformed LLM signals", () => {
  const valid = { direction: "BUY", confidence: 0.7, horizonMinutes: 15, rationale: "volume spike" };
  assert.equal(LlmSignal.safeParse(valid).success, true);
  assert.equal(LlmSignal.safeParse({ ...valid, confidence: 1.5 }).success, false);
  assert.equal(LlmSignal.safeParse({ ...valid, direction: "LONG" }).success, false);
  const { direction: _omitted, ...missingDirection } = valid;
  assert.equal(LlmSignal.safeParse(missingDirection).success, false);
});

test("a sold signal carries agent, pair and time", () => {
  const signal = { direction: "HOLD", confidence: 0.5, horizonMinutes: 30, rationale: "flat", agent: "flow", pair: "HBAR/SAUCE", createdAt: "2026-12-05T14:20:00Z" };
  assert.equal(Signal.safeParse(signal).success, true);
  assert.equal(Signal.safeParse({ ...signal, pair: "BTC/USD" }).success, false);
});

test("ledger topic name per agent", () => {
  assert.equal(ledgerTopic("news"), "ledger-news");
});
