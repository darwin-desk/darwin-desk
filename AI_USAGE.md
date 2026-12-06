# AI usage

All code was written during the hackathon. AI tools helped us write and review it; every change was read, tested and committed by a team member. Specs and prompts given to coding agents are in [`specs/`](specs/): the task specs in `specs/tasks/` and the implementation specs handed to OpenCode in `specs/implementer/`.

## Tools

| Tool | Used by | Used for |
| :-- | :-- | :-- |
| Claude Code (Claude Opus) | Hazar | Specs, architecture, integration, debugging, review, deploy |
| OpenCode (GLM 5.3, Kimi K3.1 Pro) | Hazar | Implementing written specs and their tests |
| Claude | Beyza | Fleet signal agent, web panel |
| Antigravity (Gemini) | Naol | Trader swap path, ENS, evolution, M5 docs |

At runtime the agents themselves call the Gemini API (`gemini-3.5-flash-lite`, `gemini-3.8-flash`) to produce signals and trade proposals; that is product behaviour, not development help.

## By file

| Files | Tool | What it produced | Reviewed by |
| :-- | :-- | :-- | :-- |
| `SPEC.md`, `README.md`, `CONTRIBUTING.md`, `THIRD_PARTY.md`, repo layout | Claude Code | Drafts of the spec, repo skeleton and docs | Hazar |
| `specs/plan.md`, `specs/tasks/*` | Claude Code | Milestones and task specs from `SPEC.md` | Hazar |
| `package.json`, `tsconfig.json`, package manifests, `packages/shared/src/*` (T01, T02) | Claude Code | Monorepo tooling; shared schemas, types, constants and tests | Hazar |
| `scripts/spikes/{x402,hcs}/*` (S1, S2) | Claude Code | x402 upfront payment and HCS round-trip spikes, results | Hazar |
| `packages/runway/src/{shield,ledger,reconcile}.ts` + tests (T05) | OpenCode, spec `specs/implementer/T05.md` | Runway core | Hazar |
| `packages/hedera/src/{client,accounts,mirror,hcs}.ts`, `scripts/smoke-hedera.ts` (T03) | OpenCode, spec `T03.md` | Hedera rail; mirror 404 handling added in review | Hazar |
| `apps/api/*` (T04) | OpenCode, specs `T04.md`, `T04b.md`; Claude Code | Seller API, setup, server, smoke test; type fixes in review | Hazar |
| `packages/hedera/src/market.ts` + test | Claude Code | HBAR/SAUCE price from SaucerSwap pool reserves via the mirror node | Hazar |
| `packages/hedera/src/buyer.ts`, `apps/api/src/naive-buyer.ts` (T11) | OpenCode, spec `T11.md` | x402 buyer and naive buyer | Hazar |
| `packages/sdk/*`, README SDK section (T12) | OpenCode, spec `T12.md` | SDK; quote status check added in review | Hazar |
| `packages/runway/src/economics.ts` + test (T13) | OpenCode, spec `T13.md` | Pricing, modes, counterparty accounting | Hazar |
| `apps/resolver/*`, `Resolution` schema (T14) | OpenCode, spec `T14.md` | Resolver | Hazar |
| `apps/api/src/reads.ts` and API read routes | OpenCode, spec `W1-api-reads.md` | Read endpoints and shared topics | Hazar |
| `apps/trader/src/run.ts`, `apps/fleet/src/ens-sync.ts` | OpenCode, spec `W2-trader-ens-sync.md`; Claude Code | Trader runner and ENS sync; package cycle, idempotency and gas-wait fixes in review | Hazar |
| `/v1/stats` counters, evolution admin token, `/health` | OpenCode, spec `W3-api-stats.md` | API additions | Hazar |
| `apps/fleet/src/{run,signal,control}.ts` changes, trader exploration prior, resolver band and horizon | Claude Code | Gemini retry and rule fallback, signal history, model fix, scoring parameters | Hazar |
| `Dockerfile`, `docker-compose.yml`, `.dockerignore` | Claude Code | Container setup for the 24/7 backend | Hazar |
| `apps/api/src/server.ts` reconciliation loop, `latestByIntent` in `packages/runway/src/economics.ts` + test, `apps/fleet/src/ens-sync.ts` accuracy from resolutions, 60 s ENS sync, web ledger table one row per intent, Node connect timeout in `Dockerfile`, `trust proxy` in `apps/api/src/app.ts`, shared signal scoring (`packages/shared/src/scoring.ts`) used by resolver, verifier, trader and evolution, scoring rule in fleet prompts, fleet model-call costs, spend shield and modes (`apps/fleet/src/run.ts`), `averageCostPerCall`, trader first-cycle delay, mirror balances, cost reconciliation by agent debit, 0.2 HBAR surplus threshold, evolution every 2 h, VERIFY_FAILED counter split by control / other sellers, trader exploration budget and fee-aware trades, 6 h signal horizon, README economics notes, plain-text decision reasons on HCS, evolution schedule kept across restarts, minimum fleet floor, fee-aware demo framing in README and `docs/video-script.md` | Claude Code | Wire mirror reconciliation into the API; count each intent once; claim accuracy recomputed like the buyer does | Hazar |
| `apps/fleet/*` signal agent (T06), `scripts/spikes/market-llm/*` (S5), `apps/web/*` (T10, T18) | Claude | Signal prompt and loop, Gemini spike, web panel | Beyza |
| `packages/ens/*` (T07, T08), `apps/fleet` flow and control agents (T09), `apps/trader/*` (T15), reconciliation (T16), `packages/runway/src/evolution.ts` (T17), `scripts/spikes/{ens,saucerswap}/*` (S3, S4) | Antigravity (Gemini) | Implementation support | Naol |
| `apps/trader/src/{saucerswap,trader,run,prepare-swap}.ts`, `apps/trader/src/{trader,run}.test.ts`, `apps/trader/package.json` | Antigravity (Gemini) | Idempotent SAUCE token association, HBAR/SAUCE balance checks and 6-decimal `SAUCE_TO_HBAR` sizing, `1.5M` gas fix for `unwrapWHBAR`, Gemini fallback, `prepare-swap` CLI and live testnet round-trip verification (`HBAR -> SAUCE` and `SAUCE -> HBAR`) | Naol |
| `README.md`, `THIRD_PARTY.md`, `docs/video-script.md` (M5) | Antigravity (Gemini) | Documentation draft: live links, HashScan proof table (including live trader account and swap tx), demo/run instructions, third-party table, 3-minute video script draft | Naol |
| `apps/api/src/evolution.ts`, `apps/api/src/server.ts`, `apps/api/src/evolution.test.ts` | Antigravity (Gemini) | Wired T17 `planEvolutionGeneration` + `executeEvolutionCycle` into `server.ts` (`POST /v1/evolution/run`), with live Mirror/HCS reads, ENS retire/birth hooks, persisted streak/fleet state, key-stripped response, and unit tests | Naol |
| `apps/api/src/cache.ts` + `cache.test.ts` (HCS SQLite cache), `reads.ts` wiring | Claude Code; Antigravity (Gemini) | Incremental SQLite cache for HCS topic reads (node:sqlite, mirror fallback) and its tests; wired into the read routes | Hazar, Naol |
