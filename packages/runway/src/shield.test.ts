import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkSpend,
  initialShieldState,
  recordSpend,
  setFailClosed,
} from "./shield.ts";
import type { SpendRequest } from "./shield.ts";

const policy = {
  perCallLimit: 0.5,
  dailyLimit: 2,
  allowedVendors: ["0.0.5001", "0.0.5002"],
};
const day = "2026-12-04";

const request = (over: Partial<SpendRequest> = {}): SpendRequest => ({
  intentId: "req_1",
  vendor: "0.0.5001",
  amount: 0.25,
  expectedBenefit: 0.75,
  ...over,
});

test("allows a spend within limits", () => {
  assert.deepEqual(checkSpend(policy, initialShieldState(day), request(), day), { decision: "ALLOW" });
  // A benefit exactly equal to the amount is still worth it.
  assert.deepEqual(
    checkSpend(policy, initialShieldState(day), request({ expectedBenefit: 0.25 }), day),
    { decision: "ALLOW" },
  );
});

test("a seen intent is a replay even when other rules would block it", () => {
  const state = recordSpend(initialShieldState(day), request(), day);
  const repeat = request({ vendor: "0.0.9999", amount: 99, expectedBenefit: 0 });
  assert.deepEqual(checkSpend(policy, state, repeat, day), { decision: "REPLAY" });
});

test("blocks everything while fail-closed after a mismatch", () => {
  const state = setFailClosed(initialShieldState(day), true);
  assert.deepEqual(checkSpend(policy, state, request(), day), {
    decision: "BLOCK",
    reason: "FAIL_CLOSED",
  });
});

test("blocks a vendor that is not allowlisted", () => {
  assert.deepEqual(checkSpend(policy, initialShieldState(day), request({ vendor: "0.0.9999" }), day), {
    decision: "BLOCK",
    reason: "VENDOR_NOT_ALLOWED",
  });
});

test("blocks a spend above the per-call limit", () => {
  assert.deepEqual(checkSpend(policy, initialShieldState(day), request({ amount: 0.75 }), day), {
    decision: "BLOCK",
    reason: "PER_CALL_LIMIT",
  });
});

test("blocks past the daily limit and resets the total on a new day", () => {
  const state = recordSpend(initialShieldState(day), request({ amount: 1.75 }), day);
  // Up to the limit is fine, over it is not (0.5 is under the per-call limit).
  assert.deepEqual(checkSpend(policy, state, request({ intentId: "req_2", amount: 0.25 }), day), {
    decision: "ALLOW",
  });
  assert.deepEqual(checkSpend(policy, state, request({ intentId: "req_2", amount: 0.5 }), day), {
    decision: "BLOCK",
    reason: "DAILY_LIMIT",
  });
  // The same spend on the next day is allowed: the daily total resets.
  assert.deepEqual(checkSpend(policy, state, request({ intentId: "req_2", amount: 0.5 }), "2026-12-05"), {
    decision: "ALLOW",
  });
  const rolled = recordSpend(state, request({ intentId: "req_2", amount: 0.5 }), "2026-12-05");
  assert.equal(rolled.day, "2026-12-05");
  assert.equal(rolled.spentToday, 0.5);
  assert.deepEqual(rolled.seenIntents, ["req_1", "req_2"]);
});

test("blocks a spend whose benefit is below the amount", () => {
  assert.deepEqual(checkSpend(policy, initialShieldState(day), request({ expectedBenefit: 0.249 }), day), {
    decision: "BLOCK",
    reason: "NOT_WORTH_IT",
  });
});

test("recordSpend and setFailClosed never mutate their input", () => {
  const state = recordSpend(initialShieldState(day), request(), day);
  const snapshot = { ...state, seenIntents: [...state.seenIntents] };
  recordSpend(state, request({ intentId: "req_2" }), day);
  recordSpend(state, request({ intentId: "req_3" }), "2026-12-05");
  setFailClosed(state, true);
  assert.deepEqual(state, snapshot);
});
