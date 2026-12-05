import assert from "node:assert/strict";
import test from "node:test";
import type { EnsAgentProfile, VerifyAgentClaimResult } from "@darwin/ens";
import { Signal, type ClaimCheck, type TraderDecision } from "@darwin/shared";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import {
  approveProposal,
  betaAccuracy,
  betaFromHistory,
  canExplore,
  clampTradeProposal,
  combineSignals,
  createExplorationBudget,
  createGuardrailState,
  encodeSwapPath,
  evaluateGuardrails,
  netExpectedGain,
  quoteSwapForProposal,
  recordExploration,
  recordTradeLoss,
  reviewPending,
  runApprovedTrade,
  runTraderCycle,
  setEmergencyStop,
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

test("Beta accuracy model updates immutably", () => {
  const start = betaFromHistory(6, 2); // alpha=7, beta=3 -> 0.70
  assert.equal(betaAccuracy(start), 0.7);
  const next = updateBeta(start, true); // 8 / 11
  assert.equal(start.alpha, 7);
  assert.equal(next.alpha, 8);
});

test("exploration budget is paced over the UTC day and resets at midnight", () => {
  const morning = new Date("2026-12-04T06:00:00Z"); // a quarter of the day: 0.25 of 1 HBAR allowed
  let budget = createExplorationBudget(1, morning);
  assert.equal(canExplore(budget, 0.2, morning), true);
  budget = recordExploration(budget, "news", 0.2, morning);
  assert.equal(canExplore(budget, 0.1, morning), false);
  assert.equal(budget.lastBoughtMs.get("news"), morning.getTime());
  // Right after midnight one hour's share (1/24) is available again.
  const midnight = new Date("2026-12-05T00:01:00Z");
  assert.equal(canExplore(budget, 0.04, midnight), true);
  assert.equal(recordExploration(budget, "flow", 0.04, midnight).spentHbar, 0.04);
});

test("netExpectedGain charges the pool fee against the accuracy edge", () => {
  // 65% right on a 0.5% move expects 0.15%, short of the 0.30% fee.
  assert.ok(netExpectedGain(0.65, 0.005, 0.003) < 0);
  // 90% right on a 1% move expects 0.8%, clear of the fee.
  assert.ok(Math.abs(netExpectedGain(0.9, 0.01, 0.003) - 0.005) < 1e-12);
  assert.equal(netExpectedGain(0.4, 0.01, 0), 0);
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
      ["news", betaFromHistory(8, 2)],
      ["weak", betaFromHistory(5, 5)],
    ]),
    // 04:00 allows 1/6 of 0.5 HBAR (0.083): 0.07 already spent, so the 0.05 seller
    // does not fit and the 0.01 one does.
    exploration: { ...createExplorationBudget(0.5, new Date("2026-12-04T04:00:00Z")), spentHbar: 0.07 },
    expectedMoveFor: async () => 0.02,
    feeFraction: 0.003,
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

  // Control agent was never paid; the dear seller was over budget; news was bought.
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
    exploration: createExplorationBudget(0.5, new Date("2026-12-04T04:00:00Z")),
    expectedMoveFor: async () => 0.02,
    feeFraction: 0.003,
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
  assert.equal(paused.pendingApproval?.proposalId, "prop-large");
  assert.equal(paused.pendingApproval?.direction, "HBAR_TO_SAUCE");
  assert.equal(paused.decisions.at(-1)?.reason, "PENDING_APPROVAL amount=" + paused.proposal?.amountHbar + " HBAR");
  assert.equal(swaps, 0);

  const executed = await runTraderCycle({ ...baseOptions, guardrailState: approveProposal(state, "prop-large") });
  assert.equal(executed.guardrailVerdict?.status, "ALLOW");
  assert.equal(swaps, 1);
  assert.equal(encodeSwapPath("HBAR_TO_SAUCE").length, 2 + 40 + 6 + 40);
});

