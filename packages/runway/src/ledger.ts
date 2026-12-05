// Ledger event builders (SPEC.md §5). Field names follow the ledger event JSON
// because events are published to HCS as-is; every builder returns an object that
// passes the shared LedgerEvent schema.

import type { CounterpartyType, LedgerEvent, Mode } from "@darwin/shared";

// One tinybar: amounts closer than this are the same amount.
export const TINYBAR = 1e-8;

export function amountsEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < TINYBAR;
}

export interface QuoteCheckInput {
  quoted: number;
  currentPrice: number;
  quoteExpiresAt: string;
  now: string;
}

export type QuoteCheck =
  | { kind: "valid"; price: number; stale: boolean }
  | { kind: "expired" };

// An unexpired quote is honoured even if the price has moved; staleness is only
// recorded so the ledger shows the quote was not fresh.
export function checkQuote(input: QuoteCheckInput): QuoteCheck {
  if (new Date(input.now) > new Date(input.quoteExpiresAt)) return { kind: "expired" };
  return {
    kind: "valid",
    price: input.quoted,
    stale: !amountsEqual(input.quoted, input.currentPrice),
  };
}

export interface SaleInput {
  intentId: string;
  agent: string;
  counterparty: string;
  counterpartyType: CounterpartyType;
  quoted: number;
  authorized: number;
  settled: number;
  marginalCost: number;
  allocatedFixedCost: number;
  stale: boolean;
  runwayCalls: number;
  mode: Mode;
  txId: string;
  ts: string;
  actionTaken?: string;
}

export function buildSaleEvent(input: SaleInput): LedgerEvent {
  const event: LedgerEvent = {
    intent_id: input.intentId,
    agent: input.agent,
    direction: "INBOUND_SALE",
    counterparty: input.counterparty,
    counterparty_type: input.counterpartyType,
    quoted: input.quoted,
    authorized: input.authorized,
    settled: input.settled,
    unit: "HBAR",
    marginal_cost: input.marginalCost,
    allocated_fixed_cost: input.allocatedFixedCost,
    net_margin: input.settled - input.marginalCost - input.allocatedFixedCost,
    reconciliation: input.stale ? "QUOTE_STALE" : "PENDING",
    runway_calls: input.runwayCalls,
    mode: input.mode,
    tx_id: input.txId,
    ts: input.ts,
  };
  if (input.actionTaken !== undefined) event.action_taken = input.actionTaken;
  return event;
}

export interface RepriceEventInput {
  intentId: string;
  agent: string;
  agentAccountId: string;
  oldPrice: number;
  newPrice: number;
  marginalCost: number;
  allocatedFixedCost: number;
  actionTaken: string;
  runwayCalls: number;
  mode: Mode;
  ts: string;
}

// The seller's own price change, not a payment: nothing settles, the agent is its
// own counterparty, and net_margin shows the loss the old price was making.
export function buildRepriceEvent(input: RepriceEventInput): LedgerEvent {
  return {
    intent_id: input.intentId,
    agent: input.agent,
    direction: "INBOUND_SALE",
    counterparty: input.agentAccountId,
    counterparty_type: "INTERNAL",
    quoted: input.oldPrice,
    authorized: input.newPrice,
    settled: 0,
    unit: "HBAR",
    marginal_cost: input.marginalCost,
    allocated_fixed_cost: input.allocatedFixedCost,
    net_margin: input.oldPrice - input.marginalCost - input.allocatedFixedCost,
    reconciliation: "LOSS_MAKING",
    action_taken: input.actionTaken,
    runway_calls: input.runwayCalls,
    mode: input.mode,
    tx_id: null,
    ts: input.ts,
  };
}

export interface CostInput {
  intentId: string;
  agent: string;
  vendor: string;
  estimated: number;
  cap: number;
  settled: number;
  runwayCalls: number;
  mode: Mode;
  txId: string;
  ts: string;
  actionTaken?: string;
}

export function buildCostEvent(input: CostInput): LedgerEvent {
  const event: LedgerEvent = {
    intent_id: input.intentId,
    agent: input.agent,
    direction: "OUTBOUND_COST",
    counterparty: input.vendor,
    counterparty_type: "EXTERNAL",
    quoted: input.estimated,
    authorized: input.cap,
    settled: input.settled,
    unit: "HBAR",
    marginal_cost: 0,
    allocated_fixed_cost: 0,
    net_margin: -input.settled,
    reconciliation: input.settled > input.estimated + TINYBAR ? "COST_OVERRUN" : "PENDING",
    runway_calls: input.runwayCalls,
    mode: input.mode,
    tx_id: input.txId,
    ts: input.ts,
  };
  if (input.actionTaken !== undefined) event.action_taken = input.actionTaken;
  return event;
}

export interface BlockedCostInput {
  intentId: string;
  agent: string;
  vendor: string;
  estimated: number;
  cap: number;
  outcome: "BLOCKED" | "REPLAY";
  reason: string;
  runwayCalls: number;
  mode: Mode;
  ts: string;
}

// A blocked or replayed request was never paid: no transaction, nothing settled.
export function buildBlockedCostEvent(input: BlockedCostInput): LedgerEvent {
  return {
    intent_id: input.intentId,
    agent: input.agent,
    direction: "OUTBOUND_COST",
    counterparty: input.vendor,
    counterparty_type: "EXTERNAL",
    quoted: input.estimated,
    authorized: input.cap,
    settled: 0,
    unit: "HBAR",
    marginal_cost: 0,
    allocated_fixed_cost: 0,
    net_margin: 0,
    reconciliation: input.outcome,
    action_taken: input.reason,
    runway_calls: input.runwayCalls,
    mode: input.mode,
    tx_id: null,
    ts: input.ts,
  };
}
