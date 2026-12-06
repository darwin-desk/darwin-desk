import lab from "../../../../lab/results/lab-2026-12-05.json";

const LABELS: Record<string, string> = { evolved: "Evolved", static: "Fixed", random: "Random" };

export const fleets = lab.aggregates.map(({ kind, summary }) => ({
  fleet: LABELS[kind] ?? kind,
  netMean: summary.netLedger.mean,
  ciLow: summary.netLedger.low,
  ciHigh: summary.netLedger.high,
  survivors: summary.alive.mean,
  births: summary.births,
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
