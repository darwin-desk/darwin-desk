// Trader risk guardrails (SPEC.md §4.2 step 6): position limit, daily loss
// limit, minimum edge, slippage limit, human approval above threshold (panel),
// and emergency stop. Pure and immutable so every branch is unit-testable.

import { APPROVAL_TTL_MS, type PendingTrade, type TraderControl } from "@darwin/shared";

export interface GuardrailConfig {
  maxPositionHbar: number;
  dailyLossLimitHbar: number;
  minEdge: number;
  maxSlippageBps: number;
  approvalThresholdHbar: number;
  emergencyStop: boolean;
}

export interface GuardrailState {
  /** UTC YYYY-MM-DD for the accumulated daily loss counter. */
  dayKey: string;
  dailyLossHbar: number;
  emergencyStop: boolean;
  /** Proposal IDs explicitly approved by a human via the panel. */
  approvedIds: ReadonlySet<string>;
}

export type GuardrailBlockReason =
  | "EMERGENCY_STOP"
  | "DAILY_LOSS_LIMIT"
  | "EDGE_BELOW_MIN"
  | "POSITION_LIMIT"
  | "SLIPPAGE_LIMIT";

export type GuardrailVerdict =
  | { status: "ALLOW" }
  | { status: "NEEDS_APPROVAL"; proposalId: string; amountHbar: number; thresholdHbar: number; reason: string }
  | { status: "BLOCKED"; reason: GuardrailBlockReason; detail: string };

export function utcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function createGuardrailState(now: Date = new Date()): GuardrailState {
  return {
    dayKey: utcDayKey(now),
    dailyLossHbar: 0,
    emergencyStop: false,
    approvedIds: new Set<string>(),
  };
}

export function effectiveDailyLoss(state: GuardrailState, now: Date = new Date()): number {
  return state.dayKey === utcDayKey(now) ? state.dailyLossHbar : 0;
}

export function recordTradeLoss(state: GuardrailState, lossHbar: number, now: Date = new Date()): GuardrailState {
  const dayKey = utcDayKey(now);
  const prior = state.dayKey === dayKey ? state.dailyLossHbar : 0;
  return {
    ...state,
    dayKey,
    dailyLossHbar: prior + Math.max(0, lossHbar),
  };
}

export function approveProposal(state: GuardrailState, proposalId: string): GuardrailState {
  const next = new Set(state.approvedIds);
  next.add(proposalId);
  return { ...state, approvedIds: next };
}

export function setEmergencyStop(state: GuardrailState, active: boolean): GuardrailState {
  return { ...state, emergencyStop: active };
}

export interface GuardrailCheckInput {
  proposalId: string;
  amountHbar: number;
  edge: number;
  slippageBps: number;
  config: GuardrailConfig;
  state: GuardrailState;
  now?: Date;
}

export function evaluateGuardrails(input: GuardrailCheckInput): GuardrailVerdict {
  const { config, state } = input;
  const now = input.now ?? new Date();

  if (config.emergencyStop || state.emergencyStop) {
    return { status: "BLOCKED", reason: "EMERGENCY_STOP", detail: "Emergency stop is active" };
  }

  const dailyLoss = effectiveDailyLoss(state, now);
  if (dailyLoss >= config.dailyLossLimitHbar) {
    return {
      status: "BLOCKED",
      reason: "DAILY_LOSS_LIMIT",
      detail: `Daily loss ${dailyLoss} HBAR reached limit ${config.dailyLossLimitHbar} HBAR`,
    };
  }

  if (!(input.edge >= config.minEdge)) {
    return {
      status: "BLOCKED",
      reason: "EDGE_BELOW_MIN",
      detail: `Edge ${input.edge.toFixed(3)} is below minimum ${config.minEdge}`,
    };
  }

  if (!(input.amountHbar > 0) || input.amountHbar > config.maxPositionHbar) {
    return {
      status: "BLOCKED",
      reason: "POSITION_LIMIT",
      detail: `Amount ${input.amountHbar} HBAR exceeds position limit ${config.maxPositionHbar} HBAR`,
    };
  }

  if (!(input.slippageBps <= config.maxSlippageBps)) {
    return {
      status: "BLOCKED",
      reason: "SLIPPAGE_LIMIT",
      detail: `Slippage ${input.slippageBps} bps exceeds limit ${config.maxSlippageBps} bps`,
    };
  }

  if (input.amountHbar > config.approvalThresholdHbar && !state.approvedIds.has(input.proposalId)) {
    return {
      status: "NEEDS_APPROVAL",
      proposalId: input.proposalId,
      amountHbar: input.amountHbar,
      thresholdHbar: config.approvalThresholdHbar,
      reason: `Trade amount ${input.amountHbar} HBAR exceeds human approval threshold ${config.approvalThresholdHbar} HBAR`,
    };
  }

  return { status: "ALLOW" };
}

export interface PendingReview {
  /** The oldest pending proposal with a live panel approval, if any. */
  approved: PendingTrade | null;
  /** Approved, but not traded within APPROVAL_TTL_MS of the approval: dropped. */
  expiredApprovals: PendingTrade[];
  /** Never approved within APPROVAL_TTL_MS of the proposal: dropped. */
  expiredPending: PendingTrade[];
  /** Pending proposals still alive (approved included). */
  live: PendingTrade[];
}

// Unapproved proposals also lapse after APPROVAL_TTL_MS, so the panel never
// approves a trade the market has long moved past.
export function reviewPending(control: TraderControl, now: Date): PendingReview {
  const approvedAt = new Map(control.approvals.map((a) => [a.proposalId, Date.parse(a.approvedAt)]));
  const review: PendingReview = { approved: null, expiredApprovals: [], expiredPending: [], live: [] };
  for (const pending of control.pending) {
    const approval = approvedAt.get(pending.proposalId);
    if (approval !== undefined) {
      if (now.getTime() - approval > APPROVAL_TTL_MS) {
        review.expiredApprovals.push(pending);
        continue;
      }
      review.approved ??= pending;
    } else if (now.getTime() - Date.parse(pending.createdAt) > APPROVAL_TTL_MS) {
      review.expiredPending.push(pending);
      continue;
    }
    review.live.push(pending);
  }
  return review;
}
