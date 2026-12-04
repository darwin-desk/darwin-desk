// Fleet signal loops (`news`, `flow`, `control`). Each tick produces a validated
// Signal, commits its hash to HCS `signals`, and atomically writes
// `data/signals/<agent>.json` for the seller API (T04).
// Run all alive fleet agents by default, or pass a single name via FLEET_AGENT / argv[2].

import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHederaClient, getSaucePriceSeries, publishJson, readHederaEnv } from "@darwin/hedera";
import { AgentRecord, LlmSignal, SignalCommitment, type AgentRecord as AgentRecordType } from "@darwin/shared";
import { buildControlPrompt, modelForTier } from "./control.ts";
import { buildFlowPrompt, fetchPoolTransfers, summarizePoolFlow } from "./flow.ts";
import { buildPrompt, parseHeadlines, ruleSignal, signalHash, toLlmSignal, toSignal } from "./signal.ts";

// Key-free; CoinDesk and Cointelegraph feeds refused connections from our network.
const HEADLINES_FEED = "https://decrypt.co/feed";
const HEADLINE_COUNT = 10;

const geminiKey = process.env["GEMINI_API_KEY"];
if (!geminiKey) throw new Error("Set GEMINI_API_KEY");

const root = resolve(import.meta.dirname, "../../..");
const fleet = JSON.parse(await readFile(join(root, "data", "fleet.json"), "utf8")) as {
  signalsTopicId: string;
  agents: { record: unknown }[];
};

const filterAgent = process.argv[2] ?? process.env["FLEET_AGENT"];
const aliveAgents = fleet.agents
  .map((a) => AgentRecord.parse(a.record))
  .filter((r) => r.status === "alive" && (!filterAgent || r.name === filterAgent));

if (aliveAgents.length === 0) {
  throw new Error(
    filterAgent
      ? `no alive "${filterAgent}" agent in data/fleet.json; run the API setup first`
      : "no alive agents in data/fleet.json; run the API setup first",
  );
}

const client = createHederaClient(readHederaEnv());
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

async function tick(record: AgentRecordType): Promise<void> {
  let model = modelForTier(record.genome.modelTier);
  let llm: LlmSignal;
  try {
    llm = toLlmSignal(await askGemini(model, await buildAgentPrompt(record)), record.genome);
  } catch (error) {
    console.warn(`[${record.name}] LLM unavailable, using rules:`, error instanceof Error ? error.message : error);
    llm = ruleSignal(await getSaucePriceSeries({ hours: 3 }), record.genome);
    model = "rules";
  }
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
    `[${record.name}/${model}] ${signal.createdAt} ${signal.direction} ${signal.confidence} ${signal.horizonMinutes}m ` +
      `commitment ${hash} on ${fleet.signalsTopicId} #${sequenceNumber} (${txId})`,
  );
}

async function safeTick(record: AgentRecordType): Promise<void> {
  try {
    await tick(record);
  } catch (error) {
    // Keep the previous (committed) signal on sale; try again next tick.
    console.error(`[${record.name}] tick failed:`, error instanceof Error ? error.message : error);
  }
}

for (const record of aliveAgents) {
  const everyMs = record.genome.dataFrequencyMinutes * 60_000;
  console.log(
    `${record.name} (${record.role}, ${modelForTier(record.genome.modelTier)}): ` +
      `one signal every ${record.genome.dataFrequencyMinutes} min, commitments to ${fleet.signalsTopicId}`,
  );
  await safeTick(record);
  setInterval(() => void safeTick(record), everyMs);
}
