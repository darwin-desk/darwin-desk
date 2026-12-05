import assert from "node:assert/strict";
import test from "node:test";
import { createGuardrailState, evaluateGuardrails } from "./guardrails.ts";
import { ruleBasedProposal, type CombinedSignalSummary } from "./policy.ts";
import { createTradeProposer, GUARDRAILS, sellerBetasFromResolutions } from "./run.ts";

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

test("the runner sizes trades up to MAX_POSITION_HBAR and sends 0.5-1 HBAR to the panel", async () => {
  const combined: CombinedSignalSummary = {
    direction: "BUY",
    score: 0.8,
    edge: 0.6,
    weightedConfidence: 0.75,
    signalCount: 1,
  };
  const geminiProposing = (amountHbar: number) =>
    createTradeProposer({
      geminiApiKey: "fake-key",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        action: "TRADE",
                        direction: "HBAR_TO_SAUCE",
                        amountHbar,
                        confidence: 0.8,
                        rationale: "test",
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        ),
    });

  // Not cut to the 0.5 HBAR approval threshold any more; still capped at the position limit.
  assert.equal((await geminiProposing(0.8)(combined, [])).amountHbar, 0.8);
  assert.equal((await geminiProposing(3)(combined, [])).amountHbar, GUARDRAILS.maxPositionHbar);

  const verdict = (amountHbar: number) =>
    evaluateGuardrails({
      proposalId: "prop_size",
      amountHbar,
      edge: 0.6,
      slippageBps: 10,
      config: GUARDRAILS,
      state: createGuardrailState(),
    }).status;
  assert.equal(verdict(0.8), "NEEDS_APPROVAL");
  assert.equal(verdict(GUARDRAILS.maxPositionHbar), "NEEDS_APPROVAL");
  assert.equal(verdict(GUARDRAILS.approvalThresholdHbar), "ALLOW");
});
