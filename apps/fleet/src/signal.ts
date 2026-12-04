import { createHash } from "node:crypto";
import type { PricePoint } from "@darwin/hedera";
import { HOLD_BAND, LlmSignal, PAIR, Signal, type Genome } from "@darwin/shared";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

// RSS <item> titles, newest first as the feed lists them. Feeds use plain or CDATA titles.
export function parseHeadlines(xml: string, limit: number): string[] {
  const titles: string[] = [];
  for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = /<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/.exec(item[1] ?? "")?.[1];
    if (title) titles.push(title.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] ?? e).trim());
    if (titles.length === limit) break;
  }
  return titles;
}

export function buildPrompt(series: PricePoint[], headlines: string[], genome: Genome): string {
  const prices = series.map((p) => `${p.ts} ${p.saucePerHbar.toFixed(4)}`).join("\n");
  const news = headlines.map((h) => `- ${h}`).join("\n");
  return `You are the "news" trading signal agent for the ${PAIR} pair on SaucerSwap.
Hourly SaucerSwap pool prices, SAUCE per 1 HBAR (higher = HBAR stronger), oldest first:
${prices}

Latest crypto headlines:
${news}

Give one signal for HBAR against SAUCE: BUY (HBAR will rise vs SAUCE), SELL (fall) or HOLD.
${SCORING_RULE}
confidence is your probability of being right (0-1). horizonMinutes is how long the signal holds, at most ${genome.horizonMinutes}.
Keep the rationale to one or two sentences based only on the data above.`;
}

// The model follows the JSON schema but not always its numeric bounds; clamp before validating
// so a slightly out-of-range answer is not a wasted (rate-limited) call.
export function toLlmSignal(raw: unknown, genome: Genome): LlmSignal {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const { confidence, horizonMinutes, rationale } = value;
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  return LlmSignal.parse({
    ...value,
    confidence: typeof confidence === "number" ? clamp(confidence, 0, 1) : confidence,
    horizonMinutes:
      // Fixed to the genome: short horizons on this pool resolve as "no move" and say nothing.
      typeof horizonMinutes === "number" ? genome.horizonMinutes : horizonMinutes,
    rationale: typeof rationale === "string" ? rationale.slice(0, 500) : rationale,
  });
}

export function toSignal(agent: string, llm: LlmSignal, createdAt: Date): Signal {
  return Signal.parse({ ...llm, agent, pair: PAIR, createdAt: createdAt.toISOString() });
}

// Must match signalHash in apps/api/src/pricing.ts: the API re-hashes the file it serves.
export function signalHash(signal: Signal): string {
  return createHash("sha256").update(JSON.stringify(signal)).digest("hex");
}

// Told to every LLM signal agent, so it knows how the resolver scores it.
export const SCORING_RULE =
  `Scoring at the horizon: BUY is right if SAUCE per HBAR rose more than ${HOLD_BAND * 100}%, ` +
  `SELL if it fell more than ${HOLD_BAND * 100}%, HOLD if it moved less than that.`;

// Used when the LLM is unreachable: a plain momentum read of the same pool
// series, so the agent keeps selling a committed signal instead of going dark.
export function ruleSignal(series: PricePoint[], genome: Genome): LlmSignal {
  const first = series[0]?.saucePerHbar;
  const last = series.at(-1)?.saucePerHbar;
  if (first === undefined || last === undefined) throw new Error("empty price series");
  const change = last / first - 1;
  const direction = change > HOLD_BAND ? "BUY" : change < -HOLD_BAND ? "SELL" : "HOLD";
  return LlmSignal.parse({
    direction,
    confidence: 0.55,
    horizonMinutes: genome.horizonMinutes,
    rationale: `Rule-based momentum: SAUCE per HBAR moved ${(change * 100).toFixed(2)}% over the series.`,
  });
}
