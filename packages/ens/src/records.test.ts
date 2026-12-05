import assert from "node:assert/strict";
import test from "node:test";
import { ENS_KEYS } from "@darwin/shared";
import {
  createAgentWriteBatcher,
  decodeAgentProfile,
  DEFAULT_AGENT_WRITE_INTERVAL_MS,
  encodeAgentRecords,
  encodeTreasuryRecords,
  formatAgentList,
  formatMetrics,
  formatPrice,
  normalizePrivateKey,
  parseAgentList,
  parseMetrics,
  parsePrice,
  subnameFor,
} from "./index.ts";

test("subnameFor normalizes labels and rejects malformed labels or parents", () => {
  assert.equal(subnameFor("News", "Darwin-Desk.eth"), "news.darwin-desk.eth");
  assert.throws(() => subnameFor("bad.label", "darwin.eth"));
  assert.throws(() => subnameFor("", "darwin.eth"));
  assert.throws(() => subnameFor("news", "nodot"));
});

test("parseAgentList and formatAgentList normalize, deduplicate and skip invalid labels", () => {
  assert.deepEqual(parseAgentList(" news, FLOW , news, , bad.name, control "), ["news", "flow", "control"]);
  assert.deepEqual(parseAgentList(null), []);
  assert.equal(formatAgentList(["News", "flow", "news"]), "news,flow");
});

test("formatPrice and parsePrice round-trip HBAR values", () => {
  assert.equal(formatPrice(0.08), "0.08 HBAR");
  assert.equal(parsePrice("0.08 HBAR"), 0.08);
  assert.equal(parsePrice("0.125"), 0.125);
  assert.equal(parsePrice("0 HBAR"), 0);
  assert.equal(parsePrice("not-a-price"), null);
  assert.equal(parsePrice(null), null);
  assert.throws(() => formatPrice(-1));
});

test("formatMetrics and parseMetrics round-trip camelCase and accept SPEC snake_case", () => {
  const claim = { netPnl: 1.25, accuracy: 0.72, runwayCalls: 34, externalBuyers: 3 };
  const encoded = formatMetrics(claim);
  assert.deepEqual(parseMetrics(encoded), claim);

  const snakeJson = JSON.stringify({ net_pnl: -0.5, accuracy: 0.41, runway_calls: 10, external_buyers: 0 });
  assert.deepEqual(parseMetrics(snakeJson), {
    netPnl: -0.5,
    accuracy: 0.41,
    runwayCalls: 10,
    externalBuyers: 0,
  });

  const pinned = { ...claim, asOfSeq: 412 };
  assert.deepEqual(parseMetrics(formatMetrics(pinned)), pinned);
  assert.equal(parseMetrics(JSON.stringify({ ...claim, asOfSeq: 0 })), null);
  assert.equal(parseMetrics("{broken"), null);
  assert.equal(parseMetrics(JSON.stringify({ netPnl: 1, accuracy: 2, runwayCalls: 1, externalBuyers: 0 })), null);
});

test("encodeTreasuryRecords maps all treasury ENS keys", () => {
  const encoded = encodeTreasuryRecords({
    context: "HBAR/SAUCE news signal agent",
    endpoint: "https://api.example.com/",
    ledgerTopicId: "0.0.11720412",
    hederaAccount: "0.0.11704239",
    status: "alive",
    generation: 0,
    parent: null,
    role: "signal",
  });

  assert.deepEqual(encoded, {
    [ENS_KEYS.context]: "HBAR/SAUCE news signal agent",
    [ENS_KEYS.endpoint]: "https://api.example.com",
    [ENS_KEYS.ledger]: "0.0.11720412",
    [ENS_KEYS.hederaAccount]: "0.0.11704239",
    [ENS_KEYS.status]: "alive",
    [ENS_KEYS.generation]: "0",
    [ENS_KEYS.parent]: "",
    [ENS_KEYS.role]: "signal",
  });
});

test("encodeAgentRecords writes only agent-writable keys and rejects empty updates", () => {
  const encoded = encodeAgentRecords({
    price: 0.08,
    mode: "BALANCED",
    metrics: { netPnl: 0.5, accuracy: 0.65, runwayCalls: 20, externalBuyers: 2 },
  });
  assert.deepEqual(Object.keys(encoded).sort(), [ENS_KEYS.metrics, ENS_KEYS.mode, ENS_KEYS.price].sort());
  assert.equal(encoded[ENS_KEYS.price], "0.08 HBAR");
  assert.equal(encoded[ENS_KEYS.mode], "BALANCED");
  assert.throws(() => encodeAgentRecords({}));
});

