// Pure helpers for the seller API: pricing, path parsing, counterparty
// classification and hashing. No I/O, no clocks, no network.

import { createHash } from "node:crypto";
import {
  amountsEqual,
  buildRepriceEvent,
  COST_WINDOW,
  fixedCostPerSale,
  latestByIntent,
  ledgerPeriods,
  PERIOD_MS,
  repriceOnLoss,
  survivalPrice,
  UNCOUNTED,
} from "@darwin/runway";
import { HBAR402_PAY_TO } from "@darwin/fleet";
import type { LedgerEvent, Quote, Signal } from "@darwin/shared";
import type { Fleet, FleetAgent } from "./fleet.ts";

// One HBAR is 1e8 tinybars; x402 amounts are integer strings in atomic units.
export function hbarToTinybars(hbar: number): string {
  if (hbar < 0) throw new Error("price must not be negative");
  return String(Math.round(hbar * 1e8));
}

// "/v1/agents/news/signal" -> "news"; anything else -> null.
export function agentNameFromPath(path: string): string | null {
  const match = /^\/v1\/agents\/([^/]+)\/signal$/.exec(path);
  return match ? match[1] : null;
}

// Money moving inside our own economy (an agent account, the operator or
// another account we own, e.g. the naive buyer in fleet.internalAccounts) is
// INTERNAL; everyone else pays as EXTERNAL (SPEC.md §4.3 fitness counts only
// external and reciprocal revenue).
export function counterpartyType(payer: string, fleet: Fleet, operatorId: string): "EXTERNAL" | "INTERNAL" {
  if (payer === operatorId) return "INTERNAL";
  if (fleet.agents.some((agent) => agent.keys.accountId === payer)) return "INTERNAL";
  if ((fleet.internalAccounts ?? []).includes(payer)) return "INTERNAL";
  return "EXTERNAL";
}

export function signalHash(signal: Signal): string {
  return createHash("sha256").update(JSON.stringify(signal)).digest("hex");
}

export function quoteFor(agent: FleetAgent, now: Date): Quote {
  return {
    agent: agent.record.name,
    price: agent.record.price,
    unit: "HBAR",
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  };
}

// SPEC.md §5 pricing after a sale. A fresh check is paid once per signal and serves
// every sale of it for five minutes, so its cost per sale (the marginal cost) is its
// price over the sales one paid check served in the last six completed periods, at
// least one. checkCost is what this sale's check paid; 0 (reused, skipped or failed)
// falls back to the latest paid check on the ledger. Fresh checks are left out of the
// periods' production cost, or they would be counted twice.
// A fixed-price agent (control) never moves; SURVIVAL prices at cost. Otherwise a loss
// reprices by repriceOnLoss first; without one, a "demand" agent whose last completed
// period sold below its six-period average steps its price down by priceStep, never
// below cost per sale times one plus the target margin. Only a loss writes a
// LOSS_MAKING event; null means the price stays.
export function autoPrice(
  agent: FleetAgent,
  events: readonly LedgerEvent[],
  now: Date,
  intentId: string,
  checkCost: number,
): { price: number; event: LedgerEvent | null } | null {
  const { record } = agent;
  const { genome } = record;
  if (genome.pricePolicy === "fixed") return null;
  const isCheck = (e: LedgerEvent) => e.direction === "OUTBOUND_COST" && e.counterparty === HBAR402_PAY_TO;
  const production = events.filter((e) => !isCheck(e));
  const periods = ledgerPeriods(production, now.getTime());
  const fixedCost = fixedCostPerSale(periods);

  // An intent sits in the period it was first recorded in, as in ledgerPeriods.
  const firstTs = new Map<string, number>();
  for (const e of events) if (!firstTs.has(e.intent_id)) firstTs.set(e.intent_id, Date.parse(e.ts));
  const current = Math.floor(now.getTime() / PERIOD_MS);
  let sales = 0;
  let checks = 0;
  let latestCheck = 0;
  for (const e of latestByIntent(events)) {
    if (UNCOUNTED.has(e.reconciliation)) continue;
    // A check without a tx id timed out unproven; it is a cost, not a check that served sales.
    const paidCheck = isCheck(e) && e.tx_id !== null;
    if (paidCheck) latestCheck = e.settled;
    const period = Math.floor(firstTs.get(e.intent_id)! / PERIOD_MS);
    if (period < current - COST_WINDOW || period >= current) continue;
    if (e.direction === "INBOUND_SALE") sales++;
    else if (paidCheck) checks++;
  }
  const salesPerCheck = checks === 0 ? 1 : Math.max(1, sales / checks);
  const marginalCost =
    record.mode === "SURVIVAL" ? 0 : Number(((checkCost > 0 ? checkCost : latestCheck) / salesPerCheck).toFixed(8));

  const costs = { marginalCost, fixedCostPerSale: fixedCost, targetMargin: genome.targetMargin };
  const loss = repriceOnLoss({ currentPrice: record.price, ...costs });
  let price = loss.price;
  if (record.mode === "SURVIVAL") {
    price = survivalPrice(marginalCost, fixedCost);
  } else if (!loss.lossMaking && genome.pricePolicy === "demand" && periods.length > 0) {
    const recent = periods.slice(-COST_WINDOW);
    const average = recent.reduce((sum, p) => sum + p.sales, 0) / recent.length;
    if (recent.at(-1)!.sales < average) {
      // The floor is what repriceOnLoss would set from a zero price, and at least a tinybar.
      const floor = Math.max(repriceOnLoss({ currentPrice: 0, ...costs }).price, 1e-8);
      const stepped = Math.floor(Math.round(record.price * 1e8) * (1 - genome.priceStep) + 1e-6) / 1e8;
      // Already at or below the floor, the price stays rather than rising.
      price = Math.min(record.price, Math.max(floor, stepped));
    }
  }
  if (amountsEqual(price, record.price)) return null;
  const event = loss.lossMaking
    ? buildRepriceEvent({
        intentId,
        agent: record.ensName,
        agentAccountId: record.hederaAccountId,
        oldPrice: record.price,
        newPrice: price,
        marginalCost,
        allocatedFixedCost: fixedCost,
        actionTaken: `AUTO_REPRICE ${record.price} -> ${price}`,
        runwayCalls: 0,
        mode: record.mode,
        ts: now.toISOString(),
      })
    : null;
  return { price, event };
}
