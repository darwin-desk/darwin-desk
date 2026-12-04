// Network check and the source of the README snippet: the naive buyer account
// from T11 buys the `news` signal through the SDK, then a second call with a
// lower maxPrice shows the refusal path without paying. Never prints keys.

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createDarwin, PriceAboveMax, type BuyResult } from "./index.ts";

// `pnpm run -- <args>` forwards the `--` separator itself; skip it.
const argv = process.argv.slice(2);
if (argv[0] === "--") argv.shift();
const agentName = argv[0] ?? "news";

const keysPath = join(resolve(import.meta.dirname, "../../.."), "data", "naive-buyer.json");
const keys = await readKeys(keysPath);
if (keys === null) {
  console.error("data/naive-buyer.json is missing; run `pnpm --filter @darwin/api run naive-buyer -- news` first");
  process.exit(1);
}

const darwin = createDarwin({
  accountId: keys.accountId,
  privateKey: keys.privateKey,
  // ENS records are not published yet (T07): point discovery straight at the
  // API. Drop `resolve` once T07 publishes agent-endpoint[web].
  resolve: async () => process.env.DARWIN_API_URL ?? "http://localhost:4021",
});

let bought: BuyResult;
try {
  bought = await darwin.buy(agentName, { maxPrice: 0.05 });
} catch (error) {
  console.error(`buy of ${agentName} failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
console.log(`agent ${agentName}`);
console.log(`endpoint ${bought.endpoint}`);
console.log(`price ${bought.price} HBAR`);
console.log(`txId ${bought.txId ?? "none"}`);
console.log(`signal ${bought.signal.direction}, confidence ${bought.signal.confidence}`);

// The same purchase with a lower cap must be refused before any payment.
try {
  await darwin.buy(agentName, { maxPrice: 0.001 });
  console.error("the second buy should have been refused above maxPrice");
  process.exit(1);
} catch (error) {
  if (!(error instanceof PriceAboveMax)) throw error;
  console.log(`refused PriceAboveMax: quoted ${error.quoted} HBAR above maxPrice ${error.maxPrice} HBAR, no payment`);
}

// Null only when the file is missing; anything malformed throws.
async function readKeys(path: string): Promise<{ accountId: string; privateKey: string } | null> {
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
