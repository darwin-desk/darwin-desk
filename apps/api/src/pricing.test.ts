import { test } from "node:test";
import assert from "node:assert/strict";
import type { Fleet } from "./fleet.ts";
import { agentNameFromPath, counterpartyType, hbarToTinybars, quoteFor, signalHash } from "./pricing.ts";
import type { Signal } from "@darwin/shared";

const fleet: Fleet = {
  signalsTopicId: "0.0.1000",
  internalAccounts: ["0.0.6000"],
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

test("hbarToTinybars converts and rounds to an integer string", () => {
  assert.equal(hbarToTinybars(0.01), "1000000");
  assert.equal(hbarToTinybars(1), "100000000");
  assert.equal(hbarToTinybars(0.000000006), "1");
  assert.equal(hbarToTinybars(0.000000004), "0");
});

test("hbarToTinybars rejects negative prices", () => {
  assert.throws(() => hbarToTinybars(-0.01));
});

test("agentNameFromPath extracts the agent from the signal route only", () => {
  assert.equal(agentNameFromPath("/v1/agents/news/signal"), "news");
  assert.equal(agentNameFromPath("/v1/agents/flow/signal"), "flow");
  assert.equal(agentNameFromPath("/v1/agents/news/quote"), null);
  assert.equal(agentNameFromPath("/v1/fleet"), null);
  assert.equal(agentNameFromPath("/v1/agents/news/signal/extra"), null);
  assert.equal(agentNameFromPath(""), null);
});

test("counterpartyType marks the operator, fleet accounts and internalAccounts INTERNAL", () => {
  assert.equal(counterpartyType("0.0.9000", fleet, "0.0.9000"), "INTERNAL");
  assert.equal(counterpartyType("0.0.5001", fleet, "0.0.9000"), "INTERNAL");
  assert.equal(counterpartyType("0.0.6000", fleet, "0.0.9000"), "INTERNAL");
  assert.equal(counterpartyType("0.0.9999", fleet, "0.0.9000"), "EXTERNAL");
});

test("signalHash is a stable 64-char hex digest", () => {
  const signal: Signal = {
    agent: "news",
    pair: "HBAR/SAUCE",
    direction: "BUY",
    confidence: 0.6,
    horizonMinutes: 15,
    rationale: "test",
    createdAt: "2026-12-04T12:00:00Z",
  };
  const hash = signalHash(signal);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(signalHash(signal), hash);
  assert.notEqual(signalHash({ ...signal, direction: "SELL" }), hash);
});

test("quoteFor prices the agent and expires 60 s later", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const quote = quoteFor(fleet.agents[0], now);
  assert.equal(quote.agent, "news");
  assert.equal(quote.price, 0.01);
  assert.equal(quote.unit, "HBAR");
  assert.equal(quote.expiresAt, "2026-12-04T12:01:00.000Z");
});
