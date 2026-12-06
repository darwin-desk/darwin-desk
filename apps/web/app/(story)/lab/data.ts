import lab from "../../../../lab/results/lab-2026-12-05.json";

// What a newborn's genome is in each fleet; the only thing the three fleets differ in (docs/lab.md).
const FLEETS: Record<string, { fleet: string; newborn: string }> = {
  evolved: { fleet: "Evolved", newborn: "a newborn gets its parent's genome with one gene mutated" },
  static: { fleet: "Fixed", newborn: "a newborn copies its parent's genome unchanged" },
  random: { fleet: "Random", newborn: "a newborn gets a uniform random genome" },
};

export const fleets = lab.aggregates.map(({ kind, series, summary }) => ({
  kind,
  ...(FLEETS[kind] ?? { fleet: kind, newborn: "" }),
  netMean: summary.netLedger.mean,
  ciLow: summary.netLedger.low,
  ciHigh: summary.netLedger.high,
  survivors: summary.alive.mean,
  births: summary.births,
  series: series.map((p) => ({ t: Date.parse(p.ts), ...p.netLedger })),
  seedNets: lab.runs.filter((r) => r.kind === kind).map((r) => ({ seed: r.seed, net: r.summary.netLedger })),
  neutral: lab.sensitivity.summaries.find((s) => s.kind === kind)?.netLedger,
}));

export const seeds = lab.seeds.length;

export const negativeSeedsEvolved = lab.runs.filter((r) => r.kind === "evolved" && r.summary.netLedger < 0).length;

const accuracies = lab.aggregates.map((a) => a.summary.accuracy * 100);
export const accuracyRange = `${Math.min(...accuracies).toFixed(0)}–${Math.max(...accuracies).toFixed(0)}%`;

export const livePrior = `Beta(${lab.constants.priorWins},${lab.constants.priorLosses})`;
export const neutralPrior = `Beta(${lab.sensitivity.prior.wins},${lab.sensitivity.prior.losses})`;
// "Lose" means the whole 95% interval sits below zero, not just the mean.
export const neutralPriorAllLose = lab.sensitivity.summaries.every((s) => s.netLedger.high < 0);

export const dataRange = `${lab.snapshot.from.slice(0, 10)} to ${lab.snapshot.to.slice(0, 10)}`;
