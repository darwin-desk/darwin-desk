import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Resolution, Signal, SignalCommitment } from "@darwin/shared";
import {
  HOLD_BAND,
  brierScore,
  buildResolution,
  expiresAt,
  isCorrect,
  isDue,
  isPreCommitted,
  signalHash,
} from "./resolve.ts";

const signal = Signal.parse({
  direction: "BUY",
  confidence: 0.7,
  horizonMinutes: 60,
  rationale: "upward momentum in the last three hourly candles",
  agent: "news",
  pair: "HBAR/SAUCE",
  createdAt: "2026-12-04T10:00:00.000Z",
});

test("expiresAt is createdAt plus the horizon; isDue compares against it", () => {
  assert.equal(expiresAt(signal).toISOString(), "2026-12-04T11:00:00.000Z");
  assert.equal(isDue(signal, new Date("2026-12-04T10:59:59.999Z")), false);
  assert.equal(isDue(signal, new Date("2026-12-04T11:00:00.000Z")), true);
});

test("isCorrect needs a move beyond the band for BUY and SELL, none for HOLD", () => {
  assert.equal(isCorrect("BUY", HOLD_BAND + 1e-9), true);
  assert.equal(isCorrect("BUY", HOLD_BAND), false);
  assert.equal(isCorrect("BUY", -1), false);
  assert.equal(isCorrect("SELL", -HOLD_BAND - 1e-9), true);
  assert.equal(isCorrect("SELL", -HOLD_BAND), false);
  assert.equal(isCorrect("SELL", 1), false);
  assert.equal(isCorrect("HOLD", HOLD_BAND), true);
  assert.equal(isCorrect("HOLD", -HOLD_BAND), true);
  assert.equal(isCorrect("HOLD", HOLD_BAND + 1e-9), false);
  assert.equal(isCorrect("HOLD", -HOLD_BAND - 1e-9), false);
});

test("brierScore squares the distance between confidence and outcome", () => {
  assert.ok(Math.abs(brierScore(0.8, true) - 0.04) < 1e-9);
  assert.ok(Math.abs(brierScore(0.8, false) - 0.64) < 1e-9);
  assert.equal(brierScore(1, true), 0);
  assert.equal(brierScore(0, false), 0);
});

test("buildResolution scores the realized move against the signal", () => {
  const resolution = buildResolution({
    signal,
    hash: signalHash(signal),
    priceAtSignal: 6.25,
    priceAtExpiry: 6.5,
    committed: true,
    resolvedAt: new Date("2026-12-04T11:00:01.000Z"),
  });
  assert.equal(Resolution.safeParse(resolution).success, true);
  assert.equal(resolution.agent, "news");
  assert.equal(resolution.expiresAt, "2026-12-04T11:00:00.000Z");
  assert.equal(resolution.change, 6.5 / 6.25 - 1);
  assert.equal(resolution.correct, true); // BUY and +4 % is beyond the band
  assert.ok(Math.abs(resolution.brier - 0.09) < 1e-9);
  assert.equal(resolution.committed, true);
  assert.equal(resolution.resolvedAt, "2026-12-04T11:00:01.000Z");
});

test("buildResolution marks a wrong call, and a flat move rewards HOLD", () => {
  const wrong = buildResolution({
    signal,
    hash: signalHash(signal),
    priceAtSignal: 6.25,
    priceAtExpiry: 6.0,
    committed: false,
    resolvedAt: new Date("2026-12-04T11:00:01.000Z"),
  });
  assert.equal(wrong.correct, false); // BUY but the price fell
  assert.ok(Math.abs(wrong.brier - 0.49) < 1e-9);
  assert.equal(wrong.committed, false);

  const hold = Signal.parse({ ...signal, direction: "HOLD" });
  const flat = buildResolution({
    signal: hold,
    hash: signalHash(hold),
    priceAtSignal: 6.25,
    priceAtExpiry: 6.25,
    committed: true,
    resolvedAt: new Date("2026-12-04T11:00:01.000Z"),
  });
  assert.equal(flat.change, 0);
  assert.equal(flat.correct, true);
  assert.ok(Math.abs(flat.brier - 0.09) < 1e-9);
});

const commitment = SignalCommitment.parse({
  hash: signalHash(signal),
  agent: "news",
  createdAt: "2026-12-04T10:00:00.000Z",
});

test("isPreCommitted requires the signal's own commitment, on time", () => {
  assert.equal(isPreCommitted(undefined, undefined, signal), false);
  assert.equal(isPreCommitted(commitment, undefined, signal), false);
  // Mirror REST consensus timestamps are "seconds.nanoseconds".
  const expirySeconds = expiresAt(signal).getTime() / 1000;
  assert.equal(isPreCommitted(commitment, `${expirySeconds}.000000000`, signal), true); // at expiry, still on time
  assert.equal(isPreCommitted(commitment, `${expirySeconds + 1}.000000000`, signal), false);
  assert.equal(isPreCommitted(commitment, "2026-12-04T10:59:00.000Z", signal), true); // ISO parses too
  assert.equal(isPreCommitted({ ...commitment, hash: "0".repeat(64) }, `${expirySeconds}.000000000`, signal), false);
});

test("signalHash is the sha256 of the JSON signal, as the fleet commits it", () => {
  const expected = createHash("sha256").update(JSON.stringify(signal)).digest("hex");
  assert.equal(signalHash(signal), expected);
  assert.match(expected, /^[0-9a-f]{64}$/);
});
