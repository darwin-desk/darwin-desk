// Darwin Lab, imitation mode: the live evolution engine (planEvolutionGeneration,
// computeFitness, single-gene bounded mutation) replayed over a recorded mainnet
// HBAR/SAUCE series, with no LLM and no network. Three fleets start from the live
// founders and differ only in where a newborn's genome comes from:
//   evolved - the engine's single-gene mutation of the parent
//   static  - the parent's genome unchanged, so no genome ever differs from a founder's
//   random  - a uniformly random genome within the mutation bounds, ignoring the parent
// Buyers: simulated external buyers, plus the live trader as an INTERNAL buyer whose
// payments keep agents funded but never enter fitness.
// Pure: no I/O, no clock. run.ts loads the snapshot and writes the results.

import type { PricePoint } from "@darwin/hedera";
import { CONTROL_FIXED_PRICE, CONTROL_GENOME, FLOW_GENOME, MODEL_COST_HBAR, ruleSignal } from "@darwin/fleet";
import {
  DEFAULT_MIN_BALANCE_HBAR,
  FLEET_CAP,
  fixedCostPerSale,
  planEvolutionGeneration,
  planForMode,
  repriceOnLoss,
  runwayCalls,
  selectMode,
  survivalPrice,
  type EvolutionCandidate,
  type Period,
} from "@darwin/runway";
import { AgentRecord, Genome, brierScore, isCorrect, type Mode, type SignalDirection } from "@darwin/shared";

// All constants were fixed before the first run and are not tuned to the outcome.
export const LAB = {
  /** Live pricing period (runway PERIOD_MS) and evolution interval (api server): 2 h. */
  periodHours: 2,
  /** Live ruleSignal input: getSaucePriceSeries({ hours: 3 }), i.e. 4 hourly points. */
  lookbackHours: 3,
  /** Live setup and evolution fund every new agent with 2 HBAR. */
  initialHbar: 2,
  /** apps/api/src/evolution.ts NEUTRAL_BRIER for an agent with no resolved signal. */
  neutralBrier: 0.25,
  /** Demand model: potential external buyers per hour, each deciding alone. */
  buyersPerHour: 10,
  /** Demand model: a buyer's price ceiling; 5x the live list price of 0.01 HBAR. */
  maxPriceHbar: 0.05,
  /** Demand model: the live trader's optimistic Beta(2, 1) prior for an unproven seller. */
  priorWins: 2,
  priorLosses: 1,
  /** Fresh check per sale (apps/api fresh-check.ts): hbar402 HBAR/USD, 0.01 HBAR, skipped in SURVIVAL. */
  freshCheckHbar: 0.01,
  /** Fleet spend shield (apps/fleet shield.ts): 2 HBAR per agent per UTC day; past it the check is blocked and costs nothing. */
  freshCheckDailyLimitHbar: 2,
  /** Live trader (apps/trader run.ts): exploration budget 0.5 HBAR/day, paced over the day, a cycle every 15 min. */
  traderDailyHbar: 0.5,
  traderCyclesPerHour: 4,
  /** Points kept per output series: one per week of hourly data. */
  sampleEveryHours: 168,
} as const;

