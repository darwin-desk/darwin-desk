import { test } from "node:test";
import assert from "node:assert/strict";
import type { Genome, LedgerEvent } from "@darwin/shared";
import {
  TINYBAR,
  buildBlockedCostEvent,
  buildCostEvent,
  buildSaleEvent,
} from "./ledger.ts";
import type { BlockedCostInput, CostInput, SaleInput } from "./ledger.ts";
import {
  COST_WINDOW,
  RUNWAY_CAP,
  averageCostPerCall,
  classifyCounterparty,
  expectedSales,
  fixedCostPerSale,
  ledgerPeriods,
  planForMode,
  repriceOnLoss,
  runwayCalls,
  selectMode,
  summarize,
  survivalPrice,
} from "./economics.ts";

const ts = "2026-12-04T12:00:00Z";

const genome: Genome = {
  pricePolicy: "balance",
  priceStep: 0.05,
  modelTier: "cheap",
  dataFrequencyMinutes: 30,
  dataSource: "x402",
  lowThreshold: 10,
  surplusThreshold: 0.5,
  targetMargin: 0.25,
  horizonMinutes: 60,
  confidenceThreshold: 0.5,
};

test("fixed cost per sale averages only the last six periods", () => {
  const ignored = { productionCost: 8, sales: 4 };
  const recent = Array.from({ length: COST_WINDOW }, () => ({ productionCost: 0.25, sales: 2 }));
  assert.equal(fixedCostPerSale([ignored, ignored, ...recent]), 0.125);
  // Fewer periods than the window are fine too.
  assert.equal(fixedCostPerSale(recent.slice(0, 2)), 0.125);
});

test("a window with no sales divides the cost by one", () => {
  assert.equal(fixedCostPerSale([{ productionCost: 0.3, sales: 0 }]), 0.3);
  assert.equal(fixedCostPerSale([]), 0);
});

test("expected sales averages the window and never drops below one", () => {
  assert.equal(expectedSales([{ productionCost: 0, sales: 3 }, { productionCost: 0, sales: 1 }]), 2);
  assert.equal(expectedSales([{ productionCost: 0, sales: 0 }]), 1);
  assert.equal(expectedSales([]), 1);
});

test("a loss-making price is repriced to cost times one plus the target margin", () => {
  const result = repriceOnLoss({
    currentPrice: 0.05,
    marginalCost: 0.012,
    fixedCostPerSale: 0.05,
    targetMargin: genome.targetMargin,
  });
  assert.deepEqual(result, {
    lossMaking: true,
    price: 0.0775,
    actionTaken: "AUTO_REPRICE 0.05 -> 0.0775",
  });
});

test("a repriced price is rounded up to a whole tinybar", () => {
  const result = repriceOnLoss({
    currentPrice: 0.05,
    marginalCost: 0.01234567,
    fixedCostPerSale: 0.05,
    targetMargin: 0.05,
  });
  // 0.06234567 × 1.05 = 0.0654629535 → 0.06546296.
  assert.deepEqual(result, {
    lossMaking: true,
    price: 0.06546296,
    actionTaken: "AUTO_REPRICE 0.05 -> 0.06546296",
  });
});

test("a price that covers its cost is kept as is", () => {
  const profitable = repriceOnLoss({
    currentPrice: 0.08,
    marginalCost: 0.012,
    fixedCostPerSale: 0.05,
    targetMargin: genome.targetMargin,
  });
  assert.deepEqual(profitable, { lossMaking: false, price: 0.08 });
  // Breaking even is not loss-making.
  const breakEven = repriceOnLoss({
    currentPrice: 0.062,
    marginalCost: 0.012,
    fixedCostPerSale: 0.05,
    targetMargin: genome.targetMargin,
  });
  assert.deepEqual(breakEven, { lossMaking: false, price: 0.062 });
});

test("the survival price covers cost exactly and never drops below one tinybar", () => {
  assert.equal(survivalPrice(0.012, 0.05), 0.062);
  // A tenth of a tinybar of cost still rounds up to one tinybar.
  assert.equal(survivalPrice(1e-9, 0), TINYBAR);
  assert.equal(survivalPrice(0, 0), TINYBAR);
});

test("runway calls floor the balance over the average cost per call", () => {
  assert.equal(runwayCalls(0.75, 0.25), 3);
  assert.equal(runwayCalls(0.7, 0.25), 2);
});

test("a free call or a negative balance pins the runway at its limits", () => {
  assert.equal(runwayCalls(5, 0), RUNWAY_CAP);
  assert.equal(runwayCalls(-0.5, 0.25), 0);
  assert.equal(runwayCalls(500000, 0.25), RUNWAY_CAP);
});

test("a surplus agent with no runway still survives", () => {
  assert.equal(selectMode({ runwayCalls: 5, netProfit: 100, genome }), "SURVIVAL");
});

