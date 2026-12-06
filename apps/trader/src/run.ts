// Local trader runner: persistent testnet account, ENS verification, signal
// purchases, structured proposals, guardrails and HCS decision publication.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createEnsPublicClient, readEnsEnv } from "@darwin/ens";
import {
  createAgentAccount,
  createHederaClient,
  createTopic,
  fromAllowedPayers,
  getSaucePriceSeries,
  publishJson,
  readHederaEnv,
  readTopicJson,
} from "@darwin/hedera";
import { createDarwin } from "@darwin/sdk";
import {
  Resolution,
  TraderControl,
  isCorrect,
  type PendingTrade,
  type Resolution as ResolutionType,
  type TraderDecision,
  type TraderControl as TraderControlType,
} from "@darwin/shared";
import type { Client } from "@hiero-ledger/sdk";
import { createGuardrailState, reviewPending, setEmergencyStop, type GuardrailConfig } from "./guardrails.ts";
import {
  betaFromHistory,
  buildTradePrompt,
  clampTradeProposal,
  createExplorationBudget,
  ruleBasedProposal,
  TradeProposal,
  type BetaState,
  type CombinedSignalSummary,
  type TradeProposal as TradeProposalType,
  type WeightedSignal,
} from "./policy.ts";
import { ensureSauceAssociated, SAUCERSWAP_TESTNET } from "./saucerswap.ts";
import { runApprovedTrade, runTraderCycle, type TraderCycleResult } from "./trader.ts";

const MAX_POSITION_HBAR = 1;
// Signal purchases are exploration (see policy.ts), paced over the day.
const EXPLORATION_HBAR_PER_DAY = 0.5;
const CYCLE_INTERVAL_MS = 15 * 60_000;
const FIRST_CYCLE_DELAY_MS = 2 * 60_000;
export const GUARDRAILS: GuardrailConfig = {
  maxPositionHbar: MAX_POSITION_HBAR,
  dailyLossLimitHbar: 2,
  minEdge: 0.2,
  maxSlippageBps: 200,
  approvalThresholdHbar: 0.5,
  emergencyStop: false,
};

interface TraderKeys {
  accountId: string;
  privateKey: string;
}

interface TraderFleet {
  decisionsTopicId?: string;
  resolutionsTopicId?: string;
  internalAccounts?: string[];
  [key: string]: unknown;
}

type ResolutionOutcome = Pick<ResolutionType, "agent" | "direction" | "change" | "committed">;

// Optimistic start for a verified seller with no resolved signals yet: under a
// uniform prior the edge is zero, the trader never buys and so never learns.
// One resolved miss brings it back to 50/50.
export const EXPLORATION_PRIOR: BetaState = { alpha: 2, beta: 1 };

export function sellerBetasFromResolutions(
  resolutions: readonly ResolutionOutcome[],
  knownAgents: readonly string[] = [],
): Map<string, BetaState> {
  const history = new Map<string, { wins: number; losses: number }>();
  for (const resolution of resolutions) {
    if (!resolution.committed) continue;
    const current = history.get(resolution.agent) ?? { wins: 0, losses: 0 };
    // Re-scored from the recorded move, like the claim verifier (packages/shared scoring.ts).
    if (isCorrect(resolution.direction, resolution.change)) current.wins += 1;
    else current.losses += 1;
    history.set(resolution.agent, current);
  }
  for (const agent of knownAgents) if (!history.has(agent)) history.set(agent, { wins: 0, losses: 0 });
  return new Map<string, BetaState>(
    [...history].map(([agent, value]) => [agent, betaFromHistory(value.wins, value.losses, EXPLORATION_PRIOR)]),
  );
}

