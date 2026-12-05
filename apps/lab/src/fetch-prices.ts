// One-off: pull the hourly mainnet HBAR/SAUCE series through getSaucePriceSeries
// and save it as the lab's snapshot, so the lab itself never touches the network.
// Usage: node src/fetch-prices.ts [fromDate=2023-04-21] [toDate=today]
// 2023-04-21 is the oldest block the public mainnet mirror still answers
// historical contract calls for (HTTP 400 before it, probed 2026-12-05).

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSaucePriceSeries, MAINNET_MIRROR, SAUCE_WHBAR_POOL, type PricePoint } from "@darwin/hedera";

const DAY_MS = 86_400_000;
const CONCURRENCY = 6;
const ATTEMPTS = 5;

const from = new Date(`${process.argv[2] ?? "2023-04-21"}T00:00:00Z`);
const to = new Date(`${process.argv[3] ?? new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const days = Math.round((to.getTime() - from.getTime()) / DAY_MS);

// One UTC day per request batch: 24 hourly points from 00:00 to 23:00.
async function fetchDay(i: number): Promise<PricePoint[]> {
  const end = new Date(from.getTime() + i * DAY_MS + 23 * 3_600_000);
  for (let attempt = 1; ; attempt++) {
    try {
      return await getSaucePriceSeries({ hours: 23, stepMinutes: 60, now: end });
    } catch (error) {
      if (attempt === ATTEMPTS) throw error;
      await new Promise((done) => setTimeout(done, attempt * 3000));
    }
  }
}

const byDay: PricePoint[][] = new Array(days);
let next = 0;
let done = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < days) {
      const i = next++;
      byDay[i] = await fetchDay(i);
      if (++done % 30 === 0) console.log(`${done}/${days} days`);
    }
  }),
);

const points = byDay.flat();
const snapshot = {
  source:
    `Hedera mainnet mirror node (${MAINNET_MIRROR}), SaucerSwap V1 SAUCE/WHBAR pool ${SAUCE_WHBAR_POOL}: ` +
    "getReserves at the last block at or before each step, via @darwin/hedera getSaucePriceSeries",
  pair: "HBAR/SAUCE",
  unit: "SAUCE per HBAR",
  from: points[0]!.ts,
  to: points.at(-1)!.ts,
  stepMinutes: 60,
  count: points.length,
  fetchedAt: new Date().toISOString(),
  // [block unix seconds, SAUCE per HBAR]: compact, the lab needs nothing else.
  points: points.map((p) => [Date.parse(p.ts) / 1000, Number(p.saucePerHbar.toPrecision(8))]),
};
const file = join(import.meta.dirname, "..", "snapshots", `prices-${to.toISOString().slice(0, 10)}.json`);
await writeFile(file, `${JSON.stringify(snapshot)}\n`);
console.log(`${points.length} points ${snapshot.from} .. ${snapshot.to} -> ${file}`);
