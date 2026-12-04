// The naive buyer (SPEC.md §2, left column): an account we own buys a signal
// without checking the seller's claim in any way — the point of the demo is
// that it pays anyway. Its payments are ours, so the seller must record them
// as INTERNAL via fleet.internalAccounts, never EXTERNAL.
//
// Usage: pnpm --filter @darwin/api run naive-buyer -- <agentName> [apiUrl]

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createAgentAccount, createBuyer, createHederaClient, readHederaEnv, type BuyerKeys, type Purchase } from "@darwin/hedera";
import { Signal } from "@darwin/shared";
import { findAgent, fleetPath, loadFleet, saveFleet } from "./fleet.ts";

const DEFAULT_API_URL = "http://localhost:4021";
// HBAR is not a default x402 asset: the buyer opts in with a per-payment cap (0.1 HBAR).
const MAX_TINYBAR_PER_PAYMENT = "10000000";

// `pnpm run -- <args>` forwards the `--` separator itself; skip it.
const argv = process.argv.slice(2);
if (argv[0] === "--") argv.shift();
const agentName = argv[0];
if (agentName === undefined) {
  console.error("usage: pnpm --filter @darwin/api run naive-buyer -- <agentName> [apiUrl]");
  process.exit(1);
}
const apiUrl = argv[1] ?? DEFAULT_API_URL;

const env = readHederaEnv();
const fleet = await loadFleet(fleetPath());
if (fleet === null) {
  console.error("data/fleet.json is missing; run `pnpm --filter @darwin/api setup` first");
  process.exit(1);
}
if (!findAgent(fleet, agentName)) {
  console.error(`no alive agent named ${agentName}; run \`pnpm --filter @darwin/api setup\` first`);
  process.exit(1);
}

const client = createHederaClient(env);

// The naive buyer account, created once and funded from the operator, then
// kept in data/naive-buyer.json (mode 0o600 — it carries a private key).
const keysPath = join(resolve(import.meta.dirname, "../../.."), "data", "naive-buyer.json");
let keys = await readNaiveKeys(keysPath);
const created = keys === null;
if (keys === null) {
  const account = await createAgentAccount(client, 2);
  keys = { accountId: account.accountId, privateKey: account.privateKey };
  await mkdir(dirname(keysPath), { recursive: true });
  await writeFile(keysPath, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  console.log(`created naive buyer account ${keys.accountId}`);
}

// Our own payments must never count as external revenue.
if (fleet.internalAccounts === undefined) fleet.internalAccounts = [];
if (!fleet.internalAccounts.includes(keys.accountId)) {
  fleet.internalAccounts.push(keys.accountId);
  await saveFleet(fleetPath(), fleet);
}

if (created) {
  // The API loads the fleet at start; without a restart it would still
  // classify this account as EXTERNAL.
  console.log("the running API (if any) loads the fleet at start: restart it so this account is classified INTERNAL");
}

// No claim check of any kind — that is the point.
const buyer = createBuyer(keys, { maxTinybarPerPayment: MAX_TINYBAR_PER_PAYMENT });
const url = `${apiUrl}/v1/agents/${agentName}/signal`;
let purchase: Purchase<{ signal: Signal }>;
try {
  purchase = await buyer.buy<{ signal: Signal }>(url);
} catch (error) {
  console.error(`naive buyer failed: ${error instanceof Error ? error.message : error}`);
  client.close();
  process.exit(1);
}

console.log(`agent ${agentName}`);
console.log(`status ${purchase.status}`);
console.log(`payment ${purchase.paymentStatus ?? "none"}`);
console.log(`txId ${purchase.txId ?? "none"}`);
console.log(`payer ${purchase.payer ?? "none"}`);
if (purchase.status !== 200 || purchase.body.signal === undefined) {
  console.error(`naive buyer failed: HTTP ${purchase.status}, payment ${purchase.paymentStatus}`);
  client.close();
  process.exit(1);
}
console.log(`signal ${purchase.body.signal.direction}, confidence ${purchase.body.signal.confidence}`);

client.close();

// Null only when the file is missing; anything malformed throws.
async function readNaiveKeys(path: string): Promise<BuyerKeys | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const value = JSON.parse(raw) as Record<string, unknown>;
  if (typeof value.accountId !== "string" || typeof value.privateKey !== "string") {
    throw new Error(`${path}: expected { accountId, privateKey }`);
  }
  return { accountId: value.accountId, privateKey: value.privateKey };
}
