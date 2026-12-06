# AI usage

All code was written during the hackathon (first commit 4 Dec 2026). AI tools helped us write and review it. The team chose what to build, wrote the specs, decided what to cut and reviewed the work; the one exception is listed under "Unattended session" below. Specs and prompts given to coding agents are in [`specs/`](specs/): the task specs in `specs/tasks/` and the implementation specs handed to OpenCode in `specs/implementer/`.

## What the team did

Only what the git history, the issues and the docs in this repository show. Lines marked *to be filled in* are things we did that this repository does not record.

- **Hazar Kasap**: wrote the product spec and the plan (`SPEC.md`, `specs/plan.md`) and opened all 24 spike and task issues (#1–#24) that split the work; owned T01–T05, T11–T14 and T19 (tooling, Hedera rail, seller API, runway, buyer, SDK, pricing, resolver, deploy); merged every pull request; 86 of the 127 commits on `main` at `1d9060d`. Runs the testnet accounts and the 24/7 deployment.
- **Beyza Afşin**: S5 (price source and Gemini spike, issue #7 has her findings), T06 (news signal agent), T10 and T18 (web panel). Reviewed commit `80aad84` for security: 11 findings (2 P0, 3 P1, 6 P2; tracked in #26), a failing test for each, and the fixes in pull requests #36–#42 (see README, Security review). 27 commits.
- **Naol**: S3 and S4 (ENSv2 and SaucerSwap spikes), T07–T09 (ENS records, claim verification, flow and control agents), T15–T17 (trader, reconciliation, evolution), first draft of the submission docs. 14 commits.
- **Decisions the team made after watching the live fleet**, each recorded in a commit and in the README: the trader stops swapping when the pool fee exceeds the expected gain; the minimum fleet of two and the manual reinstatement of `news` and `flow`; births no longer count our own trader's purchases; the fresh check is paid per signal after an external buyer dropped `flow` for its price; claims pinned with `asOfSeq` after the check failed honest sellers.
- Idea and mechanism design, and what was cut from the first scope: *to be filled in by Hazar.*
- Contact with the external buyer: *to be filled in by Hazar.*
- Character drawings and visual design (`apps/web/DESIGN_SYSTEM.md`): who drew and decided what, *to be filled in by Hazar.*

## Tools

| Tool | Used by | Used for |
| :-- | :-- | :-- |
| Claude Code (Claude Opus, Claude Fable 5.2) | Hazar | Specs, architecture, integration, debugging, review, deploy, web site |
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
| `apps/lab/*`, `docs/lab.md`, `GET /v1/lab` (Darwin Lab) | *to be filled in* | Offline replay of the evolution engine, its tests and the write-up | Hazar |
| Security fixes SEC-01 to SEC-12 and their tests (pull requests #36–#42) | *to be filled in* | Fixes and tests for the review findings | Beyza, Hazar |
| `apps/api/src/{fresh-check,pricing}.ts`, `scripts/{shield-demo,backfill-*}.ts` | *to be filled in* | hbar402 fresh check, automatic repricing, shield demo records, backfill of the unrecorded sale | Hazar |
| `apps/web/app/(story)/*` as first built (story page, stage, characters as SVG, `apps/web/DESIGN_SYSTEM.md`, `specs/frontend-rules.md`) | *to be filled in* | The story page from the team's design files | *to be filled in* |
| `apps/web/app/(story)/panel/*` (`AutoRefresh.tsx`, `LiveHabitat.tsx`, `habitat.css`), `Count.tsx`, shadow tokens and the 6 Dec polish pass in `story.css`, live claim check on `/guide`, `packages/sdk/src/buy.ts` | Claude Code | Panel that refreshes every 20 s and plays real ledger records as a live scene, from Hazar's plan in `specs/2026-12-06-hazar-live-panel.md`; type, spacing and copy polish; one-command buyer script | *to be filled in by Hazar after review* |

## Unattended session (night of 6 Dec)

One Claude Code session ran without a team member watching, from a written task list by Hazar, and committed under Hazar's git identity. It did not deploy and did not change the live system. What it produced:

| Files | What it produced | Reviewed by |
| :-- | :-- | :-- |
| `apps/web/app/(story)/*`, `apps/web/app/panel/`, `apps/web/app/icon.svg` | Story moved to `/` and wired to live records (flow ledger, control's check, fleet state), `/guide`, panel moved to `/panel` | *to be filled in by Hazar after review* |
| `docs/demo-guide.md`, `docs/video-script.md`, `README.md` (security review, next steps, known limits), this file's "What the team did" section, `THIRD_PARTY.md` font rows, `SPEC.md` implementation notes | Documentation from the repository's history, the issues and the public ledgers | *to be filled in by Hazar after review* |
