// Idempotent setup: creates the signals topic and the initial fleet agents
// (`news`, `flow`, `control`) when missing, plus the shared `decisions` and
// `lineage` topics, then saves to data/fleet.json. Prints topic and account
// ids only; keys never leave the file.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
  // Reachable in hours at testnet signal prices, so a SURPLUS agent can give birth.
  surplusThreshold: 0.2,
  targetMargin: 0.2,
  horizonMinutes: 360,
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
  horizonMinutes: 360,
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

// Shared topics (SPEC.md §7): created once, then kept in fleet.json. Each is
// saved as soon as it exists so a failure halfway cannot orphan the topic and
// make the next run create a second one.
if (fleet.decisionsTopicId === undefined) {
  fleet.decisionsTopicId = await createTopic(client, "darwin decisions");
  await saveFleet(path, fleet);
  console.log(`created decisions topic ${fleet.decisionsTopicId}`);
}
if (fleet.lineageTopicId === undefined) {
  fleet.lineageTopicId = await createTopic(client, "darwin lineage");
  await saveFleet(path, fleet);
  console.log(`created lineage topic ${fleet.lineageTopicId}`);
}

// The resolver already owns the resolutions topic (data/resolver.json); reuse
// it instead of creating a second one.
if (fleet.resolutionsTopicId === undefined) {
  const resolverPath = join(dirname(path), "resolver.json");
  try {
    const resolver = JSON.parse(await readFile(resolverPath, "utf8")) as { resolutionsTopicId?: unknown };
    if (typeof resolver.resolutionsTopicId === "string" && resolver.resolutionsTopicId !== "") {
      fleet.resolutionsTopicId = resolver.resolutionsTopicId;
      console.log(`copied resolutions topic ${fleet.resolutionsTopicId} from ${resolverPath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`skipping ${resolverPath}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

// ENS names must match the subnames published under the real parent (ens-sync).
const ensParent = process.env.ENS_PARENT_NAME;
if (!ensParent) throw new Error("Set ENS_PARENT_NAME");
for (const agent of fleet.agents) agent.record.ensName = `${agent.record.name}.${ensParent}`;

for (const spec of INITIAL_AGENTS) {
  if (findAgent(fleet, spec.name)) continue;
  const keys = await createAgentAccount(client, 2);
  const ledgerTopicId = await createTopic(client, `darwin-ledger-${spec.name}`);
  fleet.agents.push({
    record: AgentRecord.parse({
      name: spec.name,
      ensName: `${spec.name}.${ensParent}`,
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
console.log(`decisions topic: ${fleet.decisionsTopicId}`);
console.log(`lineage topic: ${fleet.lineageTopicId}`);
console.log(`resolutions topic: ${fleet.resolutionsTopicId ?? "(not configured)"}`);
for (const agent of fleet.agents) {
  console.log(`agent ${agent.record.name}: account ${agent.record.hederaAccountId}, ledger topic ${agent.ledgerTopicId}`);
}
