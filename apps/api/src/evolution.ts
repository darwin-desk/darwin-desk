// Wires T17's evolution planner and executor into POST /v1/evolution/run.
// Reads live balances, HCS ledgers and resolutions, persists fleet & streak
// state to data/, updates ENS when configured, and strips private keys from
// the HTTP response. GET /v1/evolution/preview runs the same planning step and
// stops before anything is written.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createEnsPublicClient,
  createEnsWalletClient,
  readEnsEnv,
  subnameFor,
  writeTextRecord,
  writeTreasuryRecords,
} from "@darwin/ens";
import { createAgentAccount, fromAllowedPayers, getBalanceHbar, readTopicJson, type AgentKeys } from "@darwin/hedera";
import {
  executeEvolutionCycle,
  FLEET_CAP,
  planEvolutionGeneration,
  summarize,
  type EvolutionCandidate,
  type EvolutionConfig,
  type ExecutedRetirement,
  type RunwayHederaClient,
} from "@darwin/runway";
import {
  ENS_KEYS,
  LedgerEvent,
  Resolution,
  brierScore,
  isCorrect,
  type AgentRecord,
  type LedgerEvent as LedgerEventType,
  type LineageEvent as LineageEventType,
  type Resolution as ResolutionType,
} from "@darwin/shared";
import type { Client } from "@hiero-ledger/sdk";
import { saveFleet, type Fleet } from "./fleet.ts";

const DEFAULT_MIRROR_URL = "https://testnet.mirrornode.hedera.com";
const DEFAULT_PUBLIC_API_URL = "http://localhost:4021";
const NEUTRAL_BRIER = 0.25;
const CHILD_INITIAL_HBAR = 2;

export interface EvolutionState {
  periodsByAgent: Record<string, number>;
  lowestStreakByAgent: Record<string, number>;
  /** When the last generation check ran; survives restarts so deploys do not delay the next one. */
  lastRunAt?: string;
}

export interface EvolutionRunResponse {
  fitnessByAgent: Record<string, number>;
  lowestEligibleAgent: string | null;
  retirements: ExecutedRetirement[];
  birth: {
    record: AgentRecord;
    ledgerTopicId: string;
    ensTxHash: string | null;
    lineageEvent: LineageEventType;
  } | null;
  rejectedBirth: LineageEventType | null;
  lineageEvents: LineageEventType[];
  publishedTxIds: string[];
}

export interface EvolutionPreview {
  fitnessByAgent: Record<string, number>;
  lowestEligibleAgent: string | null;
  retirements: { agent: string; balanceHbar: number; fitness: number; reason: string }[];
  // The mutated gene is drawn at random when the run executes, so the preview names only the parent.
  birth: { child: string; parent: string; parentFitness: number; generation: number } | null;
  rejectedBirth: LineageEventType | null;
  /** When the scheduled generation check fires next; null when none is scheduled. */
  nextRunAt: string | null;
}

export interface EvolutionRunner {
  run: () => Promise<EvolutionRunResponse>;
  preview: () => Promise<EvolutionPreview>;
}

export interface EvolutionRunnerDeps {
  fleet: Fleet;
  fleetFilePath: string;
  hedera: Client;
  operatorId: string;
  mirrorUrl?: string;
  publicApiUrl?: string;
  ensParentName?: string;
  config?: EvolutionConfig;
  now?: () => Date;
  nextScheduledRunAt?: () => Date | null;
  random?: () => number;
  // Injectable seams for unit tests (defaults use live Mirror Node, Hedera, ENS and data/).
  getBalanceHbar?: (accountId: string) => Promise<number>;
  readLedger?: (topicId: string) => Promise<LedgerEventType[]>;
  readResolutions?: (topicId: string) => Promise<ResolutionType[]>;
  allocateAccount?: () => Promise<AgentKeys | null>;
  availablePoolCount?: () => Promise<number>;
  markEnsRetired?: (agentName: string, ensName: string) => Promise<string | null>;
  publishEnsChild?: (child: AgentRecord, ledgerTopicId: string, keys: AgentKeys) => Promise<string | null>;
  publishLineage?: (event: LineageEventType) => Promise<{ sequenceNumber: number; txId: string }>;
  sweepFunds?: (agent: AgentRecord, balanceHbar: number) => Promise<string | null>;
  createChildLedgerTopic?: (childLabel: string) => Promise<string>;
  persistFleet?: (path: string, fleet: Fleet) => Promise<void>;
}