export const ASSUMPTIONS: readonly string[] = [
  "One step of the snapshot is one hour. Every alive agent emits one signal per hour with the live ruleSignal (3-hour momentum, confidence 0.55); no LLM is called.",
  "A signal resolves horizonMinutes later against the recorded price with the resolver's rule: isCorrect (HOLD band 0.02 %) and brierScore from @darwin/shared. Signals whose horizon runs past the end of the series are never resolved.",
  "Cost per hour = MODEL_COST_HBAR[tier] x (60 / dataFrequencyMinutes), the live per-tick model fee; tier and frequency come from planForMode, so SURVIVAL runs on free rules at half the frequency. A paid tier buys the same rule signal here, because the LLM is not simulated. Data costs nothing, as in the live fleet (dataSource is not charged anywhere).",
  `Demand: each hour ${LAB.buyersPerHour} external buyers each buy the agent's current signal with probability max(0, 2a - 1) x max(0, 1 - price / ${LAB.maxPriceHbar}), where a = (wins + ${LAB.priorWins}) / (resolved + ${LAB.priorWins + LAB.priorLosses}) over the agent's resolved signals. These buyers are EXTERNAL, so their payments count in fitness.`,
  `Internal buyer: the live trader. ${LAB.traderCyclesPerHour} cycles an hour; each cycle buys one signal from every alive signal-role agent, longest-unbought first, while canExplore allows it (spend so far within ${LAB.traderDailyHbar} HBAR x the elapsed share of the UTC day, at least 1/24). Control-role agents publish an inflated ENS claim, fail the trader's check and are never bought. These payments are INTERNAL: they fund the agent and count in its netProfit (mode selection), but not in fitness and not in the fleet's net ledger.`,
  `Fresh check: every sale (external or internal) by an agent not in SURVIVAL pays hbar402 ${LAB.freshCheckHbar} HBAR, as live, unless the agent's balance is below that or the shield's ${LAB.freshCheckDailyLimitHbar} HBAR per UTC day is used up (then the check is blocked and costs nothing). It counts in costs (T_cost) and is the sale's marginalCost for repricing; like the live API it is left out of the periods' production cost.`,
  "Price: a fixed-policy agent never reprices; any other agent reprices after each batch of sales like the live API (repriceOnLoss with the fresh check as marginalCost on fixedCostPerSale of past 2-hour periods, survivalPrice in SURVIVAL). The external buyers of one hour pay one price and are repriced once. priceStep and confidenceThreshold are unused live, so they do nothing here either; demand and balance policies behave the same.",
  "Mode each hour from selectMode(runwayCalls(balance, average paid call), external + internal revenue - costs, genome). SURPLUS sweeps are not simulated (the live fleet does not sweep either).",
  `Every ${LAB.periodHours} hours planEvolutionGeneration runs on all alive agents with the live inputs: summarize-style revenue and costs, mean Brier (or ${LAB.neutralBrier}), period counter and lowest-fitness streak. Fleet cap ${FLEET_CAP}, minimum balance ${DEFAULT_MIN_BALANCE_HBAR} HBAR, accounts always available up to the cap. A newborn starts with ${LAB.initialHbar} HBAR and its parent's price.`,
  "Founders, as live: news and flow (FLOW_GENOME, 0.01 HBAR) and control (CONTROL_GENOME, fixed 0.005 HBAR). In the lab news and flow produce the same signal.",
  "Net ledger = sum over every agent that ever lived of EXTERNAL revenue - costs (model fees and fresh checks). Internal purchases move our own money from the trader to an agent and net to zero for the fleet; account funding and sweeps are not ledger income either. Survival rate = share of agents that ever lived and were not retired for a balance below the minimum. The engine also retires the lowest-fitness agent after two lowest periods whenever the fleet is above two; that culling is counted separately (retiredForFitness), not as a death, because it removes someone every few generations whatever the economics.",
  "Seeds drive the buyers' draws and the engine's mutation choices; the price series is the same for every seed. Bands are 95 % t-intervals of the mean over seeds.",
];

export type FleetKind = "evolved" | "static" | "random";
export const FLEET_KINDS: readonly FleetKind[] = ["evolved", "static", "random"];

// mulberry32: tiny, fast and fully determined by the seed.
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Uniform over the same bounds and step grid as mutateGenome.
export function randomGenome(rand: () => number): Genome {
  const pick = <T>(options: readonly T[]): T => options[Math.floor(rand() * options.length) % options.length]!;
  const grid = (min: number, max: number, step: number, decimals: number): number =>
    Number((min + step * Math.floor(rand() * (Math.round((max - min) / step) + 1))).toFixed(decimals));
  return Genome.parse({
    pricePolicy: pick(["fixed", "demand", "balance"] as const),
    priceStep: grid(0.01, 0.46, 0.05, 2),
    modelTier: pick(["rules", "cheap", "strong"] as const),
    dataFrequencyMinutes: grid(5, 60, 5, 0),
    dataSource: pick(["free", "x402"] as const),
    lowThreshold: grid(2, 50, 2, 0),
    surplusThreshold: grid(1, 50, 1, 2),
    targetMargin: grid(0.05, 0.6, 0.05, 2),
    horizonMinutes: grid(60, 720, 60, 0),
    confidenceThreshold: grid(0.4, 0.9, 0.05, 2),
  });
}

