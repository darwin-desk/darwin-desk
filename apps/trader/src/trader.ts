// End-to-end Darwin Desk trader cycle (SPEC.md §4.2 steps 1-7):
// 1-3. Discover live agents via ENS and verify each claim against HCS (VERIFY_FAILED -> 0 HBAR paid)
// 4.   Buy verified sellers' signals within the daily exploration budget (BUY_SIGNAL or SKIP_SIGNAL)
// 5.   Combine bought signals by track record, obtain a clamped trade proposal, and
//      drop it (NO_TRADE) unless its expected gain beats the pool fee
// 6.   Check guardrails (position, daily loss, min edge, slippage, panel approval threshold, emergency stop)
// 7.   Quote then execute on SaucerSwap testnet and publish TraderDecision to HCS `decisions`

import { randomUUID } from "node:crypto";
import type { Client } from "@hiero-ledger/sdk";
import { discoverAndVerifyLiveAgents, type EnsPublicClient, type VerifyAgentClaimResult } from "@darwin/ens";
import { publishJson } from "@darwin/hedera";
import type { BuyResult } from "@darwin/sdk";
import { TraderDecision, type PendingTrade, type TraderDecision as TraderDecisionType } from "@darwin/shared";
import {
  approveProposal,
  evaluateGuardrails,
  type GuardrailConfig,
  type GuardrailState,
  type GuardrailVerdict,
} from "./guardrails.ts";
import {
  betaAccuracy,
  canExplore,
  combineSignals,
  netExpectedGain,
  rationaleHash,
  recordExploration,
  ruleBasedProposal,
  UNIFORM_BETA,
  type BetaState,
  type CombinedSignalSummary,
  type ExplorationBudget,
  type TradeProposal,
  type WeightedSignal,
} from "./policy.ts";
import {
  executeSwap,
  fetchAccountSwapStatus,
  quoteSwapForProposal,
  type SwapExecutionResult,
  type SwapQuote,
} from "./saucerswap.ts";

export interface TraderCycleOptions {
  /** ENS discovery & T08 verification (default: discoverAndVerifyLiveAgents). */
  discoverAndVerify?: () => Promise<VerifyAgentClaimResult[]>;
  ensPublicClient?: EnsPublicClient;
  parentName?: string;
  mirrorUrl: string;
  resolutionsTopicId?: string;

  /** Seller Beta track-record states keyed by agent label or ENS name. */
  sellerBetas: ReadonlyMap<string, BetaState>;
  exploration: ExplorationBudget;
  /** Typical absolute SAUCE/HBAR move (fraction) over a horizon, from market history. */
  expectedMoveFor: (horizonMinutes: number) => Promise<number>;
  /** SaucerSwap pool fee paid on a swap, as a fraction (0.003 for the 0.30% pool). */
  feeFraction: number;
  guardrails: GuardrailConfig;
  guardrailState: GuardrailState;
  slippageBps: number;

  /** Signal purchase client (default caller supplies createDarwin(...).buy). */
  buySignal: (agentLabel: string, options: { maxPrice: number; endpoint: string | null }) => Promise<BuyResult>;

  /** Structured LLM or rule-based trade proposer. */
  proposeTrade?: (combined: CombinedSignalSummary, signals: readonly WeightedSignal[]) => Promise<TradeProposal>;

  /** SaucerSwap quote + swap (injectable for tests; defaults to live SaucerSwap V2 testnet). */
  quoteTrade?: (proposal: Pick<TradeProposal, "direction" | "amountHbar">) => Promise<SwapQuote>;
  executeTrade?: (quote: SwapQuote) => Promise<SwapExecutionResult>;
  hederaClient?: Client;
  operatorId?: string;