export function createTradeProposer(
  options: {
    geminiApiKey?: string;
    maxPositionHbar?: number;
    fetchImpl?: typeof fetch;
  } = {},
): (combined: CombinedSignalSummary, signals: readonly WeightedSignal[]) => Promise<TradeProposalType> {
  const maxPositionHbar = options.maxPositionHbar ?? MAX_POSITION_HBAR;
  const apiKey = options.geminiApiKey?.trim();
  if (!apiKey) return async (combined) => ruleBasedProposal(combined, maxPositionHbar);

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  return async (combined, signals) => {
    const model = "gemini-3.5-flash-lite";
    try {
      const response = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: buildTradePrompt(combined, signals, maxPositionHbar) }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: TradeProposal.toJSONSchema() },
        }),
      });
      const body = (await response.json()) as {
        error?: { message: string };
        candidates?: { content: { parts: { text: string }[] } }[];
      };
      if (!response.ok) throw new Error(`Gemini (${model}) HTTP ${response.status}: ${body.error?.message ?? "unknown error"}`);
      const text = body.candidates?.[0]?.content.parts[0]?.text;
      if (text === undefined) throw new Error(`Gemini (${model}) returned no candidate`);
      return clampTradeProposal(JSON.parse(text), maxPositionHbar);
    } catch (error) {
      console.warn(
        `Gemini trade proposal failed, falling back to rule-based: ${error instanceof Error ? error.message : String(error)}`,
      );
      return ruleBasedProposal(combined, maxPositionHbar);
    }
  };
}

