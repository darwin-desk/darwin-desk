import { test } from "node:test";
import assert from "node:assert/strict";
import type { Fleet } from "./fleet.ts";
import { agentNameFromPath, autoPrice, counterpartyType, hbarToTinybars, quoteFor, signalHash } from "./pricing.ts";
import { HBAR402_PAY_TO } from "@darwin/fleet";
import { buildCostEvent, buildSaleEvent } from "@darwin/runway";
import type { LedgerEvent, Mode, Signal } from "@darwin/shared";

const fleet: Fleet = {
  signalsTopicId: "0.0.1000",
  internalAccounts: ["0.0.6000"],
  agents: [
    {
      record: {
        name: "news",
        ensName: "news.darwin.eth",
        role: "signal",
        hederaAccountId: "0.0.5001",
        status: "alive",
        generation: 0,
        parent: null,
        genome: {
          pricePolicy: "demand",
          priceStep: 0.1,
          modelTier: "cheap",
          dataFrequencyMinutes: 5,
          dataSource: "free",
          lowThreshold: 10,
          surplusThreshold: 5,
          targetMargin: 0.2,
          horizonMinutes: 15,
          confidenceThreshold: 0.55,
        },
        mode: "BALANCED",
        price: 0.01,
      },
      keys: { accountId: "0.0.5001", privateKey: "00".repeat(32), evmAddress: `0x${"00".repeat(20)}` },
      ledgerTopicId: "0.0.2000",
    },
  ],
};

test("hbarToTinybars converts and rounds to an integer string", () => {
  assert.equal(hbarToTinybars(0.01), "1000000");
  assert.equal(hbarToTinybars(1), "100000000");
  assert.equal(hbarToTinybars(0.000000006), "1");
  assert.equal(hbarToTinybars(0.000000004), "0");
});

test("hbarToTinybars rejects negative prices", () => {
  assert.throws(() => hbarToTinybars(-0.01));
});

test("agentNameFromPath extracts the agent from the signal route only", () => {
  assert.equal(agentNameFromPath("/v1/agents/news/signal"), "news");
  assert.equal(agentNameFromPath("/v1/agents/flow/signal"), "flow");
  assert.equal(agentNameFromPath("/v1/agents/news/quote"), null);
  assert.equal(agentNameFromPath("/v1/fleet"), null);
  assert.equal(agentNameFromPath("/v1/agents/news/signal/extra"), null);
  assert.equal(agentNameFromPath(""), null);
});

test("counterpartyType marks the operator, fleet accounts and internalAccounts INTERNAL", () => {
  assert.equal(counterpartyType("0.0.9000", fleet, "0.0.9000"), "INTERNAL");
  assert.equal(counterpartyType("0.0.5001", fleet, "0.0.9000"), "INTERNAL");
  assert.equal(counterpartyType("0.0.6000", fleet, "0.0.9000"), "INTERNAL");
  assert.equal(counterpartyType("0.0.9999", fleet, "0.0.9000"), "EXTERNAL");
});

test("signalHash is a stable 64-char hex digest", () => {
  const signal: Signal = {
    agent: "news",
    pair: "HBAR/SAUCE",
    direction: "BUY",
    confidence: 0.6,
    horizonMinutes: 15,
    rationale: "test",
    createdAt: "2026-12-04T12:00:00Z",
  };
  const hash = signalHash(signal);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(signalHash(signal), hash);
  assert.notEqual(signalHash({ ...signal, direction: "SELL" }), hash);
});

test("quoteFor prices the agent and expires 60 s later", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const quote = quoteFor(fleet.agents[0], now);
  assert.equal(quote.agent, "news");
  assert.equal(quote.price, 0.01);
  assert.equal(quote.unit, "HBAR");
  assert.equal(quote.expiresAt, "2026-12-04T12:01:00.000Z");
});

// One completed two-hour period (10:00-12:00) with a given production cost and
// one sale, plus a costly event in the running period that must be ignored.
const NOW = new Date("2026-12-04T12:30:00Z");
function ledger(cost: number): LedgerEvent[] {
  const common = { agent: "news.darwin.eth", runwayCalls: 0, mode: "BALANCED" as Mode };
  return [
    buildCostEvent({ ...common, intentId: "c1", vendor: "0.0.9000", estimated: cost, cap: cost, settled: cost, txId: "0.0.5001@1", ts: "2026-12-04T10:10:00Z" }),
    buildSaleEvent({
      ...common,
      intentId: "s1",
      counterparty: "0.0.7777",
      counterpartyType: "EXTERNAL",
      quoted: 0.01,
      authorized: 0.01,
      settled: 0.01,
      marginalCost: 0,
      allocatedFixedCost: 0,
      stale: false,
      txId: "0.0.7777@1",
      ts: "2026-12-04T11:00:00Z",
    }),
    buildCostEvent({ ...common, intentId: "c2", vendor: "0.0.9000", estimated: 1, cap: 1, settled: 1, txId: "0.0.5001@2", ts: "2026-12-04T12:10:00Z" }),
  ];
}

