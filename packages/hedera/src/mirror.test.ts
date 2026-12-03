import { test } from "node:test";
import assert from "node:assert/strict";
import { hbarReceivedBy, toMirrorTxId, type MirrorTransaction } from "./index.ts";

test("toMirrorTxId converts the SDK form and leaves the mirror form unchanged", () => {
  assert.equal(toMirrorTxId("0.0.5@1796340425.673344551"), "0.0.5-1796340425-673344551");
  assert.equal(toMirrorTxId("0.0.7162784-1796340425-673344551"), "0.0.7162784-1796340425-673344551");
});

// The S1 x402 settlement: payer 0.0.11703392 -1000000, seller 0.0.11720419 +1000000, facilitator pays the fee.
const s1: MirrorTransaction = {
  id: "0.0.7162784-1796340425-673344551",
  result: "SUCCESS",
  chargedFeeTinybar: 394054,
  consensusTimestamp: "1796340425.673344551",
  transfers: [
    { account: "0.0.11703392", amountTinybar: -1_000_000 },
    { account: "0.0.11720419", amountTinybar: 1_000_000 },
    { account: "0.0.7162784", amountTinybar: -394_054 },
  ],
};

test("hbarReceivedBy sums the account's transfers in HBAR", () => {
  assert.equal(hbarReceivedBy(s1, "0.0.11720419"), 0.01);
  assert.equal(hbarReceivedBy(s1, "0.0.11703392"), -0.01);
  assert.equal(hbarReceivedBy(s1, "0.0.999999"), 0);
});