test("runTraderCycle drops a trade whose expected gain does not beat the pool fee", async () => {
  const check: ClaimCheck = {
    status: "VERIFIED",
    claimed: { netPnl: 1, accuracy: 0.65, runwayCalls: 30, externalBuyers: 0 },
    recomputed: { netPnl: 1, accuracy: 0.65, runwayCalls: 30, externalBuyers: 0 },
    tolerance: 0.05,
  };
  const published: TraderDecision[] = [];
  let quotes = 0;
  const result = await runTraderCycle({
    discoverAndVerify: async () => [{ verified: true, profile: makeProfile("news", 0.01), check, eventCount: 5 }],
    mirrorUrl: "https://unused.example",
    sellerBetas: new Map([["news", betaFromHistory(11, 6)]]), // 12 / 19 = 63%
    exploration: createExplorationBudget(0.5, new Date("2026-12-04T04:00:00Z")),
    expectedMoveFor: async () => 0.005,
    feeFraction: 0.003,
    guardrails: defaultConfig,
    guardrailState: createGuardrailState(new Date("2026-12-04T04:00:00Z")),
    slippageBps: 100,
    buySignal: async () => ({
      signal: makeSignal("news", "SELL", 0.9),
      commitment: "e".repeat(64),
      txId: "0.0.10@1700000000.3",
      price: 0.01,
      endpoint: "https://news.example",
    }),
    quoteTrade: async () => {
      quotes += 1;
      throw new Error("must not quote a trade that loses to the fee");
    },
    publishDecision: async (d) => {
      published.push(d);
      return { sequenceNumber: published.length, txId: `0.0.1@${published.length}.0` };
    },
    now: () => new Date("2026-12-04T04:00:00Z"),
  });
  assert.equal(quotes, 0);
  assert.equal(result.swap, null);
  assert.deepEqual(published.map((d) => d.action), ["BUY_SIGNAL", "NO_TRADE"]);
  assert.equal(result.exploration.spentHbar, 0.01);
  // Readable on HashScan without the rationale: 63% on a 0.5% move expects 0.13%.
  assert.match(published[1]!.reason ?? "", /^FEE_EXCEEDS_EDGE expected=0\.13% fee=0\.30% accuracy=63\.16% /);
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

const pendingTrade = {
  proposalId: "prop_1",
  amountHbar: 0.8,
  direction: "HBAR_TO_SAUCE" as const,
  edge: 0.4,
  rationale: "two sellers say SELL",
  signalsUsed: ["e".repeat(64)],
  createdAt: "2026-12-04T04:00:00.000Z",
};

test("runTraderCycle under the emergency stop buys and trades nothing and records it once", async () => {
  let bought = 0;
  let swaps = 0;
  const options = {
    discoverAndVerify: async (): Promise<VerifyAgentClaimResult[]> => {
      throw new Error("must not discover while stopped");
    },
    mirrorUrl: "https://unused.example",
    sellerBetas: new Map(),
    exploration: createExplorationBudget(0.5, new Date("2026-12-04T04:00:00Z")),
    expectedMoveFor: async () => 0.02,
    feeFraction: 0.003,
    guardrails: defaultConfig,
    guardrailState: setEmergencyStop(createGuardrailState(new Date("2026-12-04T04:00:00Z")), true),
    slippageBps: 100,
    buySignal: async () => {
      bought += 1;
      throw new Error("must not buy while stopped");
    },
    executeTrade: async () => {
      swaps += 1;
      throw new Error("must not trade while stopped");
    },
    now: () => new Date("2026-12-04T04:00:00Z"),
  };
  const first = await runTraderCycle(options);
  assert.deepEqual(first.decisions.map((d) => [d.action, d.reason]), [["NO_TRADE", "EMERGENCY_STOP"]]);
  const again = await runTraderCycle({ ...options, wasStopped: true });
  assert.deepEqual(again.decisions, []);
  assert.equal(bought, 0);
  assert.equal(swaps, 0);
});

test("runApprovedTrade trades an approved proposal on a fresh quote after every guardrail", async () => {
  const quoted: unknown[] = [];
  let swaps = 0;
  const options = {
    mirrorUrl: "https://unused.example",
    guardrails: { ...defaultConfig, maxPositionHbar: 1, approvalThresholdHbar: 0.5 },
    guardrailState: createGuardrailState(new Date("2026-12-04T04:10:00Z")),
    slippageBps: 100,
    quoteTrade: async (proposal: { direction: string; amountHbar: number }) => {
      quoted.push(proposal);
      return {
        direction: "HBAR_TO_SAUCE" as const,
        amountInRaw: 80_000_000n,
        expectedOutRaw: 30_000_000n,
        amountOutMinimumRaw: 29_700_000n,
        slippageBps: 100,
        gasEstimate: 90_000n,
      };
    },
    executeTrade: async () => {
      swaps += 1;
      return { txId: "0.0.1@3.0", amountOutRaw: 30_000_000n, gasUsed: 195_000 };
    },
    now: () => new Date("2026-12-04T04:10:00Z"),
  };
  const result = await runApprovedTrade(options, pendingTrade);
  assert.equal(quoted.length, 1, "quotes again instead of reusing the proposal's quote");
  assert.equal(result.guardrailVerdict?.status, "ALLOW");
  assert.equal(swaps, 1);
  assert.deepEqual(
    result.decisions.map((d) => [d.id, d.action, d.reason, d.txId]),
    [["prop_1", "TRADE", "APPROVED_TRADE amount=0.8 HBAR", "0.0.1@3.0"]],
  );

  // Approval does not lift the other guardrails: a worse fresh quote is refused.
  const slipped = await runApprovedTrade(
    { ...options, quoteTrade: async (p) => ({ ...(await options.quoteTrade(p)), slippageBps: 500 }) },
    pendingTrade,
  );
  assert.equal(slipped.guardrailVerdict?.status, "BLOCKED");
  assert.equal(slipped.decisions[0]?.reason, "GUARDRAIL_SLIPPAGE_LIMIT");
  assert.equal(swaps, 1);
});

test("runTraderCycle does not swap when the emergency stop turns on mid-cycle", async () => {
  let swaps = 0;
  const verifiedCheck: ClaimCheck = {
    status: "VERIFIED",
    claimed: { netPnl: 1, accuracy: 0.75, runwayCalls: 30, externalBuyers: 2 },
    recomputed: { netPnl: 1, accuracy: 0.75, runwayCalls: 30, externalBuyers: 2 },
    tolerance: 0.05,
  };
  const result = await runTraderCycle({
    discoverAndVerify: async () => [
      { verified: true, profile: makeProfile("news", 0.01), check: verifiedCheck, eventCount: 10 },
    ],
    mirrorUrl: "https://unused.example",
    sellerBetas: new Map([["news", betaFromHistory(8, 2)]]),
    exploration: createExplorationBudget(0.5, new Date("2026-12-04T04:00:00Z")),
    expectedMoveFor: async () => 0.02,
    feeFraction: 0.003,
    guardrails: { ...defaultConfig, approvalThresholdHbar: 10 },
    guardrailState: createGuardrailState(new Date("2026-12-04T04:00:00Z")),
    slippageBps: 150,
    buySignal: async (label) => ({
      signal: makeSignal(label, "SELL", 0.85),
      commitment: "c".repeat(64),
      txId: "0.0.10@1700000000.1",
      price: 0.01,
      endpoint: `https://${label}.example`,
    }),
    quoteTrade: async () => ({
      direction: "HBAR_TO_SAUCE",
      amountInRaw: 400_000_000n,
      expectedOutRaw: 192_000_000n,
      amountOutMinimumRaw: 189_120_000n,
      slippageBps: 150,
      gasEstimate: 90_000n,
    }),
    executeTrade: async () => {
      swaps += 1;
      return { txId: "0.0.1@4.0", amountOutRaw: 192_000_000n, gasUsed: 197_000 };
    },
    isStopped: async () => true,
    now: () => new Date("2026-12-04T04:00:00Z"),
  });
  assert.equal(swaps, 0);
  assert.equal(result.swap, null);
  assert.deepEqual(
    result.decisions.at(-1) && [result.decisions.at(-1)!.action, result.decisions.at(-1)!.reason],
    ["NO_TRADE", "EMERGENCY_STOP"],
  );
});

test("runApprovedTrade does not swap when the emergency stop turns on after approval", async () => {
  let swaps = 0;
  const result = await runApprovedTrade(
    {
      mirrorUrl: "https://unused.example",
      guardrails: { ...defaultConfig, maxPositionHbar: 1, approvalThresholdHbar: 0.5 },
      guardrailState: createGuardrailState(new Date("2026-12-04T04:10:00Z")),
      slippageBps: 100,
      quoteTrade: async () => ({
        direction: "HBAR_TO_SAUCE" as const,
        amountInRaw: 80_000_000n,
        expectedOutRaw: 30_000_000n,
        amountOutMinimumRaw: 29_700_000n,
        slippageBps: 100,
        gasEstimate: 90_000n,
      }),
      executeTrade: async () => {
        swaps += 1;
        return { txId: "0.0.1@3.0", amountOutRaw: 30_000_000n, gasUsed: 195_000 };
      },
      isStopped: async () => true,
      now: () => new Date("2026-12-04T04:10:00Z"),
    },
    pendingTrade,
  );
  assert.equal(swaps, 0);
  assert.equal(result.swap, null);
  assert.deepEqual(
    result.decisions.map((d) => [d.id, d.action, d.reason]),
    [["prop_1", "NO_TRADE", "EMERGENCY_STOP"]],
  );
});

test("reviewPending keeps a live approval and drops approvals and proposals older than 30 minutes", () => {
  const stale = { ...pendingTrade, proposalId: "prop_old_unapproved", createdAt: "2026-12-04T03:00:00.000Z" };
  const waiting = { ...pendingTrade, proposalId: "prop_waiting", createdAt: "2026-12-04T04:20:00.000Z" };
  const lapsed = { ...pendingTrade, proposalId: "prop_lapsed" };
  const control = {
    emergencyStop: false,
    approvals: [
      { proposalId: "prop_lapsed", approvedAt: "2026-12-04T04:00:00.000Z" },
      { proposalId: "prop_1", approvedAt: "2026-12-04T04:20:00.000Z" },
    ],
    pending: [stale, lapsed, pendingTrade, waiting],
  };
  const review = reviewPending(control, new Date("2026-12-04T04:31:00Z"));
  assert.equal(review.approved?.proposalId, "prop_1");
  assert.deepEqual(review.expiredApprovals.map((p) => p.proposalId), ["prop_lapsed"]);
  assert.deepEqual(review.expiredPending.map((p) => p.proposalId), ["prop_old_unapproved"]);
  assert.deepEqual(review.live.map((p) => p.proposalId), ["prop_1", "prop_waiting"]);
});
