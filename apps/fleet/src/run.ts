// Fleet signal loops (`news`, `flow`, `control`). Each tick picks the agent's mode
// from its own balance and ledger, pays for its model call out of its own account,
// produces a validated Signal, commits its hash to HCS `signals`, and atomically
// writes `data/signals/<agent>.json` for the seller API (T04).
// Run all alive fleet agents by default, or pass a single name via FLEET_AGENT / argv[2].

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createHederaClient,
  getBalanceHbar,
  getSaucePriceSeries,
  publishJson,
  readHederaEnv,
  transferHbar,
  type AgentKeys,
} from "@darwin/hedera";
import {
  averageCostPerCall,
  buildBlockedCostEvent,
  buildCostEvent,
  checkSpend,
  initialShieldState,
  planForMode,
  readAllLedgerEvents,
  recordSpend,
  runwayCalls,
  selectMode,
  summarize,
  type ShieldPolicy,
  type ShieldState,
} from "@darwin/runway";
import {
  AgentRecord,
  LlmSignal,
  SignalCommitment,
  type AgentRecord as AgentRecordType,
  type Genome,
} from "@darwin/shared";
import { buildControlPrompt, modelForTier } from "./control.ts";
import { buildFlowPrompt, fetchPoolTransfers, summarizePoolFlow } from "./flow.ts";
import { modeNetProfit } from "./mode.ts";
import { buildPrompt, parseHeadlines, ruleSignal, signalHash, toLlmSignal, toSignal } from "./signal.ts";

// Key-free; CoinDesk and Cointelegraph feeds refused connections from our network.
const HEADLINES_FEED = "https://decrypt.co/feed";
const HEADLINE_COUNT = 10;

const geminiKey = process.env["GEMINI_API_KEY"];
if (!geminiKey) throw new Error("Set GEMINI_API_KEY");

// What one model call costs the agent, paid from its own account to the treasury
// (the operator) before the call. The control agent's strong tier costs four times more.
const MODEL_COST_HBAR: Record<Genome["modelTier"], number> = { rules: 0, cheap: 0.001, strong: 0.004 };

const env = readHederaEnv();
// Model calls are the only outbound spend, and only to the treasury.
const SHIELD: ShieldPolicy = { perCallLimit: 0.01, dailyLimit: 2, allowedVendors: [env.operatorId] };

interface FleetAgent {
  record: AgentRecordType;
  keys: AgentKeys;
  ledgerTopicId: string;
}

const root = resolve(import.meta.dirname, "../../..");
const fleetPath = join(root, "data", "fleet.json");
const fleet = JSON.parse(await readFile(fleetPath, "utf8")) as {
  signalsTopicId: string;
  agents: { record: unknown; keys: AgentKeys; ledgerTopicId: string }[];
};

const filterAgent = process.argv[2] ?? process.env["FLEET_AGENT"];
const aliveAgents: FleetAgent[] = fleet.agents
  .map((a) => ({ ...a, record: AgentRecord.parse(a.record) }))
  .filter(({ record: r }) => r.status === "alive" && (!filterAgent || r.name === filterAgent));

if (aliveAgents.length === 0) {
  throw new Error(
    filterAgent
      ? `no alive "${filterAgent}" agent in data/fleet.json; run the API setup first`
      : "no alive agents in data/fleet.json; run the API setup first",
  );
}

const client = createHederaClient(env);
// In memory: a restart resets the daily total; intents are random, so replay protection holds.
const shields = new Map<string, ShieldState>();
let fleetWrites: Promise<void> = Promise.resolve();
await mkdir(join(root, "data", "signals"), { recursive: true });

async function buildAgentPrompt(record: AgentRecordType): Promise<string> {
  if (record.name === "flow") {
    const [series, transfers] = await Promise.all([getSaucePriceSeries(), fetchPoolTransfers()]);
    return buildFlowPrompt(series, summarizePoolFlow(transfers), record.genome);
  }
  if (record.role === "control" || record.name === "control") {
    const series = await getSaucePriceSeries();
    return buildControlPrompt(series, record.genome);
  }
  const feed = await fetch(HEADLINES_FEED);
  if (!feed.ok) throw new Error(`${HEADLINES_FEED} -> HTTP ${feed.status}`);
  const [series, headlines] = await Promise.all([getSaucePriceSeries(), feed.text()]);
  return buildPrompt(series, parseHeadlines(headlines, HEADLINE_COUNT), record.genome);
}

// Retries network errors, 429 and 5xx (Gemini returns 503 under load); other
// statuses are configuration errors and fail at once.
async function askGemini(model: string, prompt: string): Promise<unknown> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": geminiKey! },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: LlmSignal.toJSONSchema() },
        }),
      });
      const body = (await res.json()) as {
        error?: { message: string };
        candidates?: { content: { parts: { text: string }[] } }[];
      };
      if (res.ok) {
        const text = body.candidates?.[0]?.content.parts[0]?.text;
        if (text === undefined) throw new Error(`Gemini (${model}) returned no candidate`);
        return JSON.parse(text);
      }
      lastError = new Error(`Gemini (${model}) HTTP ${res.status}: ${body.error?.message ?? "unknown error"}`);
      if (res.status !== 429 && res.status < 500) throw lastError;
    } catch (error) {
      if (error === lastError) throw error;
      lastError = error;
    }
    await new Promise((done) => setTimeout(done, attempt * 5000));
  }
  throw lastError;
}

