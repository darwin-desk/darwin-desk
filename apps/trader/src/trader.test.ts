import assert from "node:assert/strict";
import test from "node:test";
import type { EnsAgentProfile, VerifyAgentClaimResult } from "@darwin/ens";
import { Signal, type ClaimCheck, type TraderDecision } from "@darwin/shared";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import {
  approveProposal,
  betaAccuracy,
  betaFromHistory,
  clampTradeProposal,
  combineSignals,
  createGuardrailState,
  encodeSwapPath,
  evaluateGuardrails,
  quoteSwapForProposal,
  recordTradeLoss,
  runTraderCycle,
  setEmergencyStop,
  shouldBuySignal,
  updateBeta,
  type GuardrailConfig,
} from "./index.ts";

const defaultConfig: GuardrailConfig = {
  maxPositionHbar: 10,
  dailyLossLimitHbar: 20,
  minEdge: 0.2,
  maxSlippageBps: 200,
  approvalThresholdHbar: 5,
  emergencyStop: false,
};

function makeProfile(label: string, price: number, role: "signal" | "control" = "signal"): EnsAgentProfile {
  return {
    label,
    ensName: `${label}.darwin.eth`,
    context: `${label} agent`,
    endpoint: `https://${label}.example`,
    price,
    metrics: { netPnl: 1, accuracy: 0.75, runwayCalls: 30, externalBuyers: 2 },
    mode: "BALANCED",
    ledgerTopicId: "0.0.11720412",
    hederaAccount: "0.0.11704239",
    status: "alive",
    generation: 0,
    parent: null,
    role,
    raw: {},
  };
}

function makeSignal(agent: string, direction: "BUY" | "SELL" | "HOLD", confidence: number): Signal {
  return Signal.parse({
    agent,
    pair: "HBAR/SAUCE",
    direction,
    confidence,
    horizonMinutes: 15,
    rationale: `${agent} sees ${direction}`,
    createdAt: "2026-12-04T04:00:00.000Z",
  });
}

test("Beta accuracy model updates immutably and drives the buy/skip rule", () => {
  const start = betaFromHistory(6, 2); // alpha=7, beta=3 -> 0.70
  assert.equal(betaAccuracy(start), 0.7);
  const next = updateBeta(start, true); // 8 / 11
  assert.equal(start.alpha, 7);
  assert.equal(next.alpha, 8);

  // Edge = 2*0.7 - 1 = 0.4; position 10 HBAR * 5% move = 0.5 HBAR -> expected value = 0.20 HBAR.
  const cheap = shouldBuySignal({ beta: start, priceHbar: 0.05, positionHbar: 10, expectedMoveFraction: 0.05 });
  assert.equal(cheap.buy, true);
  assert.equal(Number(cheap.expectedValueHbar.toFixed(4)), 0.2);

  const overpriced = shouldBuySignal({ beta: start, priceHbar: 0.25, positionHbar: 10, expectedMoveFraction: 0.05 });
  assert.equal(overpriced.buy, false);

  const coinFlip = shouldBuySignal({ beta: betaFromHistory(5, 5), priceHbar: 0.01, positionHbar: 10, expectedMoveFraction: 0.05 });
  assert.equal(coinFlip.buy, false);
  assert.equal(coinFlip.expectedValueHbar, 0);
});

test("combineSignals weights sellers by track record and clampTradeProposal bounds LLM output", () => {
  const combined = combineSignals([
    { seller: "news.darwin.eth", signal: makeSignal("news", "SELL", 0.9), commitment: "a".repeat(64), accuracy: 0.85 },
    { seller: "weak.darwin.eth", signal: makeSignal("weak", "BUY", 0.9), commitment: "b".repeat(64), accuracy: 0.55 },
  ]);
  // Strong 85% seller (skill 0.7) outweighs weak 55% seller (skill 0.1).
  assert.equal(combined.direction, "SELL");
  assert.ok(combined.score < -0.5);
  assert.ok(combined.edge > 0.5);

  const clamped = clampTradeProposal(
    { action: "TRADE", direction: "HBAR_TO_SAUCE", amountHbar: 999, confidence: 2.5, rationale: "r".repeat(600) },
    10,
  );
  assert.equal(clamped.amountHbar, 10);
  assert.equal(clamped.confidence, 1);
  assert.equal(clamped.rationale.length, 500);
});

