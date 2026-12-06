// Seller API entry point: loads the fleet, wires the operator client and the
// facilitator list, and serves the routes from app.ts.

import { resolve } from "node:path";
import { fleetShieldPolicy } from "@darwin/fleet";
import { createHederaClient, publishJson, readHederaEnv } from "@darwin/hedera";
import { RECONCILE_DELAY_MS, reconcileAgentLedger } from "@darwin/runway";
import { Signal } from "@darwin/shared";
import { createApp } from "./app.ts";
import { createEvolutionRunner, nextEvolutionDelayMs } from "./evolution.ts";
import { createFreshCheck, hbar402Deps } from "./fresh-check.ts";
import { fleetPath, loadFleet, readLatestSignal } from "./fleet.ts";

const DEFAULT_FACILITATOR_URL = "https://api.testnet.blocky402.com";
const EVOLUTION_INTERVAL_MS = 2 * 60 * 60_000;

const env = readHederaEnv();
const path = fleetPath();
const fleet = await loadFleet(path);
if (fleet === null) {
  console.error("data/fleet.json is missing; run `pnpm --filter @darwin/api setup` first");
  process.exit(1);
}

const facilitatorUrls = [
  process.env.X402_FACILITATOR_URL ?? DEFAULT_FACILITATOR_URL,
  ...(process.env.X402_FACILITATOR_FALLBACK_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url !== ""),
];

const root = resolve(import.meta.dirname, "../../..");
const hedera = createHederaClient(env);
let nextGenerationAt: Date | null = null;
const evolution = fleet.lineageTopicId
  ? createEvolutionRunner({
      fleet,
      fleetFilePath: path,
      hedera,
      operatorId: env.operatorId,
      mirrorUrl: env.mirrorUrl,
      publicApiUrl: process.env.DARWIN_PUBLIC_API_URL,
      ensParentName: process.env.ENS_PARENT_NAME,
      nextScheduledRunAt: () => nextGenerationAt,
    })
  : undefined;

const app = createApp({
  fleet,
  hedera,
  operatorId: env.operatorId,
  mirrorUrl: env.mirrorUrl,
  facilitatorUrls,
  latestSignal: (agent) => readLatestSignal(root, agent, Signal.parse),
  adminToken: process.env.DARWIN_ADMIN_TOKEN,
  commit: process.env.GIT_SHA,
  fleetFilePath: path,
  traderControlPath: resolve(root, "data", "trader-control.json"),
  runEvolution: evolution?.run,
  previewEvolution: evolution?.preview,
  // Same shield policy as the fleet's model calls; this process holds its own shield state.
  freshCheck: createFreshCheck({
    ...hbar402Deps(env.mirrorUrl),
    policy: fleetShieldPolicy(env.operatorId),
    publish: async (agent, event) => {
      await publishJson(hedera, agent.ledgerTopicId, event);
    },
    now: () => new Date(),
  }),
});

// SPEC.md §5 reconciliation: this process writes every sale to the ledgers, so it also
// settles them against the mirror node. fleet.agents is re-read each cycle so agents
// born through evolution are covered; the next cycle starts only after this one ends.
const reconcileFleet = async (): Promise<void> => {
  // The fleet process owns each agent's mode and writes it to data/fleet.json.
  try {
    const onDisk = await loadFleet(path);
    for (const agent of fleet.agents) {
      const mode = onDisk?.agents.find((a) => a.record.name === agent.record.name)?.record.mode;
      if (mode !== undefined) agent.record = { ...agent.record, mode };
    }
  } catch (error) {
    console.error("[fleet modes]", error instanceof Error ? error.message : error);
  }
  for (const agent of fleet.agents) {
    try {
      const result = await reconcileAgentLedger({
        agentAccountId: agent.keys.accountId,
        ledgerTopicId: agent.ledgerTopicId,
        mirrorUrl: env.mirrorUrl,
        hederaClient: hedera,
      });
      if (result.updated.length > 0) {
        console.log(
          `[reconcile ${agent.record.name}] ${result.matched} MATCH, ${result.mismatched} MISMATCH, ` +
            `${result.unverified} UNVERIFIED of ${result.checked} due`,
        );
      }
    } catch (error) {
      console.error(`[reconcile ${agent.record.name}]`, error instanceof Error ? error.message : error);
    }
  }
  setTimeout(() => void reconcileFleet(), RECONCILE_DELAY_MS);
};
void reconcileFleet();

// SPEC.md §4.3: one generation check every two hours (retire / birth / lineage), timed
// from the last recorded run so a restart does not postpone it; POST
// /v1/evolution/run still triggers one on demand.
if (evolution) {
  const schedule = (delayMs: number): void => {
    nextGenerationAt = new Date(Date.now() + delayMs);
    setTimeout(generation, delayMs);
  };
  const generation = (): void => {
    evolution
      .run()
      .then((result) =>
        console.log(
          `[evolution] lowest ${result.lowestEligibleAgent ?? "none"}, ` +
            `${result.retirements.length} retired, birth ${result.birth ? result.birth.record.name : "none"}`,
        ),
      )
      .catch((error) => console.error("[evolution]", error instanceof Error ? error.message : error))
      .finally(() => schedule(EVOLUTION_INTERVAL_MS));
  };
  schedule(await nextEvolutionDelayMs(path, EVOLUTION_INTERVAL_MS));
}

const port = Number(process.env.PORT ?? 4021);
app.listen(port, () => {
  console.log(`seller API listening on http://localhost:${port}`);
});
