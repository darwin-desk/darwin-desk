// Free read endpoints (reads.ts) against a fake mirror node: fetch is swapped
// on globalThis (pattern from packages/hedera/src/hcs.test.ts), so no network.
// Each test uses its own mirror base URL: the read cache is keyed by full URL.

import { test } from "node:test";
import assert from "node:assert/strict";
import { get as httpGet, type IncomingHttpHeaders } from "node:http";
import { gunzipSync } from "node:zlib";
import type { Client } from "@hiero-ledger/sdk";
import { LedgerEvent, LineageEvent, TraderDecision } from "@darwin/shared";
import { createApp } from "./app.ts";
import type { Fleet, FleetAgent } from "./fleet.ts";
import { configureTopicCache } from "./cache.ts";

// Keep the HCS read cache in memory: no data/cache.sqlite from test runs.
configureTopicCache({ path: ":memory:", warn: () => {} });

function agent(name: string, accountId: string, ledgerTopicId: string, status: "alive" | "retired" = "alive"): FleetAgent {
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
    keys: { accountId, privateKey: "00".repeat(32), evmAddress: `0x${"00".repeat(20)}` },
    ledgerTopicId,
  };
}

function fleetOf(
  agents: FleetAgent[],
  extras: Partial<Pick<Fleet, "decisionsTopicId" | "lineageTopicId" | "resolutionsTopicId" | "internalAccounts">> = {},
): Fleet {
  return { signalsTopicId: "0.0.1000", agents, ...extras };
}

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

interface FakeMirrorOptions {
  /** Account id → balance in tinybars. */
  balances?: Record<string, number>;
  /** Topic id → message payloads, oldest first. */
  topics?: Record<string, unknown[]>;
  /** Topic ids whose reads answer HTTP 500 (a failing source). */
  failing?: string[];
  /** Topic ids whose reads answer HTTP 404 (unknown to the mirror node). */
  notFound?: string[];
}

