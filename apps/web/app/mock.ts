// Mock data for the panel until it reads the API (SPEC.md §8). Numbers follow the
// core scenario in SPEC.md §2; ids and transactions are placeholders, not on-chain.
import type { AgentRecord, Genome, LedgerEvent, TraderDecision } from "@darwin/shared";

const genome: Genome = {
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

export const fleet: AgentRecord[] = [
  {
    name: "news",
    ensName: "news.darwin.eth",
    role: "signal",
    hederaAccountId: "0.0.5001",
    status: "alive",
    generation: 0,
    parent: null,
    genome,
    mode: "BALANCED",
    price: 0.08,
  },
  {
    name: "flow",
    ensName: "flow.darwin.eth",
    role: "signal",
    hederaAccountId: "0.0.5002",
    status: "alive",
    generation: 0,
    parent: null,
    genome: { ...genome, dataFrequencyMinutes: 30 },
    mode: "SURPLUS",
    price: 0.05,
  },
  {
    name: "control",
    ensName: "control.darwin.eth",
    role: "control",
    hederaAccountId: "0.0.5003",
    status: "alive",
    generation: 0,
    parent: null,
    genome: { ...genome, modelTier: "strong" },
    mode: "SURVIVAL",
    price: 0.2,
  },
];

const claimed = { netPnl: 5, accuracy: 0.8, runwayCalls: 120, externalBuyers: 4 };
const recomputed = { netPnl: -1.2, accuracy: 0.41, runwayCalls: 9, externalBuyers: 0 };

// The same seller and claim, seen by both buyers.
export const naiveDecision: TraderDecision = {
  id: "dec_naive_1",
  ts: "2026-12-05T14:20:00.000Z",
  action: "BUY_SIGNAL",
  seller: "control.darwin.eth",
  rationaleHash: null,
  signalsUsed: [],
  claimCheck: null,
  txId: "0.0.6001@1796380800.000000001",
};

export const darwinDecision: TraderDecision = {
  id: "dec_darwin_1",
  ts: "2026-12-05T14:20:02.000Z",
  action: "VERIFY_FAILED",
  seller: "control.darwin.eth",
  rationaleHash: null,
  signalsUsed: [],
  claimCheck: { status: "VERIFY_FAILED", claimed, recomputed, tolerance: 0.05 },
  txId: null,
};

export const naivePaid = 0.2;

const event = (overrides: Partial<LedgerEvent>): LedgerEvent => ({
  intent_id: "req_0",
  agent: "news.darwin.eth",
  direction: "INBOUND_SALE",
  counterparty: "0.0.6001",
  counterparty_type: "EXTERNAL",
  quoted: 0.08,
  authorized: 0.08,
  settled: 0.08,
  unit: "HBAR",
  marginal_cost: 0.012,
  allocated_fixed_cost: 0.05,
  net_margin: 0.018,
  reconciliation: "MATCH",
  runway_calls: 34,
  mode: "BALANCED",
  tx_id: "0.0.6001@1796380000.000000001",
  ts: "2026-12-05T14:00:00.000Z",
  ...overrides,
});

export const ledgers: Record<string, LedgerEvent[]> = {
  news: [
    event({ intent_id: "req_3", ts: "2026-12-05T14:15:00.000Z", tx_id: "0.0.6001@1796380500.000000001", reconciliation: "PENDING" }),
    event({
      intent_id: "req_2",
      ts: "2026-12-05T14:10:00.000Z",
      quoted: 0.05,
      authorized: 0.05,
      settled: 0.05,
      net_margin: -0.012,
      reconciliation: "LOSS_MAKING",
      action_taken: "AUTO_REPRICE 0.05 -> 0.08",
      tx_id: "0.0.6001@1796380200.000000001",
    }),
    event({
      intent_id: "req_1",
      direction: "OUTBOUND_COST",
      counterparty: "0.0.7001",
      counterparty_type: "EXTERNAL",
      quoted: 0.01,
      authorized: 0.01,
      settled: 0.01,
      net_margin: -0.01,
      tx_id: "0.0.5001@1796379900.000000001",
      ts: "2026-12-05T14:05:00.000Z",
    }),
  ],
  control: [
    event({
      intent_id: "req_9",
      agent: "control.darwin.eth",
      counterparty: "0.0.6002",
      counterparty_type: "INTERNAL",
      quoted: 0.2,
      authorized: 0.2,
      settled: 0.2,
      marginal_cost: 0.3,
      allocated_fixed_cost: 0.4,
      net_margin: -0.5,
      reconciliation: "LOSS_MAKING",
      runway_calls: 9,
      mode: "SURVIVAL",
      tx_id: "0.0.6002@1796380100.000000001",
      ts: "2026-12-05T14:08:00.000Z",
    }),
    event({
      intent_id: "req_8",
      agent: "control.darwin.eth",
      counterparty: "0.0.6002",
      counterparty_type: "INTERNAL",
      quoted: 0.2,
      authorized: 0.2,
      settled: 0.2,
      marginal_cost: 0.3,
      allocated_fixed_cost: 0.4,
      net_margin: -0.5,
      reconciliation: "PAID_NOT_DELIVERED",
      runway_calls: 11,
      mode: "SURVIVAL",
      tx_id: "0.0.6002@1796379800.000000001",
      ts: "2026-12-05T14:03:00.000Z",
    }),
  ],
  flow: [],
};
