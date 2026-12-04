import assert from "node:assert/strict";
import test from "node:test";
import type { MirrorTransaction } from "@darwin/hedera";
import { LedgerEvent, type LedgerEvent as LedgerEventType } from "@darwin/shared";
import {
  checkSpend,
  initialShieldState,
  isDueForReconciliation,
  latestByIntent,
  observedAmountForEvent,
  RECONCILE_DELAY_MS,
  reconcileAgentLedger,
} from "./index.ts";

function makeEvent(overrides: Partial<LedgerEventType> = {}): LedgerEventType {
  return LedgerEvent.parse({
    intent_id: "req_1",
    agent: "news.darwin.eth",
    direction: "INBOUND_SALE",
    counterparty: "0.0.2001",
    counterparty_type: "EXTERNAL",
    quoted: 0.08,
    authorized: 0.08,
    settled: 0.08,
    unit: "HBAR",
    marginal_cost: 0.01,
    allocated_fixed_cost: 0.02,
    net_margin: 0.05,
    reconciliation: "PENDING",
    runway_calls: 20,
    mode: "BALANCED",
    tx_id: "0.0.7162784@1796340000.000000001",
    ts: "2026-12-04T04:00:00.000Z",
    ...overrides,
  });
}

function makeMirrorTx(transfers: { account: string; amountTinybar: number }[], result = "SUCCESS"): MirrorTransaction {
  return {
    id: "0.0.7162784-1796340000-000000001",
    result,
    chargedFeeTinybar: 400_000,
    consensusTimestamp: "1796340001.000000000",
    transfers,
  };
}

test("latestByIntent collapses append-only HCS entries and isDueForReconciliation enforces 60 s delay", () => {
  const pending = makeEvent({ intent_id: "i1", reconciliation: "PENDING", ts: "2026-12-04T04:00:00.000Z" });
  const matched = makeEvent({ intent_id: "i1", reconciliation: "MATCH", ts: "2026-12-04T04:01:05.000Z" });
  const fresh = makeEvent({ intent_id: "i2", reconciliation: "PENDING", ts: "2026-12-04T04:01:30.000Z" });

  const latest = latestByIntent([pending, fresh, matched]);
  assert.equal(latest.length, 2);
  assert.equal(latest.find((e) => e.intent_id === "i1")?.reconciliation, "MATCH");

  const t59s = Date.parse("2026-12-04T04:00:59.000Z");
  const t60s = Date.parse("2026-12-04T04:01:00.000Z");
  assert.equal(isDueForReconciliation(pending, t59s, RECONCILE_DELAY_MS), false);
  assert.equal(isDueForReconciliation(pending, t60s, RECONCILE_DELAY_MS), true);
  assert.equal(isDueForReconciliation(matched, t60s + 60_000, RECONCILE_DELAY_MS), false);
  assert.equal(isDueForReconciliation(makeEvent({ tx_id: null }), t60s, RECONCILE_DELAY_MS), false);
});

test("observedAmountForEvent checks the seller for sales and what left the agent for costs", () => {
  const sale = makeEvent({ direction: "INBOUND_SALE", counterparty: "0.0.2001", settled: 0.08 });
  const saleTx = makeMirrorTx([
    { account: "0.0.2001", amountTinybar: -8_000_000 },
    { account: "0.0.9001", amountTinybar: 8_000_000 },
  ]);
  assert.equal(observedAmountForEvent(saleTx, sale, "0.0.9001"), 0.08);

  const cost = makeEvent({ direction: "OUTBOUND_COST", counterparty: "0.0.3001", settled: 0.05 });
  const costTx = {
    ...makeMirrorTx([
      // Agent paid 0.05 HBAR + 0.004 HBAR fee, vendor received exact 0.05 HBAR.
      { account: "0.0.9001", amountTinybar: -5_400_000 },
      { account: "0.0.3001", amountTinybar: 5_000_000 },
      { account: "0.0.98", amountTinybar: 400_000 },
    ]),
    id: "0.0.9001-1796340000-000000001",
  };
  assert.equal(observedAmountForEvent(costTx, cost, "0.0.9001"), 0.05);

  // The vendor sponsored the fee: its net receipt is 0.05 - 0.004, the agent's debit is exact.
  const sponsoredTx = {
    ...makeMirrorTx([
      { account: "0.0.9001", amountTinybar: -5_000_000 },
      { account: "0.0.3001", amountTinybar: 4_600_000 },
      { account: "0.0.98", amountTinybar: 400_000 },
    ]),
    id: "0.0.3001-1796340000-000000001",
  };
  assert.equal(observedAmountForEvent(sponsoredTx, cost, "0.0.9001"), 0.05);
});

