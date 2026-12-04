import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Signal, type Genome } from "@darwin/shared";
import { buildPrompt, parseHeadlines, ruleSignal, signalHash, toLlmSignal, toSignal } from "./signal.ts";

const genome: Genome = {
  pricePolicy: "demand",
  priceStep: 0.1,
  modelTier: "cheap",
  dataFrequencyMinutes: 5,
  dataSource: "free",
  lowThreshold: 10,
  surplusThreshold: 5,
  targetMargin: 0.2,
  horizonMinutes: 15,
  confidenceThreshold: 0.55,
};

const valid = { direction: "BUY", confidence: 0.6, horizonMinutes: 10, rationale: "HBAR trending up." };

test("parseHeadlines reads plain and CDATA titles, decodes entities, skips the channel title", () => {
  const xml = `<rss><channel><title>Feed</title>
    <item><title>Coinbase CEO&#39;s &amp; &quot;code red&quot;</title></item>
    <item><title><![CDATA[Hedera <news>]]></title></item>
    <item><title>third</title></item></channel></rss>`;
  assert.deepEqual(parseHeadlines(xml, 2), [`Coinbase CEO's & "code red"`, "Hedera <news>"]);
  assert.deepEqual(parseHeadlines("<rss></rss>", 5), []);
});

test("buildPrompt includes prices, headlines and the genome horizon", () => {
  const prompt = buildPrompt(
    [{ ts: "2026-12-04T00:00:00.000Z", block: 1, saucePerHbar: 6.56234, hbarPerSauce: 0.1524 }],
    ["Headline A"],
    genome,
  );
  assert.match(prompt, /2026-12-04T00:00:00.000Z 6.5623/);
  assert.match(prompt, /- Headline A/);
  assert.match(prompt, /at most 15/);
});

test("toLlmSignal clamps numbers to the schema and genome limits", () => {
  const signal = toLlmSignal({ ...valid, confidence: 1.4, horizonMinutes: 60.4, rationale: "x".repeat(600) }, genome);
  assert.equal(signal.confidence, 1);
  assert.equal(signal.horizonMinutes, 15);
  assert.equal(signal.rationale.length, 500);
  assert.equal(toLlmSignal({ ...valid, confidence: -0.2, horizonMinutes: 0 }, genome).confidence, 0);
  assert.equal(toLlmSignal({ ...valid, horizonMinutes: 0 }, genome).horizonMinutes, 15);
});

test("toLlmSignal rejects malformed output it cannot clamp", () => {
  assert.throws(() => toLlmSignal({ ...valid, direction: "MOON" }, genome));
  assert.throws(() => toLlmSignal({ ...valid, confidence: "high" }, genome));
  assert.throws(() => toLlmSignal({ ...valid, rationale: "" }, genome));
  assert.throws(() => toLlmSignal(null, genome));
});

test("the API's re-parse of the signal file yields the same hash", () => {
  const signal = toSignal("news", toLlmSignal(valid, genome), new Date("2026-12-04T00:00:00Z"));
  assert.deepEqual(signal, { ...valid, horizonMinutes: genome.horizonMinutes, agent: "news", pair: "HBAR/SAUCE", createdAt: "2026-12-04T00:00:00.000Z" });
  const served = Signal.parse(JSON.parse(JSON.stringify(signal)));
  const expected = createHash("sha256").update(JSON.stringify(served)).digest("hex");
  assert.equal(signalHash(signal), expected);
});

test("ruleSignal reads momentum with a no-move band", () => {
  const point = (saucePerHbar: number) => ({ ts: "2026-12-04T00:00:00.000Z", block: 1, saucePerHbar, hbarPerSauce: 1 / saucePerHbar });
  assert.equal(ruleSignal([point(6.5), point(6.6)], genome).direction, "BUY");
  assert.equal(ruleSignal([point(6.6), point(6.5)], genome).direction, "SELL");
  assert.equal(ruleSignal([point(6.5), point(6.5001)], genome).direction, "HOLD");
  assert.throws(() => ruleSignal([], genome));
});