function fakeMirror(options: FakeMirrorOptions, baseUrl: string) {
  const calls: string[] = [];
  const fetchFn = (async (input: unknown) => {
    const raw = typeof input === "string" ? String(input) : String((input as { url: string }).url);
    // Anything outside the mirror base (the x402 middleware probing its
    // facilitators at startup) is not ours: answer 404 without counting it.
    if (!raw.startsWith(baseUrl)) return { ok: false, status: 404, json: async () => ({}) };
    const url = new URL(raw);
    calls.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/api/v1/balances") {
      const account = String(url.searchParams.get("account.id"));
      return { ok: true, status: 200, json: async () => ({ balances: [{ account, balance: options.balances?.[account] ?? 0 }] }) };
    }
    const match = /^\/api\/v1\/topics\/([\d.]+)\/messages$/.exec(url.pathname);
    if (match) {
      const topicId = match[1]!;
      if (options.failing?.includes(topicId)) return { ok: false, status: 500, json: async () => ({}) };
      if (options.notFound?.includes(topicId)) return { ok: false, status: 404, json: async () => ({}) };
      const values = options.topics?.[topicId] ?? [];
      const after = Number((url.searchParams.get("sequencenumber") ?? "gt:0").slice(3));
      const listed = values
        .map((value, index) => ({ sequence_number: index + 1, consensus_timestamp: "1796340425.673344551", message: encode(value) }))
        .filter((message) => message.sequence_number > after);
      // The stats hcsMessages counter asks for the newest message first.
      let messages = listed;
      if (url.searchParams.get("order") === "desc") {
        const limit = Number(url.searchParams.get("limit") ?? "100");
        messages = [...listed].sort((a, b) => b.sequence_number - a.sequence_number).slice(0, limit);
      }
      return { ok: true, status: 200, json: async () => ({ messages }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }) as unknown as typeof fetch;
  return { fetchFn, calls: () => calls };
}

// A fresh base URL per test keeps the shared URL-keyed cache from bleeding
// between tests.
let mirrorCounter = 0;

async function withReadApp(
  options: { fleet: Fleet; mirror: FakeMirrorOptions },
  handler: (port: number, http: typeof fetch, mirror: { calls: () => string[] }) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  mirrorCounter += 1;
  const mirrorUrl = `https://mirror-${mirrorCounter}.test`;
  const mirror = fakeMirror(options.mirror, mirrorUrl);
  globalThis.fetch = mirror.fetchFn;
  const app = createApp({
    fleet: options.fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl,
    latestSignal: async () => null,
    now: () => new Date("2026-12-04T12:00:00Z"),
  });
  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    await handler((server.address() as { port: number }).port, originalFetch, mirror);
  } finally {
    server.close();
    globalThis.fetch = originalFetch;
  }
}

function ledgerEvent(overrides: Record<string, unknown>): ReturnType<typeof LedgerEvent.parse> {
  return LedgerEvent.parse({
    intent_id: "req_01JF8X",
    agent: "news.darwin.eth",
    direction: "INBOUND_SALE",
    counterparty: "0.0.4512",
    counterparty_type: "EXTERNAL",
    quoted: 0.08,
    authorized: 0.08,
    settled: 0.08,
    unit: "HBAR",
    marginal_cost: 0,
    allocated_fixed_cost: 0,
    net_margin: 0.08,
    reconciliation: "MATCH",
    runway_calls: 34,
    mode: "BALANCED",
    tx_id: "0.0.4512@1733300000.000000001",
    ts: "2026-12-05T14:20:00Z",
    ...overrides,
  });
}

function decision(id: string, action: "BUY_SIGNAL" | "SKIP_SIGNAL" | "VERIFY_FAILED" | "TRADE" | "NO_TRADE"): ReturnType<typeof TraderDecision.parse> {
  return TraderDecision.parse({
    id,
    ts: "2026-12-05T14:20:00Z",
    action,
    seller: "news.darwin.eth",
    rationaleHash: null,
    signalsUsed: [],
    claimCheck: null,
    txId: null,
  });
}

function lineage(type: "BIRTH" | "RETIREMENT" | "BIRTH_REJECTED"): ReturnType<typeof LineageEvent.parse> {
  return LineageEvent.parse({
    type,
    agent: "news.darwin.eth",
    parent: null,
    generation: 0,
    genome: null,
    reason: "test",
    ts: "2026-12-05T14:20:00Z",
  });
}

test("GET /v1/agents/:name/ledger returns parsed events oldest-first, 404 for unknown agents", async () => {
  const events = [
    ledgerEvent({ intent_id: "req_1", ts: "2026-12-05T14:20:00Z" }),
    ledgerEvent({ intent_id: "req_2", ts: "2026-12-05T14:25:00Z" }),
  ];
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000"), agent("ghost", "0.0.5002", "0.0.2001", "retired")]);
  await withReadApp({ fleet, mirror: { topics: { "0.0.2000": events } } }, async (port, http) => {
    const res = await http(`http://127.0.0.1:${port}/v1/agents/news/ledger`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { agent: string; events: unknown[] };
    assert.equal(body.agent, "news");
    assert.deepEqual(body.events, events);

    // Retired agents keep their ledger view.
    const retired = await http(`http://127.0.0.1:${port}/v1/agents/ghost/ledger`);
    assert.equal(retired.status, 200);
    assert.deepEqual(((await retired.json()) as { events: unknown[] }).events, []);

    const unknown = await http(`http://127.0.0.1:${port}/v1/agents/nobody/ledger`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: "unknown agent" });
  });
});

test("GET /v1/agents/:name/ledger?limit=N keeps the newest N events oldest-first and rejects bad limits", async () => {
  const events = Array.from({ length: 30 }, (_, i) => ledgerEvent({ intent_id: `req_${i}` }));
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")]);
  await withReadApp({ fleet, mirror: { topics: { "0.0.2000": events } } }, async (port, http) => {
    const res = await http(`http://127.0.0.1:${port}/v1/agents/news/ledger?limit=20`);
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as { events: unknown[] }).events, events.slice(10));

    const all = await http(`http://127.0.0.1:${port}/v1/agents/news/ledger`);
    assert.deepEqual(((await all.json()) as { events: unknown[] }).events, events);

    for (const bad of ["0", "501", "2.5", "abc", ""]) {
      const rejected = await http(`http://127.0.0.1:${port}/v1/agents/news/ledger?limit=${bad}`);
      assert.equal(rejected.status, 400, `limit=${bad}`);
    }
  });
});

test("GET /v1/lab is gzipped only when the client accepts gzip", async () => {
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")]);
  await withReadApp({ fleet, mirror: {} }, async (port) => {
    // node:http sends no Accept-Encoding unless told to, unlike fetch.
    const get = (headers: Record<string, string>) =>
      new Promise<{ headers: IncomingHttpHeaders; body: Buffer }>((done, fail) => {
        httpGet({ host: "127.0.0.1", port, path: "/v1/lab", headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => done({ headers: res.headers, body: Buffer.concat(chunks) }));
        }).on("error", fail);
      });

    const plain = await get({});
    assert.equal(plain.headers["content-encoding"], undefined);
    const lab = JSON.parse(plain.body.toString("utf8")) as unknown;

    const zipped = await get({ "accept-encoding": "gzip, deflate, br" });
    assert.equal(zipped.headers["content-encoding"], "gzip");
    assert.match(String(zipped.headers["vary"]), /Accept-Encoding/i);
    assert.ok(zipped.body.length < plain.body.length / 5);
    assert.deepEqual(JSON.parse(gunzipSync(zipped.body).toString("utf8")), lab);
  });
});