async function readTraderKeys(path: string): Promise<TraderKeys | null> {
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

async function loadFleet(path: string): Promise<TraderFleet> {
  const value = JSON.parse(await readFile(path, "utf8")) as unknown;
  if (typeof value !== "object" || value === null) throw new Error("data/fleet.json: expected an object");
  return value as TraderFleet;
}

async function saveFleet(path: string, fleet: TraderFleet): Promise<void> {
  await writeFile(path, `${JSON.stringify(fleet, null, 2)}\n`, { mode: 0o600 });
}

// data/trader-control.json (shared with the API); missing means no stop, nothing pending.
async function readRawControl(path: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

// The trader owns `pending` only: read-modify-write keeps the API's stop and
// approvals, and the rename means no reader sees half a file.
async function savePending(path: string, pending: PendingTrade[]): Promise<void> {
  const control = { ...TraderControl.parse({}), ...(await readRawControl(path)), pending };
  await writeFile(`${path}.tmp`, `${JSON.stringify(control, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

async function readAllResolutions(mirrorUrl: string, topicId: string): Promise<ResolutionType[]> {
  const resolutions: ResolutionType[] = [];
  let afterSequence: number | undefined;
  for (;;) {
    const page = await readTopicJson(mirrorUrl, topicId, (value) => Resolution.parse(value), {
      afterSequence,
      limit: 100,
    });
    resolutions.push(...fromAllowedPayers(topicId, page).map((message) => message.value));
    if (page.length < 100) return resolutions;
    const last = page[page.length - 1];
    if (!last || last.sequenceNumber === afterSequence) return resolutions;
    afterSequence = last.sequenceNumber;
  }
}

interface PurchaseSummary {
  seller: string;
  price: number;
  txId: string | undefined;
}

function printCycleSummary(result: TraderCycleResult, purchases: PurchaseSummary[], noSwap: boolean): void {
  console.log("cycle summary");
  if (result.verifications.length === 0) console.log("agents verified 0");
  for (const verification of result.verifications) {
    console.log(
      `${verification.profile.label} ${verification.check.status} ` +
        `recomputed=${JSON.stringify(verification.check.recomputed)} claimed=${JSON.stringify(verification.check.claimed)}`,
    );
  }
  if (purchases.length === 0) console.log("signals bought none");
  for (const purchase of purchases) {
    console.log(`signal bought ${purchase.seller} price=${purchase.price} HBAR txId=${purchase.txId ?? "none"}`);
  }
  console.log(`proposal ${result.proposal ? JSON.stringify(result.proposal) : "none"}`);
  console.log(`guardrail ${result.guardrailVerdict ? JSON.stringify(result.guardrailVerdict) : "none"}`);
  console.log(`swap ${result.swap?.txId ?? (noSwap ? "skipped (--no-swap)" : "none")}`);
  console.log(`pending approval ${result.pendingApproval?.proposalId ?? "none"}`);
  console.log(`decisions published ${result.decisions.length} (${result.decisions.map((decision) => decision.action).join(",") || "none"})`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const once = args.includes("--once");
  const noSwap = args.includes("--no-swap");
  const root = resolve(import.meta.dirname, "../../..");
  const fleetPath = join(root, "data", "fleet.json");
  const traderPath = join(root, "data", "trader.json");
  const controlPath = join(root, "data", "trader-control.json");
  const hederaEnv = readHederaEnv();
  const ensEnv = readEnsEnv();
  const setupClient = createHederaClient(hederaEnv);
  let traderClient: Client | null = null;
  let keepAlive = false;

  try {
    const fleet = await loadFleet(fleetPath);
    let trader = await readTraderKeys(traderPath);
    const created = trader === null;
    if (trader === null) {
      const account = await createAgentAccount(setupClient, 10);
      trader = { accountId: account.accountId, privateKey: account.privateKey };
      await mkdir(dirname(traderPath), { recursive: true });
      await writeFile(traderPath, `${JSON.stringify(trader, null, 2)}\n`, { mode: 0o600 });
      console.log(`created trader account ${trader.accountId}`);
    }

    if (fleet.internalAccounts !== undefined && !Array.isArray(fleet.internalAccounts)) {
      throw new Error("data/fleet.json: internalAccounts must be an array");
    }
    fleet.internalAccounts ??= [];
    if (!fleet.internalAccounts.includes(trader.accountId)) {
      fleet.internalAccounts.push(trader.accountId);
      await saveFleet(fleetPath, fleet);
    }
    if (created) {
      console.log("restart the running API so the trader account is classified INTERNAL");
    }

    if (fleet.decisionsTopicId !== undefined && typeof fleet.decisionsTopicId !== "string") {
      throw new Error("data/fleet.json: decisionsTopicId must be a string");
    }
    if (!fleet.decisionsTopicId) {
      fleet.decisionsTopicId = await createTopic(setupClient, "darwin decisions");
      await saveFleet(fleetPath, fleet);
      console.log(`created decisions topic ${fleet.decisionsTopicId}`);
    }
    const decisionsTopicId = fleet.decisionsTopicId;
    if (fleet.resolutionsTopicId !== undefined && typeof fleet.resolutionsTopicId !== "string") {
      throw new Error("data/fleet.json: resolutionsTopicId must be a string");
    }

    const ensPublicClient = createEnsPublicClient(ensEnv.rpcUrl);
    const tradingClient = createHederaClient({
      operatorId: trader.accountId,
      operatorKey: trader.privateKey,
      mirrorUrl: hederaEnv.mirrorUrl,
    });
    traderClient = tradingClient;
    if (!noSwap) {
      const assoc = await ensureSauceAssociated({
        client: tradingClient,
        mirrorUrl: hederaEnv.mirrorUrl,
        accountId: trader.accountId,
      });
      if (assoc.txId) {
        console.log(`associated SAUCE with trader ${trader.accountId}: https://hashscan.io/testnet/transaction/${assoc.txId}`);
      }
    }
    const guardrailState = createGuardrailState();
    let exploration = createExplorationBudget(EXPLORATION_HBAR_PER_DAY, new Date());
    // Typical |move| per horizon from the last 72 h of mainnet prices, refreshed hourly.
    let moves: { at: number; series: number[] } | null = null;
    const expectedMoveFor = async (horizonMinutes: number): Promise<number> => {
      if (moves === null || Date.now() - moves.at > 3_600_000) {
        const points = await getSaucePriceSeries({ hours: 72, stepMinutes: 60 });
        moves = { at: Date.now(), series: points.map((p) => p.saucePerHbar) };
      }
      const hours = Math.max(1, Math.round(horizonMinutes / 60));
      const changes: number[] = [];
      for (let i = hours; i < moves.series.length; i++) changes.push(Math.abs(moves.series[i]! / moves.series[i - hours]! - 1));
      changes.sort((a, b) => a - b);
      return changes[Math.floor(changes.length / 2)] ?? 0;
    };
    // Sized up to MAX_POSITION_HBAR: a trade above the approval threshold waits for the panel.
    const baseProposer = createTradeProposer({ geminiApiKey: process.env["GEMINI_API_KEY"] });
    const proposer = noSwap
      ? async (combined: CombinedSignalSummary, signals: readonly WeightedSignal[]): Promise<TradeProposalType> => {
          const proposal = await baseProposer(combined, signals);
          if (proposal.action === "NO_TRADE") return proposal;
          return clampTradeProposal({
            action: "NO_TRADE",
            direction: "HOLD",
            amountHbar: 0,
            confidence: proposal.confidence,
            rationale: `NO_SWAP: --no-swap disabled executeTrade. ${proposal.rationale}`,
          }, MAX_POSITION_HBAR);
        }
      : baseProposer;

    let wasStopped = false;
    const runCycle = async (): Promise<void> => {
      const control: TraderControlType = TraderControl.parse(await readRawControl(controlPath));
      const review = reviewPending(control, new Date());
      const stoppedBefore = wasStopped;
      wasStopped = control.emergencyStop;
      const publishDecision = (decision: TraderDecision) =>
        publishJson(tradingClient, decisionsTopicId, decision);
      // Every dropped proposal leaves a NO_TRADE on HCS, so the panel can see why it vanished.
      const expiries = [
        ...review.expiredApprovals.map((p) => ({ proposal: p, code: "APPROVAL_EXPIRED" })),
        ...review.expiredPending.map((p) => ({ proposal: p, code: "PENDING_EXPIRED" })),
      ];
      for (const { proposal: expired, code } of expiries) {
        await publishDecision({
          id: `expired_${expired.proposalId}`,
          ts: new Date().toISOString(),
          action: "NO_TRADE",
          seller: null,
          rationaleHash: null,
          reason: `${code} ${expired.proposalId}`,
          signalsUsed: expired.signalsUsed,
          claimCheck: null,
          txId: null,
        });
      }
      let pending = review.live;
      // Dropped at once, so a failing cycle cannot announce the same expiry twice.
      if (pending.length !== control.pending.length) await savePending(controlPath, pending);
      const execution = {
        mirrorUrl: hederaEnv.mirrorUrl,
        guardrails: GUARDRAILS,
        guardrailState: setEmergencyStop(guardrailState, control.emergencyStop),
        slippageBps: GUARDRAILS.maxSlippageBps,
        hederaClient: tradingClient,
        operatorId: trader.accountId,
        decisionsTopicId,
        publishDecision,
        // The stop read above can be minutes old by the swap (signal buys, Gemini).
        isStopped: async () => TraderControl.parse(await readRawControl(controlPath)).emergencyStop,
      };
      const approved = review.approved;
      if (approved !== null && !control.emergencyStop && !noSwap) {
        // One trade per cycle: an approved proposal takes the place of a new one.
        pending = pending.filter((p) => p.proposalId !== approved.proposalId);
        await savePending(controlPath, pending);
        const result = await runApprovedTrade(execution, approved);
        console.log(
          `approved ${approved.proposalId}: ${result.swap?.txId ?? result.decisions.map((d) => d.reason).join(",")}`,
        );
        return;
      }
      const resolutionsTopicId = fleet.resolutionsTopicId || undefined;
      const knownAgents = (Array.isArray(fleet.agents) ? fleet.agents : [])
        .map((agent) => (agent as { record?: { name?: unknown } }).record?.name)
        .filter((name): name is string => typeof name === "string");
      const sellerBetas = sellerBetasFromResolutions(
        resolutionsTopicId ? await readAllResolutions(hederaEnv.mirrorUrl, resolutionsTopicId) : [],
        knownAgents,
      );
      const purchases: PurchaseSummary[] = [];
      const result = await runTraderCycle({
        ...execution,
        wasStopped: stoppedBefore,
        ensPublicClient,
        parentName: ensEnv.parentName,
        resolutionsTopicId,
        sellerBetas,
        exploration,
        expectedMoveFor,
        // Uniswap V3-style fee tier in millionths: 3000 = 0.30%.
        feeFraction: SAUCERSWAP_TESTNET.poolFee / 1_000_000,
        buySignal: async (label, options) => {
          const endpoint = options.endpoint;
          const bought = await createDarwin({
            accountId: trader.accountId,
            privateKey: trader.privateKey,
            ...(endpoint ? { resolve: async () => endpoint } : {}),
          }).buy(label, { maxPrice: options.maxPrice });
          purchases.push({ seller: label, price: bought.price, txId: bought.txId });
          return bought;
        },
        proposeTrade: proposer,
      });
      exploration = result.exploration;
      if (result.pendingApproval) await savePending(controlPath, [...pending, result.pendingApproval]);
      printCycleSummary(result, purchases, noSwap);
    };

    if (once) {
      await runCycle();
      return;
    }

    keepAlive = true;
    const safeCycle = async (): Promise<void> => {
      try {
        await runCycle();
      } catch (error) {
        console.error(`trader cycle failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    // A deploy restarts ENS sync too: give it time to publish fresh claims, or the
    // first cycle checks stale ones and rejects honest sellers.
    setTimeout(() => {
      void safeCycle();
      setInterval(() => void safeCycle(), CYCLE_INTERVAL_MS);
    }, FIRST_CYCLE_DELAY_MS);
  } finally {
    if (!keepAlive) {
      traderClient?.close();
      setupClient.close();
    }
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`trader runner failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
