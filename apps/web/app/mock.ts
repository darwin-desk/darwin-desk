// Mock data for the parts of the panel the API does not serve yet (SPEC.md §8). Numbers follow the
// core scenario in SPEC.md §2; ids and transactions are placeholders, not on-chain.
import type { TraderDecision } from "@darwin/shared";

const claimed = { netPnl: 5, accuracy: 0.8, runwayCalls: 120, externalBuyers: 4 };
const recomputed = { netPnl: -1.2, accuracy: 0.41, runwayCalls: 9, externalBuyers: 0 };

// The same seller and claim, seen by both buyers.
export const naiveDecision: TraderDecision = {
  id: "dec_naive_1",
  ts: "2026-12-05T14:20:00.000Z",
  action: "BUY_SIGNAL",
  seller: "control.darwin.eth",
  rationaleHash: null,
  signalsUsed: [],
  claimCheck: null,
  txId: "0.0.6001@1796380800.000000001",
};

export const darwinDecision: TraderDecision = {
  id: "dec_darwin_1",
  ts: "2026-12-05T14:20:02.000Z",
  action: "VERIFY_FAILED",
  seller: "control.darwin.eth",
  rationaleHash: null,
  signalsUsed: [],
  claimCheck: { status: "VERIFY_FAILED", claimed, recomputed, tolerance: 0.05 },
  txId: null,
};

export const naivePaid = 0.2;
