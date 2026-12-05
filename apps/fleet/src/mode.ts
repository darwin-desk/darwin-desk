import type { RevenueSummary } from "@darwin/runway";

// SPEC.md §5: SURPLUS makes an agent a birth candidate, so it must be earned
// outside the fleet. Our own trader and naive buyer are INTERNAL and do not count.
export function modeNetProfit(summary: RevenueSummary): number {
  return Number((summary.revenue.EXTERNAL + summary.revenue.RECIPROCAL - summary.costs).toFixed(8));
}
