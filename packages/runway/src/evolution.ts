// Evolution engine (T17, SPEC.md §4.3): fitness scoring without internal revenue,
// retirement (low balance or 2 consecutive lowest-fitness periods after min sample),
// single-gene bounded mutation, fleet cap (5), account-pool birth, and HCS `lineage`.

import { createTopic, publishJson, transferHbar, type AgentKeys } from "@darwin/hedera";
import {
  AgentRecord,
  Genome,
  LineageEvent,
  type AgentRecord as AgentRecordType,
  type Genome as GenomeType,
  type LineageEvent as LineageEventType,
} from "@darwin/shared";
import type { RevenueSummary } from "./economics.ts";
import type { RunwayHederaClient } from "./mirror-reconcile.ts";

export const FLEET_CAP = 5;
// Fitness is relative: without a floor the lowest agent goes every other period
// until none is left, as happened when births lagged. Broke agents still retire.
export const MIN_FLEET = 2;
export const MIN_RETIRE_PERIODS = 2;
export const MIN_RETIRE_RESOLVED_SIGNALS = 20;
export const DEFAULT_FITNESS_LAMBDA = 1;
export const DEFAULT_MIN_BALANCE_HBAR = 0.05;

export interface FitnessInput {
  summary: RevenueSummary;
  /** Mean Brier score in [0, 1] (lower is better). */
  brier: number;
  lambda?: number;
}

// SPEC.md §4.3: F = (G_external + G_reciprocal_net) - T_cost + lambda * (1 - Brier).
// Internal revenue (our own trader) is excluded by design.
export function computeFitness(input: FitnessInput): number {
  const lambda = input.lambda ?? DEFAULT_FITNESS_LAMBDA;
  const clampedBrier = Math.min(1, Math.max(0, input.brier));
  const raw =
    input.summary.externalRevenue +
    input.summary.reciprocalNet -
    input.summary.costs +
    lambda * (1 - clampedBrier);
  return Number(raw.toFixed(6));
}

export type GenomeGene = keyof GenomeType;

const MUTABLE_GENES: readonly GenomeGene[] = [
  "pricePolicy",
  "priceStep",
  "modelTier",
  "dataFrequencyMinutes",
  "dataSource",
  "lowThreshold",
  "surplusThreshold",
  "targetMargin",
  "horizonMinutes",
  "confidenceThreshold",
];

const PRICE_POLICIES: readonly GenomeType["pricePolicy"][] = ["fixed", "demand", "balance"];
const MODEL_TIERS: readonly GenomeType["modelTier"][] = ["rules", "cheap", "strong"];
const DATA_SOURCES: readonly GenomeType["dataSource"][] = ["free", "x402"];