test("runway at the threshold is balanced; enough profit is surplus", () => {
  assert.equal(selectMode({ runwayCalls: genome.lowThreshold, netProfit: 0.49, genome }), "BALANCED");
  assert.equal(selectMode({ runwayCalls: 20, netProfit: genome.surplusThreshold, genome }), "SURPLUS");
});

test("SURVIVAL drops to rules and free data at half the frequency", () => {
  assert.deepEqual(planForMode("SURVIVAL", genome, 10), {
    mode: "SURVIVAL",
    modelTier: "rules",
    dataSource: "free",
    dataFrequencyMinutes: 60,
    priceToMargin: true,
    autoReprice: false,
    sweepToTreasury: 0,
    birthCandidate: false,
  });
});

test("BALANCED keeps the genome and reprices on loss", () => {
  assert.deepEqual(planForMode("BALANCED", genome, 10), {
    mode: "BALANCED",
    modelTier: "cheap",
    dataSource: "x402",
    dataFrequencyMinutes: 30,
    priceToMargin: false,
    autoReprice: true,
    sweepToTreasury: 0,
    birthCandidate: false,
  });
});

test("SURPLUS sweeps the excess above the threshold and is a birth candidate", () => {
  const plan = planForMode("SURPLUS", genome, 0.7);
  assert.deepEqual(plan, {
    mode: "SURPLUS",
    modelTier: "cheap",
    dataSource: "x402",
    dataFrequencyMinutes: 30,
    priceToMargin: false,
    autoReprice: true,
    // 0.7 − 0.5 is 0.19999999999999996 in raw float; the floor must be exact.
    sweepToTreasury: 0.2,
    birthCandidate: true,
  });
  assert.equal(planForMode("SURPLUS", genome, 0.4).sweepToTreasury, 0);
});

test("an account we both pay and own is internal", () => {
  const sets = { internal: new Set(["0.0.1", "0.0.2"]), reciprocal: ["0.0.2", "0.0.3"] };
  assert.equal(classifyCounterparty("0.0.2", sets), "INTERNAL");
  assert.equal(classifyCounterparty("0.0.3", sets), "RECIPROCAL");
  assert.equal(classifyCounterparty("0.0.9", sets), "EXTERNAL");
});

test("the revenue summary counts settled money by counterparty type", () => {
  const sale: SaleInput = {
    intentId: "req_sale",
    agent: "news.darwin.eth",
    counterparty: "0.0.4512",
    counterpartyType: "EXTERNAL",
    quoted: 0.08,
    authorized: 0.08,
    settled: 0.08,
    marginalCost: 0.012,
    allocatedFixedCost: 0.05,
    stale: false,
    runwayCalls: 34,
    mode: "BALANCED",
    txId: "0.0.4512@1733300000.000000001",
    ts,
  };
  const cost: CostInput = {
    intentId: "req_cost",
    agent: "news.darwin.eth",
    vendor: "0.0.5001",
    estimated: 0.05,
    cap: 0.05,
    settled: 0.05,
    runwayCalls: 34,
    mode: "BALANCED",
    txId: "0.0.901@1733300000.000000002",
    ts,
  };
  const blocked: BlockedCostInput = {
    intentId: "req_blocked",
    agent: "news.darwin.eth",
    vendor: "0.0.5001",
    estimated: 0.05,
    cap: 0.05,
    outcome: "BLOCKED",
    reason: "PER_CALL_LIMIT",
    runwayCalls: 34,
    mode: "BALANCED",
    ts,
  };
  const events: LedgerEvent[] = [
    buildSaleEvent({ ...sale, intentId: "req_s1", quoted: 0.1, authorized: 0.1, settled: 0.1 }),
    buildSaleEvent({ ...sale, intentId: "req_s2", quoted: 0.2, authorized: 0.2, settled: 0.2 }),
    buildSaleEvent({
      ...sale,
      intentId: "req_s3",
      counterparty: "0.0.7001",
      counterpartyType: "RECIPROCAL",
      quoted: 0.05,
      authorized: 0.05,
      settled: 0.05,
    }),
    buildSaleEvent({
      ...sale,
      intentId: "req_s4",
      counterparty: "0.0.2",
      counterpartyType: "INTERNAL",
    }),
    // The payment settled even though delivery failed: it still counts.
    {
      ...buildSaleEvent({
        ...sale,
        intentId: "req_s5",
        counterparty: "0.0.7002",
        counterpartyType: "RECIPROCAL",
        quoted: 0.15,
        authorized: 0.15,
        settled: 0.15,
      }),
      reconciliation: "PAID_NOT_DELIVERED",
    },
    {
      ...buildCostEvent({ ...cost, intentId: "req_c1", vendor: "0.0.7001", estimated: 0.03, cap: 0.03, settled: 0.03 }),
      counterparty_type: "RECIPROCAL",
    },
    buildCostEvent({ ...cost, intentId: "req_c2", estimated: 0.02, cap: 0.02, settled: 0.02 }),
    buildBlockedCostEvent({ ...blocked, intentId: "req_b1" }),
    buildBlockedCostEvent({ ...blocked, intentId: "req_b2", outcome: "REPLAY", reason: "DUP_INTENT" }),
    // The settled amount is unproven, so the sale never counts.
    {
      ...buildSaleEvent({ ...sale, intentId: "req_s6", quoted: 0.5, authorized: 0.5, settled: 0.5 }),
      reconciliation: "MISMATCH",
    },
  ];
  // External revenue is 0.1 + 0.2, which raw float gets wrong
  // (0.30000000000000004); the tinybar sum must come out exact.
  assert.notEqual(0.1 + 0.2, 0.3);
  assert.deepEqual(summarize(events), {
    revenue: { EXTERNAL: 0.3, RECIPROCAL: 0.2, INTERNAL: 0.08 },
    costs: 0.05,
    reciprocalCosts: 0.03,
    netProfit: 0.53,
    externalRevenue: 0.3,
    reciprocalNet: 0.17,
    sales: 5,
  });
});

