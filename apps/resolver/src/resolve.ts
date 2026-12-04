// Pure resolution logic: expiry, the correctness rule against the realized
// price move, Brier scoring and the resolution record itself. No I/O, no
// clocks, no network — run.ts does the wiring.

import { createHash } from "node:crypto";
import {
  Resolution,
  type Resolution as ResolutionType,
  type Signal,
  type SignalCommitment,
  type SignalDirection,
} from "@darwin/shared";

// |change| within the band counts as "no move": HOLD is correct inside it,
// BUY and SELL need a move beyond it.
// 0.2 %: hourly moves on the SaucerSwap V1 pool are often a few tenths of a percent.
export const HOLD_BAND = 0.002;

// Must match signalHash in apps/fleet/src/signal.ts and apps/api/src/pricing.ts:
// the resolver recomputes the hash the fleet committed to the signals topic.
export function signalHash(signal: Signal): string {
  return createHash("sha256").update(JSON.stringify(signal)).digest("hex");
}

export function expiresAt(signal: Signal): Date {
  return new Date(new Date(signal.createdAt).getTime() + signal.horizonMinutes * 60_000);
}

export function isDue(signal: Signal, now: Date): boolean {
  return now.getTime() >= expiresAt(signal).getTime();
}

// Higher SAUCE per HBAR means a stronger HBAR, as in the fleet's prompt.
export function isCorrect(direction: SignalDirection, change: number): boolean {
  if (direction === "BUY") return change > HOLD_BAND;
  if (direction === "SELL") return change < -HOLD_BAND;
  return Math.abs(change) <= HOLD_BAND;
}

export function brierScore(confidence: number, correct: boolean): number {
  return (confidence - (correct ? 1 : 0)) ** 2;
}

export function buildResolution(input: {
  signal: Signal;
  hash: string;
  priceAtSignal: number;
  priceAtExpiry: number;
  committed: boolean;
  resolvedAt: Date;
}): ResolutionType {
  const change = input.priceAtExpiry / input.priceAtSignal - 1;
  const correct = isCorrect(input.signal.direction, change);
  return Resolution.parse({
    hash: input.hash,
    agent: input.signal.agent,
    direction: input.signal.direction,
    confidence: input.signal.confidence,
    createdAt: input.signal.createdAt,
    expiresAt: expiresAt(input.signal).toISOString(),
    priceAtSignal: input.priceAtSignal,
    priceAtExpiry: input.priceAtExpiry,
    change,
    correct,
    brier: brierScore(input.signal.confidence, correct),
    committed: input.committed,
    resolvedAt: input.resolvedAt.toISOString(),
  });
}

// True when the signal's own hash was committed to the signals topic no later
// than its expiry; an uncommitted or late commitment resolves as
// committed: false and is excluded from fitness (SPEC.md §4.3).
export function isPreCommitted(
  commitment: SignalCommitment | undefined,
  consensusTimestamp: string | undefined,
  signal: Signal,
): boolean {
  if (!commitment || consensusTimestamp === undefined || commitment.hash !== signalHash(signal)) return false;
  // Mirror REST consensus timestamps are "seconds.nanoseconds"; ISO strings parse too.
  const hedera = /^(\d+)\.(\d+)$/.exec(consensusTimestamp);
  const consensusMs = hedera
    ? Number(hedera[1]) * 1000 + Math.floor(Number(hedera[2]) / 1e6)
    : Date.parse(consensusTimestamp);
  if (Number.isNaN(consensusMs)) throw new Error(`unparsable consensus timestamp: ${consensusTimestamp}`);
  return consensusMs <= expiresAt(signal).getTime();
}
