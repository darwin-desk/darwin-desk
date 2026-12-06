import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@hiero-ledger/sdk";
import { APPROVAL_TTL_MS } from "@darwin/shared";
import { createApp } from "./app.ts";
import type { Fleet, FleetAgent } from "./fleet.ts";

const TOKEN = "local-test-token-0123456789";
const NOW = new Date("2026-12-05T20:00:00.000Z");

function agent(name: string, status: "alive" | "retired", accountId: string): FleetAgent {
  return {
    record: {
      name,
      ensName: `${name}.darwin.eth`,
      role: "signal",
      hederaAccountId: accountId,
      status,
      generation: 0,
      parent: null,
      genome: {
        pricePolicy: "demand",
        priceStep: 0.1,
        modelTier: "cheap",
        dataFrequencyMinutes: 15,
        dataSource: "free",
        lowThreshold: 10,
        surplusThreshold: 0.2,
        targetMargin: 0.2,
        horizonMinutes: 360,
        confidenceThreshold: 0.55,
      },
      mode: "BALANCED",
      price: 0.01,
    },
    keys: { accountId, privateKey: "00".repeat(32), evmAddress: `0x${"00".repeat(20)}` },
    ledgerTopicId: "0.0.2000",
  };
}

const fleet: Fleet = {
  signalsTopicId: "0.0.1000",
  agents: [agent("news", "alive", "0.0.5001"), agent("control", "retired", "0.0.5002")],
};

async function withServer(
  options: { traderControlPath?: string; runEvolution?: () => Promise<unknown> },
  handler: (url: string) => Promise<void>,
): Promise<void> {
  const server = createApp({
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-admin.test",
    latestSignal: async () => null,
    adminToken: TOKEN,
    now: () => NOW,
    ...options,
  }).listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    await handler(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    server.close();
  }
}

test("admin routes refuse every malformed or wrong bearer token", async () => {
  let runs = 0;
  await withServer({ runEvolution: async () => ({ ran: ++runs }) }, async (url) => {
    const run = (authorization?: string) =>
      fetch(`${url}/v1/evolution/run`, { method: "POST", headers: authorization ? { authorization } : {} });
    const wrongSameLength = "x".repeat(TOKEN.length);
    for (const header of [
      undefined,
      "",
      "Bearer ",
      TOKEN,
      `bearer ${TOKEN}`,
      `Basic ${TOKEN}`,
      `Bearer  ${TOKEN}`,
      `Bearer ${TOKEN.slice(0, -1)}`,
      `Bearer ${wrongSameLength}`,
    ]) {
      assert.equal((await run(header)).status, 401, `header ${JSON.stringify(header)}`);
    }
    assert.equal(runs, 0);
    assert.equal((await run(`Bearer ${TOKEN}`)).status, 200);
    assert.equal(runs, 1);
  });
});

test("a retired agent cannot be paid: its signal route answers 404 without a payment request", async () => {
  await withServer({}, async (url) => {
    const res = await fetch(`${url}/v1/agents/control/signal`);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("payment-required"), null);
    assert.equal((await fetch(`${url}/v1/agents/..%2F..%2Fetc/signal`)).status, 404);
  });
});

test("an approval older than the TTL is dropped and a fresh one is recorded", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "darwin-sec-")), "trader-control.json");
  const stale = new Date(NOW.getTime() - APPROVAL_TTL_MS - 1).toISOString();
  await writeFile(
    path,
    JSON.stringify({
      approvals: [{ proposalId: "prop_1", approvedAt: stale }],
      pending: [
        {
          proposalId: "prop_1",
          amountHbar: 0.8,
          direction: "HBAR_TO_SAUCE",
          edge: 0.4,
          rationale: "test",
          signalsUsed: [],
          createdAt: NOW.toISOString(),
        },
      ],
    }),
  );
  await withServer({ traderControlPath: path }, async (url) => {
    const res = await fetch(`${url}/v1/trader/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ proposalId: "prop_1" }),
    });
    assert.equal(res.status, 200);
    const onDisk = JSON.parse(await readFile(path, "utf8")) as { approvals: { approvedAt: string }[] };
    assert.deepEqual(onDisk.approvals, [{ proposalId: "prop_1", approvedAt: NOW.toISOString() }]);
  });
});

test("the trader control read never needs the token and never returns it", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "darwin-sec-")), "trader-control.json");
  await withServer({ traderControlPath: path }, async (url) => {
    const res = await fetch(`${url}/v1/trader/control`);
    assert.equal(res.status, 200);
    assert.ok(!(await res.text()).includes(TOKEN));
  });
});

test("responses do not advertise the framework (x-powered-by)", async () => {
  await withServer({}, async (url) => {
    const res = await fetch(`${url}/health`);
    assert.equal(res.headers.get("x-powered-by"), null);
  });
});
