import { test } from "node:test";
import assert from "node:assert/strict";
import { fleetShieldPolicy, HBAR402_PAY_TO } from "@darwin/fleet";
import { summarize } from "@darwin/runway";
import type { LedgerEvent, Mode } from "@darwin/shared";
import type { FleetAgent } from "./fleet.ts";
import {
  createFreshCheck,
  FRESH_CHECK_ACTION,
  FRESH_CHECK_QUOTE_TIMEOUT_MS,
  FRESH_CHECK_REUSE_MS,
  FRESH_CHECK_SETTLE_TIMEOUT_MS,
  FRESH_CHECK_TIMEOUT_ACTION,
  type FreshCheckDeps,
} from "./fresh-check.ts";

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
  const clock = { ms: Date.parse("2026-12-05T20:00:00Z") };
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
    now: () => new Date(clock.ms),
  };
  return { deps, published, calls, clock };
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
  assert.deepEqual(outcome, { status: "fresh", stale: false, marginalCost: 0.01, txId: "0.0.9185802@1796497508.000000001" });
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
  const { deps, clock } = fake(0.01, [0.1, 0.102, 0.0965, 0.0965]);
  const check = createFreshCheck(deps);
  const news = agent("BALANCED");
  assert.equal((await check(news, "h1", "tx1")).status, "fresh"); // reference 0.1
  clock.ms += FRESH_CHECK_REUSE_MS;
  assert.equal((await check(news, "h1", "tx2")).status, "fresh"); // +2%
  clock.ms += FRESH_CHECK_REUSE_MS;
  assert.deepEqual(await check(news, "h1", "tx3"), {
    status: "stale",
    stale: true,
    marginalCost: 0.01,
    txId: "0.0.9185802@1796497508.000000003",
  }); // -3.5%
  assert.equal((await check(news, "h2", "tx4")).status, "fresh"); // a new signal takes a new reference
});

test("later sales of the same signal reuse its paid check for 5 minutes: no payment, no cost event", async () => {
  const { deps, published, calls, clock } = fake(0.01, [0.1, 0.0965]);
  const check = createFreshCheck(deps);
  const news = agent("BALANCED");
  await check(news, "h1", "tx1");
  clock.ms += FRESH_CHECK_REUSE_MS - 1;
  assert.deepEqual(await check(news, "h1", "tx2"), {
    status: "reused",
    stale: false,
    marginalCost: 0,
    txId: "0.0.9185802@1796497508.000000001",
  });
  assert.equal(calls.pay, 1);
  assert.equal(published.length, 1);

  // Five minutes after the paid check, the next sale pays again; the result it reuses carries the stale flag.
  clock.ms += 1;
  assert.equal((await check(news, "h1", "tx3")).status, "stale");
  assert.equal(calls.pay, 2);
  assert.deepEqual(await check(news, "h1", "tx4"), {
    status: "reused",
    stale: true,
    marginalCost: 0,
    txId: "0.0.9185802@1796497508.000000002",
  });
  assert.equal(published.length, 2);
});

test("concurrent sales of one signal share one payment, and a failed check is retried by the next sale", async () => {
  const { deps, calls } = fake(0.01, [new Error("hbar402 down"), 0.1]);
  const check = createFreshCheck(deps);
  const news = agent("BALANCED");
  assert.equal((await check(news, "h1", "tx1")).status, "unavailable");
  const [first, second] = await Promise.all([check(news, "h1", "tx2"), check(news, "h1", "tx3")]);
  assert.equal(first.status, "fresh");
  assert.equal(second.status, "reused");
  assert.equal(calls.pay, 2);
});

// Resolves once the abort signal fires, rejecting like an aborted fetch.
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
}
const settle = () => new Promise((done) => setImmediate(done));

test("before the payment is sent, a slow hbar402 is cut off after 5 s and nothing is written", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { deps, published, calls } = fake(0.01, []);
  deps.quote = (signal) => untilAborted(signal);
  const pending = createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  await settle();
  t.mock.timers.tick(FRESH_CHECK_QUOTE_TIMEOUT_MS);
  assert.deepEqual(await pending, { status: "unavailable", stale: false, marginalCost: 0 });
  assert.equal(calls.pay, 0);
  assert.equal(published.length, 0);
});

test("after the payment is sent, the check waits 15 s for settlement, not 5 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { deps, published } = fake(0.01, []);
  let aborted = false;
  let answer: ((value: { txId: string; usd: number }) => void) | undefined;
  deps.pay = (_agent, _amount, signal, onSent) => {
    onSent();
    signal.addEventListener("abort", () => {
      aborted = true;
    });
    return new Promise((resolve) => {
      answer = resolve;
    });
  };
  const pending = createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  await settle();
  t.mock.timers.tick(FRESH_CHECK_QUOTE_TIMEOUT_MS + 1);
  assert.equal(aborted, false);
  answer!({ txId: "0.0.9185802@1796501164.227656621", usd: 0.1 });
  assert.deepEqual(await pending, { status: "fresh", stale: false, marginalCost: 0.01, txId: "0.0.9185802@1796501164.227656621" });
  assert.equal(published[0].tx_id, "0.0.9185802@1796501164.227656621");
});

test("a settlement slower than 15 s after the payment is sent is aborted and written UNVERIFIED", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { deps, published } = fake(0.01, []);
  deps.pay = (_agent, _amount, signal, onSent) => {
    onSent();
    return untilAborted(signal);
  };
  const pending = createFreshCheck(deps)(agent("BALANCED"), "h1", "0.0.7777@1");
  await settle();
  t.mock.timers.tick(FRESH_CHECK_SETTLE_TIMEOUT_MS);
  assert.deepEqual(await pending, { status: "unavailable", stale: false, marginalCost: 0.01 });
  assert.equal(published[0].reconciliation, "UNVERIFIED");
});