test("GET /v1/agents/:name/runway computes balance, summary and runwayCalls", async () => {
  const events = [
    ledgerEvent({ direction: "INBOUND_SALE", counterparty_type: "EXTERNAL", settled: 0.08 }),
    ledgerEvent({ intent_id: "cost_1", direction: "OUTBOUND_COST", counterparty_type: "EXTERNAL", settled: 0.05 }),
    ledgerEvent({ intent_id: "cost_2", direction: "OUTBOUND_COST", counterparty_type: "EXTERNAL", settled: 0.05 }),
    // BLOCKED costs are not counted by summarize, so they must not lower the
    // average cost per call either.
    ledgerEvent({ intent_id: "cost_3", direction: "OUTBOUND_COST", counterparty_type: "RECIPROCAL", settled: 0.07, reconciliation: "BLOCKED" }),
  ];
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")]);
  await withReadApp({ fleet, mirror: { balances: { "0.0.5001": 100_000_000 }, topics: { "0.0.2000": events } } }, async (port, http) => {
    const res = await http(`http://127.0.0.1:${port}/v1/agents/news/runway`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      agent: string;
      balance: number;
      summary: { sales: number; costs: number; revenue: { EXTERNAL: number } };
      runwayCalls: number;
      mode: string;
      price: number;
    };
    assert.equal(body.agent, "news");
    assert.equal(body.balance, 1);
    assert.equal(body.summary.sales, 1);
    assert.equal(body.summary.costs, 0.1);
    assert.equal(body.summary.revenue.EXTERNAL, 0.08);
    // 1 HBAR / (0.1 HBAR over 2 counted calls) = 20 calls.
    assert.equal(body.runwayCalls, 20);
    assert.equal(body.mode, "BALANCED");
    assert.equal(body.price, 0.01);

    const unknown = await http(`http://127.0.0.1:${port}/v1/agents/nobody/runway`);
    assert.equal(unknown.status, 404);
  });
});