interface Pending {
  direction: SignalDirection;
  confidence: number;
  priceAtSignal: number;
  resolveAt: number;
}

interface LabAgent {
  record: AgentRecord;
  balance: number;
  externalRevenue: number;
  internalRevenue: number;
  costs: number;
  freshChecks: number;
  freshDay: string;
  freshSpent: number;
  paidCalls: number;
  sales: number;
  wins: number;
  resolved: number;
  brierSum: number;
  pending: Pending[];
  periods: Period[];
  periodCost: number;
  periodSales: number;
  periodsActive: number;
  lowestStreak: number;
  bornAt: number;
  retiredAt: number | null;
  retiredFor: "balance" | "fitness" | null;
}

export interface SamplePoint {
  ts: string;
  netLedger: number;
  alive: number;
  ever: number;
  survivalRate: number;
}

export interface FleetRun {
  kind: FleetKind;
  seed: number;
  series: SamplePoint[];
  summary: {
    netLedger: number;
    externalRevenue: number;
    internalRevenue: number;
    costs: number;
    freshChecks: number;
    survivalRate: number;
    alive: number;
    ever: number;
    births: number;
    retiredForBalance: number;
    retiredForFitness: number;
    generations: number;
    resolvedSignals: number;
    accuracy: number;
  };
  agents: {
    name: string;
    parent: string | null;
    generation: number;
    genome: Genome;
    bornAt: string;
    retiredAt: string | null;
    retiredFor: "balance" | "fitness" | null;
    externalRevenue: number;
    internalRevenue: number;
    costs: number;
  }[];
}

const round = (n: number, decimals = 8): number => Number(n.toFixed(decimals));

function newAgent(input: {
  name: string;
  role: "signal" | "control";
  genome: Genome;
  price: number;
  generation: number;
  parent: string | null;
  account: number;
  bornAt: number;
}): LabAgent {
  return {
    record: AgentRecord.parse({
      name: input.name,
      ensName: `${input.name}.darwin.eth`,
      role: input.role,
      hederaAccountId: `0.0.${input.account}`,
      status: "alive",
      generation: input.generation,
      parent: input.parent,
      genome: input.genome,
      mode: "BALANCED",
      price: input.price,
    }),
    balance: LAB.initialHbar,
    externalRevenue: 0,
    internalRevenue: 0,
    costs: 0,
    freshChecks: 0,
    freshDay: "",
    freshSpent: 0,
    paidCalls: 0,
    sales: 0,
    wins: 0,
    resolved: 0,
    brierSum: 0,
    pending: [],
    periods: [],
    periodCost: 0,
    periodSales: 0,
    periodsActive: 0,
    lowestStreak: 0,
    bornAt: input.bornAt,
    retiredAt: null,
    retiredFor: null,
  };
}

function binomial(n: number, p: number, rand: () => number): number {
  let k = 0;
  for (let i = 0; i < n; i++) if (rand() < p) k++;
  return k;
}

// Settles `buyers` sales at the current list price: each pays a fresh check unless the
// agent is in SURVIVAL, its balance cannot cover it or the shield's daily limit is used
// up; then the price moves as the live API moves it after a sale.
function sell(agent: LabAgent, buyers: number, counterparty: "EXTERNAL" | "INTERNAL", ts: string): void {
  if (buyers <= 0) return;
  const listPrice = agent.record.price;
  agent.balance += buyers * listPrice;
  if (counterparty === "EXTERNAL") agent.externalRevenue += buyers * listPrice;
  else agent.internalRevenue += buyers * listPrice;
  agent.sales += buyers;
  agent.periodSales += buyers;

  let marginalCost = 0;
  if (agent.record.mode !== "SURVIVAL") {
    const day = ts.slice(0, 10);
    if (agent.freshDay !== day) {
      agent.freshDay = day;
      agent.freshSpent = 0;
    }
    for (let i = 0; i < buyers; i++) {
      marginalCost = 0;
      const fee = LAB.freshCheckHbar;
      if (agent.balance < fee || agent.freshSpent + fee > LAB.freshCheckDailyLimitHbar + 1e-9) continue;
      agent.balance -= fee;
      agent.costs += fee;
      agent.freshSpent += fee;
      agent.freshChecks += 1;
      marginalCost = fee;
    }
  }

  if (agent.record.genome.pricePolicy === "fixed") return;
  const fixedCost = fixedCostPerSale(agent.periods);
  const next =
    agent.record.mode === "SURVIVAL"
      ? survivalPrice(marginalCost, fixedCost)
      : repriceOnLoss({ currentPrice: listPrice, marginalCost, fixedCostPerSale: fixedCost, targetMargin: agent.record.genome.targetMargin }).price;
  agent.record = { ...agent.record, price: next };
}

