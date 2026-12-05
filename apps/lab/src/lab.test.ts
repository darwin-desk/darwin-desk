import assert from "node:assert/strict";
import { test } from "node:test";
import type { PricePoint } from "@darwin/hedera";
import { CONTROL_GENOME, FLOW_GENOME } from "@darwin/fleet";
import { computeFitness, planEvolutionGeneration } from "@darwin/runway";
import { AgentRecord, Genome } from "@darwin/shared";
import { aggregate, evolutionCandidate, LAB, meanCi, randomGenome, runFleet, seededRandom } from "./lab.ts";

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

test("internal revenue never enters fitness", () => {
  const stats = (name: string, internalRevenue: number) => ({
    record: AgentRecord.parse({
      name,
      ensName: `${name}.darwin.eth`,
      role: "signal",
      hederaAccountId: "0.0.1001",
      status: "alive",
      generation: 0,
      parent: null,
      genome: FLOW_GENOME,
      mode: "BALANCED",
      price: 0.01,
    }),
    balance: 2,
    externalRevenue: 0.3,
    internalRevenue,
    costs: 0.1,
    sales: 40,
    resolved: 25,
    brierSum: 25 * 0.3,
    periodsActive: 3,
    lowestStreak: 0,
  });
  const poor = evolutionCandidate(stats("poor", 0));
  const rich = evolutionCandidate(stats("rich", 50));
  assert.equal(rich.summary.revenue.INTERNAL, 50);
  assert.ok(Math.abs(rich.summary.netProfit - 50.2) < 1e-9, "internal revenue still counts in netProfit");
  const plan = planEvolutionGeneration({ candidates: [poor, rich], parentDomain: "darwin.eth", availablePoolCount: 0 });
  assert.equal(plan.fitnessByAgent.rich, plan.fitnessByAgent.poor);
  assert.equal(plan.fitnessByAgent.rich, computeFitness({ summary: poor.summary, brier: 0.3 }));
  assert.equal(plan.fitnessByAgent.rich, Number((0.3 - 0.1 + (1 - 0.3)).toFixed(6)));
});

test("trader purchases are internal: they fund agents but stay out of the net ledger", () => {
  const run = runFleet("static", 1, series);
  assert.ok(run.summary.internalRevenue > 0, "the trader should have bought");
  assert.ok(Math.abs(run.summary.netLedger - (run.summary.externalRevenue - run.summary.costs)) < 1e-5);
  const control = run.agents.find((a) => a.name === "control")!;
  assert.equal(control.internalRevenue, 0, "the control agent fails the trader's claim check");
});

test("every paid fresh check costs the live 0.01 HBAR and counts in costs", () => {
  const run = runFleet("evolved", 2, series);
  assert.ok(run.summary.freshChecks > 0);
  assert.ok(run.summary.costs >= run.summary.freshChecks * LAB.freshCheckHbar - 1e-9);
});
