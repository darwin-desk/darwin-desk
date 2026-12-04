// End-to-end Darwin Desk trader cycle (SPEC.md §4.2 steps 1-7):
// 1-3. Discover live agents via ENS and verify each claim against HCS (VERIFY_FAILED -> 0 HBAR paid)
// 4.   Apply Beta accuracy buy rule per verified seller (BUY_SIGNAL or SKIP_SIGNAL)
// 5.   Combine bought signals by track record and obtain clamped trade proposal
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
  combineSignals,
  rationaleHash,
  ruleBasedProposal,
  shouldBuySignal,
  UNIFORM_BETA,
  type BetaState,
  type CombinedSignalSummary,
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
  expectedMoveFraction: number;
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
}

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

  // Step 4: Beta buy rule per verified seller.
  const boughtSignals: WeightedSignal[] = [];
  for (const v of verifications) {
    if (!v.verified) continue;
    const price = v.profile.price;
    if (price === null) {
      await emitDecision({
        id: `skip_${Date.now()}_${randomUUID().slice(0, 8)}`,
        ts: now().toISOString(),
        action: "SKIP_SIGNAL",
        seller: v.profile.ensName,
        rationaleHash: rationaleHash("missing ENS price record"),
        signalsUsed: [],
        claimCheck: v.check,
        txId: null,
      });
      continue;
    }

    const beta = options.sellerBetas.get(v.profile.label) ?? options.sellerBetas.get(v.profile.ensName) ?? UNIFORM_BETA;
    const rule = shouldBuySignal({
      beta,
      priceHbar: price,
      positionHbar: options.guardrails.maxPositionHbar,
      expectedMoveFraction: options.expectedMoveFraction,
    });

    if (!rule.buy) {
      await emitDecision({
        id: `skip_${Date.now()}_${randomUUID().slice(0, 8)}`,
        ts: now().toISOString(),
        action: "SKIP_SIGNAL",
        seller: v.profile.ensName,
        rationaleHash: rationaleHash(rule.reason),
        signalsUsed: [],
        claimCheck: v.check,
        txId: null,
      });
      continue;
    }

    const bought = await options.buySignal(v.profile.label, {
      maxPrice: Math.max(price, rule.expectedValueHbar),
      endpoint: v.profile.endpoint,
    });
    boughtSignals.push({
      seller: v.profile.ensName,
      signal: bought.signal,
      commitment: bought.commitment,
      accuracy: rule.accuracy,
    });

    await emitDecision({
      id: `buy_${Date.now()}_${randomUUID().slice(0, 8)}`,
      ts: now().toISOString(),
      action: "BUY_SIGNAL",
      seller: v.profile.ensName,
      rationaleHash: rationaleHash(rule.reason),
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
      rationaleHash: rationaleHash("no verified signals met the Beta purchase rule"),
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
    };
  }

  if (verdict.status === "BLOCKED") {
    await emitDecision({
      id: proposalId,
      ts: now().toISOString(),
      action: "NO_TRADE",
      seller: null,
      rationaleHash: rationaleHash(`${proposal.rationale} [BLOCKED:${verdict.reason}]`),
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
  };
}
