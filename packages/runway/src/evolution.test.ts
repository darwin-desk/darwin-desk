import assert from "node:assert/strict";
import test from "node:test";
import { AgentRecord, LineageEvent, type Genome, type LineageEvent as LineageEventType } from "@darwin/shared";
import {
  computeFitness,
  executeEvolutionCycle,
  mutateGenome,
  planEvolutionGeneration,
  type EvolutionCandidate,
  type RevenueSummary,
} from "./index.ts";

const baseGenome: Genome = {
  pricePolicy: "demand",
  priceStep: 0.1,
  modelTier: "cheap",
  dataFrequencyMinutes: 15,
  dataSource: "free",
  lowThreshold: 10,
  surplusThreshold: 5,
  targetMargin: 0.2,
  horizonMinutes: 15,
  confidenceThreshold: 0.55,
};

function makeSummary(overrides: Partial<RevenueSummary> = {}): RevenueSummary {
  const externalRevenue = overrides.externalRevenue ?? 0;
  const reciprocalNet = overrides.reciprocalNet ?? 0;
  const costs = overrides.costs ?? 0;
  return {
    revenue: overrides.revenue ?? { EXTERNAL: externalRevenue, RECIPROCAL: reciprocalNet, INTERNAL: 0 },
    costs,
    reciprocalCosts: overrides.reciprocalCosts ?? 0,
    netProfit: overrides.netProfit ?? externalRevenue + reciprocalNet - costs,
    externalRevenue,
    reciprocalNet,
    sales: overrides.sales ?? 5,
  };
}

function makeCandidate(
  name: string,
  overrides: Partial<EvolutionCandidate> & { mode?: "SURVIVAL" | "BALANCED" | "SURPLUS"; generation?: number } = {},
): EvolutionCandidate {
  const record = AgentRecord.parse({
    name,
    ensName: `${name}.darwin.eth`,
    role: name === "control" ? "control" : "signal",
    hederaAccountId: "0.0.5001",
    status: "alive",
    generation: overrides.generation ?? 0,
    parent: null,
    genome: baseGenome,
    mode: overrides.mode ?? "BALANCED",
    price: 0.05,
  });
  return {
    record,
    balanceHbar: overrides.balanceHbar ?? 2,
    summary: overrides.summary ?? makeSummary({ externalRevenue: 1, costs: 0.2 }),
    brier: overrides.brier ?? 0.2,
    periodsActive: overrides.periodsActive ?? 3,
    resolvedSignals: overrides.resolvedSignals ?? 25,
    consecutiveLowestPeriods: overrides.consecutiveLowestPeriods ?? 0,
  };
}

test("computeFitness follows F = (G_ext + G_recip_net) - T_cost + lambda*(1 - Brier) and ignores internal revenue", () => {
  const withoutInternal = computeFitness({
    summary: makeSummary({ externalRevenue: 2, reciprocalNet: 0.5, costs: 1 }),
    brier: 0.25,
    lambda: 1,
  });
  // (2 + 0.5) - 1 + 1 * (1 - 0.25) = 2.25
  assert.equal(withoutInternal, 2.25);

  const withHugeInternal = computeFitness({
    summary: makeSummary({
      externalRevenue: 2,
      reciprocalNet: 0.5,
      costs: 1,
      revenue: { EXTERNAL: 2, RECIPROCAL: 0.5, INTERNAL: 999 },
    }),
    brier: 0.25,
    lambda: 1,
  });
  assert.equal(withHugeInternal, 2.25);
});

test("mutateGenome changes exactly one gene within bounds without mutating parent", () => {
  const beforeCopy = { ...baseGenome };
  for (const gene of Object.keys(baseGenome) as (keyof Genome)[]) {
    const mutated = mutateGenome(baseGenome, { gene, random: () => 0.75 });
    assert.equal(mutated.gene, gene);
    assert.notEqual(mutated.after, mutated.before);
    const changedKeys = (Object.keys(baseGenome) as (keyof Genome)[]).filter(
      (k) => mutated.genome[k] !== baseGenome[k],
    );
    assert.deepEqual(changedKeys, [gene]);
  }
  assert.deepEqual(baseGenome, beforeCopy);
});

test("planEvolutionGeneration retires low-balance and 2-period lowest-fitness agents, and spawns from best SURPLUS parent", () => {
  const broke = makeCandidate("broke", { balanceHbar: 0.01 });
  const weakControl = makeCandidate("control", {
    balanceHbar: 1,
    summary: makeSummary({ externalRevenue: 0, costs: 2 }),
    brier: 0.6,
    periodsActive: 3,
    resolvedSignals: 25,
    consecutiveLowestPeriods: 1, // 2nd consecutive lowest period -> retire
  });
  const healthy = makeCandidate("news", {
    mode: "SURPLUS",
    balanceHbar: 8,
    summary: makeSummary({ externalRevenue: 4, costs: 0.5 }),
    brier: 0.15,
  });
  const youngWeak = makeCandidate("young", {
    summary: makeSummary({ externalRevenue: 0, costs: 5 }),
    brier: 0.9,
    periodsActive: 1, // below min 2 periods -> protected from fitness retirement
    resolvedSignals: 5,
    consecutiveLowestPeriods: 2,
  });

  const plan = planEvolutionGeneration({
    candidates: [broke, weakControl, healthy, youngWeak],
    parentDomain: "darwin.eth",
    availablePoolCount: 2,
    gene: "targetMargin",
    random: () => 0.75,
    now: new Date("2026-12-04T05:00:00Z"),
  });

  assert.deepEqual(
    plan.retirements.map((r) => r.agent.name).sort(),
    ["broke", "control"],
  );
  assert.ok(plan.birth);
  assert.equal(plan.birth.parent.name, "news");
  assert.equal(plan.birth.childLabel, "news-g1");
  assert.equal(plan.birth.childEnsName, "news-g1.darwin.eth");
  assert.equal(plan.birth.generation, 1);
  assert.equal(plan.birth.mutation.gene, "targetMargin");
  assert.equal(plan.rejectedBirth, null);
});

