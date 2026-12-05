import assert from "node:assert/strict";
import test from "node:test";
import type { TopicMessage } from "@darwin/hedera";
import { LedgerEvent, TraderDecision, type LedgerEvent as LedgerEventType, type TraderDecision as TraderDecisionType } from "@darwin/shared";
import {
  buildVerifyFailedDecision,
  compareClaims,
  recomputeClaim,
  verifyAgentClaim,
  type EnsAgentProfile,
} from "./index.ts";

function makeEvent(overrides: Partial<LedgerEventType>): LedgerEventType {
  return LedgerEvent.parse({
    intent_id: "req_1",
    agent: "news.darwin.eth",
    direction: "INBOUND_SALE",
    counterparty: "0.0.1001",
    counterparty_type: "EXTERNAL",
    quoted: 0.1,
    authorized: 0.1,
    settled: 0.1,
    unit: "HBAR",
    marginal_cost: 0.01,
    allocated_fixed_cost: 0.02,
    net_margin: 0.07,
    reconciliation: "MATCH",
    runway_calls: 20,
    mode: "BALANCED",
    tx_id: "0.0.1001@1700000000.000000000",
    ts: "2026-12-04T00:00:00Z",
    ...overrides,
  });
}

// Ledger events as the mirror node returns them, sequence numbers from 1.
function onLedger(events: LedgerEventType[], at = "2026-12-04T00:00:00Z"): TopicMessage<LedgerEventType>[] {
  return events.map((value, i) => ({
    sequenceNumber: i + 1,
    consensusTimestamp: (Date.parse(at) / 1000).toFixed(9),
    value,
  }));
}

function makeProfile(overrides: Partial<EnsAgentProfile> = {}): EnsAgentProfile {
  return {
    label: "news",
    ensName: "news.darwin.eth",
    context: "news signal agent",
    endpoint: "https://api.example.com",
    price: 0.1,
    metrics: { netPnl: 0.15, accuracy: 0.75, runwayCalls: 25, externalBuyers: 2 },
    mode: "BALANCED",
    ledgerTopicId: "0.0.11720412",
    hederaAccount: "0.0.11704239",
    status: "alive",
    generation: 0,
    parent: null,
    role: "signal",
    raw: {},
    ...overrides,
  };
}

test("recomputeClaim summarizes netPnl, distinct external buyers, runway and skips uncounted events", () => {
  const events: LedgerEventType[] = [
    // External buyer A (counted)
    makeEvent({ intent_id: "s1", counterparty: "0.0.2001", counterparty_type: "EXTERNAL", settled: 0.1, runway_calls: 20 }),
    // Same external buyer A again (revenue counts, distinct external buyers stays 1)
    makeEvent({ intent_id: "s2", counterparty: "0.0.2001", counterparty_type: "EXTERNAL", settled: 0.1, runway_calls: 22 }),
    // External buyer B (distinct external buyers becomes 2)
    makeEvent({ intent_id: "s3", counterparty: "0.0.2002", counterparty_type: "EXTERNAL", settled: 0.05, runway_calls: 24 }),
    // Internal buyer (revenue counts in netPnl, not in externalBuyers)
    makeEvent({ intent_id: "s4", counterparty: "0.0.9999", counterparty_type: "INTERNAL", settled: 0.05, runway_calls: 25 }),
    // Outbound cost
    makeEvent({
      intent_id: "c1",
      direction: "OUTBOUND_COST",
      counterparty: "0.0.3001",
      counterparty_type: "EXTERNAL",
      settled: 0.15,
      runway_calls: 25,
    }),
    // Blocked / replay / mismatch must not count toward netPnl or externalBuyers
    makeEvent({
      intent_id: "b1",
      counterparty: "0.0.2999",
      counterparty_type: "EXTERNAL",
      settled: 99,
      reconciliation: "MISMATCH",
      runway_calls: 25,
    }),
    makeEvent({
      intent_id: "b2",
      direction: "OUTBOUND_COST",
      settled: 50,
      reconciliation: "BLOCKED",
      tx_id: null,
      runway_calls: 25,
    }),
  ];

  const claim = recomputeClaim(events, {
    resolutions: [{ correct: true }, { correct: true }, { correct: true }, { correct: false }],
  });

  assert.deepEqual(claim, {
    netPnl: 0.15, // (0.10 + 0.10 + 0.05 + 0.05) - 0.15
    accuracy: 0.75,
    runwayCalls: 25,
    externalBuyers: 2,
  });
});