  /** HCS `decisions` topic publisher. */
  decisionsTopicId?: string;
  publishDecision?: (decision: TraderDecisionType) => Promise<{ sequenceNumber: number; txId: string }>;
  proposalId?: string;
  /** The emergency stop was already on last cycle, so its NO_TRADE is not repeated. */
  wasStopped?: boolean;
  /** Re-reads the emergency stop just before a swap: the panel can turn it on mid-cycle. */
  isStopped?: () => Promise<boolean>;
  now?: () => Date;
}

export interface TraderCycleResult {
  verifications: VerifyAgentClaimResult[];
  boughtSignals: WeightedSignal[];
  combined: CombinedSignalSummary;
  proposal: TradeProposal | null;
  guardrailVerdict: GuardrailVerdict | null;
  pendingApproval: PendingTrade | null;
  swap: SwapExecutionResult | null;
  decisions: TraderDecisionType[];
  exploration: ExplorationBudget;
}

const pct = (n: number): string => `${(n * 100).toFixed(2)}%`;

type ExecutionOptions = Pick<
  TraderCycleOptions,
  | "mirrorUrl"
  | "guardrails"
  | "guardrailState"
  | "slippageBps"
  | "quoteTrade"
  | "executeTrade"
  | "hederaClient"
  | "operatorId"
  | "decisionsTopicId"
  | "publishDecision"
  | "isStopped"
  | "now"
>;

function decisionEmitter(
  options: ExecutionOptions,
  decisions: TraderDecisionType[],
): (decision: TraderDecisionType) => Promise<TraderDecisionType> {
  return async (decision) => {
    const validated = TraderDecision.parse(decision);
    decisions.push(validated);
    if (options.publishDecision) {
      await options.publishDecision(validated);
    } else if (options.decisionsTopicId && options.hederaClient) {
      await publishJson(options.hederaClient, options.decisionsTopicId, validated);
    }
    return validated;
  };
}

type QuoteOutcome = { ok: true; quote: SwapQuote } | { ok: false; reason: string; detail: string };

async function quoteFor(
  options: ExecutionOptions,
  proposal: Pick<TradeProposal, "direction" | "amountHbar">,
): Promise<QuoteOutcome> {
  if (options.quoteTrade) return { ok: true, quote: await options.quoteTrade(proposal) };
  if (proposal.direction === "HOLD") return { ok: false, reason: "HOLD", detail: "nothing to swap" };
  const accountStatus = options.operatorId
    ? await fetchAccountSwapStatus(options.mirrorUrl, options.operatorId)
    : undefined;
  return quoteSwapForProposal({
    mirrorUrl: options.mirrorUrl,
    direction: proposal.direction,
    amountHbar: proposal.amountHbar,
    slippageBps: options.slippageBps,
    accountStatus,
  });
}

async function swapFor(options: ExecutionOptions, quote: SwapQuote): Promise<SwapExecutionResult> {
  if (options.executeTrade) return options.executeTrade(quote);
  if (!options.hederaClient || !options.operatorId) {
    throw new Error("provide executeTrade or both hederaClient and operatorId");
  }
  return executeSwap({ client: options.hederaClient, mirrorUrl: options.mirrorUrl, operatorId: options.operatorId, quote });
}

export interface ApprovedTradeResult {
  guardrailVerdict: GuardrailVerdict | null;
  swap: SwapExecutionResult | null;
  decisions: TraderDecisionType[];
}

