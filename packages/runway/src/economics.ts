// Pricing, modes and counterparty accounting (SPEC.md §4.3, §5). Pure functions
// only: no network, no clock, no file I/O. Amounts are HBAR numbers; every
// rounded result lands on a whole tinybar and stays on the same double the
// plain decimal parses to, so prices print cleanly ("0.0775", not "0.07749…").

import type { CounterpartyType, Genome, LedgerEvent, Mode, Reconciliation } from "@darwin/shared";
import { TINYBAR } from "./ledger.ts";

// TINYBAR's reciprocal: exactly 1e8 tinybars per HBAR.
const TINYBARS_PER_HBAR = 1 / TINYBAR;

// Divide instead of multiplying by TINYBAR: division is correctly rounded, so
// the result is the canonical double of the decimal amount (3e6 tinybars come
// back as 0.03, while 3e6 × 1e-8 gives 0.030000000000000002).
function fromTinybars(tinybars: number): number {
  return tinybars / TINYBARS_PER_HBAR;
}

// Round to a whole number of tinybars. Snapping to the nearest integer first
// keeps float noise (0.7 − 0.5 = 0.19999999999999996) from crossing a tinybar
// boundary in the wrong direction.
function toWholeTinybars(hbar: number, round: (tinybars: number) => number): number {
  const tinybars = hbar / TINYBAR;
  const nearest = Math.round(tinybars);
  return Math.abs(tinybars - nearest) < 1e-6 ? nearest : round(tinybars);
}

export const COST_WINDOW = 6;

// One past period: what production cost and how many sales it produced.
export interface Period {
  productionCost: number;
  sales: number;
}

export function fixedCostPerSale(periods: Period[]): number {
  if (periods.length === 0) return 0;
  const recent = periods.slice(-COST_WINDOW);
  const averageCost = recent.reduce((sum, p) => sum + p.productionCost, 0) / recent.length;
  return averageCost / expectedSales(periods);
}

export function expectedSales(periods: Period[]): number {
  if (periods.length === 0) return 1;
  const recent = periods.slice(-COST_WINDOW);
  const averageSales = recent.reduce((sum, p) => sum + p.sales, 0) / recent.length;
  return Math.max(1, averageSales);
}

export interface RepriceInput {
  currentPrice: number;
  marginalCost: number;
  fixedCostPerSale: number;
  targetMargin: number;
}

export type RepriceResult =
  | { lossMaking: false; price: number }
  | { lossMaking: true; price: number; actionTaken: string };

export function repriceOnLoss(input: RepriceInput): RepriceResult {
  if (input.currentPrice - input.marginalCost - input.fixedCostPerSale >= 0) {
    return { lossMaking: false, price: input.currentPrice };
  }
  const price = fromTinybars(
    toWholeTinybars((input.marginalCost + input.fixedCostPerSale) * (1 + input.targetMargin), Math.ceil),
  );
  return { lossMaking: true, price, actionTaken: `AUTO_REPRICE ${input.currentPrice} -> ${price}` };
}

// "Price to margin" with zero margin: exactly the cost of one sale.
export function survivalPrice(marginalCost: number, fixedCostPerSale: number): number {
  return fromTinybars(Math.max(toWholeTinybars(marginalCost + fixedCostPerSale, Math.ceil), 1));
}

export const RUNWAY_CAP = 1_000_000;

export function runwayCalls(balance: number, averageCostPerCall: number): number {
  if (averageCostPerCall <= 0) return RUNWAY_CAP;
  return Math.min(RUNWAY_CAP, Math.max(0, Math.floor(balance / averageCostPerCall)));
}

export function selectMode(input: { runwayCalls: number; netProfit: number; genome: Genome }): Mode {
  // Checked first: a surplus agent with no runway still survives.
  if (input.runwayCalls < input.genome.lowThreshold) return "SURVIVAL";
  if (input.netProfit >= input.genome.surplusThreshold) return "SURPLUS";
  return "BALANCED";
}

export interface ModePlan {
  mode: Mode;
  modelTier: Genome["modelTier"];
  dataSource: Genome["dataSource"];
  dataFrequencyMinutes: number;
  priceToMargin: boolean; // SURVIVAL prices at cost (survivalPrice)
  autoReprice: boolean; // BALANCED (and SURPLUS) reprice on LOSS_MAKING
  sweepToTreasury: number; // SURPLUS: netProfit − surplusThreshold, else 0
  birthCandidate: boolean; // SURPLUS only
}

export function planForMode(mode: Mode, genome: Genome, netProfit: number): ModePlan {
  if (mode === "SURVIVAL") {
    return {
      mode,
      modelTier: "rules",
      dataSource: "free", // block expensive data
      dataFrequencyMinutes: genome.dataFrequencyMinutes * 2,
      priceToMargin: true,
      autoReprice: false,
      sweepToTreasury: 0,
      birthCandidate: false,
    };
  }
  const surplus = mode === "SURPLUS";
  return {
    mode,
    modelTier: genome.modelTier,
    dataSource: genome.dataSource,
    dataFrequencyMinutes: genome.dataFrequencyMinutes,
    priceToMargin: false,
    autoReprice: true,
    sweepToTreasury: surplus
      ? fromTinybars(toWholeTinybars(Math.max(0, netProfit - genome.surplusThreshold), Math.floor))
      : 0,
    birthCandidate: surplus,
  };
}

export function classifyCounterparty(
  account: string,
  sets: { internal: Iterable<string>; reciprocal: Iterable<string> },
): CounterpartyType {
  // Internal wins even when we also pay the same account as a reciprocal
  // service provider: internal revenue never counts towards fitness.
  if (new Set(sets.internal).has(account)) return "INTERNAL";
  if (new Set(sets.reciprocal).has(account)) return "RECIPROCAL";
  return "EXTERNAL";
}