test("evaluateGuardrails enforces every limit, UTC day reset, and human approval threshold", () => {
  const day1 = new Date("2026-12-04T10:00:00Z");
  const day2 = new Date("2026-12-05T00:05:00Z");
  const state = createGuardrailState(day1);

  assert.equal(
    evaluateGuardrails({ proposalId: "p1", amountHbar: 2, edge: 0.4, slippageBps: 100, config: defaultConfig, state, now: day1 }).status,
    "ALLOW",
  );

  // Emergency stop
  const stopped = evaluateGuardrails({
    proposalId: "p1",
    amountHbar: 2,
    edge: 0.4,
    slippageBps: 100,
    config: defaultConfig,
    state: setEmergencyStop(state, true),
    now: day1,
  });
  assert.equal(stopped.status, "BLOCKED");
  if (stopped.status === "BLOCKED") assert.equal(stopped.reason, "EMERGENCY_STOP");

  // Daily loss limit + automatic reset on new UTC day
  const maxedLoss = recordTradeLoss(state, 20, day1);
  const blockedLoss = evaluateGuardrails({
    proposalId: "p1",
    amountHbar: 2,
    edge: 0.4,
    slippageBps: 100,
    config: defaultConfig,
    state: maxedLoss,
    now: day1,
  });
  assert.equal(blockedLoss.status, "BLOCKED");
  if (blockedLoss.status === "BLOCKED") assert.equal(blockedLoss.reason, "DAILY_LOSS_LIMIT");
  assert.equal(
    evaluateGuardrails({ proposalId: "p1", amountHbar: 2, edge: 0.4, slippageBps: 100, config: defaultConfig, state: maxedLoss, now: day2 }).status,
    "ALLOW",
  );

  // Edge, position, slippage limits
  assert.equal(
    (evaluateGuardrails({ proposalId: "p1", amountHbar: 2, edge: 0.1, slippageBps: 100, config: defaultConfig, state, now: day1 }) as { reason: string }).reason,
    "EDGE_BELOW_MIN",
  );
  assert.equal(
    (evaluateGuardrails({ proposalId: "p1", amountHbar: 15, edge: 0.5, slippageBps: 100, config: defaultConfig, state, now: day1 }) as { reason: string }).reason,
    "POSITION_LIMIT",
  );
  assert.equal(
    (evaluateGuardrails({ proposalId: "p1", amountHbar: 2, edge: 0.5, slippageBps: 300, config: defaultConfig, state, now: day1 }) as { reason: string }).reason,
    "SLIPPAGE_LIMIT",
  );

  // Above human approval threshold -> NEEDS_APPROVAL until approved via panel
  const needs = evaluateGuardrails({
    proposalId: "big-1",
    amountHbar: 8,
    edge: 0.5,
    slippageBps: 100,
    config: defaultConfig,
    state,
    now: day1,
  });
  assert.equal(needs.status, "NEEDS_APPROVAL");
  const approved = evaluateGuardrails({
    proposalId: "big-1",
    amountHbar: 8,
    edge: 0.5,
    slippageBps: 100,
    config: defaultConfig,
    state: approveProposal(state, "big-1"),
    now: day1,
  });
  assert.equal(approved.status, "ALLOW");
});

