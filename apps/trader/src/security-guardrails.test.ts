import { test } from "node:test";
import assert from "node:assert/strict";
import { APPROVAL_TTL_MS, type PendingTrade } from "@darwin/shared";
import {
  approveProposal,
  createGuardrailState,
  evaluateGuardrails,
  reviewPending,
  setEmergencyStop,
  type GuardrailConfig,
} from "./guardrails.ts";

// The live values from run.ts GUARDRAILS.
const config: GuardrailConfig = {
  maxPositionHbar: 1,
  dailyLossLimitHbar: 2,
  minEdge: 0.2,
  maxSlippageBps: 200,
  approvalThresholdHbar: 0.5,
  emergencyStop: false,
};
const now = new Date("2026-12-05T20:00:00.000Z");
const base = { proposalId: "prop_1", amountHbar: 0.3, edge: 0.4, slippageBps: 50, config, now };

test("SEC-07: a NaN edge is blocked, not treated as above the minimum", () => {
  const verdict = evaluateGuardrails({ ...base, edge: Number.NaN, state: createGuardrailState(now) });
  assert.equal(verdict.status, "BLOCKED");
});

test("SEC-07: a NaN slippage is blocked, not treated as within the limit", () => {
  const verdict = evaluateGuardrails({ ...base, slippageBps: Number.NaN, state: createGuardrailState(now) });
  assert.equal(verdict.status, "BLOCKED");
});

test("guardrails: up to 0.5 HBAR trades alone, above it waits for the panel, above 1 HBAR is refused", () => {
  const state = createGuardrailState(now);
  assert.equal(evaluateGuardrails({ ...base, amountHbar: 0.5, state }).status, "ALLOW");
  assert.equal(evaluateGuardrails({ ...base, amountHbar: 0.5000001, state }).status, "NEEDS_APPROVAL");
  assert.equal(evaluateGuardrails({ ...base, amountHbar: 1.0000001, state }).status, "BLOCKED");
  // Approval does not lift the position limit.
  const approved = approveProposal(state, "prop_1");
  assert.equal(evaluateGuardrails({ ...base, amountHbar: 1.5, state: approved }).status, "BLOCKED");
  assert.equal(evaluateGuardrails({ ...base, amountHbar: 0.8, state: approved }).status, "ALLOW");
});

test("guardrails: zero, negative, NaN and infinite amounts are refused", () => {
  const state = approveProposal(createGuardrailState(now), "prop_1");
  for (const amountHbar of [0, -0.3, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(evaluateGuardrails({ ...base, amountHbar, state }).status, "BLOCKED", `amount ${amountHbar}`);
  }
});

test("guardrails: emergency stop blocks even an approved trade within limits", () => {
  const state = setEmergencyStop(approveProposal(createGuardrailState(now), "prop_1"), true);
  const verdict = evaluateGuardrails({ ...base, amountHbar: 0.8, state });
  assert.equal(verdict.status, "BLOCKED");
  assert.equal(verdict.status === "BLOCKED" && verdict.reason, "EMERGENCY_STOP");
});

test("guardrails: an approval for one proposal does not unlock another", () => {
  const state = approveProposal(createGuardrailState(now), "prop_other");
  assert.equal(evaluateGuardrails({ ...base, amountHbar: 0.8, state }).status, "NEEDS_APPROVAL");
});

test("reviewPending: approvals and unapproved proposals lapse after the TTL", () => {
  const pending = (proposalId: string, createdAt: Date): PendingTrade => ({
    proposalId,
    amountHbar: 0.8,
    direction: "HBAR_TO_SAUCE",
    edge: 0.4,
    rationale: "test",
    signalsUsed: [],
    createdAt: createdAt.toISOString(),
  });
  const old = new Date(now.getTime() - APPROVAL_TTL_MS - 1);
  const review = reviewPending(
    {
      emergencyStop: false,
      approvals: [{ proposalId: "approved_old", approvedAt: old.toISOString() }],
      pending: [pending("approved_old", old), pending("unapproved_old", old), pending("fresh", now)],
    },
    now,
  );
  assert.equal(review.approved, null);
  assert.deepEqual(review.expiredApprovals.map((p) => p.proposalId), ["approved_old"]);
  assert.deepEqual(review.expiredPending.map((p) => p.proposalId), ["unapproved_old"]);
  assert.deepEqual(review.live.map((p) => p.proposalId), ["fresh"]);
});
