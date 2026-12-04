// End-to-end smoke test (testnet): pays for the news signal as the operator,
// then reads the sale back from the agent's ledger topic via the mirror node.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createBuyer, createHederaClient, readHederaEnv, readTopicJson, type Purchase } from "@darwin/hedera";
import { LedgerEvent, Signal } from "@darwin/shared";
import { createApp } from "./app.ts";
import { findAgent, fleetPath, loadFleet, readLatestSignal } from "./fleet.ts";

const DEFAULT_FACILITATOR_URL = "https://api.testnet.blocky402.com";
const root = resolve(import.meta.dirname, "../../..");

const env = readHederaEnv();
const fleet = await loadFleet(fleetPath());
if (fleet === null) {
  console.error("data/fleet.json is missing; run `pnpm --filter @darwin/api setup` first");
  process.exit(1);
}
const agent = findAgent(fleet, "news");
if (!agent) {
  console.error("no alive agent named news; run `pnpm --filter @darwin/api setup` first");
  process.exit(1);
}

// The signal the paid route will deliver.
const signal = Signal.parse({
  agent: "news",
  pair: "HBAR/SAUCE",
  direction: "BUY",
  confidence: 0.6,
  horizonMinutes: 15,
  rationale: "smoke",
  createdAt: new Date().toISOString(),
});
const signalPath = join(root, "data", "signals", "news.json");
await mkdir(dirname(signalPath), { recursive: true });
await writeFile(signalPath, `${JSON.stringify(signal, null, 2)}\n`);

const client = createHederaClient(env);
const facilitatorUrls = [
  process.env.X402_FACILITATOR_URL ?? DEFAULT_FACILITATOR_URL,
  ...(process.env.X402_FACILITATOR_FALLBACK_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url !== ""),
];
const app = createApp({
  fleet,
  hedera: client,
  operatorId: env.operatorId,
  facilitatorUrls,
  latestSignal: (name) => readLatestSignal(root, name, Signal.parse),
});
const server = app.listen(0);
await new Promise<void>((done) => server.once("listening", done));
const port = (server.address() as { port: number }).port;

// The app logs a line when the header-keyed settlement link fails and the
// payload fallback fires; watch for it while the payment runs.
let linkedByPayload = false;
const originalLog = console.log;
console.log = (...args: unknown[]) => {
  if (args.some((arg) => typeof arg === "string" && arg.includes("settlement linked by payload"))) linkedByPayload = true;
  originalLog(...args);
};

// The operator is the payer here (the trader and the SDK use their own keys);
// HBAR is not a default x402 asset, so the buyer opts in with a per-payment cap.
const buyer = createBuyer(
  { accountId: env.operatorId, privateKey: env.operatorKey },
  { maxTinybarPerPayment: "10000000" },
);

let purchase: Purchase<{ signal: Signal; commitment: string; txId: string }>;
try {
  purchase = await buyer.buy<{ signal: Signal; commitment: string; txId: string }>(
    `http://127.0.0.1:${port}/v1/agents/news/signal`,
  );
} finally {
  console.log = originalLog;
}

const shutdown = (): void => {
  server.close();
  client.close();
};

if (purchase.status !== 200) {
  console.error(`smoke failed: HTTP ${purchase.status}`);
  shutdown();
  process.exit(1);
}

console.log("status", purchase.status, "payment", purchase.paymentStatus);
console.log("txId", purchase.body.txId);
console.log("commitment", purchase.body.commitment);
console.log(
  linkedByPayload
    ? "settlement linked by payload (the header-keyed path did not work)"
    : "settlement linked by payment header",
);

// The sale must come back from HCS with the settlement tx id.
const deadline = Date.now() + 40_000;
let sale: LedgerEvent | undefined;
while (sale === undefined && Date.now() < deadline) {
  const messages = await readTopicJson(env.mirrorUrl, agent.ledgerTopicId, LedgerEvent.parse);
  sale = messages.find((message) => message.value.tx_id === purchase.body.txId)?.value;
  if (sale === undefined) await new Promise((done) => setTimeout(done, 2000));
}
if (sale === undefined) {
  console.error(`no ledger event with tx_id ${purchase.body.txId} appeared on ${agent.ledgerTopicId} within 40 s`);
  shutdown();
  process.exit(1);
}
console.log(
  `ledger event on ${agent.ledgerTopicId}: counterparty_type ${sale.counterparty_type}, reconciliation ${sale.reconciliation}`,
);

shutdown();
