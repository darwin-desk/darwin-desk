// Pure helpers for the seller API: pricing, path parsing, counterparty
// classification and hashing. No I/O, no clocks, no network.

import { createHash } from "node:crypto";
import {
  amountsEqual,
  buildRepriceEvent,
  fixedCostPerSale,
  ledgerPeriods,
  repriceOnLoss,
  survivalPrice,
} from "@darwin/runway";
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

// SPEC.md §5 pricing after a sale. Marginal cost is 0: no fresh check is paid per
// sale yet. A fixed-price agent (control) never moves; SURVIVAL prices at cost,
// other modes reprice only on a loss. The LOSS_MAKING event is written only when
// the old price was below cost; null means the price stays.
export function autoPrice(
  agent: FleetAgent,
  events: readonly LedgerEvent[],
  now: Date,
  intentId: string,
): { price: number; event: LedgerEvent | null } | null {
  const { record } = agent;
  if (record.genome.pricePolicy === "fixed") return null;
  const fixedCost = fixedCostPerSale(ledgerPeriods(events, now.getTime()));
  const loss = repriceOnLoss({
    currentPrice: record.price,
    marginalCost: 0,
    fixedCostPerSale: fixedCost,
    targetMargin: record.genome.targetMargin,
  });
  const price = record.mode === "SURVIVAL" ? survivalPrice(0, fixedCost) : loss.price;
  if (amountsEqual(price, record.price)) return null;
  const event = loss.lossMaking
    ? buildRepriceEvent({
        intentId,
        agent: record.ensName,
        agentAccountId: record.hederaAccountId,
        oldPrice: record.price,
        newPrice: price,
        marginalCost: 0,
        allocatedFixedCost: fixedCost,
        actionTaken: `AUTO_REPRICE ${record.price} -> ${price}`,
        runwayCalls: 0,
        mode: record.mode,
        ts: now.toISOString(),
      })
    : null;
  return { price, event };
}
