import { test } from "node:test";
import assert from "node:assert/strict";
import type { Buyer, Purchase } from "@darwin/hedera";
import { createDarwin, PriceAboveMax } from "./index.ts";

const FUTURE = new Date(Date.now() + 60_000).toISOString();
const PAST = new Date(Date.now() - 60_000).toISOString();

const signal = {
  direction: "BUY",
  confidence: 0.7,
  horizonMinutes: 15,
  rationale: "test rationale",
  agent: "news",
  pair: "HBAR/SAUCE",
  createdAt: new Date("2026-12-04T12:00:00Z").toISOString(),
};

const quote = (price: number, expiresAt: string = FUTURE) => ({ agent: "news", price, unit: "HBAR", expiresAt });

const okFetch = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

const settled = (body: unknown): Purchase<unknown> => ({
  status: 200,
  paymentStatus: "settled",
  txId: "0.0.1000@123.456",
  payer: "0.0.1000",
  body,
});

const fakeBuyer = (purchase: Purchase<unknown>, calls: string[]): Buyer => ({
  async buy<T>(url: string): Promise<Purchase<T>> {
    calls.push(url);
    return purchase as Purchase<T>;
  },
});

const keys = { accountId: "0.0.1000", privateKey: "00".repeat(32) };

test("a quote within maxPrice buys the signal through x402", async () => {
  const calls: string[] = [];
  const darwin = createDarwin({
    ...keys,
    resolve: async () => "http://localhost:4021",
    fetch: okFetch(quote(0.01)),
    buyer: fakeBuyer(settled({ signal, commitment: "0".repeat(64) }), calls),
  });
  const result = await darwin.buy("news", { maxPrice: 0.05 });
  assert.equal(result.signal.direction, "BUY");
  assert.equal(result.signal.confidence, 0.7);
  assert.equal(result.txId, "0.0.1000@123.456");
  assert.equal(result.price, 0.01);
  assert.equal(result.commitment, "0".repeat(64));
  assert.deepEqual(calls, ["http://localhost:4021/v1/agents/news/signal"]);
});

test("a quote above maxPrice rejects with PriceAboveMax without paying", async () => {
  const calls: string[] = [];
  const darwin = createDarwin({
    ...keys,
    resolve: async () => "http://localhost:4021",
    fetch: okFetch(quote(0.2)),
    buyer: fakeBuyer(settled({ signal, commitment: "0".repeat(64) }), calls),
  });
  await assert.rejects(darwin.buy("news", { maxPrice: 0.05 }), (error: unknown) => {
    assert.ok(error instanceof PriceAboveMax);
    assert.equal(error.quoted, 0.2);
    assert.equal(error.maxPrice, 0.05);
    return true;
  });
  assert.deepEqual(calls, []);
});

test("an expired quote rejects without paying", async () => {
  const calls: string[] = [];
  const darwin = createDarwin({
    ...keys,
    resolve: async () => "http://localhost:4021",
    fetch: okFetch(quote(0.01, PAST)),
    buyer: fakeBuyer(settled({ signal, commitment: "0".repeat(64) }), calls),
  });
  await assert.rejects(darwin.buy("news", { maxPrice: 0.05 }), /expired/);
  assert.deepEqual(calls, []);
});

test("a purchase that answers 402 rejects", async () => {
  const calls: string[] = [];
  const darwin = createDarwin({
    ...keys,
    resolve: async () => "http://localhost:4021",
    fetch: okFetch(quote(0.01)),
    buyer: fakeBuyer(
      { status: 402, paymentStatus: "payment_required", txId: undefined, payer: undefined, body: {} },
      calls,
    ),
  });
  await assert.rejects(darwin.buy("news", { maxPrice: 0.05 }), /HTTP 402/);
  assert.deepEqual(calls, ["http://localhost:4021/v1/agents/news/signal"]);
});

test("a signal body that fails the Signal schema rejects", async () => {
  const calls: string[] = [];
  const darwin = createDarwin({
    ...keys,
    resolve: async () => "http://localhost:4021",
    fetch: okFetch(quote(0.01)),
    buyer: fakeBuyer(settled({ signal: { direction: "MAYBE" }, commitment: "0".repeat(64) }), calls),
  });
  await assert.rejects(darwin.buy("news", { maxPrice: 0.05 }));
  assert.deepEqual(calls, ["http://localhost:4021/v1/agents/news/signal"]);
});

test("without resolve, buy needs the ENS env vars", async () => {
  const savedSepolia = process.env.SEPOLIA_RPC_URL;
  const savedParent = process.env.ENS_PARENT_NAME;
  delete process.env.SEPOLIA_RPC_URL;
  delete process.env.ENS_PARENT_NAME;
  try {
    const calls: string[] = [];
    const darwin = createDarwin({
      ...keys,
      fetch: okFetch(quote(0.01)),
      buyer: fakeBuyer(settled({ signal, commitment: "0".repeat(64) }), calls),
    });
    await assert.rejects(darwin.buy("news", { maxPrice: 0.05 }), /SEPOLIA_RPC_URL/);
    assert.deepEqual(calls, []);
  } finally {
    if (savedSepolia === undefined) delete process.env.SEPOLIA_RPC_URL;
    else process.env.SEPOLIA_RPC_URL = savedSepolia;
    if (savedParent === undefined) delete process.env.ENS_PARENT_NAME;
    else process.env.ENS_PARENT_NAME = savedParent;
  }
});