export interface RevenueSummary {
  revenue: Record<CounterpartyType, number>; // settled INBOUND_SALE by type
  costs: number; // settled OUTBOUND_COST
  reciprocalCosts: number; // OUTBOUND_COST paid to RECIPROCAL counterparties
  netProfit: number; // all revenue − costs
  externalRevenue: number; // revenue.EXTERNAL
  reciprocalNet: number; // revenue.RECIPROCAL − reciprocalCosts
  sales: number; // counted INBOUND_SALE events
}

// No money moved (BLOCKED, REPLAY, the LOSS_MAKING reprice marker) or the settled
// amount is unproven (MISMATCH); PAID_NOT_DELIVERED still counts, because the
// payment did settle. packages/ens verify.ts reads the same set.
export const UNCOUNTED: ReadonlySet<Reconciliation> = new Set<Reconciliation>([
  "BLOCKED",
  "REPLAY",
  "MISMATCH",
  "LOSS_MAKING",
]);

// Collapse append-only HCS ledger events to the latest record per intent_id:
// reconciliation re-publishes a sale or cost with its new state, so each intent
// counts once, in its latest state. A BLOCKED or REPLAY event moves no money, so
// it never replaces a record that settled: anyone writing one under a paid
// intent's id would otherwise erase that cost.
export function latestByIntent(events: readonly LedgerEvent[]): LedgerEvent[] {
  const map = new Map<string, LedgerEvent>();
  for (const event of events) {
    const previous = map.get(event.intent_id);
    const refused = event.reconciliation === "BLOCKED" || event.reconciliation === "REPLAY";
    if (refused && previous !== undefined && previous.settled > 0) continue;
    map.set(event.intent_id, event);
  }
  return [...map.values()];
}

export const PERIOD_MS = 2 * 60 * 60_000;

// Completed periods (fixed windows of periodMs, oldest first) from the agent's
// first counted event up to the one before nowMs; empty windows count as
// periods with no cost and no sales. An intent sits in the period it was first
// recorded in: reconciliation re-publishes it later with a newer ts.
export function ledgerPeriods(events: readonly LedgerEvent[], nowMs: number, periodMs = PERIOD_MS): Period[] {
  const firstTs = new Map<string, number>();
  for (const event of events) {
    if (!firstTs.has(event.intent_id)) firstTs.set(event.intent_id, Date.parse(event.ts));
  }
  const current = Math.floor(nowMs / periodMs);
  const costTiny = new Map<number, number>();
  const sales = new Map<number, number>();
  let first = current;
  for (const event of latestByIntent(events)) {
    if (UNCOUNTED.has(event.reconciliation)) continue;
    const index = Math.floor(firstTs.get(event.intent_id)! / periodMs);
    if (index >= current) continue;
    first = Math.min(first, index);
    if (event.direction === "INBOUND_SALE") sales.set(index, (sales.get(index) ?? 0) + 1);
    else costTiny.set(index, (costTiny.get(index) ?? 0) + Math.round(event.settled / TINYBAR));
  }
  const periods: Period[] = [];
  for (let index = first; index < current; index++) {
    periods.push({ productionCost: fromTinybars(costTiny.get(index) ?? 0), sales: sales.get(index) ?? 0 });
  }
  return periods;
}

// Average settled cost per counted outbound call; with no calls yet there is no
// cost basis (0), and runwayCalls() caps itself at RUNWAY_CAP.
export function averageCostPerCall(events: LedgerEvent[]): number {
  const costs = latestByIntent(events).filter(
    (event) => event.direction === "OUTBOUND_COST" && !UNCOUNTED.has(event.reconciliation),
  );
  return costs.length === 0 ? 0 : summarize(costs).costs / costs.length;
}

export function summarize(events: LedgerEvent[]): RevenueSummary {
  // Tinybar-safe sums: accumulate integer tinybars, convert back at the end.
  const revenueTiny: Record<CounterpartyType, number> = { EXTERNAL: 0, RECIPROCAL: 0, INTERNAL: 0 };
  let costsTiny = 0;
  let reciprocalCostsTiny = 0;
  let sales = 0;
  for (const event of latestByIntent(events)) {
    if (UNCOUNTED.has(event.reconciliation)) continue;
    const settledTiny = Math.round(event.settled / TINYBAR);
    if (event.direction === "INBOUND_SALE") {
      revenueTiny[event.counterparty_type] += settledTiny;
      sales += 1;
    } else {
      costsTiny += settledTiny;
      if (event.counterparty_type === "RECIPROCAL") reciprocalCostsTiny += settledTiny;
    }
  }
  const revenue: Record<CounterpartyType, number> = {
    EXTERNAL: fromTinybars(revenueTiny.EXTERNAL),
    RECIPROCAL: fromTinybars(revenueTiny.RECIPROCAL),
    INTERNAL: fromTinybars(revenueTiny.INTERNAL),
  };
  const totalRevenueTiny = revenueTiny.EXTERNAL + revenueTiny.RECIPROCAL + revenueTiny.INTERNAL;
  return {
    revenue,
    costs: fromTinybars(costsTiny),
    reciprocalCosts: fromTinybars(reciprocalCostsTiny),
    netProfit: fromTinybars(totalRevenueTiny - costsTiny),
    externalRevenue: revenue.EXTERNAL,
    reciprocalNet: fromTinybars(revenueTiny.RECIPROCAL - reciprocalCostsTiny),
    sales,
  };
}
