// How a resolved signal is scored. The resolver publishes `correct` and `brier`,
// but every reader re-scores from the recorded `direction`, `confidence` and
// `change`, so resolutions published under an older band count by this rule.

import type { SignalDirection } from "./schemas.ts";

// |change| within the band counts as "no move": HOLD is correct inside it,
// BUY and SELL need a move beyond it. Hourly SAUCE/HBAR moves are a few
// hundredths to tenths of a percent (median 0.14 %), so the band only
// separates a flat hour from a move.
export const HOLD_BAND = 0.0002;

// Higher SAUCE per HBAR means a stronger HBAR, as in the fleet's prompt.
export function isCorrect(direction: SignalDirection, change: number): boolean {
  if (direction === "BUY") return change > HOLD_BAND;
  if (direction === "SELL") return change < -HOLD_BAND;
  return Math.abs(change) <= HOLD_BAND;
}

export function brierScore(confidence: number, correct: boolean): number {
  return (confidence - (correct ? 1 : 0)) ** 2;
}