// A panel-approved proposal is traded on a fresh quote, never the one it was
// proposed with, and must pass every guardrail again (only approval is given).
export async function runApprovedTrade(options: ExecutionOptions, pending: PendingTrade): Promise<ApprovedTradeResult> {
  const now = options.now ?? (() => new Date());
  const decisions: TraderDecisionType[] = [];
  const emitDecision = decisionEmitter(options, decisions);
  const noTrade = (rationale: string, reason: string) =>
    emitDecision({
      id: pending.proposalId,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(`${pending.rationale} [${rationale}]`),
      reason,
      signalsUsed: pending.signalsUsed,
      claimCheck: null,
      txId: null,
    });

  const quoted = await quoteFor(options, pending);
  if (!quoted.ok) {
    await noTrade(`${quoted.reason}: ${quoted.detail}`, `QUOTE_${quoted.reason}`);
    return { guardrailVerdict: null, swap: null, decisions };
  }
  const verdict = evaluateGuardrails({
    proposalId: pending.proposalId,
    amountHbar: pending.amountHbar,
    edge: pending.edge,
    slippageBps: quoted.quote.slippageBps,
    config: options.guardrails,
    state: approveProposal(options.guardrailState, pending.proposalId),
    now: now(),
  });
  if (verdict.status !== "ALLOW") {
    const reason = verdict.status === "BLOCKED" ? verdict.reason : verdict.status;
    await noTrade(`BLOCKED:${reason}`, `GUARDRAIL_${reason}`);
    return { guardrailVerdict: verdict, swap: null, decisions };
  }
  if (await options.isStopped?.()) {
    await noTrade("emergency stop turned on before the swap", "EMERGENCY_STOP");
    return { guardrailVerdict: verdict, swap: null, decisions };
  }
  const swap = await swapFor(options, quoted.quote);
  await emitDecision({
    id: pending.proposalId,
    ts: now().toISOString(),
    action: "TRADE",
    seller: null,
    rationaleHash: rationaleHash(pending.rationale),
    reason: `APPROVED_TRADE amount=${pending.amountHbar} HBAR`,
    signalsUsed: pending.signalsUsed,
    claimCheck: null,
    txId: swap.txId,
  });
  return { guardrailVerdict: verdict, swap, decisions };
}

