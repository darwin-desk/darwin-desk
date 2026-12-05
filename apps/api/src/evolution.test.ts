import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Client } from "@hiero-ledger/sdk";
import type { Genome, LineageEvent } from "@darwin/shared";
import { createApp } from "./app.ts";
import { createEvolutionRunner, nextEvolutionDelayMs } from "./evolution.ts";
import { loadFleet, saveFleet, type Fleet } from "./fleet.ts";

const baseGenome: Genome = {
  pricePolicy: "demand",
  priceStep: 0.1,
  modelTier: "cheap",
  dataFrequencyMinutes: 15,
  dataSource: "free",
  lowThreshold: 10,
  surplusThreshold: 5,
  targetMargin: 0.2,
  horizonMinutes: 15,
  confidenceThreshold: 0.55,
};

function makeFleet(): Fleet {
  return {
    signalsTopicId: "0.0.1000",
    lineageTopicId: "0.0.3000",
    resolutionsTopicId: "0.0.4000",
    agents: [
      {
        record: {
          name: "news",
          ensName: "news.darwin-test.eth",
          role: "signal",
          hederaAccountId: "0.0.5001",
          status: "alive",
          generation: 0,
          parent: null,
          genome: baseGenome,
          mode: "SURPLUS",
          price: 0.01,
        },
        keys: { accountId: "0.0.5001", privateKey: "11".repeat(32), evmAddress: `0x${"11".repeat(20)}` },
        ledgerTopicId: "0.0.2001",
      },
      {
        record: {
          name: "control",
          ensName: "control.darwin-test.eth",
          role: "control",
          hederaAccountId: "0.0.5002",
          status: "alive",
          generation: 0,
          parent: null,
          genome: baseGenome,
          mode: "BALANCED",
          price: 0.005,
        },
        keys: { accountId: "0.0.5002", privateKey: "22".repeat(32), evmAddress: `0x${"22".repeat(20)}` },
        ledgerTopicId: "0.0.2002",
      },
    ],
  };
}