async function readAllTopicValues<T>(mirrorUrl: string, topicId: string, parse: (input: unknown) => T): Promise<T[]> {
  const values: T[] = [];
  let afterSequence: number | undefined;
  for (;;) {
    const page = await readTopicJson(mirrorUrl, topicId, parse, { afterSequence, limit: 100 });
    for (const message of fromAllowedPayers(topicId, page)) values.push(message.value);
    if (page.length < 100) break;
    const last = page[page.length - 1]!;
    if (last.sequenceNumber === afterSequence) break;
    afterSequence = last.sequenceNumber;
  }
  return values;
}

async function readEvolutionState(path: string): Promise<EvolutionState> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as Partial<EvolutionState>;
    return {
      periodsByAgent: raw.periodsByAgent && typeof raw.periodsByAgent === "object" ? { ...raw.periodsByAgent } : {},
      lowestStreakByAgent:
        raw.lowestStreakByAgent && typeof raw.lowestStreakByAgent === "object" ? { ...raw.lowestStreakByAgent } : {},
      ...(typeof raw.lastRunAt === "string" ? { lastRunAt: raw.lastRunAt } : {}),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { periodsByAgent: {}, lowestStreakByAgent: {} };
    }
    throw error;
  }
}

// Time until the next scheduled generation check: what is left of the interval since
// the last recorded run, or none when no run was recorded.
export async function nextEvolutionDelayMs(fleetFilePath: string, intervalMs: number, now: number = Date.now()): Promise<number> {
  const { lastRunAt } = await readEvolutionState(join(dirname(fleetFilePath), "evolution-state.json"));
  return lastRunAt === undefined ? 0 : Math.max(0, Date.parse(lastRunAt) + intervalMs - now);
}