test("runTraderCycle skips VERIFY_FAILED & low-Beta sellers, quotes first, executes trade, and logs decisions", async () => {
  const paidSellers: string[] = [];
  const published: TraderDecision[] = [];
  let quoteCalls = 0;
  let swapCalls = 0;

  const verifiedCheck: ClaimCheck = {
    status: "VERIFIED",
    claimed: { netPnl: 1, accuracy: 0.75, runwayCalls: 30, externalBuyers: 2 },
    recomputed: { netPnl: 1, accuracy: 0.75, runwayCalls: 30, externalBuyers: 2 },
    tolerance: 0.05,
  };
  const failedCheck: ClaimCheck = {
    status: "VERIFY_FAILED",
    claimed: { netPnl: 5, accuracy: 0.8, runwayCalls: 120, externalBuyers: 8 },
    recomputed: { netPnl: -1.2, accuracy: 0.41, runwayCalls: 10, externalBuyers: 0 },
    tolerance: 0.05,
  };

  const verifications: VerifyAgentClaimResult[] = [
    { verified: false, profile: makeProfile("control", 0.005, "control"), check: failedCheck, eventCount: 3 },
    { verified: true, profile: makeProfile("weak", 0.05), check: verifiedCheck, eventCount: 5 },
    { verified: true, profile: makeProfile("news", 0.01), check: verifiedCheck, eventCount: 10 },
  ];

  const result = await runTraderCycle({
    discoverAndVerify: async () => verifications,
    mirrorUrl: "https://unused.example",
    sellerBetas: new Map([
      ["news", betaFromHistory(8, 2)], // 80% accuracy -> buys
      ["weak", betaFromHistory(5, 5)], // 50% accuracy -> skips
    ]),
    expectedMoveFraction: 0.05,
    guardrails: { ...defaultConfig, approvalThresholdHbar: 10 },
    guardrailState: createGuardrailState(new Date("2026-12-04T04:00:00Z")),
    slippageBps: 150,
    buySignal: async (label) => {
      paidSellers.push(label);
      return {
        signal: makeSignal(label, "SELL", 0.85),
        commitment: "c".repeat(64),
        txId: "0.0.10@1700000000.1",
        price: 0.01,
        endpoint: `https://${label}.example`,
      };
    },
    quoteTrade: async () => {
      quoteCalls += 1;
      return {
        direction: "HBAR_TO_SAUCE",
        amountInRaw: 400_000_000n,
        expectedOutRaw: 192_000_000n,
        amountOutMinimumRaw: 189_120_000n,
        slippageBps: 150,
        gasEstimate: 90_000n,
      };
    },
    executeTrade: async () => {
      swapCalls += 1;
      assert.equal(quoteCalls, 1, "must quote before swap");
      return { txId: "0.0.11704239@1796345045.788021331", amountOutRaw: 192_000_000n, gasUsed: 197_000 };
    },
    publishDecision: async (d) => {
      published.push(d);
      return { sequenceNumber: published.length, txId: `0.0.1@${published.length}.0` };
    },
    now: () => new Date("2026-12-04T04:00:00Z"),
  });

  // Control agent was never paid; weak seller was skipped; news was bought.
  assert.deepEqual(paidSellers, ["news"]);
  assert.equal(quoteCalls, 1);
  assert.equal(swapCalls, 1);
  assert.equal(result.swap?.txId, "0.0.11704239@1796345045.788021331");
  assert.deepEqual(
    published.map((d) => d.action),
    ["SKIP_SIGNAL", "BUY_SIGNAL", "TRADE"],
  );
  const tradeDecision = published[2]!;
  assert.equal(tradeDecision.txId, "0.0.11704239@1796345045.788021331");
  assert.deepEqual(tradeDecision.signalsUsed, ["c".repeat(64)]);
  assert.equal(tradeDecision.rationaleHash?.length, 64);
});

