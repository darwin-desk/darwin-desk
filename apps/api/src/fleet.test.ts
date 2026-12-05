import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Signal } from "@darwin/shared";
import { findAgent, loadFleet, publicFleet, readLatestSignal, saveAgentPrice, saveFleet, type Fleet } from "./fleet.ts";

const fleet: Fleet = {
  signalsTopicId: "0.0.1000",
  internalAccounts: ["0.0.7000"],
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
    {
      record: {
        name: "ghost",
        ensName: "ghost.darwin.eth",
        role: "signal",
        hederaAccountId: "0.0.5002",
        status: "retired",
        generation: 0,
        parent: null,
        genome: {
          pricePolicy: "fixed",
          priceStep: 0.1,
          modelTier: "rules",
          dataFrequencyMinutes: 15,
          dataSource: "free",
          lowThreshold: 10,
          surplusThreshold: 5,
          targetMargin: 0.2,
          horizonMinutes: 15,
          confidenceThreshold: 0.55,
        },
        mode: "SURVIVAL",
        price: 0.01,
      },
      keys: { accountId: "0.0.5002", privateKey: "11".repeat(32), evmAddress: `0x${"11".repeat(20)}` },
      ledgerTopicId: "0.0.2001",
    },
  ],
};

test("saveFleet and loadFleet round-trip in a temp dir with file mode 0o600", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-fleet-"));
  const path = join(dir, "data", "fleet.json");
  await saveFleet(path, fleet);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(await loadFleet(path), fleet);
});

test("loadFleet returns null when the file does not exist", async () => {
  assert.equal(await loadFleet(join(tmpdir(), "darwin-missing", "fleet.json")), null);
});

test("internalAccounts default to [] for older files and survive a round trip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-fleet-internal-"));
  const path = join(dir, "fleet.json");
  // A fleet file written before the field existed has no internalAccounts.
  await writeFile(path, JSON.stringify({ signalsTopicId: fleet.signalsTopicId, agents: fleet.agents }));
  assert.deepEqual((await loadFleet(path))?.internalAccounts, []);
  await saveFleet(path, fleet);
  assert.deepEqual((await loadFleet(path))?.internalAccounts, fleet.internalAccounts);
});

test("shared topic ids survive a round trip and older files without them load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-fleet-topics-"));
  const path = join(dir, "fleet.json");
  const withTopics: Fleet = {
    ...fleet,
    decisionsTopicId: "0.0.3000",
    lineageTopicId: "0.0.3001",
    resolutionsTopicId: "0.0.3002",
  };
  await saveFleet(path, withTopics);
  const loaded = await loadFleet(path);
  assert.equal(loaded?.decisionsTopicId, "0.0.3000");
  assert.equal(loaded?.lineageTopicId, "0.0.3001");
  assert.equal(loaded?.resolutionsTopicId, "0.0.3002");

  // A fleet file written before the shared topics existed still loads.
  await writeFile(path, JSON.stringify({ signalsTopicId: fleet.signalsTopicId, agents: fleet.agents }));
  const older = await loadFleet(path);
  assert.equal(older?.decisionsTopicId, undefined);
  assert.equal(older?.lineageTopicId, undefined);
  assert.equal(older?.resolutionsTopicId, undefined);
});

test("publicFleet exposes records only, never keys", () => {
  const records = publicFleet(fleet);
  assert.equal(records.length, fleet.agents.length);
  assert.equal(records[0].name, "news");
  assert.ok(!JSON.stringify(records).includes("privateKey"));
  assert.ok(!JSON.stringify(records).includes("evmAddress"));
});

test("findAgent matches alive agents only", () => {
  assert.equal(findAgent(fleet, "news")?.record.name, "news");
  assert.equal(findAgent(fleet, "ghost"), undefined);
  assert.equal(findAgent(fleet, "nobody"), undefined);
});

test("readLatestSignal returns the signal, null when missing or invalid", async () => {
  const root = await mkdtemp(join(tmpdir(), "darwin-signals-"));
  assert.equal(await readLatestSignal(root, "news", Signal.parse), null);

  const signal = Signal.parse({
    agent: "news",
    pair: "HBAR/SAUCE",
    direction: "BUY",
    confidence: 0.6,
    horizonMinutes: 15,
    rationale: "test",
    createdAt: "2026-12-04T12:00:00Z",
  });
  await mkdir(join(root, "data", "signals"), { recursive: true });
  await writeFile(join(root, "data", "signals", "news.json"), JSON.stringify(signal));
  assert.deepEqual(await readLatestSignal(root, "news", Signal.parse), signal);

  await writeFile(join(root, "data", "signals", "news.json"), JSON.stringify({ ...signal, confidence: 2 }));
  assert.equal(await readLatestSignal(root, "news", Signal.parse), null);
});

test("saveAgentPrice changes only that agent's price and keeps a mode written meanwhile", async () => {
  const dir = await mkdtemp(join(tmpdir(), "darwin-fleet-price-"));
  const path = join(dir, "fleet.json");
  await saveFleet(path, fleet);
  // The fleet process changed a mode on disk after the API loaded the file.
  const onDisk = JSON.parse(await readFile(path, "utf8")) as Fleet;
  onDisk.agents[0].record.mode = "SURVIVAL";
  await writeFile(path, JSON.stringify(onDisk));
  await saveAgentPrice(path, fleet.agents[0].record.name, 0.06);
  const saved = await loadFleet(path);
  assert.equal(saved?.agents[0].record.price, 0.06);
  assert.equal(saved?.agents[0].record.mode, "SURVIVAL");
  assert.deepEqual(saved?.agents.slice(1), fleet.agents.slice(1));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});