test("POST /v1/evolution/run executes retire + birth, persists fleet, and strips private keys", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-evo-"));
  const fleetFile = join(dir, "fleet.json");
  const fleet = makeFleet();
  await saveFleet(fleetFile, fleet);

  const published: LineageEvent[] = [];
  const swept: string[] = [];
  const retiredEns: string[] = [];
  const childEns: string[] = [];

  const runEvolution = createEvolutionRunner({
    fleet,
    fleetFilePath: fleetFile,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    ensParentName: "darwin-test.eth",
    now: () => new Date("2026-12-04T20:00:00Z"),
    getBalanceHbar: async (accountId) => (accountId === "0.0.5002" ? 0.01 : 12),
    readLedger: async () => [],
    readResolutions: async () => [],
    availablePoolCount: async () => 1,
    allocateAccount: async () => ({
      accountId: "0.0.6001",
      privateKey: "99".repeat(32),
      evmAddress: `0x${"99".repeat(20)}`,
    }),
    sweepFunds: async (agent) => {
      swept.push(agent.name);
      return "0.0.5002@1.0";
    },
    markEnsRetired: async (_name, ensName) => {
      retiredEns.push(ensName);
      return "0xretire";
    },
    createChildLedgerTopic: async () => "0.0.7001",
    publishEnsChild: async (child) => {
      childEns.push(child.ensName);
      return "0xbirth";
    },
    publishLineage: async (event) => {
      published.push(event);
      return { sequenceNumber: published.length, txId: `0.0.9000@${published.length}.0` };
    },
  });

  const app = createApp({
    fleet,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    facilitatorUrls: ["https://facilitator.example.test"],
    mirrorUrl: "https://mirror-evo.test",
    latestSignal: async () => null,
    adminToken: "evo-secret",
    runEvolution,
  });

  const server = app.listen(0);
  await new Promise<void>((done) => server.once("listening", done));
  try {
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/v1/evolution/run`, {
      method: "POST",
      headers: { authorization: "Bearer evo-secret" },
    });
    assert.equal(res.status, 200);
    const rawText = await res.text();
    assert.ok(!rawText.includes("99".repeat(32)), "response must never leak child privateKey");
    assert.ok(!rawText.includes("privateKey"));

    const body = JSON.parse(rawText) as {
      retirements: { agent: string }[];
      birth: { record: { name: string; generation: number; parent: string }; ledgerTopicId: string } | null;
      lineageEvents: LineageEvent[];
    };
    assert.deepEqual(
      body.retirements.map((r) => r.agent),
      ["control"],
    );
    assert.equal(body.birth?.record.name, "news-g1");
    assert.equal(body.birth?.record.generation, 1);
    assert.equal(body.birth?.record.parent, "news.darwin-test.eth");
    assert.equal(body.birth?.ledgerTopicId, "0.0.7001");
    assert.deepEqual(swept, ["control"]);
    assert.deepEqual(retiredEns, ["control.darwin-test.eth"]);
    assert.deepEqual(childEns, ["news-g1.darwin-test.eth"]);
    assert.deepEqual(
      published.map((e) => e.type),
      ["RETIREMENT", "BIRTH"],
    );

    const saved = await loadFleet(fleetFile);
    assert.ok(saved);
    assert.equal(saved.agents.find((a) => a.record.name === "control")?.record.status, "retired");
    assert.equal(saved.agents.find((a) => a.record.name === "news-g1")?.keys.accountId, "0.0.6001");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("createEvolutionRunner persists period streaks and retires lowest-fitness agent on second period", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-evo-streak-"));
  const fleetFile = join(dir, "fleet.json");
  const fleet = makeFleet();
  fleet.agents[0]!.record.mode = "BALANCED";
  // A third agent without resolutions keeps the fleet above MIN_FLEET after control retires.
  fleet.agents.push({
    record: { ...fleet.agents[0]!.record, name: "flow", ensName: "flow.darwin-test.eth", hederaAccountId: "0.0.5003" },
    keys: { accountId: "0.0.5003", privateKey: "33".repeat(32), evmAddress: `0x${"33".repeat(20)}` },
    ledgerTopicId: "0.0.2003",
  });
  await saveFleet(fleetFile, fleet);

  const runner = createEvolutionRunner({
    fleet,
    fleetFilePath: fleetFile,
    hedera: {} as unknown as Client,
    operatorId: "0.0.9000",
    config: { minRetirePeriods: 1, minRetireResolvedSignals: 1 },
    getBalanceHbar: async () => 5,
    readLedger: async () => [],
    readResolutions: async () => [
      {
        hash: "a".repeat(64),
        agent: "news",
        direction: "BUY",
        confidence: 0.9,
        createdAt: "2026-12-04T18:00:00Z",
        expiresAt: "2026-12-04T19:00:00Z",
        priceAtSignal: 6.5,
        priceAtExpiry: 6.8,
        change: 0.046,
        correct: true,
        brier: 0.01,
        committed: true,
        resolvedAt: "2026-12-04T19:00:05Z",
      },
      {
        hash: "b".repeat(64),
        agent: "control",
        direction: "BUY",
        confidence: 0.9,
        createdAt: "2026-12-04T18:00:00Z",
        expiresAt: "2026-12-04T19:00:00Z",
        priceAtSignal: 6.5,
        priceAtExpiry: 6.2,
        change: -0.046,
        correct: false,
        brier: 0.81,
        committed: true,
        resolvedAt: "2026-12-04T19:00:05Z",
      },
    ],
    sweepFunds: async () => "0.0.5002@2.0",
    publishLineage: async () => ({ sequenceNumber: 1, txId: "0.0.9000@1.0" }),
  });

  try {
    const first = await runner();
    assert.equal(first.lowestEligibleAgent, "control");
    assert.equal(first.retirements.length, 0);

    const stateAfterFirst = JSON.parse(await readFile(join(dir, "evolution-state.json"), "utf8")) as {
      lowestStreakByAgent: Record<string, number>;
    };
    assert.equal(stateAfterFirst.lowestStreakByAgent["control"], 1);

    const second = await runner();
    assert.deepEqual(
      second.retirements.map((r) => r.agent),
      ["control"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("nextEvolutionDelayMs waits out the interval since the last recorded run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-evo-delay-"));
  const fleetFile = join(dir, "fleet.json");
  const hour = 3_600_000;
  try {
    // No state file yet: run now.
    assert.equal(await nextEvolutionDelayMs(fleetFile, 2 * hour), 0);
    const lastRunAt = Date.parse("2026-12-05T10:00:00Z");
    await writeFile(
      join(dir, "evolution-state.json"),
      JSON.stringify({ periodsByAgent: {}, lowestStreakByAgent: {}, lastRunAt: new Date(lastRunAt).toISOString() }),
    );
    assert.equal(await nextEvolutionDelayMs(fleetFile, 2 * hour, lastRunAt + 30 * 60_000), 90 * 60_000);
    assert.equal(await nextEvolutionDelayMs(fleetFile, 2 * hour, lastRunAt + 3 * hour), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
