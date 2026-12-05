import { z } from "zod";
import { PAIR } from "./constants.ts";

const hederaId = z.string().regex(/^\d+\.\d+\.\d+$/, "expected a Hedera entity ID like 0.0.1234");
const isoTime = z.iso.datetime();
const amount = z.number().nonnegative();
const unit = z.number().min(0).max(1);

export const Direction = z.enum(["INBOUND_SALE", "OUTBOUND_COST"]);
export const CounterpartyType = z.enum(["EXTERNAL", "RECIPROCAL", "INTERNAL"]);
export const Reconciliation = z.enum([
  "PENDING",
  "MATCH",
  "MISMATCH",
  "UNVERIFIED",
  "LOSS_MAKING",
  "QUOTE_STALE",
  "COST_OVERRUN",
  "BLOCKED",
  "REPLAY",
  "PAID_NOT_DELIVERED",
]);
export const Mode = z.enum(["SURVIVAL", "BALANCED", "SURPLUS"]);

// Field names follow the ledger event JSON in SPEC.md §5 because events are published to HCS as-is.
export const LedgerEvent = z.object({
  intent_id: z.string().min(1),
  agent: z.string().min(1),
  direction: Direction,
  counterparty: hederaId,
  counterparty_type: CounterpartyType,
  quoted: amount,
  authorized: amount,
  settled: amount,
  unit: z.literal("HBAR"),
  marginal_cost: amount,
  allocated_fixed_cost: amount,
  net_margin: z.number(),
  reconciliation: Reconciliation,
  action_taken: z.string().optional(),
  runway_calls: z.number().int().nonnegative(),
  mode: Mode,
  tx_id: z.string().min(1).nullable(),
  ts: isoTime,
});

export const SignalDirection = z.enum(["BUY", "SELL", "HOLD"]);

// What the LLM must return; everything else is added by the agent.
export const LlmSignal = z.object({
  direction: SignalDirection,
  confidence: unit,
  horizonMinutes: z.number().int().min(1).max(1440),
  rationale: z.string().min(1).max(500),
});

export const Signal = LlmSignal.extend({
  agent: z.string().min(1),
  pair: z.literal(PAIR),
  createdAt: isoTime,
});

export const SignalCommitment = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/, "expected a sha-256 hex digest"),
  agent: z.string().min(1),
  createdAt: isoTime,
});

// The resolver's verdict on one expired signal: the realized mainnet price move
// between createdAt and expiresAt, whether the direction held, and the Brier
// score of the confidence (fitness in SPEC.md §4.3 uses 1 − Brier). committed
// is false when the hash was not on the signals topic before expiry; those
// signals are excluded from fitness.
export const Resolution = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/, "expected a sha-256 hex digest"),
  agent: z.string().min(1),
  direction: SignalDirection,
  confidence: unit,
  createdAt: isoTime,
  expiresAt: isoTime,
  // SAUCE per HBAR at createdAt / at expiresAt; change = priceAtExpiry / priceAtSignal − 1.
  priceAtSignal: z.number().positive(),
  priceAtExpiry: z.number().positive(),
  change: z.number(),
  correct: z.boolean(),
  brier: unit,
  committed: z.boolean(),
  resolvedAt: isoTime,
});

export const Claim = z.object({
  netPnl: z.number(),
  accuracy: unit,
  runwayCalls: z.number().int().nonnegative(),
  externalBuyers: z.number().int().nonnegative(),
  // HCS ledger sequence number the claim was computed up to; a buyer recomputes up to
  // the same message, so events landing after the ENS write do not fail the check.
  asOfSeq: z.number().int().positive().optional(),
});

export const ClaimCheck = z.object({
  status: z.enum(["VERIFIED", "VERIFY_FAILED"]),
  claimed: Claim,
  recomputed: Claim,
  tolerance: z.number().nonnegative(),
});

