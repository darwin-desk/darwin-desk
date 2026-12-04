# AI usage log

Per ETHGlobal transparency and team rules, every task assisted by an AI coding tool is logged below with the files touched, tool used, summary of output, and reviewer.

| Date (TRT) | Files | Tool | What was produced | Reviewed by |
| :-- | :-- | :-- | :-- | :-- |
| 2026-12-04 | `apps/trader/src/saucerswap.ts`, `apps/trader/src/trader.ts`, `apps/trader/src/run.ts`, `apps/trader/src/prepare-swap.ts`, `apps/trader/src/trader.test.ts`, `apps/trader/src/run.test.ts`, `apps/trader/package.json` | Antigravity (Gemini) | Idempotent SAUCE token association, HBAR/SAUCE balance checks and 6-decimal `SAUCE_TO_HBAR` sizing, `1.5M` gas fix for `unwrapWHBAR`, Gemini fallback, `prepare-swap` CLI and live testnet round-trip verification (`HBAR -> SAUCE` and `SAUCE -> HBAR`) | Naol |
| 2026-12-04 | `README.md`, `THIRD_PARTY.md`, `docs/video-script.md`, `AI_USAGE.md` | Antigravity (Gemini) | M5 documentation draft: live links, HashScan proof table, demo/run instructions, third-party library & service table, 3-minute video script draft | Naol |
| 2026-12-04 | `apps/api/src/evolution.ts`, `apps/api/src/server.ts`, `apps/api/src/evolution.test.ts` | Antigravity (Gemini) | Wired T17 `planEvolutionGeneration` + `executeEvolutionCycle` into `server.ts` (`POST /v1/evolution/run`), with live Mirror/HCS reads, ENS retire/birth hooks, persisted streak/fleet state, key-stripped response, and unit tests | Naol |