export interface MutationResult {
  genome: GenomeType;
  gene: GenomeGene;
  before: GenomeType[GenomeGene];
  after: GenomeType[GenomeGene];
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function stepBounded(value: number, step: number, min: number, max: number, up: boolean, decimals = 4): number {
  const first = Number(clamp(up ? value + step : value - step, min, max).toFixed(decimals));
  if (first !== value) return first;
  return Number(clamp(up ? value - step : value + step, min, max).toFixed(decimals));
}

function pickOther<T>(options: readonly T[], current: T, rand: number): T {
  const others = options.filter((o) => o !== current);
  return others[Math.floor(rand * others.length) % others.length] ?? current;
}

// Mutates exactly one gene within safe schema bounds.
export function mutateGenome(
  parent: GenomeType,
  options?: { gene?: GenomeGene; random?: () => number },
): MutationResult {
  const rand = options?.random ?? Math.random;
  const gene = options?.gene ?? MUTABLE_GENES[Math.floor(rand() * MUTABLE_GENES.length) % MUTABLE_GENES.length]!;
  const up = rand() >= 0.5;
  const next: GenomeType = { ...parent };

  switch (gene) {
    case "pricePolicy":
      next.pricePolicy = pickOther(PRICE_POLICIES, parent.pricePolicy, rand());
      break;
    case "modelTier":
      next.modelTier = pickOther(MODEL_TIERS, parent.modelTier, rand());
      break;
    case "dataSource":
      next.dataSource = pickOther(DATA_SOURCES, parent.dataSource, rand());
      break;
    case "priceStep":
      next.priceStep = stepBounded(parent.priceStep, 0.05, 0.01, 0.5, up, 2);
      break;
    case "dataFrequencyMinutes":
      next.dataFrequencyMinutes = Math.round(stepBounded(parent.dataFrequencyMinutes, 5, 5, 60, up, 0));
      break;
    case "lowThreshold":
      next.lowThreshold = Math.round(stepBounded(parent.lowThreshold, 2, 2, 50, up, 0));
      break;
    case "surplusThreshold":
      next.surplusThreshold = stepBounded(parent.surplusThreshold, 1, 1, 50, up, 2);
      break;
    case "targetMargin":
      next.targetMargin = stepBounded(parent.targetMargin, 0.05, 0.05, 0.6, up, 2);
      break;
    case "horizonMinutes":
      next.horizonMinutes = Math.round(stepBounded(parent.horizonMinutes, 60, 60, 720, up, 0));
      break;
    case "confidenceThreshold":
      next.confidenceThreshold = stepBounded(parent.confidenceThreshold, 0.05, 0.4, 0.9, up, 2);
      break;
  }

  const validated = Genome.parse(next);
  return {
    genome: validated,
    gene,
    before: parent[gene],
    after: validated[gene],
  };
}

export interface EvolutionCandidate {
  record: AgentRecordType;
  balanceHbar: number;
  summary: RevenueSummary;
  brier: number;
  periodsActive: number;
  resolvedSignals: number;
  consecutiveLowestPeriods: number;
}

export interface EvolutionConfig {
  fleetCap?: number;
  minBalanceHbar?: number;
  minRetirePeriods?: number;
  minRetireResolvedSignals?: number;
  fitnessLambda?: number;
}

export interface PlannedRetirement {
  agent: AgentRecordType;
  balanceHbar: number;
  fitness: number;
  reason: string;
}

export interface PlannedBirth {
  childLabel: string;
  childEnsName: string;
  parent: AgentRecordType;
  parentFitness: number;
  generation: number;
  mutation: MutationResult;
  reason: string;
}

export interface EvolutionPlan {
  fitnessByAgent: Record<string, number>;
  lowestEligibleAgent: string | null;
  retirements: PlannedRetirement[];
  birth: PlannedBirth | null;
  rejectedBirth: LineageEventType | null;
}

function childLabelFor(parentName: string, generation: number, existingNames: ReadonlySet<string>): string {
  const base = parentName.replace(/-g\d+(?:-\d+)?$/, "");
  const primary = `${base}-g${generation}`;
  if (!existingNames.has(primary)) return primary;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${primary}-${i}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${primary}-${Date.now()}`;
}

export function planEvolutionGeneration(options: {
  candidates: readonly EvolutionCandidate[];
  existingNames?: readonly string[];
  parentDomain: string;
  availablePoolCount: number;
  config?: EvolutionConfig;
  now?: Date;
  random?: () => number;
  gene?: GenomeGene;
}): EvolutionPlan {
  const fleetCap = options.config?.fleetCap ?? FLEET_CAP;
  const minBalance = options.config?.minBalanceHbar ?? DEFAULT_MIN_BALANCE_HBAR;
  const minPeriods = options.config?.minRetirePeriods ?? MIN_RETIRE_PERIODS;
  const minResolved = options.config?.minRetireResolvedSignals ?? MIN_RETIRE_RESOLVED_SIGNALS;
  const lambda = options.config?.fitnessLambda ?? DEFAULT_FITNESS_LAMBDA;
  const nowIso = (options.now ?? new Date()).toISOString();

  const alive = options.candidates.filter((c) => c.record.status === "alive");
  const fitnessByAgent: Record<string, number> = {};
  for (const c of alive) {
    fitnessByAgent[c.record.name] = computeFitness({ summary: c.summary, brier: c.brier, lambda });
  }

  const retiredNames = new Set<string>();
  const retirements: PlannedRetirement[] = [];

  // 1a. Retire any agent whose balance dropped below threshold.
  for (const c of alive) {
    if (c.balanceHbar < minBalance) {
      retiredNames.add(c.record.name);
      retirements.push({
        agent: c.record,
        balanceHbar: c.balanceHbar,
        fitness: fitnessByAgent[c.record.name]!,
        reason: `balance ${c.balanceHbar} HBAR below threshold ${minBalance} HBAR`,
      });
    }
  }

  // 1b. Among remaining agents with minimum sample, check lowest fitness streak.
  const eligible = alive.filter(
    (c) =>
      !retiredNames.has(c.record.name) &&
      c.periodsActive >= minPeriods &&
      c.resolvedSignals >= minResolved,
  );
  eligible.sort((a, b) => fitnessByAgent[a.record.name]! - fitnessByAgent[b.record.name]!);
  const lowest = eligible[0] ?? null;
  const aliveAfterRetirements = alive.length - retiredNames.size;
  if (lowest && lowest.consecutiveLowestPeriods >= 1 && aliveAfterRetirements - 1 >= MIN_FLEET) {
    retiredNames.add(lowest.record.name);
    retirements.push({
      agent: lowest.record,
      balanceHbar: lowest.balanceHbar,
      fitness: fitnessByAgent[lowest.record.name]!,
      reason: `lowest fitness (${fitnessByAgent[lowest.record.name]}) for 2 consecutive periods`,
    });
  }

  // 2. Highest-fitness remaining alive agent in SURPLUS spawns one child (subject to fleet cap & pool).
  const survivors = alive.filter((c) => !retiredNames.has(c.record.name));
  const surplus = survivors
    .filter((c) => c.record.mode === "SURPLUS")
    .sort((a, b) => fitnessByAgent[b.record.name]! - fitnessByAgent[a.record.name]!);

  const bestParent = surplus[0] ?? null;
  let birth: PlannedBirth | null = null;
  let rejectedBirth: LineageEventType | null = null;

  if (bestParent) {
    const generation = bestParent.record.generation + 1;
    const takenNames = new Set<string>([
      ...(options.existingNames ?? []),
      ...options.candidates.map((c) => c.record.name),
    ]);
    const childLabel = childLabelFor(bestParent.record.name, generation, takenNames);
    const childEnsName = `${childLabel}.${options.parentDomain}`;

    if (survivors.length >= fleetCap) {
      rejectedBirth = LineageEvent.parse({
        type: "BIRTH_REJECTED",
        agent: childEnsName,
        parent: bestParent.record.ensName,
        generation,
        genome: null,
        reason: `fleet cap (${fleetCap}) reached`,
        ts: nowIso,
      });
    } else if (options.availablePoolCount <= 0) {
      rejectedBirth = LineageEvent.parse({
        type: "BIRTH_REJECTED",
        agent: childEnsName,
        parent: bestParent.record.ensName,
        generation,
        genome: null,
        reason: "pre-created Hedera account pool is empty",
        ts: nowIso,
      });
    } else {
      const mutation = mutateGenome(bestParent.record.genome, { gene: options.gene, random: options.random });
      birth = {
        childLabel,
        childEnsName,
        parent: bestParent.record,
        parentFitness: fitnessByAgent[bestParent.record.name]!,
        generation,
        mutation,
        reason: `SURPLUS parent ${bestParent.record.ensName} (fitness ${fitnessByAgent[bestParent.record.name]}) mutated ${mutation.gene}: ${String(mutation.before)} -> ${String(mutation.after)}`,
      };
    }
  }

  return {
    fitnessByAgent,
    lowestEligibleAgent: lowest?.record.name ?? null,
    retirements,
    birth,
    rejectedBirth,
  };
}

export interface ExecutedRetirement {
  agent: string;
  sweepTxId: string | null;
  ensTxHash: string | null;
  lineageEvent: LineageEventType;
}

export interface ExecutedBirth {
  record: AgentRecordType;
  keys: AgentKeys;
  ledgerTopicId: string;
  ensTxHash: string | null;
  lineageEvent: LineageEventType;
}

export interface ExecuteEvolutionOptions {
  plan: EvolutionPlan;
  treasuryAccountId: string;
  lineageTopicId?: string;
  hederaClient?: RunwayHederaClient;
  /** Keys of agents being retired, keyed by agent name, for sweeping remaining HBAR. */
  agentKeysByName?: ReadonlyMap<string, AgentKeys>;
  /** Pop one pre-created Hedera account from the pool on birth. */
  allocateAccount?: () => Promise<AgentKeys | null>;
  /** Sweep funds from a retiring agent back to treasury. */
  sweepFunds?: (agent: AgentRecordType, balanceHbar: number) => Promise<string | null>;
  /** Mark retiring agent ENS status="retired". */
  markEnsRetired?: (ensName: string) => Promise<string | null>;
  /** Create ledger topic for newborn child. */
  createChildLedgerTopic?: (childLabel: string) => Promise<string>;
  /** Register newborn child's ENS subname and treasury records. */
  publishEnsChild?: (child: AgentRecordType, ledgerTopicId: string, keys: AgentKeys) => Promise<string | null>;
  /** Publish LineageEvent to HCS `lineage` topic. */
  publishLineage?: (event: LineageEventType) => Promise<{ sequenceNumber: number; txId: string }>;
  now?: () => Date;
}

export interface EvolutionExecutionResult {
  retirements: ExecutedRetirement[];
  birth: ExecutedBirth | null;
  rejectedBirth: LineageEventType | null;
  lineageEvents: LineageEventType[];
  publishedTxIds: string[];
}

export async function executeEvolutionCycle(options: ExecuteEvolutionOptions): Promise<EvolutionExecutionResult> {
  const now = options.now ?? (() => new Date());
  const lineageEvents: LineageEventType[] = [];
  const publishedTxIds: string[] = [];

  const emitLineage = async (event: LineageEventType): Promise<LineageEventType> => {
    const validated = LineageEvent.parse(event);
    lineageEvents.push(validated);
    if (options.publishLineage) {
      const pub = await options.publishLineage(validated);
      publishedTxIds.push(pub.txId);
    } else if (options.hederaClient && options.lineageTopicId) {
      const pub = await publishJson(options.hederaClient, options.lineageTopicId, validated);
      publishedTxIds.push(pub.txId);
    }
    return validated;
  };

  // 1. Execute retirements: sweep funds -> ENS status=retired -> lineage event.
  const retirements: ExecutedRetirement[] = [];
  for (const ret of options.plan.retirements) {
    let sweepTxId: string | null = null;
    if (ret.balanceHbar > 0) {
      if (options.sweepFunds) {
        sweepTxId = await options.sweepFunds(ret.agent, ret.balanceHbar);
      } else if (options.hederaClient) {
        const keys = options.agentKeysByName?.get(ret.agent.name);
        if (keys) {
          sweepTxId = await transferHbar(options.hederaClient, options.treasuryAccountId, ret.balanceHbar, keys);
        }
      }
    }

    const ensTxHash = options.markEnsRetired ? await options.markEnsRetired(ret.agent.ensName) : null;
    const lineageEvent = await emitLineage({
      type: "RETIREMENT",
      agent: ret.agent.ensName,
      parent: ret.agent.parent,
      generation: ret.agent.generation,
      genome: ret.agent.genome,
      reason: ret.reason,
      ts: now().toISOString(),
    });
    retirements.push({ agent: ret.agent.name, sweepTxId, ensTxHash, lineageEvent });
  }

  // 2. Execute birth or record rejection.
  let birth: ExecutedBirth | null = null;
  let rejectedBirth: LineageEventType | null = null;

  if (options.plan.rejectedBirth) {
    rejectedBirth = await emitLineage(options.plan.rejectedBirth);
  } else if (options.plan.birth) {
    const planned = options.plan.birth;
    const keys = options.allocateAccount ? await options.allocateAccount() : null;
    if (!keys) {
      rejectedBirth = await emitLineage({
        type: "BIRTH_REJECTED",
        agent: planned.childEnsName,
        parent: planned.parent.ensName,
        generation: planned.generation,
        genome: null,
        reason: "account pool returned no account",
        ts: now().toISOString(),
      });
    } else {
      const ledgerTopicId = options.createChildLedgerTopic
        ? await options.createChildLedgerTopic(planned.childLabel)
        : options.hederaClient
          ? await createTopic(options.hederaClient, `darwin-ledger-${planned.childLabel}`)
          : "";
      const record = AgentRecord.parse({
        name: planned.childLabel,
        ensName: planned.childEnsName,
        role: planned.parent.role,
        hederaAccountId: keys.accountId,
        status: "alive",
        generation: planned.generation,
        parent: planned.parent.ensName,
        genome: planned.mutation.genome,
        mode: "BALANCED",
        price: planned.parent.price,
      });
      const ensTxHash = options.publishEnsChild ? await options.publishEnsChild(record, ledgerTopicId, keys) : null;
      const lineageEvent = await emitLineage({
        type: "BIRTH",
        agent: record.ensName,
        parent: record.parent,
        generation: record.generation,
        genome: record.genome,
        reason: planned.reason,
        ts: now().toISOString(),
      });
      birth = { record, keys, ledgerTopicId, ensTxHash, lineageEvent };
    }
  }

  return { retirements, birth, rejectedBirth, lineageEvents, publishedTxIds };
}