test("runTraderCycle pauses above approvalThresholdHbar until panel approves", async () => {
  let swaps = 0;
  const check: ClaimCheck = {
    status: "VERIFIED",
    claimed: { netPnl: 1, accuracy: 0.8, runwayCalls: 30, externalBuyers: 2 },
    recomputed: { netPnl: 1, accuracy: 0.8, runwayCalls: 30, externalBuyers: 2 },
    tolerance: 0.05,
  };
  const baseOptions = {
    discoverAndVerify: async (): Promise<VerifyAgentClaimResult[]> => [
      { verified: true, profile: makeProfile("news", 0.01), check, eventCount: 5 },
    ],
    mirrorUrl: "https://unused.example",
    sellerBetas: new Map([["news", betaFromHistory(9, 1)]]),
    expectedMoveFraction: 0.05,
    guardrails: { ...defaultConfig, approvalThresholdHbar: 2 },
    slippageBps: 100,
    proposalId: "prop-large",
    buySignal: async () => ({
      signal: makeSignal("news", "SELL", 0.9),
      commitment: "d".repeat(64),
      txId: "0.0.10@1700000000.2",
      price: 0.01,
      endpoint: "https://news.example",
    }),
    quoteTrade: async () => ({
      direction: "HBAR_TO_SAUCE" as const,
      amountInRaw: 700_000_000n,
      expectedOutRaw: 300_000_000n,
      amountOutMinimumRaw: 297_000_000n,
      slippageBps: 100,
      gasEstimate: 90_000n,
    }),
    executeTrade: async () => {
      swaps += 1;
      return { txId: "0.0.1@2.0", amountOutRaw: 300_000_000n, gasUsed: 195_000 };
    },
    now: () => new Date("2026-12-04T04:00:00Z"),
  };

  const state = createGuardrailState(new Date("2026-12-04T04:00:00Z"));
  const paused = await runTraderCycle({ ...baseOptions, guardrailState: state });
  assert.equal(paused.guardrailVerdict?.status, "NEEDS_APPROVAL");
  assert.ok(paused.pendingApproval);
  assert.equal(swaps, 0);

  const executed = await runTraderCycle({ ...baseOptions, guardrailState: approveProposal(state, "prop-large") });
  assert.equal(executed.guardrailVerdict?.status, "ALLOW");
  assert.equal(swaps, 1);
  assert.equal(encodeSwapPath("HBAR_TO_SAUCE").length, 2 + 40 + 6 + 40);
});

test("quoteSwapForProposal guards HBAR/SAUCE balances and sizes SAUCE_TO_HBAR in 6-decimal SAUCE", async () => {
  const quoteResponse = (amountOut: bigint) =>
    new Response(
      JSON.stringify({
        result: encodeAbiParameters(parseAbiParameters("uint256, uint160[], uint32[], uint256"), [
          amountOut,
          [],
          [],
          90_000n,
        ]),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  // HBAR_TO_SAUCE blocked when balance cannot cover swap + gas reserve.
  const lowHbar = await quoteSwapForProposal({
    mirrorUrl: "https://mirror.example",
    direction: "HBAR_TO_SAUCE",
    amountHbar: 0.4,
    slippageBps: 200,
    accountStatus: { hbarTinybars: 60_000_000n, sauceBalanceRaw: 0n },
  });
  assert.equal(lowHbar.ok, false);
  if (!lowHbar.ok) assert.equal(lowHbar.reason, "INSUFFICIENT_HBAR_BALANCE");

  // SAUCE_TO_HBAR blocked when trader holds no SAUCE.
  const noSauce = await quoteSwapForProposal({
    mirrorUrl: "https://mirror.example",
    direction: "SAUCE_TO_HBAR",
    amountHbar: 0.2,
    slippageBps: 200,
    accountStatus: { hbarTinybars: 500_000_000n, sauceBalanceRaw: 0n },
  });
  assert.equal(noSauce.ok, false);
  if (!noSauce.ok) assert.equal(noSauce.reason, "INSUFFICIENT_SAUCE_BALANCE");

  // SAUCE_TO_HBAR sizes input from HBAR->SAUCE reference quote and caps at available SAUCE balance.
  let calls = 0;
  const sellQuoted = await quoteSwapForProposal({
    mirrorUrl: "https://mirror.example",
    direction: "SAUCE_TO_HBAR",
    amountHbar: 0.5,
    slippageBps: 200,
    accountStatus: { hbarTinybars: 500_000_000n, sauceBalanceRaw: 10_000_000n },
    fetchImpl: async () => {
      calls += 1;
      // 1st call: 0.5 HBAR -> 24 SAUCE (exceeds held 10 SAUCE, so capped to 10_000_000 raw).
      // 2nd call: 10 SAUCE -> 0.205 HBAR (20_500_000 tinybar).
      return calls === 1 ? quoteResponse(24_000_000n) : quoteResponse(20_500_000n);
    },
  });
  assert.equal(calls, 2);
  assert.equal(sellQuoted.ok, true);
  if (sellQuoted.ok) {
    assert.equal(sellQuoted.quote.direction, "SAUCE_TO_HBAR");
    assert.equal(sellQuoted.quote.amountInRaw, 10_000_000n);
    assert.equal(sellQuoted.quote.expectedOutRaw, 20_500_000n);
  }
});
