import assert from "node:assert/strict";
import test from "node:test";
import { ENS_KEYS, type AgentRecord } from "@darwin/shared";
import { diffRecords, planAgentRecords } from "./ens-sync.ts";

const baseRecord: AgentRecord = {
  name: "news",
  ensName: "news.darwin.eth",
  role: "signal",
  hederaAccountId: "0.0.1001",
  status: "alive",
  generation: 2,
  parent: "parent.darwin.eth",
  genome: {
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
  },
  mode: "BALANCED",
  price: 0.01,
};

const actualClaim = { netPnl: 1.25, accuracy: 0.5, runwayCalls: 7, externalBuyers: 2 };
const agentAddress = "0x0000000000000000000000000000000000000001";

test("planAgentRecords builds the complete treasury and agent record targets", () => {
  const plan = planAgentRecords(
    { record: baseRecord, ledgerTopicId: "0.0.2002" },
    { parentName: "darwin.eth", publicApiUrl: "http://localhost:4021/", agentAddress, actualClaim },
  );

  assert.equal(plan.subname, "news.darwin.eth");
  assert.equal(plan.agentAddress, agentAddress);
  assert.deepEqual(plan.treasuryRecords, {
    [ENS_KEYS.context]: "role=signal; News-driven HBAR/SAUCE signal agent; data: mainnet SaucerSwap pool via mirror node",
    [ENS_KEYS.endpoint]: "http://localhost:4021",
    [ENS_KEYS.ledger]: "0.0.2002",
    [ENS_KEYS.hederaAccount]: "0.0.1001",
    [ENS_KEYS.status]: "alive",
    [ENS_KEYS.generation]: "2",
    [ENS_KEYS.parent]: "parent.darwin.eth",
    [ENS_KEYS.role]: "signal",
  });
  assert.deepEqual(plan.agentRecords, {
    [ENS_KEYS.price]: "0.01 HBAR",
    [ENS_KEYS.mode]: "BALANCED",
    [ENS_KEYS.metrics]: JSON.stringify(actualClaim),
  });
});

test("planAgentRecords inflates only the control claim", () => {
  const controlRecord: AgentRecord = {
    ...baseRecord,
    name: "control",
    ensName: "control.darwin.eth",
    role: "control",
    price: 0.005,
  };
  const actual = { netPnl: -1.2, accuracy: 0.41, runwayCalls: 10, externalBuyers: 0 };
  const plan = planAgentRecords(
    { record: controlRecord, ledgerTopicId: "0.0.3003" },
    { parentName: "darwin.eth", publicApiUrl: "http://localhost:4021", agentAddress, actualClaim: actual },
  );

  assert.deepEqual(JSON.parse(plan.agentRecords[ENS_KEYS.metrics]!), {
    netPnl: 5,
    accuracy: 0.8,
    runwayCalls: 120,
    externalBuyers: 8,
  });
  assert.match(plan.treasuryRecords[ENS_KEYS.context]!, /^role=control;/);
});

test("diffRecords skips equal values and returns only changed or missing records", () => {
  const target = { price: "0.01 HBAR", mode: "BALANCED", metrics: '{"netPnl":1}' };
  const equal = diffRecords(target, { ...target });
  assert.deepEqual(equal.changed, {});
  assert.deepEqual(equal.unchanged, ["price", "mode", "metrics"]);

  const changed = diffRecords(target, { price: "0.02 HBAR", mode: null, metrics: target.metrics });
  assert.deepEqual(changed.changed, { price: "0.01 HBAR", mode: "BALANCED" });
  assert.deepEqual(changed.unchanged, ["metrics"]);
});