// SPEC.md §5: the mode comes from the agent's own balance and ledger each tick.
// Returns the minutes until the next tick (SURVIVAL slows down).
async function tick(agent: FleetAgent): Promise<number> {
  const { record } = agent;
  const [balance, events] = await Promise.all([
    getBalanceHbar(env.mirrorUrl, agent.keys.accountId),
    readAllLedgerEvents(env.mirrorUrl, agent.ledgerTopicId),
  ]);
  const runway = runwayCalls(balance, averageCostPerCall(events));
  const netProfit = modeNetProfit(summarize(events));
  const mode = selectMode({ runwayCalls: runway, netProfit, genome: record.genome });
  const plan = planForMode(mode, record.genome, netProfit);
  if (mode !== record.mode) {
    // fleet.json is shared with the API and ENS sync: change only this agent's mode,
    // one write at a time across this process's agents.
    fleetWrites = fleetWrites.then(async () => {
      const onDisk = JSON.parse(await readFile(fleetPath, "utf8")) as { agents: { record: { name: string; mode: string } }[] };
      for (const entry of onDisk.agents) if (entry.record.name === record.name) entry.record.mode = mode;
      await writeFile(`${fleetPath}.tmp`, `${JSON.stringify(onDisk, null, 2)}\n`, { mode: 0o600 });
      await rename(`${fleetPath}.tmp`, fleetPath);
    });
    await fleetWrites;
    console.log(`[${record.name}] mode ${record.mode} -> ${mode} (balance ${balance} HBAR, runway ${runway} calls)`);
    agent.record = { ...record, mode };
  }

  // Pay for the model call first; a refused or failed payment means the free rules.
  let paid = false;
  const cost = MODEL_COST_HBAR[plan.modelTier];
  if (cost > 0) {
    const ts = new Date().toISOString();
    const day = ts.slice(0, 10);
    const request = { intentId: `model_${randomUUID()}`, vendor: env.operatorId, amount: cost, expectedBenefit: record.price };
    const state = shields.get(record.name) ?? initialShieldState(day);
    const verdict = checkSpend(SHIELD, state, request, day);
    const common = {
      intentId: request.intentId,
      agent: record.ensName,
      vendor: env.operatorId,
      estimated: cost,
      cap: cost,
      runwayCalls: runway,
      mode,
      ts,
    };
    if (verdict.decision === "ALLOW") {
      const txId = await transferHbar(client, env.operatorId, cost, agent.keys);
      shields.set(record.name, recordSpend(state, request, day));
      await publishJson(
        client,
        agent.ledgerTopicId,
        buildCostEvent({ ...common, settled: cost, txId, actionTaken: `model call ${modelForTier(plan.modelTier)}` }),
      );
      paid = true;
    } else {
      const reason = verdict.decision === "BLOCK" ? verdict.reason : "REPLAY";
      await publishJson(
        client,
        agent.ledgerTopicId,
        buildBlockedCostEvent({ ...common, outcome: verdict.decision === "REPLAY" ? "REPLAY" : "BLOCKED", reason }),
      );
      console.warn(`[${record.name}] model call refused by the spend shield: ${reason}`);
    }
  }

  let model = "rules";
  let llm: LlmSignal | null = null;
  if (paid) {
    try {
      llm = toLlmSignal(await askGemini(modelForTier(plan.modelTier), await buildAgentPrompt(record)), record.genome);
      model = modelForTier(plan.modelTier);
    } catch (error) {
      // The call was paid for, so its cost stays on the ledger.
      console.warn(`[${record.name}] LLM unavailable, using rules:`, error instanceof Error ? error.message : error);
    }
  }
  llm ??= ruleSignal(await getSaucePriceSeries({ hours: 3 }), record.genome);
  const signal = toSignal(record.name, llm, new Date());
  const hash = signalHash(signal);
  const { sequenceNumber, txId } = await publishJson(
    client,
    fleet.signalsTopicId,
    SignalCommitment.parse({ hash, agent: record.name, createdAt: signal.createdAt }),
  );

  // Write then rename, so the API never reads a half-written file.
  const signalPath = join(root, "data", "signals", `${record.name}.json`);
  await writeFile(`${signalPath}.tmp`, JSON.stringify(signal));
  await rename(`${signalPath}.tmp`, signalPath);
  // The resolver scores every committed signal at expiry from this history.
  await appendFile(join(root, "data", "signals", `${record.name}.history.jsonl`), `${JSON.stringify(signal)}\n`);
  console.log(
    `[${record.name}/${model}/${mode}] ${signal.createdAt} ${signal.direction} ${signal.confidence} ${signal.horizonMinutes}m ` +
      `commitment ${hash} on ${fleet.signalsTopicId} #${sequenceNumber} (${txId})`,
  );
  return plan.dataFrequencyMinutes;
}

async function loop(agent: FleetAgent): Promise<void> {
  let minutes = agent.record.genome.dataFrequencyMinutes;
  try {
    minutes = await tick(agent);
  } catch (error) {
    // Keep the previous (committed) signal on sale; try again next tick.
    console.error(`[${agent.record.name}] tick failed:`, error instanceof Error ? error.message : error);
  }
  setTimeout(() => void loop(agent), minutes * 60_000);
}

for (const agent of aliveAgents) {
  console.log(
    `${agent.record.name} (${agent.record.role}, ${modelForTier(agent.record.genome.modelTier)}, ` +
      `${MODEL_COST_HBAR[agent.record.genome.modelTier]} HBAR per model call): ` +
      `one signal every ${agent.record.genome.dataFrequencyMinutes} min, commitments to ${fleet.signalsTopicId}`,
  );
  void loop(agent);
}
