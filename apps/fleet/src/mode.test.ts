import assert from "node:assert/strict";
import test from "node:test";
import { selectMode, type RevenueSummary } from "@darwin/runway";
import { FLOW_GENOME, modeNetProfit } from "./index.ts";

// flow's ledger when flow-g1 was born (5 Dec, 15:57 UTC): 0.33 HBAR of sales, all INTERNAL.
function summaryWith(revenue: RevenueSummary["revenue"]): RevenueSummary {
  const costs = 0.062;
  return {
    revenue,
    costs,
    reciprocalCosts: 0,
    netProfit: Number((revenue.EXTERNAL + revenue.RECIPROCAL + revenue.INTERNAL - costs).toFixed(8)),
    externalRevenue: revenue.EXTERNAL,
    reciprocalNet: revenue.RECIPROCAL,
    sales: 33,
  };
}

const mode = (summary: RevenueSummary) =>
  selectMode({ runwayCalls: 1000, netProfit: modeNetProfit(summary), genome: FLOW_GENOME });

test("an agent paid only by our own trader is not SURPLUS", () => {
  const summary = summaryWith({ EXTERNAL: 0, RECIPROCAL: 0, INTERNAL: 0.33 });
  assert.equal(summary.netProfit, 0.268);
  assert.equal(modeNetProfit(summary), -0.062);
  assert.equal(mode(summary), "BALANCED");
});

test("the same sales from outside the fleet make it SURPLUS", () => {
  assert.equal(modeNetProfit(summaryWith({ EXTERNAL: 0.33, RECIPROCAL: 0, INTERNAL: 0 })), 0.268);
  assert.equal(mode(summaryWith({ EXTERNAL: 0.33, RECIPROCAL: 0, INTERNAL: 0 })), "SURPLUS");
  assert.equal(mode(summaryWith({ EXTERNAL: 0, RECIPROCAL: 0.33, INTERNAL: 0 })), "SURPLUS");
});