test("reconcileAgentLedger transitions PENDING -> MATCH after 60 s and skips younger events", async () => {
  const published: LedgerEventType[] = [];
  const oldPending = makeEvent({ intent_id: "due_sale", ts: "2026-12-04T04:00:00.000Z", settled: 0.08 });
  const tooYoung = makeEvent({ intent_id: "young_sale", ts: "2026-12-04T04:00:45.000Z", settled: 0.08 });

  const result = await reconcileAgentLedger({
    agentAccountId: "0.0.9001",
    ledgerTopicId: "0.0.5000",
    mirrorUrl: "https://unused.example",
    now: () => new Date("2026-12-04T04:01:05.000Z"),
    readLedger: async () => [oldPending, tooYoung],
    getTx: async () => makeMirrorTx([{ account: "0.0.9001", amountTinybar: 8_000_000 }]),
    publishEvent: async (event) => {
      published.push(event);
      return { sequenceNumber: 1, txId: "0.0.1@1.0" };
    },
  });

  assert.equal(result.checked, 1);
  assert.equal(result.matched, 1);
  assert.equal(result.failClosed, false);
  assert.equal(published.length, 1);
  assert.equal(published[0]?.intent_id, "due_sale");
  assert.equal(published[0]?.reconciliation, "MATCH");
});

test("reconcileAgentLedger transitions PENDING -> MISMATCH and fails closed on outbound spend", async () => {
  const published: LedgerEventType[] = [];
  const shield = initialShieldState("2026-12-04");
  const due = makeEvent({ intent_id: "bad_sale", ts: "2026-12-04T04:00:00.000Z", settled: 0.08 });

  const result = await reconcileAgentLedger({
    agentAccountId: "0.0.9001",
    ledgerTopicId: "0.0.5000",
    mirrorUrl: "https://unused.example",
    shieldState: shield,
    now: () => new Date("2026-12-04T04:02:00.000Z"),
    readLedger: async () => [due],
    getTx: async () => makeMirrorTx([{ account: "0.0.9001", amountTinybar: 1_000_000 }]), // 0.01 != 0.08
    publishEvent: async (event) => {
      published.push(event);
      return { sequenceNumber: 2, txId: "0.0.1@2.0" };
    },
  });

  assert.equal(result.mismatched, 1);
  assert.equal(result.failClosed, true);
  assert.equal(result.shieldState?.failClosed, true);
  assert.equal(published[0]?.reconciliation, "MISMATCH");

  // Outbound spending is now blocked by the shield.
  const spendDecision = checkSpend(
    { perCallLimit: 1, dailyLimit: 10, allowedVendors: ["0.0.3001"] },
    result.shieldState!,
    { intentId: "next_spend", vendor: "0.0.3001", amount: 0.01, expectedBenefit: 0.1 },
    "2026-12-04",
  );
  assert.deepEqual(spendDecision, { decision: "BLOCK", reason: "FAIL_CLOSED" });
});

test("reconcileAgentLedger marks unreachable mirror as UNVERIFIED without spamming and matches on retry", async () => {
  const ledger: LedgerEventType[] = [makeEvent({ intent_id: "retry_sale", ts: "2026-12-04T04:00:00.000Z", settled: 0.08 })];
  let mirrorUp = false;

  const run = (iso: string) =>
    reconcileAgentLedger({
      agentAccountId: "0.0.9001",
      ledgerTopicId: "0.0.5000",
      mirrorUrl: "https://unused.example",
      now: () => new Date(iso),
      readLedger: async () => [...ledger],
      getTx: async () => {
        if (!mirrorUp) throw new Error("ECONNRESET");
        return makeMirrorTx([{ account: "0.0.9001", amountTinybar: 8_000_000 }]);
      },
      publishEvent: async (event) => {
        ledger.push(event);
        return { sequenceNumber: ledger.length, txId: `0.0.1@${ledger.length}.0` };
      },
    });

  // Cycle 1: mirror down -> publishes UNVERIFIED, does not fail closed.
  const c1 = await run("2026-12-04T04:01:30.000Z");
  assert.equal(c1.unverified, 1);
  assert.equal(c1.failClosed, false);
  assert.equal(c1.updated.length, 1);
  assert.equal(ledger[1]?.reconciliation, "UNVERIFIED");

  // Cycle 2: mirror still down -> stays UNVERIFIED without publishing a duplicate HCS record.
  const c2 = await run("2026-12-04T04:03:00.000Z");
  assert.equal(c2.unverified, 1);
  assert.equal(c2.updated.length, 0);
  assert.equal(ledger.length, 2);

  // Cycle 3: mirror recovers -> UNVERIFIED -> MATCH.
  mirrorUp = true;
  const c3 = await run("2026-12-04T04:04:30.000Z");
  assert.equal(c3.matched, 1);
  assert.equal(c3.updated.length, 1);
  assert.equal(ledger[2]?.reconciliation, "MATCH");
});
