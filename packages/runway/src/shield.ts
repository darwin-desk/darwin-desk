// Spend shield and replay protection (SPEC.md §5). Pure logic: the caller owns
// the clock and the state; every function returns a new value and never mutates.

export interface ShieldPolicy {
  perCallLimit: number;
  dailyLimit: number;
  allowedVendors: readonly string[];
}

export interface ShieldState {
  day: string; // "YYYY-MM-DD" of spentToday
  spentToday: number;
  seenIntents: readonly string[]; // intent ids already paid
  failClosed: boolean; // true after a reconciliation MISMATCH
}

export interface SpendRequest {
  intentId: string;
  vendor: string; // Hedera account id of the payee
  amount: number;
  expectedBenefit: number; // in HBAR; must be >= amount
}

export type BlockReason =
  | "FAIL_CLOSED"
  | "VENDOR_NOT_ALLOWED"
  | "PER_CALL_LIMIT"
  | "DAILY_LIMIT"
  | "NOT_WORTH_IT";

export type ShieldResult =
  | { decision: "ALLOW" }
  | { decision: "REPLAY" }
  | { decision: "BLOCK"; reason: BlockReason };

export function initialShieldState(day: string): ShieldState {
  return { day, spentToday: 0, seenIntents: [], failClosed: false };
}

// First matching rule wins; the order is deliberate (a replay is answered before
// any limit so a repeated intent never looks like a fresh block).
export function checkSpend(
  policy: ShieldPolicy,
  state: ShieldState,
  req: SpendRequest,
  day: string,
): ShieldResult {
  if (state.seenIntents.includes(req.intentId)) return { decision: "REPLAY" };
  if (state.failClosed) return { decision: "BLOCK", reason: "FAIL_CLOSED" };
  if (!policy.allowedVendors.includes(req.vendor)) {
    return { decision: "BLOCK", reason: "VENDOR_NOT_ALLOWED" };
  }
  if (req.amount > policy.perCallLimit) return { decision: "BLOCK", reason: "PER_CALL_LIMIT" };
  const spentSoFar = day === state.day ? state.spentToday : 0;
  if (spentSoFar + req.amount > policy.dailyLimit) {
    return { decision: "BLOCK", reason: "DAILY_LIMIT" };
  }
  if (req.expectedBenefit < req.amount) return { decision: "BLOCK", reason: "NOT_WORTH_IT" };
  return { decision: "ALLOW" };
}

export function recordSpend(state: ShieldState, req: SpendRequest, day: string): ShieldState {
  return {
    day,
    spentToday: (day === state.day ? state.spentToday : 0) + req.amount,
    seenIntents: [...state.seenIntents, req.intentId],
    failClosed: state.failClosed,
  };
}

export function setFailClosed(state: ShieldState, value: boolean): ShieldState {
  return { ...state, failClosed: value };
}