export const Genome = z.object({
  pricePolicy: z.enum(["fixed", "demand", "balance"]),
  priceStep: unit,
  modelTier: z.enum(["rules", "cheap", "strong"]),
  dataFrequencyMinutes: z.number().int().positive(),
  dataSource: z.enum(["free", "x402"]),
  lowThreshold: z.number().int().nonnegative(),
  surplusThreshold: z.number().nonnegative(),
  targetMargin: unit,
  horizonMinutes: z.number().int().positive(),
  confidenceThreshold: unit,
});

export const AgentRecord = z.object({
  name: z.string().min(1),
  ensName: z.string().min(1),
  role: z.enum(["signal", "control"]),
  hederaAccountId: hederaId,
  status: z.enum(["alive", "retired"]),
  generation: z.number().int().nonnegative(),
  parent: z.string().nullable(),
  genome: Genome,
  mode: Mode,
  price: amount,
});

export const Quote = z.object({
  agent: z.string().min(1),
  price: amount,
  unit: z.literal("HBAR"),
  expiresAt: isoTime,
});

export const TraderDecision = z.object({
  id: z.string().min(1),
  ts: isoTime,
  action: z.enum(["BUY_SIGNAL", "SKIP_SIGNAL", "VERIFY_FAILED", "TRADE", "NO_TRADE"]),
  seller: z.string().nullable(),
  rationaleHash: z.string().nullable(),
  // Plain-text reason code with its numbers, readable on HashScan (e.g.
  // "FEE_EXCEEDS_EDGE expected=0.15% fee=0.30%"); optional for older messages.
  reason: z.string().optional(),
  signalsUsed: z.array(z.string()),
  claimCheck: ClaimCheck.nullable(),
  txId: z.string().nullable(),
});

// data/trader-control.json, shared by the API and the trader: the API owns
// emergencyStop and approvals, the trader owns pending; each rewrites only its own
// field. A trade above the approval threshold waits in pending for the panel.
export const PendingTrade = z.object({
  proposalId: z.string().min(1),
  amountHbar: amount,
  direction: z.enum(["HBAR_TO_SAUCE", "SAUCE_TO_HBAR"]),
  edge: z.number(),
  rationale: z.string(),
  signalsUsed: z.array(z.string()),
  createdAt: isoTime,
});

export const TraderControl = z.object({
  emergencyStop: z.boolean().default(false),
  approvals: z.array(z.object({ proposalId: z.string().min(1), approvedAt: isoTime })).default([]),
  pending: z.array(PendingTrade).default([]),
});

export const LineageEvent = z.object({
  type: z.enum(["BIRTH", "RETIREMENT", "BIRTH_REJECTED"]),
  agent: z.string().min(1),
  parent: z.string().nullable(),
  generation: z.number().int().nonnegative(),
  genome: Genome.nullable(),
  reason: z.string().min(1),
  ts: isoTime,
});

export type Direction = z.infer<typeof Direction>;
export type CounterpartyType = z.infer<typeof CounterpartyType>;
export type Reconciliation = z.infer<typeof Reconciliation>;
export type Mode = z.infer<typeof Mode>;
export type LedgerEvent = z.infer<typeof LedgerEvent>;
export type SignalDirection = z.infer<typeof SignalDirection>;
export type LlmSignal = z.infer<typeof LlmSignal>;
export type Signal = z.infer<typeof Signal>;
export type SignalCommitment = z.infer<typeof SignalCommitment>;
export type Resolution = z.infer<typeof Resolution>;
export type Claim = z.infer<typeof Claim>;
export type ClaimCheck = z.infer<typeof ClaimCheck>;
export type Genome = z.infer<typeof Genome>;
export type AgentRecord = z.infer<typeof AgentRecord>;
export type Quote = z.infer<typeof Quote>;
export type TraderDecision = z.infer<typeof TraderDecision>;
export type LineageEvent = z.infer<typeof LineageEvent>;
export type PendingTrade = z.infer<typeof PendingTrade>;
export type TraderControl = z.infer<typeof TraderControl>;
