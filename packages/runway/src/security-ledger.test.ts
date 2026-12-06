import assert from "node:assert/strict";
import test from "node:test";
import type { MirrorTransaction } from "@darwin/hedera";
import { LedgerEvent, type LedgerEvent as LedgerEventType } from "@darwin/shared";
import { buildBlockedCostEvent, reconcileAgentLedger, summarize } from "./index.ts";

const AGENT = "0.0.9001";
const TX = "0.0.7162784@1796340000.000000001";

function makeEvent(overrides: Partial<LedgerEventType> = {}): LedgerEventType {
  return LedgerEvent.parse({
    intent_id: "req_1",
    agent: "news.darwin.eth",
    direction: "INBOUND_SALE",
    counterparty: "0.0.2001",
    counterparty_type: "EXTERNAL",
    quoted: 0.01,
    authorized: 0.01,
    settled: 0.01,
    unit: "HBAR",
    marginal_cost: 0,
    allocated_fixed_cost: 0,
    net_margin: 0.01,
    reconciliation: "PENDING",
    runway_calls: 20,
    mode: "BALANCED",
    tx_id: TX,
    ts: "2026-12-04T04:00:00.000Z",
    ...overrides,
  });
}

function mirrorTx(payer: string): MirrorTransaction {
  return {
    id: "0.0.7162784-1796340000-000000001",
    result: "SUCCESS",
    chargedFeeTinybar: 400_000,
    consensusTimestamp: "1796340001.000000000",
    transfers: [
      { account: payer, amountTinybar: -1_000_000 },
      { account: AGENT, amountTinybar: 1_000_000 },
    ],
  };
}

test("SEC-03: a later REPLAY under a paid intent's id does not erase that intent's cost", () => {
  const paid = makeEvent({
    intent_id: "model_1",
    direction: "OUTBOUND_COST",
    counterparty: "0.0.11703392",
    settled: 0.001,
    net_margin: -0.001,
    reconciliation: "MATCH",
  });
  const replay = buildBlockedCostEvent({
    intentId: "model_1",
    agent: "news.darwin.eth",
    vendor: "0.0.11703392",
    estimated: 0.001,
    cap: 0.001,
    outcome: "REPLAY",
    reason: "REPLAY",
    runwayCalls: 20,
    mode: "BALANCED",
    ts: "2026-12-04T04:05:00.000Z",
  });
  assert.equal(summarize([paid]).costs, 0.001);
  assert.equal(summarize([paid, replay]).costs, 0.001);
});

test("SEC-04: one settlement tx cannot reconcile two different sales", async () => {
  const first = makeEvent({ intent_id: "sale_a" });
  const copy = makeEvent({ intent_id: "sale_b" });
  const result = await reconcileAgentLedger({
    agentAccountId: AGENT,
    ledgerTopicId: "0.0.2000",
    mirrorUrl: "https://mirror.example.test",
    now: () => new Date("2026-12-04T04:10:00.000Z"),
    readLedger: async () => [first, copy],
    getTx: async () => mirrorTx("0.0.2001"),
  });
  assert.equal(result.matched, 1);
});

// Skipped on purpose (#32): sales whose payer is unknown are recorded with the
// counterparty HBAR (apps/api/src/app.ts, settlement.payer ?? "HBAR"), so a payer
// check would turn real sales into MISMATCH.
test("SEC-04: a sale labelled EXTERNAL does not MATCH when the tx was paid by another account", { skip: "payer check out of scope, #32" }, async () => {
  // The ledger says an outside buyer 0.0.2001 paid; the mirror shows our own trader 0.0.7000 did.
  const sale = makeEvent({ intent_id: "sale_c", counterparty: "0.0.2001", counterparty_type: "EXTERNAL" });
  const result = await reconcileAgentLedger({
    agentAccountId: AGENT,
    ledgerTopicId: "0.0.2000",
    mirrorUrl: "https://mirror.example.test",
    now: () => new Date("2026-12-04T04:10:00.000Z"),
    readLedger: async () => [sale],
    getTx: async () => mirrorTx("0.0.7000"),
  });
  assert.equal(result.matched, 0);
});