// One hour of one agent: resolve due signals, pay for the model, emit a signal, sell it
// to the external buyers.
function hour(agent: LabAgent, series: PricePoint[], t: number, buyerRand: () => number, prior: BuyerPrior): void {
  const price = series[t]!.saucePerHbar;
  agent.pending = agent.pending.filter((s) => {
    if (s.resolveAt > t) return true;
    const correct = isCorrect(s.direction, price / s.priceAtSignal - 1);
    agent.resolved += 1;
    if (correct) agent.wins += 1;
    agent.brierSum += brierScore(s.confidence, correct);
    return false;
  });

  const { genome } = agent.record;
  const netProfit = agent.externalRevenue + agent.internalRevenue - agent.costs;
  // Live averageCostPerCall: every cost event, model calls and fresh checks alike.
  const costEvents = agent.paidCalls + agent.freshChecks;
  const averageCall = costEvents > 0 ? agent.costs / costEvents : 0;
  const mode: Mode = selectMode({ runwayCalls: runwayCalls(agent.balance, averageCall), netProfit, genome });
  agent.record = { ...agent.record, mode };
  const plan = planForMode(mode, genome, netProfit);
  const calls = 60 / plan.dataFrequencyMinutes;
  const cost = MODEL_COST_HBAR[plan.modelTier] * calls;
  if (cost > 0 && agent.balance >= cost) {
    agent.balance -= cost;
    agent.costs += cost;
    agent.paidCalls += calls;
    agent.periodCost += cost;
  }

  const signal = ruleSignal(series.slice(Math.max(0, t - LAB.lookbackHours), t + 1), genome);
  agent.pending.push({
    direction: signal.direction,
    confidence: signal.confidence,
    priceAtSignal: price,
    resolveAt: t + signal.horizonMinutes / 60,
  });

  const accuracy = (agent.wins + prior.wins) / (agent.resolved + prior.wins + prior.losses);
  const p = Math.max(0, 2 * accuracy - 1) * Math.max(0, 1 - agent.record.price / LAB.maxPriceHbar);
  sell(agent, binomial(LAB.buyersPerHour, p, buyerRand), "EXTERNAL", series[t]!.ts);
}

// The live trader's exploration budget (apps/trader policy.ts canExplore / recordExploration).
interface Trader {
  day: string;
  spent: number;
  lastBought: Map<string, number>;
}

function traderCycles(trader: Trader, agents: readonly LabAgent[], hourStartMs: number): void {
  for (let k = 0; k < LAB.traderCyclesPerHour; k++) {
    const nowMs = hourStartMs + (k * 3_600_000) / LAB.traderCyclesPerHour;
    const ts = new Date(nowMs).toISOString();
    const day = ts.slice(0, 10);
    if (trader.day !== day) {
      trader.day = day;
      trader.spent = 0;
    }
    const elapsed = (nowMs - Date.parse(`${day}T00:00:00Z`)) / 86_400_000;
    const verified = agents
      .filter((a) => a.retiredAt === null && a.record.role === "signal")
      .sort((a, b) => (trader.lastBought.get(a.record.name) ?? 0) - (trader.lastBought.get(b.record.name) ?? 0));
    for (const agent of verified) {
      const price = agent.record.price;
      if (trader.spent + price > LAB.traderDailyHbar * Math.max(elapsed, 1 / 24)) continue;
      trader.spent += price;
      trader.lastBought.set(agent.record.name, nowMs);
      sell(agent, 1, "INTERNAL", ts);
    }
  }
}

