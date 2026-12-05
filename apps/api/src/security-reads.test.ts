import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@hiero-ledger/sdk";
import { createApp } from "./app.ts";
import type { Fleet, FleetAgent } from "./fleet.ts";

const news = {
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
} satisfies FleetAgent;

const fleet: Fleet = { signalsTopicId: "0.0.1000", agents: [news] };

// RPC providers carry the API key in the URL path (…/v2/<key>); viem only masks
// user:pass@ credentials, so an RPC failure message still holds the key.
test("SEC-02: a failing ENS lookup does not return the RPC URL or its key", async () => {
  const fakeKey = "sec02-not-a-real-key";
  process.env.SEPOLIA_RPC_URL = `https://rpc.sepolia.example.test/v2/${fakeKey}`;
  process.env.ENS_PARENT_NAME = "darwin.eth";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("http://127.0.0.1:")) return originalFetch(input, init);
    throw new TypeError("fetch failed");
  }) as typeof fetch;

  const app = createApp({
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-sec02.test",
    latestSignal: async () => null,
  });
  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    const port = (server.address() as { port: number }).port;
    const res = await originalFetch(`http://127.0.0.1:${port}/v1/ens/profile?name=news`);
    const body = await res.text();
    assert.equal(res.status, 500);
    assert.ok(!body.includes(fakeKey), `response leaks the RPC key: ${body.slice(0, 200)}`);

    const unknown = await originalFetch(`http://127.0.0.1:${port}/v1/ens/profile?name=%E2%80%8B`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: "unknown agent" });
  } finally {
    server.close();
    globalThis.fetch = originalFetch;
  }
});