test("recomputeClaim handles empty ledger and brier-based resolutions", () => {
  assert.deepEqual(recomputeClaim([]), { netPnl: 0, accuracy: 0, runwayCalls: 0, externalBuyers: 0 });
  const fromBrier = recomputeClaim([], { resolutions: [{ brier: 0.2 }, { brier: 0.4 }] });
  assert.equal(Number(fromBrier.accuracy.toFixed(4)), 0.7);
});

test("compareClaims verifies within tolerance and rejects inflated control-agent claims", () => {
  const verified = compareClaims(
    { netPnl: 0.17, accuracy: 0.76, runwayCalls: 26, externalBuyers: 2 },
    { netPnl: 0.15, accuracy: 0.75, runwayCalls: 25, externalBuyers: 2 },
    0.05,
  );
  assert.equal(verified.status, "VERIFIED");

  // SPEC.md §2 control agent scenario: claimed +5 HBAR, 80% accuracy vs actual -1.2 HBAR, 41% accuracy.
  const failed = compareClaims(
    { netPnl: 5, accuracy: 0.8, runwayCalls: 50, externalBuyers: 5 },
    { netPnl: -1.2, accuracy: 0.41, runwayCalls: 12, externalBuyers: 1 },
    0.05,
  );
  assert.equal(failed.status, "VERIFY_FAILED");

  // Overclaiming external buyers on zero actual external buyers must fail.
  const fakeBuyers = compareClaims(
    { netPnl: 0, accuracy: 0, runwayCalls: 10, externalBuyers: 2 },
    { netPnl: 0, accuracy: 0, runwayCalls: 10, externalBuyers: 0 },
    0.05,
  );
  assert.equal(fakeBuyers.status, "VERIFY_FAILED");
});

test("verifyAgentClaim returns VERIFIED without publishing when HCS matches ENS", async () => {
  const published: TraderDecisionType[] = [];
  const result = await verifyAgentClaim({
    // A ledger with sales only has no cost to carry the runway.
    profile: makeProfile({ metrics: { netPnl: 0.1, accuracy: 0, runwayCalls: 0, externalBuyers: 1 } }),
    mirrorUrl: "https://unused.example",
    readLedger: async () =>
      onLedger([makeEvent({ settled: 0.1, counterparty: "0.0.2001", counterparty_type: "EXTERNAL", runway_calls: 20 })]),
    publishDecision: async (d) => {
      published.push(d);
      return { sequenceNumber: 1, txId: "0.0.1@1.0" };
    },
  });

  assert.equal(result.verified, true);
  assert.equal(result.check.status, "VERIFIED");
  assert.equal(result.eventCount, 1);
  assert.equal(published.length, 0);
  assert.equal(result.decision, undefined);
});

test("verifyAgentClaim publishes VERIFY_FAILED to decisions when control agent inflates claim", async () => {
  const published: TraderDecisionType[] = [];
  const control = makeProfile({
    label: "control",
    ensName: "control.darwin.eth",
    role: "control",
    metrics: { netPnl: 5, accuracy: 0.8, runwayCalls: 100, externalBuyers: 10 },
  });

  const result = await verifyAgentClaim({
    profile: control,
    mirrorUrl: "https://unused.example",
    now: () => new Date("2026-12-04T04:00:00Z"),
    readLedger: async () =>
      onLedger([
        makeEvent({
          agent: "control.darwin.eth",
          direction: "OUTBOUND_COST",
          settled: 1.2,
          runway_calls: 10,
        }),
      ]),
    publishDecision: async (d) => {
      published.push(d);
      return { sequenceNumber: 7, txId: "0.0.99@1700000000.000000001" };
    },
  });

  assert.equal(result.verified, false);
  assert.equal(result.check.status, "VERIFY_FAILED");
  assert.equal(result.check.recomputed.netPnl, -1.2);
  assert.equal(published.length, 1);
  assert.equal(result.decisionTxId, "0.0.99@1700000000.000000001");
  assert.equal(result.decisionSequenceNumber, 7);

  const decision = TraderDecision.parse(published[0]);
  assert.equal(decision.action, "VERIFY_FAILED");
  assert.equal(decision.seller, "control.darwin.eth");
  assert.equal(decision.txId, null);
  assert.equal(decision.claimCheck?.status, "VERIFY_FAILED");
});

