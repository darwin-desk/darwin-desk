import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@hiero-ledger/sdk";
import { createApp } from "./app.ts";
import type { Fleet } from "./fleet.ts";

const fleet: Fleet = { signalsTopicId: "0.0.1000", agents: [] };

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
  } finally {
    server.close();
    globalThis.fetch = originalFetch;
  }
});