function agentWith(mode: Mode, pricePolicy: "demand" | "fixed" = "demand") {
  const agent = fleet.agents[0];
  return { ...agent, record: { ...agent.record, mode, genome: { ...agent.record.genome, pricePolicy } } };
}

test("autoPrice leaves a fixed-price agent alone even at a loss", () => {
  assert.equal(autoPrice(agentWith("BALANCED", "fixed"), ledger(0.05), NOW, "reprice_x", 0), null);
  assert.equal(autoPrice(agentWith("SURVIVAL", "fixed"), ledger(0.05), NOW, "reprice_x", 0), null);
});

test("autoPrice keeps the price when it covers the cost per sale", () => {
  assert.equal(autoPrice(agentWith("BALANCED"), ledger(0.004), NOW, "reprice_x", 0), null);
  assert.equal(autoPrice(agentWith("SURPLUS"), ledger(0.004), NOW, "reprice_x", 0), null);
});

test("autoPrice reprices a loss to cost times one plus the target margin and records LOSS_MAKING", () => {
  const change = autoPrice(agentWith("BALANCED"), ledger(0.05), NOW, "reprice_x", 0);
  assert.equal(change?.price, 0.06);
  assert.deepEqual(change?.event, {
    intent_id: "reprice_x",
    agent: "news.darwin.eth",
    direction: "INBOUND_SALE",
    counterparty: "0.0.5001",
    counterparty_type: "INTERNAL",
    quoted: 0.01,
    authorized: 0.06,
    settled: 0,
    unit: "HBAR",
    marginal_cost: 0,
    allocated_fixed_cost: 0.05,
    net_margin: 0.01 - 0.05,
    reconciliation: "LOSS_MAKING",
    action_taken: "AUTO_REPRICE 0.01 -> 0.06",
    runway_calls: 0,
    mode: "BALANCED",
    tx_id: null,
    ts: "2026-12-04T12:30:00.000Z",
  });
});

test("autoPrice in SURVIVAL prices at cost, recording LOSS_MAKING only when the old price was below it", () => {
  const below = autoPrice(agentWith("SURVIVAL"), ledger(0.05), NOW, "reprice_x", 0);
  assert.equal(below?.price, 0.05);
  assert.equal(below?.event?.action_taken, "AUTO_REPRICE 0.01 -> 0.05");
  assert.equal(below?.event?.mode, "SURVIVAL");
  assert.deepEqual(autoPrice(agentWith("SURVIVAL"), ledger(0.004), NOW, "reprice_x", 0), { price: 0.004, event: null });
});

// A completed period with a 0.002 model call, one 0.01 sale and that sale's 0.01 fresh check.
function ledgerWithFreshCheck(): LedgerEvent[] {
  const common = { agent: "news.darwin.eth", runwayCalls: 0, mode: "BALANCED" as Mode };
  const fresh = buildCostEvent({
    ...common,
    intentId: "fresh_s1",
    vendor: HBAR402_PAY_TO,
    estimated: 0.01,
    cap: 0.01,
    settled: 0.01,
    txId: "0.0.9185802@1",
    ts: "2026-12-04T11:00:01Z",
    actionTaken: "fresh check hbar402 hbar-spot",
  });
  return [...ledger(0.002).slice(0, 2), fresh];
}

test("autoPrice counts a fresh check once, as marginal cost, not again in the period's production cost", () => {
  // Fixed cost stays the model call's 0.002; counting the check there too would make it 0.012.
  const change = autoPrice(agentWith("BALANCED"), ledgerWithFreshCheck(), NOW, "reprice_x", 0.01);
  assert.equal(change?.event?.allocated_fixed_cost, 0.002);
  assert.equal(change?.event?.marginal_cost, 0.01);
});

test("a 0.01 price with a 0.01 fresh check is LOSS_MAKING and reprices by repriceOnLoss", () => {
  const change = autoPrice(agentWith("BALANCED"), ledgerWithFreshCheck(), NOW, "reprice_x", 0.01);
  // (c_marginal + C_fixed / N) x (1 + m) = (0.01 + 0.002) x 1.2
  assert.equal(change?.price, 0.0144);
  assert.equal(change?.event?.reconciliation, "LOSS_MAKING");
  assert.equal(change?.event?.action_taken, "AUTO_REPRICE 0.01 -> 0.0144");
  // A sale that reused the check pays nothing itself; its cost per sale is still the
  // ledger's latest paid check over the sales one check served (here one).
  assert.equal(autoPrice(agentWith("BALANCED"), ledgerWithFreshCheck(), NOW, "reprice_x", 0)?.price, 0.0144);
});

