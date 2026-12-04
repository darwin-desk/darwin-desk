import assert from "node:assert/strict";
import test from "node:test";
import { ruleBasedProposal, type CombinedSignalSummary } from "./policy.ts";
import { createTradeProposer, sellerBetasFromResolutions } from "./run.ts";

test("sellerBetasFromResolutions counts wins and losses from committed resolutions only", () => {
  const betas = sellerBetasFromResolutions([
    { agent: "news", direction: "BUY", change: 0.001, committed: true },
    { agent: "news", direction: "SELL", change: -0.001, committed: true },
    { agent: "news", direction: "BUY", change: -0.001, committed: true },
    { agent: "news", direction: "BUY", change: 0.001, committed: false },
    { agent: "flow", direction: "HOLD", change: 0.001, committed: true },
    { agent: "uncommitted", direction: "BUY", change: 0.001, committed: false },
  ]);

  assert.deepEqual(betas.get("news"), { alpha: 4, beta: 2 });
  assert.deepEqual(betas.get("flow"), { alpha: 2, beta: 2 });
  assert.equal(betas.has("uncommitted"), false);
  assert.equal(sellerBetasFromResolutions([]).size, 0);
  // Known sellers without history start from the exploration prior.
  assert.deepEqual(sellerBetasFromResolutions([], ["control"]).get("control"), { alpha: 2, beta: 1 });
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

test("createTradeProposer falls back to ruleBasedProposal when Gemini errors", async () => {
  const combined: CombinedSignalSummary = {
    direction: "SELL",
    score: -0.7,
    edge: 0.5,
    weightedConfidence: 0.72,
    signalCount: 1,
  };
  const proposer = createTradeProposer({
    geminiApiKey: "fake-key",
    maxPositionHbar: 0.5,
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "quota exceeded" } }), { status: 429 }),
  });

  assert.deepEqual(await proposer(combined, []), ruleBasedProposal(combined, 0.5));
});
