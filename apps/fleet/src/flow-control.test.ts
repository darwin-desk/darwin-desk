import assert from "node:assert/strict";
import test from "node:test";
import { compareClaims } from "@darwin/ens";
import { SAUCE_WHBAR_POOL } from "@darwin/hedera";
import {
  buildControlPrompt,
  buildFlowPrompt,
  CONTROL_FIXED_PRICE,
  CONTROL_GENOME,
  CONTROL_INFLATED_CLAIM,
  FLOW_GENOME,
  inflatedClaimForControl,
  modelForTier,
  SAUCE_TOKEN_MAINNET,
  summarizePoolFlow,
  WHBAR_TOKEN_MAINNET,
} from "./index.ts";

test("summarizePoolFlow aggregates mainnet SAUCE/WHBAR pool transfers and skips failed/unrelated txs", () => {
  const summary = summarizePoolFlow([
    {
      consensus_timestamp: "1796342649.627545108",
      result: "SUCCESS",
      token_transfers: [
        { token_id: WHBAR_TOKEN_MAINNET, account: SAUCE_WHBAR_POOL, amount: -250_000_000_000 }, // -2500 WHBAR
        { token_id: SAUCE_TOKEN_MAINNET, account: SAUCE_WHBAR_POOL, amount: 16_000_000_000 }, // +16000 SAUCE
        { token_id: WHBAR_TOKEN_MAINNET, account: "0.0.999999", amount: 250_000_000_000 }, // unrelated account
      ],
    },
    {
      consensus_timestamp: "1796342233.019138948",
      result: "SUCCESS",
      token_transfers: [
        { token_id: WHBAR_TOKEN_MAINNET, account: SAUCE_WHBAR_POOL, amount: 50_000_000_000 }, // +500 WHBAR
        { token_id: SAUCE_TOKEN_MAINNET, account: SAUCE_WHBAR_POOL, amount: -3_200_000_000 }, // -3200 SAUCE
      ],
    },
    {
      consensus_timestamp: "1796342100.000000000",
      result: "CONTRACT_REVERT_EXECUTED",
      token_transfers: [{ token_id: WHBAR_TOKEN_MAINNET, account: SAUCE_WHBAR_POOL, amount: 999_999_000_000 }],
    },
  ]);

  assert.equal(summary.txCount, 2);
  assert.equal(summary.netWhbarIn, -2000);
  assert.equal(summary.netSauceIn, 12800);
  assert.equal(summary.grossWhbarVolume, 3000);
  assert.equal(summary.grossSauceVolume, 19200);
  assert.equal(summary.largestWhbarTransfer, 2500);
  assert.ok(summary.oldestTs && summary.newestTs && summary.oldestTs < summary.newestTs);
});

test("buildFlowPrompt embeds reserve prices, pool flow stats and genome horizon", () => {
  const prompt = buildFlowPrompt(
    [
      { ts: "2026-12-04T00:00:00.000Z", block: 1, saucePerHbar: 6.5, hbarPerSauce: 0.1538 },
      { ts: "2026-12-04T01:00:00.000Z", block: 2, saucePerHbar: 6.63, hbarPerSauce: 0.1508 },
    ],
    summarizePoolFlow([]),
    FLOW_GENOME,
  );
  assert.match(prompt, /flow/);
  assert.match(prompt, /2\.00% over window/);
  assert.match(prompt, /Net WHBAR into pool/);
  assert.match(prompt, /at most 360/);
});

test("control agent uses expensive model, fixed low price, and an inflated claim rejected by T08", () => {
  assert.equal(CONTROL_GENOME.modelTier, "strong");
  assert.equal(CONTROL_GENOME.pricePolicy, "fixed");
  assert.ok(CONTROL_FIXED_PRICE < 0.01);
  assert.notEqual(modelForTier("strong"), modelForTier("cheap"));

  const actual = { netPnl: -1.2, accuracy: 0.41, runwayCalls: 12, externalBuyers: 1 };
  const inflated = inflatedClaimForControl(actual);
  assert.deepEqual(inflated, CONTROL_INFLATED_CLAIM);
  assert.equal(compareClaims(inflated, actual).status, "VERIFY_FAILED");

  // Even if actual profit were already high, inflatedClaimForControl still exceeds tolerance.
  const highActual = { netPnl: 10, accuracy: 0.85, runwayCalls: 200, externalBuyers: 20 };
  assert.equal(compareClaims(inflatedClaimForControl(highActual), highActual).status, "VERIFY_FAILED");

  const prompt = buildControlPrompt(
    [{ ts: "2026-12-04T00:00:00.000Z", block: 1, saucePerHbar: 6.5, hbarPerSauce: 0.1538 }],
    CONTROL_GENOME,
  );
  assert.match(prompt, /control/);
  assert.match(prompt, /at most 360/);
});