test("decodeAgentProfile parses full profile and degrades missing or invalid fields to null", () => {
  const full = decodeAgentProfile("news", "news.darwin.eth", {
    [ENS_KEYS.context]: "news signal",
    [ENS_KEYS.endpoint]: "https://api.example.com",
    [ENS_KEYS.price]: "0.08 HBAR",
    [ENS_KEYS.metrics]: JSON.stringify({ netPnl: 2.1, accuracy: 0.75, runwayCalls: 40, externalBuyers: 4 }),
    [ENS_KEYS.mode]: "SURPLUS",
    [ENS_KEYS.ledger]: "0.0.12345",
    [ENS_KEYS.hederaAccount]: "0.0.67890",
    [ENS_KEYS.status]: "alive",
    [ENS_KEYS.generation]: "1",
    [ENS_KEYS.parent]: "news-gen0.darwin.eth",
    [ENS_KEYS.role]: "signal",
  });

  assert.equal(full.label, "news");
  assert.equal(full.ensName, "news.darwin.eth");
  assert.equal(full.price, 0.08);
  assert.equal(full.mode, "SURPLUS");
  assert.equal(full.status, "alive");
  assert.equal(full.generation, 1);
  assert.equal(full.parent, "news-gen0.darwin.eth");
  assert.equal(full.role, "signal");
  assert.deepEqual(full.metrics, { netPnl: 2.1, accuracy: 0.75, runwayCalls: 40, externalBuyers: 4 });

  const sparse = decodeAgentProfile("ghost", "ghost.darwin.eth", {
    [ENS_KEYS.status]: "unknown",
    [ENS_KEYS.generation]: "NaN",
    [ENS_KEYS.mode]: "INVALID",
  });
  assert.equal(sparse.status, null);
  assert.equal(sparse.generation, null);
  assert.equal(sparse.mode, null);
  assert.equal(sparse.price, null);
});

test("createAgentWriteBatcher coalesces updates and enforces the 5-minute write cap", async () => {
  let clock = 1_000_000;
  const flushedPayloads: unknown[] = [];
  const batcher = createAgentWriteBatcher({
    now: () => clock,
    flush: async (records) => {
      flushedPayloads.push(records);
      return `tx-${flushedPayloads.length}`;
    },
  });

  assert.deepEqual(await batcher.flushIfDue(), { flushed: false, reason: "empty" });

  batcher.queue({ price: 0.05 });
  batcher.queue({ price: 0.08, mode: "BALANCED" });
  const first = await batcher.flushIfDue();
  assert.equal(first.flushed, true);
  assert.deepEqual(flushedPayloads[0], { price: 0.08, mode: "BALANCED" });
  assert.deepEqual(batcher.pending(), {});

  // Within 5 minutes, queued updates wait without sending another tx.
  clock += DEFAULT_AGENT_WRITE_INTERVAL_MS - 1_000;
  batcher.queue({ price: 0.09 });
  const throttled = await batcher.flushIfDue();
  assert.equal(throttled.flushed, false);
  if (!throttled.flushed && throttled.reason === "throttled") {
    assert.equal(throttled.nextAllowedAt, 1_000_000 + DEFAULT_AGENT_WRITE_INTERVAL_MS);
  } else {
    assert.fail("expected throttled result");
  }
  assert.equal(flushedPayloads.length, 1);

  // Once 5 minutes have elapsed, the coalesced update flushes in one batch.
  clock += 1_000;
  batcher.queue({ mode: "SURVIVAL" });
  const second = await batcher.flushIfDue();
  assert.equal(second.flushed, true);
  assert.deepEqual(flushedPayloads[1], { price: 0.09, mode: "SURVIVAL" });
});

test("normalizePrivateKey accepts 64-hex with or without 0x and rejects addresses", () => {
  const raw = "a".repeat(64);
  assert.equal(normalizePrivateKey(raw), `0x${raw}`);
  assert.equal(normalizePrivateKey(`0x${raw}`), `0x${raw}`);
  assert.throws(() => normalizePrivateKey(`0x${"a".repeat(40)}`));
});
