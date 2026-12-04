// Idempotent setup: creates the signals topic and the initial fleet agents
// (`news`, `flow`, `control`) when missing, then saves to data/fleet.json.
// Prints topic and account ids only; keys never leave the file.

import { createAgentAccount, createHederaClient, createTopic, readHederaEnv } from "@darwin/hedera";
import { AgentRecord, type Genome } from "@darwin/shared";
import { findAgent, fleetPath, loadFleet, saveFleet, type Fleet } from "./fleet.ts";

const NEWS_GENOME: Genome = {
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

const FLOW_GENOME: Genome = {
  ...NEWS_GENOME,
};

const CONTROL_GENOME: Genome = {
  pricePolicy: "fixed",
  priceStep: 0,
  modelTier: "strong",
  dataFrequencyMinutes: 5,
  dataSource: "x402",
  lowThreshold: 5,
  surplusThreshold: 5,
  targetMargin: 0,
  horizonMinutes: 15,
  confidenceThreshold: 0.5,
};

const INITIAL_AGENTS: { name: string; role: "signal" | "control"; genome: Genome; price: number }[] = [
  { name: "news", role: "signal", genome: NEWS_GENOME, price: 0.01 },
  { name: "flow", role: "signal", genome: FLOW_GENOME, price: 0.01 },
  { name: "control", role: "control", genome: CONTROL_GENOME, price: 0.005 },
];

const env = readHederaEnv();
const client = createHederaClient(env);
const path = fleetPath();

const fleet: Fleet = (await loadFleet(path)) ?? { signalsTopicId: "", agents: [] };
if (fleet.signalsTopicId === "") {
  fleet.signalsTopicId = await createTopic(client, "darwin-signals");
  console.log(`created signals topic ${fleet.signalsTopicId}`);
}

for (const spec of INITIAL_AGENTS) {
  if (findAgent(fleet, spec.name)) continue;
  const keys = await createAgentAccount(client, 2);
  const ledgerTopicId = await createTopic(client, `darwin-ledger-${spec.name}`);
  fleet.agents.push({
    record: AgentRecord.parse({
      name: spec.name,
      ensName: `${spec.name}.darwin.eth`,
      role: spec.role,
      hederaAccountId: keys.accountId,
      status: "alive",
      generation: 0,
      parent: null,
      genome: spec.genome,
      mode: "BALANCED",
      price: spec.price,
    }),
    keys,
    ledgerTopicId,
  });
  console.log(`created agent ${spec.name} (${spec.role}): account ${keys.accountId}, ledger topic ${ledgerTopicId}`);
}

await saveFleet(path, fleet);
client.close();

console.log(`fleet saved to ${path}`);
console.log(`signals topic: ${fleet.signalsTopicId}`);
for (const agent of fleet.agents) {
  console.log(`agent ${agent.record.name}: account ${agent.record.hederaAccountId}, ledger topic ${agent.ledgerTopicId}`);
}