test("verifyAgentClaim fails closed when ENS metrics or hcs.ledger record is missing", async () => {
  const published: TraderDecisionType[] = [];
  const missingLedger = await verifyAgentClaim({
    profile: makeProfile({ ledgerTopicId: null }),
    mirrorUrl: "https://unused.example",
    publishDecision: async (d) => {
      published.push(d);
      return { sequenceNumber: 1, txId: "0.0.1@1.0" };
    },
  });
  assert.equal(missingLedger.verified, false);
  assert.equal(missingLedger.check.status, "VERIFY_FAILED");
  assert.equal(published.length, 1);

  const missingMetrics = await verifyAgentClaim({
    profile: makeProfile({ metrics: null }),
    mirrorUrl: "https://unused.example",
  });
  assert.equal(missingMetrics.verified, false);
  assert.equal(missingMetrics.check.status, "VERIFY_FAILED");

  const built = buildVerifyFailedDecision({ seller: "news.darwin.eth", claimCheck: missingMetrics.check });
  assert.equal(built.action, "VERIFY_FAILED");
});

test("recomputeClaim re-scores accuracy from the recorded move, not the published verdict", () => {
  const claim = recomputeClaim([], {
    resolutions: [
      // Published as wrong under an older, wider band; a 0.1 % fall is a right SELL now.
      { agent: "news", direction: "SELL", change: -0.001, correct: false },
      { agent: "news", direction: "BUY", change: -0.001, correct: true },
    ],
  });
  assert.equal(claim.accuracy, 0.5);
});

test("recomputeClaim takes runway from the latest cost, not from later sales or reprice markers", () => {
  const cost = makeEvent({ intent_id: "c1", direction: "OUTBOUND_COST", settled: 0.001, runway_calls: 2061 });
  const sale = makeEvent({ intent_id: "s1", runway_calls: 0 });
  const lossMaking = makeEvent({
    intent_id: "p1",
    counterparty_type: "INTERNAL",
    settled: 0,
    reconciliation: "LOSS_MAKING",
    tx_id: null,
    runway_calls: 0,
  });
  // A reader a minute later sees more events; the runway must not flip to 0.
  assert.equal(recomputeClaim([cost]).runwayCalls, 2061);
  assert.equal(recomputeClaim([cost, sale]).runwayCalls, 2061);
  assert.equal(recomputeClaim([cost, sale, lossMaking]).runwayCalls, 2061);
  assert.equal(recomputeClaim([sale, lossMaking]).runwayCalls, 0);
  assert.equal(recomputeClaim([cost, sale, lossMaking], { runwayCallsOverride: 7 }).runwayCalls, 7);
});

test("recomputeClaim counts blocked and replayed costs for runway only", () => {
  const cost = makeEvent({ intent_id: "c1", direction: "OUTBOUND_COST", settled: 0.001, runway_calls: 2061 });
  const blocked = makeEvent({
    intent_id: "b1",
    direction: "OUTBOUND_COST",
    settled: 0,
    reconciliation: "BLOCKED",
    tx_id: null,
    runway_calls: 2060,
  });
  const replay = makeEvent({ ...blocked, intent_id: "r1", reconciliation: "REPLAY" });
  const sale = makeEvent({ intent_id: "s1", runway_calls: 0 });

  const atBlocked = recomputeClaim([cost, blocked, replay]);
  assert.equal(atBlocked.runwayCalls, 2060);
  assert.equal(atBlocked.netPnl, -0.001);
  assert.equal(recomputeClaim([cost, blocked, replay, sale]).runwayCalls, 2060);
});