test("GET /v1/trader/decisions returns decisions newest-first", async () => {
  const decisions = [decision("a", "SKIP_SIGNAL"), decision("b", "VERIFY_FAILED"), decision("c", "BUY_SIGNAL")];
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")], { decisionsTopicId: "0.0.3000" });
  await withReadApp({ fleet, mirror: { topics: { "0.0.3000": decisions } } }, async (port, http) => {
    const res = await http(`http://127.0.0.1:${port}/v1/trader/decisions`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { decisions: { id: string }[] };
    assert.deepEqual(
      body.decisions.map((d) => d.id),
      ["c", "b", "a"],
    );
  });
});

test("GET /v1/trader/decisions?action= filters before the 100-row cut and rejects unknown actions", async () => {
  // The only VERIFY_FAILED is older than the newest 100 decisions.
  const decisions = [
    decision("old_fail", "VERIFY_FAILED"),
    ...Array.from({ length: 120 }, (_, i) => decision(`skip_${i}`, "SKIP_SIGNAL")),
  ];
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")], { decisionsTopicId: "0.0.3000" });
  await withReadApp({ fleet, mirror: { topics: { "0.0.3000": decisions } } }, async (port, http) => {
    const all = (await (await http(`http://127.0.0.1:${port}/v1/trader/decisions`)).json()) as { decisions: { id: string }[] };
    assert.equal(all.decisions.length, 100);
    assert.equal(all.decisions.some((d) => d.id === "old_fail"), false);

    const failed = await http(`http://127.0.0.1:${port}/v1/trader/decisions?action=VERIFY_FAILED`);
    assert.equal(failed.status, 200);
    const body = (await failed.json()) as { decisions: { id: string }[] };
    assert.deepEqual(
      body.decisions.map((d) => d.id),
      ["old_fail"],
    );

    const unknown = await http(`http://127.0.0.1:${port}/v1/trader/decisions?action=SELL_EVERYTHING`);
    assert.equal(unknown.status, 400);
  });
});

test("GET /v1/stats sums revenue over all agents and degrades failed sources to null", async () => {
  const fleet = fleetOf(
    [agent("news", "0.0.5001", "0.0.2000"), agent("flow", "0.0.5002", "0.0.2001"), agent("ghost", "0.0.5003", "0.0.2002", "retired")],
    { decisionsTopicId: "0.0.3000", lineageTopicId: "0.0.3001", resolutionsTopicId: "0.0.3002" },
  );
  await withReadApp(
    {
      fleet,
      mirror: {
        balances: { "0.0.5001": 100_000_000 },
        topics: {
          "0.0.2000": [ledgerEvent({ direction: "INBOUND_SALE", counterparty_type: "EXTERNAL", settled: 0.08 })],
          "0.0.2001": [
            ledgerEvent({ intent_id: "req_flow", agent: "flow.darwin.eth", direction: "INBOUND_SALE", counterparty_type: "INTERNAL", settled: 0.04 }),
          ],
          "0.0.2002": [
            // Retired agents still count towards the fleet totals.
            ledgerEvent({ intent_id: "req_ghost", agent: "ghost.darwin.eth", direction: "INBOUND_SALE", counterparty_type: "EXTERNAL", settled: 0.02 }),
          ],
          "0.0.3000": [decision("d1", "SKIP_SIGNAL"), decision("d2", "VERIFY_FAILED"), decision("d3", "SKIP_SIGNAL")],
          // Identity parsing keeps even malformed payloads countable.
          "0.0.3002": [{ hash: "aa" }, "not-an-object", { hash: "bb" }],
        },
        // The lineage source fails: births and retirements become null, not a 500.
        failing: ["0.0.3001"],
      },
    },
    async (port, http) => {
    const res = await http(`http://127.0.0.1:${port}/v1/stats`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      sales: number | null;
      externalRevenue: number | null;
      internalRevenue: number | null;
      verifyFailed: number | null;
      verifyFailedControl: number | null;
      resolutions: number | null;
      births: number | null;
      retirements: number | null;
      agents: { alive: number; retired: number };
    };
    assert.equal(body.sales, 3);
    assert.equal(body.externalRevenue, 0.1);
    assert.equal(body.internalRevenue, 0.04);
    assert.equal(body.verifyFailed, 1);
    // The only rejection was of a signal seller, not a control agent.
    assert.equal(body.verifyFailedControl, 0);
    assert.equal(body.resolutions, 3);
    assert.equal(body.births, null);
    assert.equal(body.retirements, null);
    assert.deepEqual(body.agents, { alive: 2, retired: 1 });
  });
});

test("GET /v1/stats counts distinct external payers, created accounts and topic messages", async () => {
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000"), agent("flow", "0.0.5002", "0.0.2001")], {
    internalAccounts: ["0.0.8001", "0.0.8002"],
    decisionsTopicId: "0.0.3000",
    resolutionsTopicId: "0.0.3002",
    // Unknown to the mirror node: counted as 0 messages, not an error.
    lineageTopicId: "0.0.3001",
  });
  const decisions = [decision("d1", "SKIP_SIGNAL"), decision("d2", "VERIFY_FAILED"), decision("d3", "SKIP_SIGNAL")];
  await withReadApp(
    {
      fleet,
      mirror: {
        topics: {
          // The signals topic is only read for its latest sequence number.
          "0.0.1000": [{ n: 1 }, { n: 2 }, { n: 3 }],
          "0.0.2000": [
            // The same external payer twice, plus a second distinct one.
            ledgerEvent({ intent_id: "req_1", counterparty: "0.0.4512", counterparty_type: "EXTERNAL" }),
            ledgerEvent({ intent_id: "req_2", counterparty: "0.0.4512", counterparty_type: "EXTERNAL" }),
            ledgerEvent({ intent_id: "req_3", counterparty: "0.0.4513", counterparty_type: "EXTERNAL" }),
            // An internal account buying: already counted via internalAccounts.
            ledgerEvent({ intent_id: "req_4", counterparty: "0.0.8001", counterparty_type: "INTERNAL", settled: 0.04 }),
          ],
          "0.0.2001": [
            // 0.0.4512 paid both agents and is still one distinct payer.
            ledgerEvent({ intent_id: "req_flow", agent: "flow.darwin.eth", counterparty: "0.0.4512", counterparty_type: "EXTERNAL" }),
            // The operator is an INTERNAL payer but never one of our accounts.
            ledgerEvent({ intent_id: "req_op", agent: "flow.darwin.eth", counterparty: "0.0.9000", counterparty_type: "INTERNAL", settled: 0.04 }),
          ],
          "0.0.3000": decisions,
          "0.0.3002": [{ hash: "aa" }, { hash: "bb" }],
        },
        notFound: ["0.0.3001"],
      },
    },
    async (port, http) => {
      const res = await http(`http://127.0.0.1:${port}/v1/stats`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        sales: number | null;
        internalRevenue: number | null;
        externalCounterparties: number | null;
        accountsCreated: number | null;
        hcsMessages: number | null;
      };
      // The extended ledger pass still feeds the revenue counters.
      assert.equal(body.sales, 6);
      assert.equal(body.internalRevenue, 0.08);
      // 0.0.4512 (three payments) and 0.0.4513.
      assert.equal(body.externalCounterparties, 2);
      // Agents 0.0.5001/0.0.5002, internalAccounts 0.0.8001/0.0.8002; the
      // payer 0.0.8001 is deduplicated and the operator 0.0.9000 excluded.
      assert.equal(body.accountsCreated, 4);
      // 3 signals + 4 + 2 ledger + 3 decisions + 2 resolutions + 0 (404 lineage).
      assert.equal(body.hcsMessages, 14);
    },
  );
});

