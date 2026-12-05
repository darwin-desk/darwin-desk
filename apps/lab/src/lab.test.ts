import assert from "node:assert/strict";
import { test } from "node:test";
import type { PricePoint } from "@darwin/hedera";
import { CONTROL_GENOME, FLOW_GENOME } from "@darwin/fleet";
import { Genome } from "@darwin/shared";
import { aggregate, meanCi, randomGenome, runFleet, seededRandom } from "./lab.ts";

// A trending, noisy series long enough for agents to resolve signals, earn and breed.
function syntheticSeries(hours: number): PricePoint[] {
  const rand = seededRandom(42);
  let price = 5;
  return Array.from({ length: hours }, (_, i) => {
    price *= 1 + 0.004 * Math.sin(i / 30) + (rand() - 0.5) * 0.004;
    return { ts: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(), block: i, saucePerHbar: price, hbarPerSauce: 1 / price };
  });
}

const series = syntheticSeries(1500);

test("the same seed gives the same run", () => {
  for (const kind of ["evolved", "static", "random"] as const) {
    assert.deepEqual(runFleet(kind, 7, series), runFleet(kind, 7, series));
  }
});

test("a different seed changes the buyers' draws", () => {
  assert.notDeepEqual(runFleet("evolved", 1, series).series, runFleet("evolved", 2, series).series);
});

test("the static fleet never changes a genome, even across births", () => {
  const founders = [FLOW_GENOME, CONTROL_GENOME];
  for (const seed of [1, 2, 3]) {
    const run = runFleet("static", seed, series);
    assert.ok(run.summary.births > 0, "the check needs at least one birth");
    for (const agent of run.agents) assert.ok(founders.some((g) => JSON.stringify(g) === JSON.stringify(agent.genome)));
  }
});

test("an evolved child differs from its parent in at most one gene", () => {
  const run = runFleet("evolved", 3, series);
  assert.ok(run.summary.births > 0);
  const byEns = new Map(run.agents.map((a) => [`${a.name}.darwin.eth`, a.genome]));
  for (const child of run.agents.filter((a) => a.parent !== null)) {
    const parent = byEns.get(child.parent!)!;
    const changed = (Object.keys(parent) as (keyof Genome)[]).filter((k) => parent[k] !== child.genome[k]);
    assert.ok(changed.length <= 1, `${child.name} changed ${changed.join(", ")}`);
  }
});

test("random genomes stay inside the schema and mutation bounds", () => {
  const rand = seededRandom(5);
  for (let i = 0; i < 500; i++) {
    const g = Genome.parse(randomGenome(rand));
    assert.ok(g.horizonMinutes >= 60 && g.horizonMinutes <= 720 && g.horizonMinutes % 60 === 0);
    assert.ok(g.dataFrequencyMinutes >= 5 && g.dataFrequencyMinutes <= 60);
    assert.ok(g.priceStep >= 0.01 && g.priceStep <= 0.5);
    assert.ok(g.confidenceThreshold >= 0.4 && g.confidenceThreshold <= 0.9);
  }
});

test("meanCi uses the t interval and aggregate keeps one point per sample", () => {
  const ci = meanCi([1, 2, 3, 4]);
  assert.equal(ci.mean, 2.5);
  assert.ok(Math.abs(ci.high - (2.5 + 3.182 * (Math.sqrt(5 / 3) / 2))) < 1e-6);
  const runs = [1, 2].map((seed) => runFleet("random", seed, series));
  assert.equal(aggregate(runs).series.length, runs[0]!.series.length);
});