// What planEvolutionGeneration sees of a lab agent: the live summarize() shape, with
// the trader's purchases as INTERNAL revenue (so computeFitness leaves them out).
export function evolutionCandidate(a: {
  record: AgentRecord;
  balance: number;
  externalRevenue: number;
  internalRevenue: number;
  costs: number;
  sales: number;
  resolved: number;
  brierSum: number;
  periodsActive: number;
  lowestStreak: number;
}): EvolutionCandidate {
  return {
    record: a.record,
    balanceHbar: a.balance,
    summary: {
      revenue: { EXTERNAL: a.externalRevenue, RECIPROCAL: 0, INTERNAL: a.internalRevenue },
      costs: a.costs,
      reciprocalCosts: 0,
      netProfit: a.externalRevenue + a.internalRevenue - a.costs,
      externalRevenue: a.externalRevenue,
      reciprocalNet: 0,
      sales: a.sales,
    },
    brier: a.resolved > 0 ? a.brierSum / a.resolved : LAB.neutralBrier,
    periodsActive: a.periodsActive + 1,
    resolvedSignals: a.resolved,
    consecutiveLowestPeriods: a.lowestStreak,
  };
}

/** The external buyers' Beta prior for an unproven seller; the default is the live trader's. */
export interface BuyerPrior {
  wins: number;
  losses: number;
}
export const LIVE_PRIOR: BuyerPrior = { wins: LAB.priorWins, losses: LAB.priorLosses };

export function runFleet(kind: FleetKind, seed: number, series: PricePoint[], prior: BuyerPrior = LIVE_PRIOR): FleetRun {
  const buyerRand = seededRandom(seed);
  const engineRand = seededRandom(seed ^ 0x9e3779b9);
  const genomeRand = seededRandom(seed ^ 0x85ebca6b);
  let accounts = 1000;
  const agents: LabAgent[] = [
    newAgent({ name: "news", role: "signal", genome: FLOW_GENOME, price: 0.01, generation: 0, parent: null, account: accounts++, bornAt: 0 }),
    newAgent({ name: "flow", role: "signal", genome: FLOW_GENOME, price: 0.01, generation: 0, parent: null, account: accounts++, bornAt: 0 }),
    newAgent({ name: "control", role: "control", genome: CONTROL_GENOME, price: CONTROL_FIXED_PRICE, generation: 0, parent: null, account: accounts++, bornAt: 0 }),
  ];
  const trader: Trader = { day: "", spent: 0, lastBought: new Map() };
  const samples: SamplePoint[] = [];
  let births = 0;
  let generations = 0;

  const sample = (t: number): void => {
    const bankrupt = agents.filter((a) => a.retiredFor === "balance").length;
    samples.push({
      ts: series[t]!.ts,
      netLedger: round(agents.reduce((sum, a) => sum + a.externalRevenue - a.costs, 0), 6),
      alive: agents.filter((a) => a.retiredAt === null).length,
      ever: agents.length,
      survivalRate: round(1 - bankrupt / agents.length, 4),
    });
  };

  for (let t = 0; t < series.length; t++) {
    for (const agent of agents) if (agent.retiredAt === null) hour(agent, series, t, buyerRand, prior);
    traderCycles(trader, agents, Date.parse(series[t]!.ts));

    if ((t + 1) % LAB.periodHours === 0) {
      generations += 1;
      const alive = agents.filter((a) => a.retiredAt === null);
      for (const a of alive) {
        a.periods.push({ productionCost: a.periodCost, sales: a.periodSales });
        a.periodCost = 0;
        a.periodSales = 0;
      }
      const candidates: EvolutionCandidate[] = alive.map(evolutionCandidate);
      const plan = planEvolutionGeneration({
        candidates,
        existingNames: agents.map((a) => a.record.name),
        parentDomain: "darwin.eth",
        availablePoolCount: Math.max(0, FLEET_CAP - alive.length),
        now: new Date(series[t]!.ts),
        random: engineRand,
      });

      const retired = new Map(plan.retirements.map((r) => [r.agent.name, r.reason]));
      for (const a of alive) {
        a.periodsActive += 1;
        a.lowestStreak = retired.has(a.record.name) || plan.lowestEligibleAgent !== a.record.name ? 0 : a.lowestStreak + 1;
        if (retired.has(a.record.name)) {
          a.retiredAt = t;
          a.retiredFor = retired.get(a.record.name)!.startsWith("balance") ? "balance" : "fitness";
          a.record = { ...a.record, status: "retired" };
        }
      }
      if (plan.birth) {
        const { parent } = plan.birth;
        const genome =
          kind === "evolved" ? plan.birth.mutation.genome : kind === "static" ? parent.genome : randomGenome(genomeRand);
        agents.push(
          newAgent({
            name: plan.birth.childLabel,
            role: parent.role,
            genome,
            price: parent.price,
            generation: plan.birth.generation,
            parent: parent.ensName,
            account: accounts++,
            bornAt: t,
          }),
        );
        births += 1;
      }
    }

    if (t % LAB.sampleEveryHours === 0 || t === series.length - 1) sample(t);
  }

  const last = samples.at(-1)!;
  const resolved = agents.reduce((sum, a) => sum + a.resolved, 0);
  const isoAt = (t: number | null): string | null => (t === null ? null : series[t]!.ts);
  return {
    kind,
    seed,
    series: samples,
    summary: {
      netLedger: last.netLedger,
      externalRevenue: round(agents.reduce((sum, a) => sum + a.externalRevenue, 0), 6),
      internalRevenue: round(agents.reduce((sum, a) => sum + a.internalRevenue, 0), 6),
      costs: round(agents.reduce((sum, a) => sum + a.costs, 0), 6),
      freshChecks: agents.reduce((sum, a) => sum + a.freshChecks, 0),
      survivalRate: last.survivalRate,
      alive: last.alive,
      ever: last.ever,
      births,
      retiredForBalance: agents.filter((a) => a.retiredFor === "balance").length,
      retiredForFitness: agents.filter((a) => a.retiredFor === "fitness").length,
      generations,
      resolvedSignals: resolved,
      accuracy: round(resolved > 0 ? agents.reduce((sum, a) => sum + a.wins, 0) / resolved : 0, 4),
    },
    agents: agents.map((a) => ({
      name: a.record.name,
      parent: a.record.parent,
      generation: a.record.generation,
      genome: a.record.genome,
      bornAt: isoAt(a.bornAt)!,
      retiredAt: isoAt(a.retiredAt),
      retiredFor: a.retiredFor,
      externalRevenue: round(a.externalRevenue, 6),
      internalRevenue: round(a.internalRevenue, 6),
      costs: round(a.costs, 6),
    })),
  };
}