export async function runTraderCycle(options: TraderCycleOptions): Promise<TraderCycleResult> {
  const now = options.now ?? (() => new Date());
  const decisions: TraderDecisionType[] = [];
  const emitDecision = decisionEmitter(options, decisions);

  // Emergency stop: no signal purchases and no trades; recorded once when it turns on.
  if (options.guardrails.emergencyStop || options.guardrailState.emergencyStop) {
    if (!options.wasStopped) {
      await emitDecision({
        id: `stop_${Date.now()}_${randomUUID().slice(0, 8)}`,
        ts: now().toISOString(),
        action: "NO_TRADE",
        seller: null,
        rationaleHash: rationaleHash("emergency stop is active"),
        reason: "EMERGENCY_STOP",
        signalsUsed: [],
        claimCheck: null,
        txId: null,
      });
    }
    return {
      verifications: [],
      boughtSignals: [],
      combined: combineSignals([]),
      proposal: null,
      guardrailVerdict: null,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration: options.exploration,
    };
  }

  // Steps 1-3: ENS discovery + HCS claim verification (VERIFY_FAILED published inside T08 helper).
  const verifications = options.discoverAndVerify
    ? await options.discoverAndVerify()
    : await (() => {
        if (!options.ensPublicClient || !options.parentName) {
          throw new Error("provide discoverAndVerify or both ensPublicClient and parentName");
        }
        return discoverAndVerifyLiveAgents({
          publicClient: options.ensPublicClient,
          parentName: options.parentName,
          mirrorUrl: options.mirrorUrl,
          resolutionsTopicId: options.resolutionsTopicId,
          decisionsTopicId: options.decisionsTopicId,
          hederaClient: options.hederaClient,
          publishDecision: options.publishDecision,
          now,
        });
      })();

  for (const v of verifications) {
    if (!v.verified && v.decision) decisions.push(v.decision);
  }

  // Step 4: exploration purchases, longest-unbought verified seller first.
  let exploration = options.exploration;
  const boughtSignals: WeightedSignal[] = [];
  const verified = verifications
    .filter((v) => v.verified)
    .sort(
      (a, b) =>
        (exploration.lastBoughtMs.get(a.profile.ensName) ?? 0) - (exploration.lastBoughtMs.get(b.profile.ensName) ?? 0),
    );
  for (const v of verified) {
    const price = v.profile.price;
    const skipReason =
      price === null
        ? "missing ENS price record"
        : canExplore(exploration, price, now())
          ? null
          : `exploration budget: ${exploration.spentHbar} of ${exploration.dailyHbar} HBAR/day used, paced over the day`;
    if (price === null || skipReason !== null) {
      await emitDecision({
        id: `skip_${Date.now()}_${randomUUID().slice(0, 8)}`,
        ts: now().toISOString(),
        action: "SKIP_SIGNAL",
        seller: v.profile.ensName,
        rationaleHash: rationaleHash(skipReason ?? "missing ENS price record"),
        reason:
          price === null
            ? "NO_PRICE"
            : `EXPLORATION_BUDGET spent=${exploration.spentHbar} daily=${exploration.dailyHbar} HBAR price=${price} HBAR`,
        signalsUsed: [],
        claimCheck: v.check,
        txId: null,
      });
      continue;
    }

    const beta = options.sellerBetas.get(v.profile.label) ?? options.sellerBetas.get(v.profile.ensName) ?? UNIFORM_BETA;
    const bought = await options.buySignal(v.profile.label, { maxPrice: price, endpoint: v.profile.endpoint });
    exploration = recordExploration(exploration, v.profile.ensName, bought.price, now());
    boughtSignals.push({
      seller: v.profile.ensName,
      signal: bought.signal,
      commitment: bought.commitment,
      accuracy: betaAccuracy(beta),
    });

    await emitDecision({
      id: `buy_${Date.now()}_${randomUUID().slice(0, 8)}`,
      ts: now().toISOString(),
      action: "BUY_SIGNAL",
      seller: v.profile.ensName,
      rationaleHash: rationaleHash(`exploration purchase at ${bought.price} HBAR`),
      reason: `EXPLORATION price=${bought.price} HBAR accuracy=${pct(betaAccuracy(beta))}`,
      signalsUsed: [bought.commitment],
      claimCheck: v.check,
      txId: bought.txId ?? null,
    });
  }

  // Step 5: Combine signals by track record & generate proposal.
  const combined = combineSignals(boughtSignals);
  const signalsUsed = boughtSignals.map((s) => s.commitment);

  if (boughtSignals.length === 0) {
    await emitDecision({
      id: `notrade_${Date.now()}_${randomUUID().slice(0, 8)}`,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash("no verified signal bought this cycle"),
      reason: "NO_SIGNALS",
      signalsUsed: [],
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal: null,
      guardrailVerdict: null,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration,
    };
  }

  const proposal = options.proposeTrade
    ? await options.proposeTrade(combined, boughtSignals)
    : ruleBasedProposal(combined, options.guardrails.maxPositionHbar);
  const rHash = rationaleHash(proposal.rationale);

  if (proposal.action === "NO_TRADE" || proposal.direction === "HOLD" || !(proposal.amountHbar > 0)) {
    await emitDecision({
      id: `notrade_${Date.now()}_${randomUUID().slice(0, 8)}`,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rHash,
      reason: `PROPOSAL_NO_TRADE direction=${proposal.direction}`,
      signalsUsed,
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal,
      guardrailVerdict: null,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration,
    };
  }

  // Fee check: the sellers behind the trade's direction must expect to beat the pool fee
  // over the signals' horizon (median), or the trade loses money on average.
  const backing = boughtSignals.filter((s) => s.signal.direction === combined.direction);
  const accuracy = backing.length > 0 ? backing.reduce((sum, s) => sum + s.accuracy, 0) / backing.length : 0.5;
  const horizons = boughtSignals.map((s) => s.signal.horizonMinutes).sort((a, b) => a - b);
  const horizonMinutes = horizons[Math.floor(horizons.length / 2)]!;
  const expectedMove = await options.expectedMoveFor(horizonMinutes);
  const gain = netExpectedGain(accuracy, expectedMove, options.feeFraction);
  const feeNumbers =
    `expected=${pct(gain + options.feeFraction)} fee=${pct(options.feeFraction)} ` +
    `accuracy=${pct(accuracy)} move=${pct(expectedMove)} horizon=${horizonMinutes}m`;
  if (gain <= 0) {
    await emitDecision({
      id: `notrade_${Date.now()}_${randomUUID().slice(0, 8)}`,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(
        `${proposal.rationale} [FEE: accuracy ${pct(accuracy)} on a typical ${horizonMinutes} min move of ` +
          `${pct(expectedMove)} expects ${pct(gain + options.feeFraction)}, below the ${pct(options.feeFraction)} pool fee]`,
      ),
      reason: `FEE_EXCEEDS_EDGE ${feeNumbers}`,
      signalsUsed,
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal,
      guardrailVerdict: null,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration,
    };
  }

  // Step 6: Quote first, then evaluate all guardrails (including panel approval threshold).
  const quoted = await quoteFor(options, proposal);
  if (!quoted.ok) {
    await emitDecision({
      id: options.proposalId ?? `notrade_${Date.now()}_${randomUUID().slice(0, 8)}`,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(`${proposal.rationale} [${quoted.reason}: ${quoted.detail}]`),
      reason: `QUOTE_${quoted.reason}`,
      signalsUsed,
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal,
      guardrailVerdict: null,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration,
    };
  }
  const quote = quoted.quote;

  const proposalId = options.proposalId ?? `prop_${Date.now()}_${randomUUID().slice(0, 8)}`;
  const verdict = evaluateGuardrails({
    proposalId,
    amountHbar: proposal.amountHbar,
    edge: combined.edge,
    slippageBps: quote.slippageBps,
    config: options.guardrails,
    state: options.guardrailState,
    now: now(),
  });

  if (verdict.status === "NEEDS_APPROVAL") {
    // The quote is not kept: an approved trade is quoted again (runApprovedTrade).
    const pendingApproval: PendingTrade = {
      proposalId,
      amountHbar: proposal.amountHbar,
      direction: quote.direction,
      edge: combined.edge,
      rationale: proposal.rationale,
      signalsUsed,
      createdAt: now().toISOString(),
    };
    await emitDecision({
      id: proposalId,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(`${proposal.rationale} [PENDING_APPROVAL: ${verdict.reason}]`),
      reason: `PENDING_APPROVAL amount=${proposal.amountHbar} HBAR`,
      signalsUsed,
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal,
      guardrailVerdict: verdict,
      pendingApproval,
      swap: null,
      decisions,
      exploration,
    };
  }

  if (verdict.status === "BLOCKED") {
    await emitDecision({
      id: proposalId,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(`${proposal.rationale} [BLOCKED:${verdict.reason}]`),
      reason: `GUARDRAIL_${verdict.reason}`,
      signalsUsed,
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal,
      guardrailVerdict: verdict,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration,
    };
  }

  if (await options.isStopped?.()) {
    await emitDecision({
      id: proposalId,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(`${proposal.rationale} [EMERGENCY_STOP before the swap]`),
      reason: "EMERGENCY_STOP",
      signalsUsed,
      claimCheck: null,
      txId: null,
    });
    return {
      verifications,
      boughtSignals,
      combined,
      proposal,
      guardrailVerdict: verdict,
      pendingApproval: null,
      swap: null,
      decisions,
      exploration,
    };
  }

  // Step 7: Execute on SaucerSwap testnet and write TRADE decision with txId to HCS.
  const swap = await swapFor(options, quote);

  await emitDecision({
    id: proposalId,
    ts: now().toISOString(),
    action: "TRADE",
    seller: null,
    rationaleHash: rHash,
    reason: `EDGE_ABOVE_FEE ${feeNumbers} amount=${proposal.amountHbar} HBAR`,
    signalsUsed,
    claimCheck: null,
    txId: swap.txId,
  });

  return {
    verifications,
    boughtSignals,
    combined,
    proposal,
    guardrailVerdict: verdict,
    pendingApproval: null,
    swap,
    decisions,
    exploration,
  };
}