test("the revenue summary counts each intent once, in its latest reconciliation state", () => {
  const sale = buildSaleEvent({
    intentId: "req_once",
    agent: "news.darwin.eth",
    counterparty: "0.0.4512",
    counterpartyType: "EXTERNAL",
    quoted: 0.08,
    authorized: 0.08,
    settled: 0.08,
    marginalCost: 0,
    allocatedFixedCost: 0,
    stale: false,
    runwayCalls: 34,
    mode: "BALANCED",
    txId: "0.0.4512@1733300000.000000001",
    ts,
  });
  const disputed = { ...sale, intent_id: "req_disputed" };
  const events: LedgerEvent[] = [
    sale,
    disputed,
    { ...sale, reconciliation: "MATCH" },
    { ...disputed, reconciliation: "MISMATCH" },
  ];
  const summary = summarize(events);
  assert.equal(summary.sales, 1);
  assert.equal(summary.externalRevenue, 0.08);
});

test("average cost per call counts each paid intent once and skips blocked ones", () => {
  const cost: CostInput = {
    intentId: "model_1",
    agent: "control.darwin.eth",
    vendor: "0.0.2",
    estimated: 0.004,
    cap: 0.004,
    settled: 0.004,
    runwayCalls: 500,
    mode: "BALANCED",
    txId: "0.0.3@1.1",
    ts,
  };
  const first = buildCostEvent(cost);
  const events: LedgerEvent[] = [
    first,
    { ...first, reconciliation: "MATCH" },
    buildCostEvent({ ...cost, intentId: "model_2", estimated: 0.002, cap: 0.002, settled: 0.002 }),
    buildBlockedCostEvent({ ...cost, intentId: "model_3", outcome: "BLOCKED", reason: "DAILY_LIMIT" }),
  ];
  assert.equal(averageCostPerCall(events), 0.003);
  assert.equal(averageCostPerCall([]), 0);
});

test("ledgerPeriods buckets counted events into completed periods by first ts, empty ones included", () => {
  const hour = 60 * 60_000;
  const cost = (intentId: string, settled: number, at: string): LedgerEvent =>
    buildCostEvent({ intentId, agent: "a", vendor: "0.0.9", estimated: settled, cap: settled, settled, runwayCalls: 0, mode: "BALANCED", txId: "0.0.9@1", ts: at });
  const sale = (intentId: string, at: string): LedgerEvent =>
    buildSaleEvent({ intentId, agent: "a", counterparty: "0.0.7", counterpartyType: "EXTERNAL", quoted: 0.01, authorized: 0.01, settled: 0.01, marginalCost: 0, allocatedFixedCost: 0, stale: false, runwayCalls: 0, mode: "BALANCED", txId: "0.0.7@1", ts: at });
  const events = [
    cost("c1", 0.001, "2026-12-04T06:10:00Z"),
    sale("s1", "2026-12-04T07:59:00Z"),
    // Reconciled after the period ended: still counts in 06:00-08:00.
    { ...cost("c1", 0.001, "2026-12-04T06:10:00Z"), reconciliation: "MATCH" as const, ts: "2026-12-04T08:01:00Z" },
    { ...cost("b1", 0.5, "2026-12-04T06:20:00Z"), reconciliation: "BLOCKED" as const },
    { ...sale("r1", "2026-12-04T07:00:00Z"), reconciliation: "LOSS_MAKING" as const },
    cost("c2", 0.003, "2026-12-04T10:30:00Z"),
    // The running period (12:00-14:00) is left out.
    cost("c3", 0.009, "2026-12-04T12:05:00Z"),
  ];
  const now = Date.parse("2026-12-04T12:30:00Z");
  assert.deepEqual(ledgerPeriods(events, now, 2 * hour), [
    { productionCost: 0.001, sales: 1 },
    { productionCost: 0, sales: 0 },
    { productionCost: 0.003, sales: 0 },
  ]);
  assert.deepEqual(ledgerPeriods([], now), []);
});
