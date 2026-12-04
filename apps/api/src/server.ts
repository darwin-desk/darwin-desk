// Seller API entry point: loads the fleet, wires the operator client and the
// facilitator list, and serves the routes from app.ts.

import { resolve } from "node:path";
import { createHederaClient, readHederaEnv } from "@darwin/hedera";
import { Signal } from "@darwin/shared";
import { createApp } from "./app.ts";
import { fleetPath, loadFleet, readLatestSignal } from "./fleet.ts";

const DEFAULT_FACILITATOR_URL = "https://api.testnet.blocky402.com";

const env = readHederaEnv();
const fleet = await loadFleet(fleetPath());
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
const app = createApp({
  fleet,
  hedera: createHederaClient(env),
  operatorId: env.operatorId,
  mirrorUrl: env.mirrorUrl,
  facilitatorUrls,
  latestSignal: (agent) => readLatestSignal(root, agent, Signal.parse),
  adminToken: process.env.DARWIN_ADMIN_TOKEN,
});

const port = Number(process.env.PORT ?? 4021);
app.listen(port, () => {
  console.log(`seller API listening on http://localhost:${port}`);
});
