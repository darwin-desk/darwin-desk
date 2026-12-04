import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@hiero-ledger/sdk";
import { createApp } from "./app.ts";
import type { Fleet } from "./fleet.ts";

const fleet: Fleet = {
  signalsTopicId: "0.0.1000",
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

// The paid route is never hit here, so the Hedera client can be a stub.
async function withApp(handler: (port: number) => Promise<void>): Promise<void> {
  const app = createApp({
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-app.test",
    latestSignal: async () => null,
    now: () => new Date("2026-12-04T12:00:00Z"),
  });
  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    await handler((server.address() as { port: number }).port);
  } finally {
    server.close();
  }
}

test("GET /v1/fleet lists records without keys", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/fleet`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { agents: unknown[] };
    assert.equal(body.agents.length, 1);
    const text = JSON.stringify(body);
    assert.ok(text.includes("news"));
    assert.ok(!text.includes("privateKey"));
    assert.ok(!text.includes("evmAddress"));
  });
});

test("POST /v1/agents/:name/quote returns price and expiry", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/agents/news/quote`, { method: "POST" });
    assert.equal(res.status, 200);
    const quote = (await res.json()) as { price: number; expiresAt: string };
    assert.equal(quote.price, 0.01);
    assert.equal(quote.expiresAt, "2026-12-04T12:01:00.000Z");
  });
});

test("quote for an unknown agent is 404", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/agents/ghost/quote`, { method: "POST" });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "unknown agent" });
  });
});

test("signal route for an unknown agent is 404", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/agents/ghost/signal`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "unknown agent" });
  });
});

test("POST /v1/evolution/run returns 503 when unconfigured and 200 when wired", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, { method: "POST" });
    assert.equal(res.status, 503);
  });

  let triggered = 0;
  const app = createApp({
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-app.test",
    latestSignal: async () => null,
    runEvolution: async () => {
      triggered += 1;
      return { retirements: [], birth: null, lineageEvents: [] };
    },
  });
  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, { method: "POST" });
    assert.equal(res.status, 200);
    assert.equal(triggered, 1);
    assert.deepEqual(await res.json(), { retirements: [], birth: null, lineageEvents: [] });
  } finally {
    server.close();
  }
});
