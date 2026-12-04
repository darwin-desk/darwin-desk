# S5 — Market data + LLM structured output (result)

Run: `pnpm --filter @darwin/spike-market-llm start` (needs `GEMINI_API_KEY` in `.env`).

| | Result |
| :-- | :-- |
| Price source | Mainnet mirror node, no key: `getSaucePriceSeries()` from `@darwin/hedera` calls `getReserves()` on the SaucerSwap V1 SAUCE/WHBAR pool `0.0.1461945` via `POST /api/v1/contracts/call` at past blocks |
| Series | 13 hourly points, 6.47–6.61 SAUCE per HBAR (2026-12-03 12:00 → 2026-12-04 00:00 UTC) |
| Model | `gemini-3.5-flash-lite`, REST `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent`, key in `x-goog-api-key` |
| Structured output | `generationConfig: { responseMimeType: "application/json", responseJsonSchema: LlmSignal.toJSONSchema() }` |
| Validation | `LlmSignal.parse()` from `@darwin/shared`; passed on the first call |
| Usage | 526 prompt + 82 output tokens per call |
| Rate limits | 15 RPM · 250K TPM · 500 RPD (AI Studio rate-limit page, free tier, per Google Cloud project; this run showed 1/15, 526/250K, 1/500) |

## Prompt

```
You are a trading signal agent for the HBAR/SAUCE pair on SaucerSwap.
Hourly SaucerSwap pool prices, SAUCE per 1 HBAR (higher = HBAR stronger), oldest first:
2026-12-03T12:01:11.000Z 6.5048
2026-12-03T13:01:10.000Z 6.4742
2026-12-03T14:01:11.000Z 6.4994
2026-12-03T15:01:11.000Z 6.5862
2026-12-03T16:01:10.000Z 6.6121
2026-12-03T17:01:12.000Z 6.6053
2026-12-03T18:01:10.000Z 6.6012
2026-12-03T19:01:10.000Z 6.5869
2026-12-03T20:01:11.000Z 6.5978
2026-12-03T21:01:11.000Z 6.5992
2026-12-03T22:01:10.000Z 6.6073
2026-12-03T23:01:11.000Z 6.5606
2026-12-04T00:01:12.000Z 6.5623

Give one signal for HBAR against SAUCE: BUY (HBAR will rise vs SAUCE), SELL (fall) or HOLD.
confidence is your probability of being right (0-1). horizonMinutes is how long the signal holds.
Keep the rationale to one or two sentences based only on the data above.
```

## Raw response

```json
{
  "direction": "HOLD",
  "confidence": 0.55,
  "horizonMinutes": 60,
  "rationale": "The HBAR/SAUCE exchange rate has stabilized around 6.56 over the last two hours following a minor pullback from local highs near 6.61, indicating a lack of strong directional momentum."
}
```

## Validated (`LlmSignal`)

```json
{"direction":"HOLD","confidence":0.55,"horizonMinutes":60,"rationale":"The HBAR/SAUCE exchange rate has stabilized around 6.56 over the last two hours following a minor pullback from local highs near 6.61, indicating a lack of strong directional momentum."}
```

Notes
- SaucerSwap mainnet REST API (`GET https://api.saucerswap.finance/tokens/prices/<tokenId>?from=&to=&interval=HOUR`) answered once without a key, then dropped every TLS handshake from our network (2026-12-03 23:20–00:00 UTC). Do not depend on it; use the mirror-node pool reader.
- Pyth has `Crypto.HBAR/USD` but no SAUCE feed; the mirror node has no USD price for SAUCE.
- The model's JSON is shaped by the same zod schema we validate with, so the schema lives only in `@darwin/shared`. Numeric clamping (SPEC §4.2) is still the agent's job.
- 500 RPD is shared by every agent on the same key: with the trader and three signal agents calling, that is about one call per agent every 12 minutes.
