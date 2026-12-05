// Runs the lab on the newest price snapshot (offline) and writes
// results/lab-<date>.json and results/lab-<date>.svg.
// Usage: node src/run.ts [snapshot file]

import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PricePoint } from "@darwin/hedera";
import { renderChart } from "./chart.ts";
import { aggregate, ASSUMPTIONS, FLEET_KINDS, LAB, runFleet, type BuyerPrior } from "./lab.ts";

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const labDir = join(import.meta.dirname, "..");
const snapshotsDir = join(labDir, "snapshots");
const snapshotFile =
  process.argv[2] ?? join(snapshotsDir, (await readdir(snapshotsDir)).filter((f) => f.startsWith("prices-")).sort().at(-1)!);
const snapshot = JSON.parse(await readFile(snapshotFile, "utf8")) as {
  source: string;
  from: string;
  to: string;
  stepMinutes: number;
  count: number;
  points: [number, number][];
};
const series: PricePoint[] = snapshot.points.map(([seconds, saucePerHbar]) => ({
  ts: new Date(seconds * 1000).toISOString(),
  block: 0,
  saucePerHbar,
  hbarPerSauce: 1 / saucePerHbar,
}));

const runs = FLEET_KINDS.map((kind) => SEEDS.map((seed) => runFleet(kind, seed, series)));
const aggregates = runs.map(aggregate);
// Sensitivity, reported next to the main result and never instead of it: the same
// runs with a neutral Beta(1, 1) buyer prior, to show how much of the external
// revenue comes from buyers' optimism about sellers with no track record.
const NEUTRAL_PRIOR: BuyerPrior = { wins: 1, losses: 1 };
const sensitivity = {
  label: "external buyers' prior Beta(1, 1) instead of the live Beta(2, 1); everything else unchanged",
  prior: NEUTRAL_PRIOR,
  summaries: FLEET_KINDS.map((kind) => {
    const { summary } = aggregate(SEEDS.map((seed) => runFleet(kind, seed, series, NEUTRAL_PRIOR)));
    return { kind, ...summary };
  }),
};
const date = new Date().toISOString().slice(0, 10);
const result = {
  generatedAt: new Date().toISOString(),
  snapshot: {
    file: basename(snapshotFile),
    source: snapshot.source,
    from: snapshot.from,
    to: snapshot.to,
    stepMinutes: snapshot.stepMinutes,
    count: snapshot.count,
  },
  seeds: SEEDS,
  constants: LAB,
  assumptions: ASSUMPTIONS,
  aggregates,
  sensitivity,
  // Thousands of agents live and die in a run; the file keeps the founders and the
  // agents alive at the end (agentsKept), and the count of all who lived (agentsTotal).
  runs: runs.flat().map(({ agents, ...run }) => ({
    ...run,
    agentsTotal: agents.length,
    agentsKept: agents.filter((a) => a.generation === 0 || a.retiredAt === null),
  })),
};

const jsonFile = join(labDir, "results", `lab-${date}.json`);
const svgFile = join(labDir, "results", `lab-${date}.svg`);
await writeFile(jsonFile, `${JSON.stringify(result)}\n`);
await writeFile(
  svgFile,
  renderChart(
    aggregates,
    `${SEEDS.length} seeds, mainnet HBAR/SAUCE hourly ${snapshot.from.slice(0, 10)} to ${snapshot.to.slice(0, 10)}, no LLM; net ledger = external revenue - costs; band = 95% CI of the mean` +
      // Otherwise the coinciding lines read as a single fleet.
      (aggregates.every((a) => a.summary.births === 0) ? "; no birth in any run, so the three lines coincide" : ""),
  ),
);

for (const a of aggregates) {
  const s = a.summary;
  console.log(
    `${a.kind.padEnd(8)} net ledger ${s.netLedger.mean} HBAR [${s.netLedger.low}, ${s.netLedger.high}]  ` +
      `survival ${(s.survivalRate.mean * 100).toFixed(1)}% [${(s.survivalRate.low * 100).toFixed(1)}, ${(s.survivalRate.high * 100).toFixed(1)}]  ` +
      `births ${s.births}  alive ${s.alive.mean}  internal ${s.internalRevenue.mean} HBAR  accuracy ${(s.accuracy * 100).toFixed(1)}%`,
  );
}
for (const s of sensitivity.summaries) {
  console.log(`Beta(1,1) ${s.kind.padEnd(8)} net ledger ${s.netLedger.mean} HBAR [${s.netLedger.low}, ${s.netLedger.high}]  births ${s.births}`);
}
console.log(`-> ${jsonFile}\n-> ${svgFile}`);
