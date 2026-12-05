import { test } from "node:test";
import assert from "node:assert/strict";
import { fleetShieldPolicy, HBAR402_PAY_TO } from "@darwin/fleet";
import { summarize } from "@darwin/runway";
import type { LedgerEvent, Mode } from "@darwin/shared";
import type { FleetAgent } from "./fleet.ts";
import { createFreshCheck, FRESH_CHECK_ACTION, FRESH_CHECK_TIMEOUT_ACTION, type FreshCheckDeps } from "./fresh-check.ts";

function agent(mode: Mode): FleetAgent {
  return {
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
      mode,
      price: 0.01,
    },
    keys: { accountId: "0.0.5001", privateKey: "00".repeat(32), evmAddress: `0x${"00".repeat(20)}` },
    ledgerTopicId: "0.0.2000",
  };
}

// A fake hbar402 that quotes `price` and answers each paid call with the next usd;
// an Error fails before the payment is sent, a "sent" error after it.
function fake(price: number, usds: (number | Error | { sent: Error })[]) {
  const published: LedgerEvent[] = [];
  const calls = { quote: 0, pay: 0 };
  const deps: FreshCheckDeps = {
    policy: fleetShieldPolicy("0.0.9000"),
    runwayCalls: async () => 42,
    quote: async () => {
      calls.quote++;
      return { amount: price, payTo: HBAR402_PAY_TO };
    },
    pay: async (_agent, _amount, _signal, onSent) => {
      const next = usds[calls.pay++];
      if (next instanceof Error) throw next;
      onSent();
      if (typeof next === "object") throw next.sent;
      return { txId: `0.0.9185802@1796497508.00000000${calls.pay}`, usd: next };
    },
    publish: async (_agent, event) => {
      published.push(event);
    },
    now: () => new Date("2026-12-05T20:00:00Z"),
  };
  return { deps, published, calls };
}

test("SURVIVAL skips the fresh check: nothing quoted, paid or written", async () => {
  const { deps, published, calls } = fake(0.01, [0.1]);
  const outcome = await createFreshCheck(deps)(agent("SURVIVAL"), "h1", "0.0.7777@1");
  assert.deepEqual(outcome, { status: "skipped", stale: false, marginalCost: 0 });
  assert.deepEqual(calls, { quote: 0, pay: 0 });
  assert.equal(published.length, 0);
});

test("a price above the per-call limit is BLOCKED by the shield and never paid", async () => {
  const { deps, published, calls } = fake(0.02, [0.1]);
  const outcome = await createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  assert.deepEqual(outcome, { status: "blocked", stale: false, marginalCost: 0 });
  assert.equal(calls.pay, 0);
  assert.equal(published.length, 1);
  assert.equal(published[0].direction, "OUTBOUND_COST");
  assert.equal(published[0].reconciliation, "BLOCKED");
  assert.equal(published[0].counterparty, HBAR402_PAY_TO);
  assert.equal(published[0].settled, 0);
  assert.equal(published[0].action_taken, "PER_CALL_LIMIT");
});

test("a failing or timed-out hbar402 leaves the check unavailable and writes no cost", async () => {
  const { deps, published } = fake(0.01, [new Error("The operation was aborted due to timeout")]);
  const outcome = await createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  assert.deepEqual(outcome, { status: "unavailable", stale: false, marginalCost: 0 });
  assert.equal(published.length, 0);
});

test("a timeout after the payment went out still writes the cost, UNVERIFIED with no tx id, and it counts", async () => {
  const { deps, published } = fake(0.01, [{ sent: new Error("The operation was aborted due to timeout") }]);
  const outcome = await createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  assert.deepEqual(outcome, { status: "unavailable", stale: false, marginalCost: 0.01 });
  assert.equal(published.length, 1);
  const [event] = published;
  assert.equal(event.direction, "OUTBOUND_COST");
  assert.equal(event.counterparty, HBAR402_PAY_TO);
  assert.equal(event.counterparty_type, "EXTERNAL");
  assert.equal(event.reconciliation, "UNVERIFIED");
  assert.equal(event.tx_id, null);
  assert.equal(event.settled, 0.01);
  assert.equal(event.action_taken, FRESH_CHECK_TIMEOUT_ACTION);
  assert.equal(summarize(published).costs, 0.01);
});

test("a paid check writes one EXTERNAL OUTBOUND_COST with the settlement tx and real runway", async () => {
  const { deps, published } = fake(0.01, [0.1]);
  const outcome = await createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  assert.deepEqual(outcome, { status: "fresh", stale: false, marginalCost: 0.01 });
  assert.equal(published.length, 1);
  assert.deepEqual(published[0], {
    intent_id: "fresh_0.0.7777@1",
    agent: "news.darwin.eth",
    direction: "OUTBOUND_COST",
    counterparty: HBAR402_PAY_TO,
    counterparty_type: "EXTERNAL",
    quoted: 0.01,
    authorized: 0.01,
    settled: 0.01,
    unit: "HBAR",
    marginal_cost: 0,
    allocated_fixed_cost: 0,
    net_margin: -0.01,
    reconciliation: "PENDING",
    runway_calls: 42,
    mode: "BALANCED",
    tx_id: "0.0.9185802@1796497508.000000001",
    ts: "2026-12-05T20:00:00.000Z",
    action_taken: FRESH_CHECK_ACTION,
  });
});

test("a signal is stale once HBAR/USD moved more than 3% from its first sale's price", async () => {
  const { deps } = fake(0.01, [0.1, 0.102, 0.0965, 0.0965]);
  const check = createFreshCheck(deps);
  const news = agent("BALANCED");
  assert.equal((await check(news, "h1", "tx1")).status, "fresh"); // reference 0.1
  assert.equal((await check(news, "h1", "tx2")).status, "fresh"); // +2%
  assert.deepEqual(await check(news, "h1", "tx3"), { status: "stale", stale: true, marginalCost: 0.01 }); // -3.5%
  assert.equal((await check(news, "h2", "tx4")).status, "fresh"); // a new signal takes a new reference
});