// flow-g1 at 22:25 UTC: the claim was synced before a 0.01 HBAR fresh check landed,
// which dropped the recomputed runway from 721 to 667 (tolerance 34).
function flowLedger(): TopicMessage<LedgerEventType>[] {
  const cost = makeEvent({ intent_id: "c1", direction: "OUTBOUND_COST", settled: 0.001, runway_calls: 721 });
  const sale = makeEvent({ intent_id: "s1", counterparty: "0.0.2001", settled: 0.12, runway_calls: 0 });
  const freshCheck = makeEvent({ intent_id: "c2", direction: "OUTBOUND_COST", settled: 0.01, runway_calls: 667 });
  return [
    ...onLedger([cost, sale], "2026-12-05T22:20:00Z"),
    ...onLedger([freshCheck], "2026-12-05T22:24:30Z").map((m) => ({ ...m, sequenceNumber: 3 })),
  ];
}

function verifyFlow(metrics: EnsAgentProfile["metrics"], now: string, published: TraderDecisionType[] = []) {
  return verifyAgentClaim({
    profile: makeProfile({ label: "flow-g1", ensName: "flow-g1.darwin.eth", metrics }),
    mirrorUrl: "https://unused.example",
    now: () => new Date(now),
    readLedger: async () => flowLedger(),
    publishDecision: async (d) => {
      published.push(d);
      return { sequenceNumber: 1, txId: "0.0.1@1.0" };
    },
  });
}

test("verifyAgentClaim recomputes a pinned claim up to asOfSeq, so a later cost does not fail it", async () => {
  const synced = { ...recomputeClaim(flowLedger().slice(0, 2).map((m) => m.value)), asOfSeq: 2 };
  assert.equal(synced.runwayCalls, 721);

  const pinned = await verifyFlow(synced, "2026-12-05T22:25:00Z");
  assert.equal(pinned.check.status, "VERIFIED");
  assert.equal(pinned.check.recomputed.asOfSeq, 2);
  assert.equal(pinned.eventCount, 2);

  // Without asOfSeq the whole ledger is recomputed, as before, and the runway is out of tolerance.
  const { asOfSeq: _, ...unpinned } = synced;
  const legacy = await verifyFlow(unpinned, "2026-12-05T22:25:00Z");
  assert.equal(legacy.check.status, "VERIFY_FAILED");
  assert.equal(legacy.check.recomputed.runwayCalls, 667);
});

test("verifyAgentClaim fails a claim that leaves out more than 10 minutes of ledger as STALE_CLAIM", async () => {
  const synced = { ...recomputeClaim(flowLedger().slice(0, 2).map((m) => m.value)), asOfSeq: 2 };
  const published: TraderDecisionType[] = [];
  // Seq 3 landed at 22:24:30; 10 min 31 s later the claim still stops before it.
  const stale = await verifyFlow(synced, "2026-12-05T22:35:01Z", published);
  assert.equal(stale.verified, false);
  assert.equal(stale.check.status, "VERIFY_FAILED");
  assert.match(stale.reason ?? "", /^STALE_CLAIM /);
  assert.equal(published.length, 1);
  assert.match(published[0]?.reason ?? "", /^STALE_CLAIM asOfSeq=2 /);

  const unknownSeq = await verifyFlow({ ...synced, asOfSeq: 9 }, "2026-12-05T22:25:00Z");
  assert.match(unknownSeq.reason ?? "", /^STALE_CLAIM asOfSeq=9 is not on the ledger/);
});

test("verifyAgentClaim accepts a claim pinned to the newest message however old it is", async () => {
  // A quiet seller writes nothing new; its claim covers the whole ledger.
  const current = { ...recomputeClaim(flowLedger().map((m) => m.value)), asOfSeq: 3 };
  const result = await verifyFlow(current, "2026-12-06T04:00:00Z");
  assert.equal(result.check.status, "VERIFIED");
});

test("verifyAgentClaim still fails an inflated claim pinned with asOfSeq", async () => {
  const inflated = { netPnl: 5, accuracy: 0.8, runwayCalls: 781, externalBuyers: 6, asOfSeq: 2 };
  const result = await verifyFlow(inflated, "2026-12-05T22:25:00Z");
  assert.equal(result.check.status, "VERIFY_FAILED");
  assert.doesNotMatch(result.reason ?? "", /STALE_CLAIM/);
  assert.match(result.decision?.reason ?? "", /^CLAIM_MISMATCH /);
});