test("GET /v1/stats nulls the new counters when their sources fail", async () => {
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")], { decisionsTopicId: "0.0.3000" });
  await withReadApp(
    {
      fleet,
      mirror: {
        topics: { "0.0.3000": [decision("d1", "SKIP_SIGNAL")] },
        // The ledger and the signals topic both fail.
        failing: ["0.0.2000", "0.0.1000"],
      },
    },
    async (port, http) => {
      const res = await http(`http://127.0.0.1:${port}/v1/stats`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        sales: number | null;
        externalRevenue: number | null;
        internalRevenue: number | null;
        externalCounterparties: number | null;
        accountsCreated: number | null;
        verifyFailed: number | null;
        hcsMessages: number | null;
        agents: { alive: number; retired: number };
      };
      // The ledger source failed: every ledger-derived counter is null.
      assert.equal(body.sales, null);
      assert.equal(body.externalRevenue, null);
      assert.equal(body.internalRevenue, null);
      assert.equal(body.externalCounterparties, null);
      assert.equal(body.accountsCreated, null);
      // A failed topic read nulls the whole message sum, not a partial one.
      assert.equal(body.hcsMessages, null);
      // Independent sources still render.
      assert.equal(body.verifyFailed, 0);
      assert.deepEqual(body.agents, { alive: 1, retired: 0 });
    },
  );
});

test("GET /v1/ens/profile requires the name and the ENS env", async () => {
  const saved: [string, string | undefined][] = [
    ["SEPOLIA_RPC_URL", process.env.SEPOLIA_RPC_URL],
    ["ENS_PARENT_NAME", process.env.ENS_PARENT_NAME],
  ];
  delete process.env.SEPOLIA_RPC_URL;
  delete process.env.ENS_PARENT_NAME;
  try {
    const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")]);
    await withReadApp({ fleet, mirror: {} }, async (port, http) => {
      const missing = await http(`http://127.0.0.1:${port}/v1/ens/profile`);
      assert.equal(missing.status, 400);
      assert.deepEqual(await missing.json(), { error: "missing name" });

      const unconfigured = await http(`http://127.0.0.1:${port}/v1/ens/profile?name=news`);
      assert.equal(unconfigured.status, 503);
      assert.deepEqual(await unconfigured.json(), { error: "ENS not configured" });
    });
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("shared topic routes answer 503 when the topic is not configured", async () => {
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")]);
  await withReadApp({ fleet, mirror: {} }, async (port, http) => {
    const decisions = await http(`http://127.0.0.1:${port}/v1/trader/decisions`);
    assert.equal(decisions.status, 503);
    assert.deepEqual(await decisions.json(), { error: "decisions topic not configured" });

    const lineage = await http(`http://127.0.0.1:${port}/v1/lineage`);
    assert.equal(lineage.status, 503);
    assert.deepEqual(await lineage.json(), { error: "lineage topic not configured" });
  });
});

test("two identical reads within the cache TTL hit the mirror once per URL", async () => {
  const events = [ledgerEvent({ intent_id: "req_1" }), ledgerEvent({ intent_id: "req_2" })];
  const fleet = fleetOf([agent("news", "0.0.5001", "0.0.2000")]);
  await withReadApp({ fleet, mirror: { topics: { "0.0.2000": events } } }, async (port, http, mirror) => {
    const first = await http(`http://127.0.0.1:${port}/v1/agents/news/ledger`);
    const second = await http(`http://127.0.0.1:${port}/v1/agents/news/ledger`);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), await first.json());
    // One fetch for the first page and one for the empty follow-up page; the
    // second request served both from the cache.
    assert.equal(mirror.calls().length, 2);
  });
});