// Completed periods 08:00-10:00 and 10:00-12:00 (NOW is 12:30): `salesA` and `salesB`
// sales, one paid 0.01 fresh check in the first, an optional model cost, no other costs.
function demandLedger(salesA: number, salesB: number, modelCost = 0): LedgerEvent[] {
  const common = { agent: "news.darwin.eth", runwayCalls: 0, mode: "BALANCED" as Mode };
  const sale = (id: string, ts: string) =>
    buildSaleEvent({
      ...common,
      intentId: id,
      counterparty: "0.0.7777",
      counterpartyType: "EXTERNAL",
      quoted: 0.01,
      authorized: 0.01,
      settled: 0.01,
      marginalCost: 0,
      allocatedFixedCost: 0,
      stale: false,
      txId: `${id}@1`,
      ts,
    });
  const check = (id: string, ts: string, txId: string | null) => ({
    ...buildCostEvent({ ...common, intentId: id, vendor: HBAR402_PAY_TO, estimated: 0.01, cap: 0.01, settled: 0.01, txId: txId ?? "-", ts }),
    tx_id: txId,
    reconciliation: txId === null ? ("UNVERIFIED" as const) : ("MATCH" as const),
  });
  return [
    ...(modelCost > 0
      ? [buildCostEvent({ ...common, intentId: "m1", vendor: "0.0.9000", estimated: modelCost, cap: modelCost, settled: modelCost, txId: "0.0.5001@9", ts: "2026-12-04T08:05:00Z" })]
      : []),
    check("fresh_a0", "2026-12-04T08:10:00Z", "0.0.9185802@1"),
    // Timed out without a tx id: a cost, but not a check that served sales.
    check("fresh_t0", "2026-12-04T10:10:00Z", null),
    ...Array.from({ length: salesA }, (_, i) => sale(`a${i}`, "2026-12-04T08:10:00Z")),
    ...Array.from({ length: salesB }, (_, i) => sale(`b${i}`, "2026-12-04T10:10:00Z")),
  ];
}

const agentAt = (price: number, pricePolicy: "demand" | "fixed" = "demand") => {
  const agent = agentWith("BALANCED", pricePolicy);
  return { ...agent, record: { ...agent.record, price } };
};

test("autoPrice divides the fresh check's cost by the sales one paid check served", () => {
  // 3 sales, 1 paid check (the unproven one does not count): 0.01 / 3 per sale; the
  // 0.002 model call over 3 expected sales. A 0.003 price is below that, so it reprices.
  const change = autoPrice(agentAt(0.003), demandLedger(3, 0, 0.002).filter((e) => !e.intent_id.startsWith("b")), NOW, "reprice_x", 0);
  assert.equal(change?.event?.marginal_cost, 0.00333333);
  assert.equal(change?.price, 0.0048); // (0.00333333 + 0.002 / 3) x 1.2, rounded up to a tinybar
});

test("autoPrice steps a demand price down while sales fall, and stops at the cost floor", () => {
  // 3 then 1 sale: the last period is below the average. 4 sales per check: marginal 0.0025,
  // floor 0.0025 x 1.2 = 0.003.
  const events = demandLedger(3, 1);
  const prices: number[] = [];
  let price = 0.01;
  for (let change = autoPrice(agentAt(price), events, NOW, "reprice_x", 0); change !== null; change = autoPrice(agentAt(price), events, NOW, "reprice_x", 0)) {
    assert.equal(change.event, null);
    price = change.price;
    prices.push(price);
  }
  assert.deepEqual(prices.slice(0, 3), [0.009, 0.0081, 0.00729]);
  assert.equal(prices.at(-1), 0.003);
  assert.ok(prices.length < 20);
  // Sales holding at the average leave the price alone.
  assert.equal(autoPrice(agentAt(0.01), demandLedger(2, 2), NOW, "reprice_x", 0), null);
});

test("autoPrice reprices a loss before any demand step, and leaves a fixed price alone", () => {
  const change = autoPrice(agentAt(0.002), demandLedger(3, 1), NOW, "reprice_x", 0);
  assert.equal(change?.price, 0.003);
  assert.equal(change?.event?.reconciliation, "LOSS_MAKING");
  assert.equal(autoPrice(agentAt(0.01, "fixed"), demandLedger(3, 1), NOW, "reprice_x", 0), null);
});