// Two-sided 95 % Student t critical values by degrees of freedom.
const T95: Record<number, number> = { 1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262 };

export function meanCi(values: readonly number[]): { mean: number; low: number; high: number } {
  const n = values.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  if (n < 2) return { mean, low: mean, high: mean };
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  const half = (T95[n - 1] ?? 1.96) * (sd / Math.sqrt(n));
  return { mean: round(mean, 6), low: round(mean - half, 6), high: round(mean + half, 6) };
}

export interface FleetAggregate {
  kind: FleetKind;
  series: { ts: string; netLedger: ReturnType<typeof meanCi>; survivalRate: ReturnType<typeof meanCi> }[];
  summary: {
    netLedger: ReturnType<typeof meanCi>;
    survivalRate: ReturnType<typeof meanCi>;
    internalRevenue: ReturnType<typeof meanCi>;
    alive: ReturnType<typeof meanCi>;
    births: number;
    accuracy: number;
  };
}

export function aggregate(runs: readonly FleetRun[]): FleetAggregate {
  const first = runs[0]!;
  return {
    kind: first.kind,
    series: first.series.map((point, i) => ({
      ts: point.ts,
      netLedger: meanCi(runs.map((r) => r.series[i]!.netLedger)),
      survivalRate: meanCi(runs.map((r) => r.series[i]!.survivalRate)),
    })),
    summary: {
      netLedger: meanCi(runs.map((r) => r.summary.netLedger)),
      survivalRate: meanCi(runs.map((r) => r.summary.survivalRate)),
      internalRevenue: meanCi(runs.map((r) => r.summary.internalRevenue)),
      alive: meanCi(runs.map((r) => r.summary.alive)),
      births: round(runs.reduce((s, r) => s + r.summary.births, 0) / runs.length, 2),
      accuracy: round(runs.reduce((s, r) => s + r.summary.accuracy, 0) / runs.length, 4),
    },
  };
}
