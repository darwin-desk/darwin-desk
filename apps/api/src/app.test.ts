import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@hiero-ledger/sdk";
import { createApp, type AppDeps } from "./app.ts";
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
async function withApp(handler: (port: number) => Promise<void>, extra: Partial<AppDeps> = {}): Promise<void> {
  const app = createApp({
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-app.test",
    latestSignal: async () => null,
    now: () => new Date("2026-12-04T12:00:00Z"),
    ...extra,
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

test("POST /v1/evolution/run stays disabled without a token and is bearer-guarded with one", async () => {
  // Neither the trigger nor the token is wired.
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, { method: "POST" });
    assert.equal(res.status, 503);
  });

  let triggered = 0;
  const runResult = { retirements: [], birth: null, lineageEvents: [] };
  const base = {
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-app.test",
    latestSignal: async () => null,
    runEvolution: async () => {
      triggered += 1;
      return runResult;
    },
  };

  // The trigger is wired but no admin token is configured: still disabled.
  const untokenedServer = createApp(base).listen(0);
  await new Promise<void>((done) => untokenedServer.once("listening", done));
  try {
    const port = (untokenedServer.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, { method: "POST" });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "evolution trigger disabled" });
    assert.equal(triggered, 0);
  } finally {
    untokenedServer.close();
  }

  // With a token: missing, wrong or scheme-less credentials 401; the right
  // bearer runs the trigger.
  const server = createApp({ ...base, adminToken: "panel-secret" }).listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    const port = (server.address() as { port: number }).port;
    const missing = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, { method: "POST" });
    assert.equal(missing.status, 401);
    assert.deepEqual(await missing.json(), { error: "unauthorized" });

    const wrong = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, {
      method: "POST",
      headers: { authorization: "Bearer not-the-secret" },
    });
    assert.equal(wrong.status, 401);
    assert.deepEqual(await wrong.json(), { error: "unauthorized" });

    const schemeless = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, {
      method: "POST",
      headers: { authorization: "panel-secret" },
    });
    assert.equal(schemeless.status, 401);
    assert.deepEqual(await schemeless.json(), { error: "unauthorized" });

    const right = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, {
      method: "POST",
      headers: { authorization: "Bearer panel-secret" },
    });
    assert.equal(right.status, 200);
    assert.equal(triggered, 1);
    assert.deepEqual(await right.json(), runResult);
  } finally {
    server.close();
  }
});

test("GET /health answers ok with the alive agent count and the uptime", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; agents: number; uptimeSeconds: number; commit: string };
    assert.equal(body.ok, true);
    assert.equal(body.agents, 1);
    assert.ok(Number.isInteger(body.uptimeSeconds));
    assert.ok(body.uptimeSeconds >= 0);
    assert.equal(body.commit, "unknown");
  });
  await withApp(
    async (port) => {
      const body = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { commit: string };
      assert.equal(body.commit, "abc1234");
    },
    { commit: "abc1234" },
  );
});

test("an unknown route answers JSON 404, not Express's HTML page", async () => {
  await withApp(async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/nonexistent`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await res.json(), { error: "not found" });
  });
});

test("trader control: open read, bearer-guarded approve and emergency stop, trader's pending kept", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "darwin-control-")), "trader-control.json");
  const pending = {
    proposalId: "prop_1",
    amountHbar: 0.8,
    direction: "HBAR_TO_SAUCE",
    edge: 0.4,
    rationale: "two sellers say SELL",
    signalsUsed: ["a".repeat(64)],
    createdAt: "2026-12-04T11:50:00.000Z",
  };
  await writeFile(path, JSON.stringify({ pending: [pending] }));
  const base = {
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    latestSignal: async () => null,
    traderControlPath: path,
    now: () => new Date("2026-12-04T12:00:00Z"),
  };

  // No admin token configured: reads work, changes are disabled.
  const untokened = createApp(base).listen(0);
  await new Promise<void>((done) => untokened.once("listening", done));
  try {
    const url = `http://127.0.0.1:${(untokened.address() as { port: number }).port}`;
    const read = await fetch(`${url}/v1/trader/control`);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { emergencyStop: false, approvals: [], pending: [pending] });
    const stop = await fetch(`${url}/v1/trader/emergency-stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ active: true }),
    });
    assert.equal(stop.status, 503);
  } finally {
    untokened.close();
  }

  const server = createApp({ ...base, adminToken: "panel-secret" }).listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = (route: string, body: unknown, token?: string) =>
      fetch(`${url}${route}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });

    assert.equal((await post("/v1/trader/approve", { proposalId: "prop_1" })).status, 401);
    assert.equal((await post("/v1/trader/emergency-stop", { active: true }, "wrong")).status, 401);
    assert.equal((await post("/v1/trader/approve", { proposalId: "ghost" }, "panel-secret")).status, 404);
    assert.equal((await post("/v1/trader/approve", {}, "panel-secret")).status, 400);
    assert.equal((await post("/v1/trader/emergency-stop", { active: "yes" }, "panel-secret")).status, 400);

    const approved = await post("/v1/trader/approve", { proposalId: "prop_1" }, "panel-secret");
    assert.equal(approved.status, 200);
    assert.deepEqual(await approved.json(), {
      emergencyStop: false,
      approvals: [{ proposalId: "prop_1", approvedAt: "2026-12-04T12:00:00.000Z" }],
      pending: [pending],
    });

    const stopped = await post("/v1/trader/emergency-stop", { active: true }, "panel-secret");
    assert.equal(stopped.status, 200);
    const onDisk = JSON.parse(await readFile(path, "utf8")) as { emergencyStop: boolean; approvals: unknown[]; pending: unknown[] };
    assert.equal(onDisk.emergencyStop, true);
    assert.equal(onDisk.approvals.length, 1);
    assert.deepEqual(onDisk.pending, [pending]);
  } finally {
    server.close();
  }
});