test("planEvolutionGeneration enforces fleet cap (5) and empty account pool via BIRTH_REJECTED", () => {
  const fiveAgents = [1, 2, 3, 4, 5].map((n) =>
    makeCandidate(`agent${n}`, { mode: n === 1 ? "SURPLUS" : "BALANCED" }),
  );
  const capped = planEvolutionGeneration({
    candidates: fiveAgents,
    parentDomain: "darwin.eth",
    availablePoolCount: 3,
    now: new Date("2026-12-04T05:00:00Z"),
  });
  assert.equal(capped.birth, null);
  assert.equal(capped.rejectedBirth?.type, "BIRTH_REJECTED");
  assert.match(capped.rejectedBirth?.reason ?? "", /fleet cap/);

  const noPool = planEvolutionGeneration({
    candidates: [makeCandidate("news", { mode: "SURPLUS" })],
    parentDomain: "darwin.eth",
    availablePoolCount: 0,
    now: new Date("2026-12-04T05:00:00Z"),
  });
  assert.equal(noPool.birth, null);
  assert.equal(noPool.rejectedBirth?.type, "BIRTH_REJECTED");
  assert.match(noPool.rejectedBirth?.reason ?? "", /account pool/);
});

test("executeEvolutionCycle sweeps retired funds, updates ENS, allocates pool account, and publishes lineage events", async () => {
  const plan = planEvolutionGeneration({
    candidates: [
      makeCandidate("control", { balanceHbar: 0.02 }),
      makeCandidate("news", { mode: "SURPLUS", summary: makeSummary({ externalRevenue: 5, costs: 0.5 }) }),
    ],
    parentDomain: "darwin.eth",
    availablePoolCount: 1,
    gene: "horizonMinutes",
    random: () => 0.8,
    now: new Date("2026-12-04T05:00:00Z"),
  });

  const swept: string[] = [];
  const retiredEns: string[] = [];
  const createdEns: string[] = [];
  const lineage: LineageEventType[] = [];

  const result = await executeEvolutionCycle({
    plan,
    treasuryAccountId: "0.0.9999",
    now: () => new Date("2026-12-04T05:00:00Z"),
    sweepFunds: async (agent) => {
      swept.push(agent.name);
      return "0.0.9999@1.0";
    },
    markEnsRetired: async (ensName) => {
      retiredEns.push(ensName);
      return "0xretire";
    },
    allocateAccount: async () => ({
      accountId: "0.0.7777",
      privateKey: "11".repeat(32),
      evmAddress: `0x${"11".repeat(20)}`,
    }),
    createChildLedgerTopic: async () => "0.0.8888",
    publishEnsChild: async (child) => {
      createdEns.push(child.ensName);
      return "0xbirth";
    },
    publishLineage: async (event) => {
      lineage.push(LineageEvent.parse(event));
      return { sequenceNumber: lineage.length, txId: `0.0.9999@${lineage.length}.0` };
    },
  });

  assert.deepEqual(swept, ["control"]);
  assert.deepEqual(retiredEns, ["control.darwin.eth"]);
  assert.deepEqual(createdEns, ["news-g1.darwin.eth"]);
  assert.equal(result.retirements.length, 1);
  assert.equal(result.birth?.record.name, "news-g1");
  assert.equal(result.birth?.record.hederaAccountId, "0.0.7777");
  assert.equal(result.birth?.ledgerTopicId, "0.0.8888");
  assert.deepEqual(
    lineage.map((e) => e.type),
    ["RETIREMENT", "BIRTH"],
  );
});

test("planEvolutionGeneration never lets fitness retirements shrink the fleet below MIN_FLEET", () => {
  const lowest = makeCandidate("control", { periodsActive: 3, resolvedSignals: 30, consecutiveLowestPeriods: 1, brier: 0.9 });
  const other = makeCandidate("news", { periodsActive: 3, resolvedSignals: 30, brier: 0.1 });
  const plan = planEvolutionGeneration({ candidates: [lowest, other], parentDomain: "darwin.eth", availablePoolCount: 5, now: new Date("2026-12-05T12:00:00Z") });
  assert.equal(plan.lowestEligibleAgent, "control");
  assert.deepEqual(plan.retirements, []);
  // A broke agent still retires: it cannot pay for anything.
  const broke = makeCandidate("news", { balanceHbar: 0.01 });
  const brokePlan = planEvolutionGeneration({ candidates: [lowest, broke], parentDomain: "darwin.eth", availablePoolCount: 5, now: new Date("2026-12-05T12:00:00Z") });
  assert.deepEqual(brokePlan.retirements.map((r) => r.agent.name), ["news"]);
});
