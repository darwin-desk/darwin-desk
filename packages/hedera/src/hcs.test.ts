import { test } from "node:test";
import assert from "node:assert/strict";
import { LedgerEvent } from "@darwin/shared";
import { decodeTopicMessage, readTopicJson } from "./index.ts";

const sale = {
  intent_id: "req_01JF8X",
  agent: "news",
  direction: "INBOUND_SALE",
  counterparty: "0.0.4512",
  counterparty_type: "EXTERNAL",
  quoted: 0.08,
  authorized: 0.08,
  settled: 0.08,
  unit: "HBAR",
  marginal_cost: 0.012,
  allocated_fixed_cost: 0.05,
  net_margin: 0.018,
  reconciliation: "PENDING",
  runway_calls: 34,
  mode: "BALANCED",
  tx_id: "0.0.4512@1733300000.000000001",
  ts: "2026-12-05T14:20:00Z",
};

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

test("decodeTopicMessage round-trips a ledger event", () => {
  const event = LedgerEvent.parse(sale);
  const decoded = decodeTopicMessage(encode(event), LedgerEvent.parse);
  assert.deepEqual(decoded, event);
});

test("decodeTopicMessage throws for a malformed event", () => {
  assert.throws(() => decodeTopicMessage(encode({ ...sale, settled: -1 }), LedgerEvent.parse));
  assert.throws(() => decodeTopicMessage(encode({ x: 1 }), LedgerEvent.parse));
});

test("readTopicJson skips messages the parser rejects", async () => {
  const event = LedgerEvent.parse(sale);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      messages: [
        { sequence_number: 1, consensus_timestamp: "1796340425.673344551", message: encode(event) },
        { sequence_number: 2, consensus_timestamp: "1796340426.000000001", message: encode({ x: 1 }) },
      ],
    }),
  })) as unknown as typeof fetch;
  try {
    const messages = await readTopicJson("https://mirror.example.test", "0.0.123", LedgerEvent.parse);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].sequenceNumber, 1);
    assert.deepEqual(messages[0].value, event);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readTopicJson returns no messages while a new topic is not on the mirror yet", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
  try {
    assert.deepEqual(await readTopicJson("https://mirror.example.test", "0.0.123", LedgerEvent.parse), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
