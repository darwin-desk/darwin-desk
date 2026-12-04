// Idempotent setup: creates the signals topic and the `news` agent (account
// + ledger topic) when missing, then saves the fleet to data/fleet.json.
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

const env = readHederaEnv();
const client = createHederaClient(env);
const path = fleetPath();

const fleet: Fleet = (await loadFleet(path)) ?? { signalsTopicId: "", agents: [] };
if (fleet.signalsTopicId === "") {
  fleet.signalsTopicId = await createTopic(client, "darwin-signals");
  console.log(`created signals topic ${fleet.signalsTopicId}`);
}

if (!findAgent(fleet, "news")) {
  const keys = await createAgentAccount(client, 2);
  const ledgerTopicId = await createTopic(client, "darwin-ledger-news");
  fleet.agents.push({
    record: AgentRecord.parse({
      name: "news",
      ensName: "news.darwin.eth",
      role: "signal",
      hederaAccountId: keys.accountId,
      status: "alive",
      generation: 0,
      parent: null,
      genome: NEWS_GENOME,
      mode: "BALANCED",
      price: 0.01,
    }),
    keys,
    ledgerTopicId,
  });
  console.log(`created agent news: account ${keys.accountId}, ledger topic ${ledgerTopicId}`);
}

await saveFleet(path, fleet);
client.close();

console.log(`fleet saved to ${path}`);
console.log(`signals topic: ${fleet.signalsTopicId}`);
for (const agent of fleet.agents) {
  console.log(`agent ${agent.record.name}: account ${agent.record.hederaAccountId}, ledger topic ${agent.ledgerTopicId}`);
}
