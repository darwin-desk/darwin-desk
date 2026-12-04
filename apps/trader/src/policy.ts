// Trader exploration budget and fee-aware trade gain, Beta accuracy per seller,
// track-record weighted signal combination, and structured LLM trade proposal
// clamping (SPEC.md §4.2 steps 4-5).

import { createHash } from "node:crypto";
import { z } from "zod";
import { PAIR, type Signal } from "@darwin/shared";

export interface BetaState {
  alpha: number;
  beta: number;
}

export const UNIFORM_BETA: BetaState = { alpha: 1, beta: 1 };

export function betaAccuracy(state: BetaState): number {
  if (!(state.alpha > 0) || !(state.beta > 0)) {
    throw new Error("Beta parameters alpha and beta must be positive");
  }
  return state.alpha / (state.alpha + state.beta);
}

export function updateBeta(state: BetaState, correct: boolean): BetaState {
  return correct ? { alpha: state.alpha + 1, beta: state.beta } : { alpha: state.alpha, beta: state.beta + 1 };
}

export function betaFromHistory(wins: number, losses: number, prior: BetaState = UNIFORM_BETA): BetaState {
  if (!Number.isInteger(wins) || wins < 0 || !Number.isInteger(losses) || losses < 0) {
    throw new Error("wins and losses must be non-negative integers");
  }
  return { alpha: prior.alpha + wins, beta: prior.beta + losses };
}

// Signal purchases are exploration: they pay sellers and build each seller's track
// record, within a daily budget spread over the day. Whether to trade on what was
// bought is a separate, fee-aware decision (netExpectedGain).
export interface ExplorationBudget {
  dailyHbar: number;
  day: string; // UTC "YYYY-MM-DD" of spentHbar
  spentHbar: number;
  lastBoughtMs: ReadonlyMap<string, number>; // seller -> last purchase time
}

export function createExplorationBudget(dailyHbar: number, now: Date): ExplorationBudget {
  return { dailyHbar, day: now.toISOString().slice(0, 10), spentHbar: 0, lastBoughtMs: new Map() };
}

// Spend so far may reach the elapsed share of the day (at least one hour's share),
// so purchases spread out instead of using the whole budget at midnight.
export function canExplore(budget: ExplorationBudget, priceHbar: number, now: Date): boolean {
  const day = now.toISOString().slice(0, 10);
  const spent = day === budget.day ? budget.spentHbar : 0;
  const elapsed = (now.getTime() - Date.parse(`${day}T00:00:00Z`)) / 86_400_000;
  return spent + priceHbar <= budget.dailyHbar * Math.max(elapsed, 1 / 24);
}

export function recordExploration(budget: ExplorationBudget, seller: string, priceHbar: number, now: Date): ExplorationBudget {
  const day = now.toISOString().slice(0, 10);
  const lastBoughtMs = new Map(budget.lastBoughtMs);
  lastBoughtMs.set(seller, now.getTime());
  return { ...budget, day, spentHbar: (day === budget.day ? budget.spentHbar : 0) + priceHbar, lastBoughtMs };
}

// Expected gain per HBAR traded on a direction that is right with probability
// `accuracy`, over a typical move of `expectedMove`, after the pool fee.
export function netExpectedGain(accuracy: number, expectedMove: number, feeFraction: number): number {
  return Math.max(0, 2 * accuracy - 1) * expectedMove - feeFraction;
}

export interface WeightedSignal {
  seller: string;
  signal: Signal;
  commitment: string;
  accuracy: number;
}

export type CombinedDirection = "BUY" | "SELL" | "HOLD";

export interface CombinedSignalSummary {
  direction: CombinedDirection;
  /** Net directional score in [-1, 1] (+1 strong BUY HBAR, -1 strong SELL HBAR). */
  score: number;
  /** Magnitude of conviction (0..1) used as trade edge against guardrails. */
  edge: number;
  weightedConfidence: number;
  signalCount: number;
}