async function writeEvolutionState(path: string, state: EvolutionState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function readAccountPool(path: string): Promise<AgentKeys[] | null> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) throw new Error(`${path}: expected an array of accounts`);
    return raw as AgentKeys[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function saveAccountPool(path: string, pool: AgentKeys[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(pool, null, 2)}\n`, { mode: 0o600 });
}

function inferParentDomain(fleet: Fleet, explicit?: string): string {
  const trimmed = explicit?.trim();
  if (trimmed) return trimmed;
  const sample = fleet.agents[0]?.record.ensName;
  if (sample && sample.includes(".")) {
    const idx = sample.indexOf(".");
    return sample.slice(idx + 1);
  }
  return "darwin.eth";
}

function tryReadEnsWriter(): {
  parentName: string;
  publicClient: ReturnType<typeof createEnsPublicClient>;
  walletClient: ReturnType<typeof createEnsWalletClient>;
} | null {
  try {
    const env = readEnsEnv();
    if (!env.ownerPrivateKey) return null;
    return {
      parentName: env.parentName,
      publicClient: createEnsPublicClient(env.rpcUrl),
      walletClient: createEnsWalletClient(env.rpcUrl, env.ownerPrivateKey),
    };
  } catch {
    return null;
  }
}

export function createEvolutionRunner(deps: EvolutionRunnerDeps): EvolutionRunner {
  const mirrorUrl = (deps.mirrorUrl ?? DEFAULT_MIRROR_URL).replace(/\/+$/, "");
  const publicApiUrl = deps.publicApiUrl?.trim() || DEFAULT_PUBLIC_API_URL;
  const dataDir = dirname(deps.fleetFilePath);
  const statePath = join(dataDir, "evolution-state.json");
  const poolPath = join(dataDir, "account-pool.json");
  const persistFleet = deps.persistFleet ?? saveFleet;
  const getBalance = deps.getBalanceHbar ?? ((id) => getBalanceHbar(mirrorUrl, id));
  const readLedger = deps.readLedger ?? ((topicId) => readAllTopicValues(mirrorUrl, topicId, LedgerEvent.parse));
  const readResolutions =
    deps.readResolutions ?? ((topicId) => readAllTopicValues(mirrorUrl, topicId, Resolution.parse));
  const ensWriter = deps.markEnsRetired || deps.publishEnsChild ? null : tryReadEnsWriter();

  // Reads only, so the preview can share it with the run and plan from the same inputs.
  const planGeneration = async () => {
    const aliveEntries = deps.fleet.agents.filter((a) => a.record.status === "alive");
    const [state, resolutions, pool] = await Promise.all([
      readEvolutionState(statePath),
      deps.fleet.resolutionsTopicId ? readResolutions(deps.fleet.resolutionsTopicId) : Promise.resolve([]),
      deps.availablePoolCount ? Promise.resolve(null) : readAccountPool(poolPath),
    ]);

    const resolutionsByAgent = new Map<string, ResolutionType[]>();
    for (const r of resolutions) {
      if (!r.committed) continue;
      const list = resolutionsByAgent.get(r.agent) ?? [];
      list.push(r);
      resolutionsByAgent.set(r.agent, list);
    }

    const candidates: EvolutionCandidate[] = await Promise.all(
      aliveEntries.map(async (entry) => {
        const [balanceHbar, events] = await Promise.all([
          getBalance(entry.record.hederaAccountId),
          readLedger(entry.ledgerTopicId),
        ]);
        const agentResolutions = resolutionsByAgent.get(entry.record.name) ?? [];
        const brier =
          agentResolutions.length > 0
            ? agentResolutions.reduce(
                // Re-scored from the recorded move (packages/shared scoring.ts).
                (sum, r) => sum + brierScore(r.confidence, isCorrect(r.direction, r.change)),
                0,
              ) / agentResolutions.length
            : NEUTRAL_BRIER;
        return {
          record: entry.record,
          balanceHbar,
          summary: summarize(events),
          brier,
          periodsActive: (state.periodsByAgent[entry.record.name] ?? 0) + 1,
          resolvedSignals: agentResolutions.length,
          consecutiveLowestPeriods: state.lowestStreakByAgent[entry.record.name] ?? 0,
        };
      }),
    );

    // If data/account-pool.json exists, respect its exact capacity (including empty -> BIRTH_REJECTED).
    // When no pool file exists, allow on-demand testnet account creation up to FLEET_CAP.
    const availablePoolCount = deps.availablePoolCount
      ? await deps.availablePoolCount()
      : pool !== null
        ? pool.length
        : Math.max(0, (deps.config?.fleetCap ?? FLEET_CAP) - aliveEntries.length);

    const nowDate = deps.now?.() ?? new Date();
    const plan = planEvolutionGeneration({
      candidates,
      existingNames: deps.fleet.agents.map((a) => a.record.name),
      parentDomain: inferParentDomain(deps.fleet, deps.ensParentName ?? ensWriter?.parentName),
      availablePoolCount,
      config: deps.config,
      now: nowDate,
      random: deps.random,
    });
    return { aliveEntries, state, pool, candidates, plan, nowDate };
  };

  const preview = async (): Promise<EvolutionPreview> => {
    const { plan } = await planGeneration();
    return {
      fitnessByAgent: plan.fitnessByAgent,
      lowestEligibleAgent: plan.lowestEligibleAgent,
      retirements: plan.retirements.map((r) => ({
        agent: r.agent.name,
        balanceHbar: r.balanceHbar,
        fitness: r.fitness,
        reason: r.reason,
      })),
      birth: plan.birth
        ? {
            child: plan.birth.childEnsName,
            parent: plan.birth.parent.ensName,
            parentFitness: plan.birth.parentFitness,
            generation: plan.birth.generation,
          }
        : null,
      rejectedBirth: plan.rejectedBirth,
      nextRunAt: deps.nextScheduledRunAt?.()?.toISOString() ?? null,
    };
  };

  let inFlight = false;

  const run = async (): Promise<EvolutionRunResponse> => {
    const lineageTopicId = deps.fleet.lineageTopicId;
    if (!lineageTopicId) {
      throw new Error("lineage topic not configured in data/fleet.json");
    }
    if (inFlight) {
      throw new Error("evolution cycle already in progress");
    }
    inFlight = true;

    try {
      const { aliveEntries, state, pool, candidates, plan, nowDate } = await planGeneration();

      const allocateAccount =
        deps.allocateAccount ??
        (async (): Promise<AgentKeys | null> => {
          if (pool !== null) {
            const next = pool.shift() ?? null;
            if (next) await saveAccountPool(poolPath, pool);
            return next;
          }
          return createAgentAccount(deps.hedera, CHILD_INITIAL_HBAR);
        });

      const markEnsRetired =
        deps.markEnsRetired ??
        (ensWriter
          ? async (ensName: string): Promise<string | null> => {
              const label = ensName.split(".")[0] ?? ensName;
              const target = subnameFor(label, ensWriter.parentName);
              const { txHash } = await writeTextRecord({
                publicClient: ensWriter.publicClient,
                walletClient: ensWriter.walletClient,
                name: target,
                key: ENS_KEYS.status,
                value: "retired",
              });
              return txHash;
            }
          : undefined);

      const publishEnsChild =
        deps.publishEnsChild ??
        (ensWriter
          ? async (child: AgentRecord, ledgerTopicId: string, keys: AgentKeys): Promise<string | null> => {
              const { txHash } = await writeTreasuryRecords({
                publicClient: ensWriter.publicClient,
                walletClient: ensWriter.walletClient,
                parentName: ensWriter.parentName,
                label: child.name,
                agentAddress: keys.evmAddress as `0x${string}`,
                records: {
                  context: `role=${child.role}; evolved generation ${child.generation} child of ${child.parent ?? "root"}`,
                  endpoint: publicApiUrl,
                  ledgerTopicId,
                  hederaAccount: child.hederaAccountId,
                  status: child.status,
                  generation: child.generation,
                  parent: child.parent,
                  role: child.role,
                },
              });
              return txHash;
            }
          : undefined);

      const agentKeysByName = new Map<string, AgentKeys>(
        aliveEntries.map((entry) => [entry.record.name, entry.keys]),
      );

      const execution = await executeEvolutionCycle({
        plan,
        treasuryAccountId: deps.operatorId,
        lineageTopicId,
        hederaClient: deps.hedera as unknown as RunwayHederaClient,
        agentKeysByName,
        allocateAccount,
        sweepFunds: deps.sweepFunds,
        markEnsRetired: markEnsRetired
          ? (ensName) =>
              deps.markEnsRetired
                ? deps.markEnsRetired(ensName.split(".")[0] ?? ensName, ensName)
                : (markEnsRetired as (ensName: string) => Promise<string | null>)(ensName)
          : undefined,
        createChildLedgerTopic: deps.createChildLedgerTopic,
        publishEnsChild,
        publishLineage: deps.publishLineage,
        now: deps.now,
      });

      let fleetChanged = false;
      const retiredSet = new Set(execution.retirements.map((r) => r.agent));
      for (const entry of deps.fleet.agents) {
        if (retiredSet.has(entry.record.name) && entry.record.status !== "retired") {
          entry.record = { ...entry.record, status: "retired" };
          fleetChanged = true;
        }
      }
      if (execution.birth) {
        deps.fleet.agents.push({
          record: execution.birth.record,
          keys: execution.birth.keys,
          ledgerTopicId: execution.birth.ledgerTopicId,
        });
        fleetChanged = true;
      }
      if (fleetChanged) {
        await persistFleet(deps.fleetFilePath, deps.fleet);
      }

      // Advance period counters and lowest-fitness streaks for the next generation check.
      for (const c of candidates) {
        state.periodsByAgent[c.record.name] = c.periodsActive;
        if (retiredSet.has(c.record.name)) {
          state.lowestStreakByAgent[c.record.name] = 0;
        } else if (plan.lowestEligibleAgent === c.record.name) {
          state.lowestStreakByAgent[c.record.name] = c.consecutiveLowestPeriods + 1;
        } else {
          state.lowestStreakByAgent[c.record.name] = 0;
        }
      }
      if (execution.birth) {
        state.periodsByAgent[execution.birth.record.name] = 0;
        state.lowestStreakByAgent[execution.birth.record.name] = 0;
      }
      state.lastRunAt = nowDate.toISOString();
      await writeEvolutionState(statePath, state);

      return {
        fitnessByAgent: plan.fitnessByAgent,
        lowestEligibleAgent: plan.lowestEligibleAgent,
        retirements: execution.retirements,
        birth: execution.birth
          ? {
              record: execution.birth.record,
              ledgerTopicId: execution.birth.ledgerTopicId,
              ensTxHash: execution.birth.ensTxHash,
              lineageEvent: execution.birth.lineageEvent,
            }
          : null,
        rejectedBirth: execution.rejectedBirth,
        lineageEvents: execution.lineageEvents,
        publishedTxIds: execution.publishedTxIds,
      };
    } finally {
      inFlight = false;
    }
  };

  return { run, preview };
}
