// The `news` agent loop. Each tick: mainnet price + headlines -> Gemini -> validated Signal ->
// commitment on HCS `signals` -> data/signals/news.json, which the API (T04) sells.
// The signal file is written only after the commitment, so nothing uncommitted can be sold.
// The agent itself is registered by `pnpm --filter @darwin/api setup` (data/fleet.json).

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHederaClient, getSaucePriceSeries, publishJson, readHederaEnv } from "@darwin/hedera";
import { AgentRecord, LlmSignal, SignalCommitment } from "@darwin/shared";
import { buildPrompt, parseHeadlines, signalHash, toLlmSignal, toSignal } from "./signal.ts";

const AGENT = "news";
const MODEL = "gemini-3.5-flash-lite";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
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
const record = fleet.agents.map((a) => AgentRecord.parse(a.record)).find((r) => r.name === AGENT && r.status === "alive");
if (!record) throw new Error(`no alive "${AGENT}" agent in data/fleet.json; run the API setup first`);

const client = createHederaClient(readHederaEnv());
const signalPath = join(root, "data", "signals", `${AGENT}.json`);
await mkdir(join(root, "data", "signals"), { recursive: true });

async function tick(): Promise<void> {
  const feed = await fetch(HEADLINES_FEED);
  if (!feed.ok) throw new Error(`${HEADLINES_FEED} -> HTTP ${feed.status}`);
  const [series, headlines] = await Promise.all([getSaucePriceSeries(), feed.text()]);
  const prompt = buildPrompt(series, parseHeadlines(headlines, HEADLINE_COUNT), record!.genome);

  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": geminiKey! },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: LlmSignal.toJSONSchema() },
    }),
  });
  const body = (await res.json()) as { error?: { message: string }; candidates?: { content: { parts: { text: string }[] } }[] };
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${body.error?.message ?? "unknown error"}`);
  const text = body.candidates?.[0]?.content.parts[0]?.text;
  if (text === undefined) throw new Error("Gemini returned no candidate");

  const signal = toSignal(AGENT, toLlmSignal(JSON.parse(text), record!.genome), new Date());
  const hash = signalHash(signal);
  const { sequenceNumber, txId } = await publishJson(
    client,
    fleet.signalsTopicId,
    SignalCommitment.parse({ hash, agent: AGENT, createdAt: signal.createdAt }),
  );

  // Write then rename, so the API never reads a half-written file.
  await writeFile(`${signalPath}.tmp`, JSON.stringify(signal));
  await rename(`${signalPath}.tmp`, signalPath);
  console.log(
    `${signal.createdAt} ${signal.direction} ${signal.confidence} ${signal.horizonMinutes}m ` +
      `commitment ${hash} on ${fleet.signalsTopicId} #${sequenceNumber} (${txId})`,
  );
}

async function safeTick(): Promise<void> {
  try {
    await tick();
  } catch (error) {
    // Keep the previous (committed) signal on sale; try again next tick.
    console.error("tick failed:", error instanceof Error ? error.message : error);
  }
}

const everyMs = record.genome.dataFrequencyMinutes * 60_000;
console.log(`${AGENT}: one signal every ${record.genome.dataFrequencyMinutes} min, commitments to ${fleet.signalsTopicId}`);
await safeTick();
setInterval(safeTick, everyMs);