export function combineSignals(signals: readonly WeightedSignal[]): CombinedSignalSummary {
  if (signals.length === 0) {
    return { direction: "HOLD", score: 0, edge: 0, weightedConfidence: 0, signalCount: 0 };
  }

  let totalWeight = 0;
  let signedSum = 0;
  let confidenceSum = 0;

  for (const item of signals) {
    const skill = Math.max(0.01, Math.max(0, 2 * item.accuracy - 1));
    const weight = skill * item.signal.confidence;
    const sign = item.signal.direction === "BUY" ? 1 : item.signal.direction === "SELL" ? -1 : 0;
    totalWeight += weight;
    signedSum += sign * weight;
    confidenceSum += item.signal.confidence * skill;
  }

  const skillSum = signals.reduce((s, item) => s + Math.max(0.01, Math.max(0, 2 * item.accuracy - 1)), 0);
  const score = totalWeight > 0 ? signedSum / totalWeight : 0;
  const weightedConfidence = skillSum > 0 ? confidenceSum / skillSum : 0;
  const edge = Math.min(1, Math.abs(score) * weightedConfidence);
  const direction: CombinedDirection = score > 0.1 ? "BUY" : score < -0.1 ? "SELL" : "HOLD";

  return {
    direction,
    score,
    edge,
    weightedConfidence,
    signalCount: signals.length,
  };
}

export const TradeProposal = z.object({
  action: z.enum(["TRADE", "NO_TRADE"]),
  /** HBAR_TO_SAUCE = sell HBAR for SAUCE (bearish HBAR); SAUCE_TO_HBAR = buy HBAR with SAUCE (bullish HBAR). */
  direction: z.enum(["HBAR_TO_SAUCE", "SAUCE_TO_HBAR", "HOLD"]),
  amountHbar: z.number().nonnegative(),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1).max(500),
});

export type TradeProposal = z.infer<typeof TradeProposal>;

export function clampTradeProposal(raw: unknown, maxPositionHbar: number): TradeProposal {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  const amount = typeof value.amountHbar === "number" ? clamp(value.amountHbar, 0, Math.max(0, maxPositionHbar)) : value.amountHbar;
  const confidence = typeof value.confidence === "number" ? clamp(value.confidence, 0, 1) : value.confidence;
  const rationale = typeof value.rationale === "string" ? value.rationale.slice(0, 500) : value.rationale;
  return TradeProposal.parse({
    ...value,
    amountHbar: amount,
    confidence,
    rationale,
  });
}

export function rationaleHash(rationale: string): string {
  return createHash("sha256").update(rationale).digest("hex");
}

export function buildTradePrompt(
  combined: CombinedSignalSummary,
  signals: readonly WeightedSignal[],
  maxPositionHbar: number,
): string {
  const lines = signals
    .map(
      (s) =>
        `- ${s.seller} (accuracy=${s.accuracy.toFixed(2)}): ${s.signal.direction} conf=${s.signal.confidence.toFixed(2)} ` +
        `horizon=${s.signal.horizonMinutes}m — ${s.signal.rationale}`,
    )
    .join("\n");

  return `You are the Darwin Desk trader for ${PAIR} on SaucerSwap testnet.
Track-record weighted consensus: direction=${combined.direction}, score=${combined.score.toFixed(3)}, edge=${combined.edge.toFixed(3)}.

Verified signals bought:
${lines}

Decide action ("TRADE" or "NO_TRADE"), direction ("HBAR_TO_SAUCE" if HBAR will fall / BUY SAUCE, "SAUCE_TO_HBAR" if HBAR will rise, or "HOLD"), amountHbar (0 to ${maxPositionHbar}), confidence (0 to 1), and a concise rationale (<= 2 sentences).`;
}

// Deterministic fallback when no LLM proposer is supplied.
export function ruleBasedProposal(combined: CombinedSignalSummary, maxPositionHbar: number): TradeProposal {
  if (combined.direction === "HOLD" || combined.edge <= 0) {
    return TradeProposal.parse({
      action: "NO_TRADE",
      direction: "HOLD",
      amountHbar: 0,
      confidence: combined.weightedConfidence,
      rationale: `No directional consensus (score=${combined.score.toFixed(2)}, edge=${combined.edge.toFixed(2)}).`,
    });
  }
  const direction = combined.direction === "SELL" ? "HBAR_TO_SAUCE" : "SAUCE_TO_HBAR";
  const amountHbar = Number((maxPositionHbar * Math.min(1, combined.edge)).toFixed(4));
  return TradeProposal.parse({
    action: amountHbar > 0 ? "TRADE" : "NO_TRADE",
    direction,
    amountHbar,
    confidence: combined.weightedConfidence,
    rationale: `Consensus ${combined.direction} across ${combined.signalCount} verified signal(s) (edge=${combined.edge.toFixed(2)}).`,
  });
}
