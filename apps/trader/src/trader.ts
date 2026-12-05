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
import { TraderDecision, type TraderDecision as TraderDecisionType } from "@darwin/shared";
import {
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

export interface PendingApproval {
  proposalId: string;
  proposal: TradeProposal;
  quote: SwapQuote;
  signalsUsed: string[];
  rationaleHash: string;
  createdAt: string;
}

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
  quoteTrade?: (proposal: TradeProposal) => Promise<SwapQuote>;
  executeTrade?: (quote: SwapQuote) => Promise<SwapExecutionResult>;
  hederaClient?: Client;
  operatorId?: string;

  /** HCS `decisions` topic publisher. */
  decisionsTopicId?: string;
  publishDecision?: (decision: TraderDecisionType) => Promise<{ sequenceNumber: number; txId: string }>;
  proposalId?: string;
  now?: () => Date;
}

export interface TraderCycleResult {
  verifications: VerifyAgentClaimResult[];
  boughtSignals: WeightedSignal[];
  combined: CombinedSignalSummary;
  proposal: TradeProposal | null;
  guardrailVerdict: GuardrailVerdict | null;
  pendingApproval: PendingApproval | null;
  swap: SwapExecutionResult | null;
  decisions: TraderDecisionType[];
  exploration: ExplorationBudget;
}

const pct = (n: number): string => `${(n * 100).toFixed(2)}%`;

export async function runTraderCycle(options: TraderCycleOptions): Promise<TraderCycleResult> {
  const now = options.now ?? (() => new Date());
  const decisions: TraderDecisionType[] = [];

  const emitDecision = async (decision: TraderDecisionType): Promise<TraderDecisionType> => {
    const validated = TraderDecision.parse(decision);
    decisions.push(validated);
    if (options.publishDecision) {
      await options.publishDecision(validated);
    } else if (options.decisionsTopicId && options.hederaClient) {
      await publishJson(options.hederaClient, options.decisionsTopicId, validated);
    }
    return validated;
  };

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
  let quote: SwapQuote;
  if (options.quoteTrade) {
    quote = await options.quoteTrade(proposal);
  } else {
    const accountStatus = options.operatorId
      ? await fetchAccountSwapStatus(options.mirrorUrl, options.operatorId)
      : undefined;
    const quoted = await quoteSwapForProposal({
      mirrorUrl: options.mirrorUrl,
      direction: proposal.direction,
      amountHbar: proposal.amountHbar,
      slippageBps: options.slippageBps,
      accountStatus,
    });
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
    quote = quoted.quote;
  }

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
    const pendingApproval: PendingApproval = {
      proposalId,
      proposal,
      quote,
      signalsUsed,
      rationaleHash: rHash,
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

  // Step 7: Execute on SaucerSwap testnet and write TRADE decision with txId to HCS.
  const swap = options.executeTrade
    ? await options.executeTrade(quote)
    : await (() => {
        if (!options.hederaClient || !options.operatorId) {
          throw new Error("provide executeTrade or both hederaClient and operatorId");
        }
        return executeSwap({
          client: options.hederaClient,
          mirrorUrl: options.mirrorUrl,
          operatorId: options.operatorId,
          quote,
        });
      })();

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
