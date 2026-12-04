import assert from "node:assert/strict";
import test from "node:test";
import { ruleBasedProposal, type CombinedSignalSummary } from "./policy.ts";
import { createTradeProposer, sellerBetasFromResolutions } from "./run.ts";

test("sellerBetasFromResolutions counts wins and losses from committed resolutions only", () => {
  const betas = sellerBetasFromResolutions([
    { agent: "news", correct: true, committed: true },
    { agent: "news", correct: true, committed: true },
    { agent: "news", correct: false, committed: true },
    { agent: "news", correct: true, committed: false },
    { agent: "flow", correct: false, committed: true },
    { agent: "uncommitted", correct: true, committed: false },
  ]);

  assert.deepEqual(betas.get("news"), { alpha: 3, beta: 2 });
  assert.deepEqual(betas.get("flow"), { alpha: 1, beta: 2 });
  assert.equal(betas.has("uncommitted"), false);
  assert.equal(sellerBetasFromResolutions([]).size, 0);
});

test("createTradeProposer uses ruleBasedProposal without a Gemini key and never fetches", async () => {
  const combined: CombinedSignalSummary = {
    direction: "BUY",
    score: 0.8,
    edge: 0.6,
    weightedConfidence: 0.75,
    signalCount: 1,
  };
  const proposer = createTradeProposer({
    maxPositionHbar: 1,
    fetchImpl: async () => {
      throw new Error("network must not be called without a Gemini key");
    },
  });

  assert.deepEqual(await proposer(combined, []), ruleBasedProposal(combined, 1));
});
