// S5 spike: one structured HBAR/SAUCE signal from Gemini, validated with the shared LlmSignal schema.
// Run: pnpm --filter @darwin/spike-market-llm start
import { getSaucePriceSeries } from "@darwin/hedera";
import { LlmSignal } from "@darwin/shared";

const MODEL = "gemini-3.5-flash-lite";
const URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error("GEMINI_API_KEY is not set (see .env.example)");

const series = await getSaucePriceSeries();
const rows = series.map((p) => `${p.ts} ${p.saucePerHbar.toFixed(4)}`).join("\n");
const prompt = `You are a trading signal agent for the HBAR/SAUCE pair on SaucerSwap.
Hourly SaucerSwap pool prices, SAUCE per 1 HBAR (higher = HBAR stronger), oldest first:
${rows}

Give one signal for HBAR against SAUCE: BUY (HBAR will rise vs SAUCE), SELL (fall) or HOLD.
confidence is your probability of being right (0-1). horizonMinutes is how long the signal holds.
Keep the rationale to one or two sentences based only on the data above.`;

const res = await fetch(URL, {
  method: "POST",
  headers: { "content-type": "application/json", "x-goog-api-key": key },
  body: JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseJsonSchema: LlmSignal.toJSONSchema(),
    },
  }),
});
const body = await res.json();
if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${JSON.stringify(body.error)}`);

const raw = body.candidates[0].content.parts[0].text;
console.log("prompt:\n" + prompt);
console.log("\nraw:", raw);
console.log("usage:", JSON.stringify(body.usageMetadata));
console.log("validated:", JSON.stringify(LlmSignal.parse(JSON.parse(raw))));
