# Implementer spec — W1: API read endpoints + shared HCS topics

Repository: current directory (darwin-desk). Read first: `SPEC.md` §5, §7, §8; `apps/api/src/*`; `packages/hedera/src/{hcs,mirror,accounts}.ts`; `packages/runway/src/{economics,evolution}.ts`; `packages/ens/src/{verify,client}.ts`; `packages/shared/src/schemas.ts`. Follow the local `AGENTS.md` and `CONTRIBUTING.md`. Limited steps: write each file once, then run the checks.

Another worker is editing `apps/trader/**` and `packages/ens/**` at the same time. **Do not touch them.**

## Files you may change
`apps/api/src/{fleet.ts,setup.ts,app.ts,server.ts}`, new `apps/api/src/reads.ts`, tests `apps/api/src/*.test.ts`, `apps/api/package.json` (add `@darwin/runway`, `@darwin/ens` `workspace:*` if not present), `pnpm-lock.yaml` (install), `config/testnet.json`.

## 1. Topics in the fleet file
- `Fleet` gains optional `decisionsTopicId`, `lineageTopicId`, `resolutionsTopicId` (strings). `loadFleet` keeps them; older files without them still load.
- `setup.ts`: if `decisionsTopicId` / `lineageTopicId` are missing, `createTopic(client, "darwin decisions")` / `"darwin lineage"` and save. If `data/resolver.json` exists and has `resolutionsTopicId`, copy it into the fleet. Idempotent; print the ids. Never print keys.
- Add the three ids to `config/testnet.json` after the real run.

## 2. Read endpoints (`reads.ts` + routes in `app.ts`)
All free (no x402), JSON, registered **before** nothing else changes in the paid route. A tiny in-memory cache (15 s TTL per URL key) in front of every mirror read; no new dependency. Mirror base from `AppDeps` (add `mirrorUrl: string`, server passes `HEDERA_MIRROR_TESTNET` or the testnet default). Unknown agent → 404. Topic not configured → `503 { error: "<name> topic not configured" }`.

| Route | Returns |
| :-- | :-- |
| `GET /v1/agents/:name/ledger` | `{ agent, events: LedgerEvent[] }` from the agent's ledger topic (`readTopicJson` + `LedgerEvent.parse`, page with `afterSequence` until empty), oldest first. Alive **and** retired agents. |
| `GET /v1/agents/:name/runway` | `{ agent, balance, summary, runwayCalls, mode, price }`: balance in HBAR from mirror `GET /api/v1/balances?account.id=<id>` (tinybars → HBAR); `summary = summarize(events)` from `@darwin/runway`; average cost per call = `summary.costs / number of counted OUTBOUND_COST events` (0 when none) → `runwayCalls(balance, avg)`; `mode`/`price` from the record. |
| `GET /v1/ens/profile?name=<label>` | `verifyAgentByLabel` (or the closest exported helper in `@darwin/ens`) result. If `SEPOLIA_RPC_URL` or `ENS_PARENT_NAME` is missing → `503 { error: "ENS not configured" }`. Missing `name` → 400. |
| `GET /v1/trader/decisions` | `{ decisions: TraderDecision[] }` from `decisionsTopicId`, newest first, at most 100. |
| `GET /v1/lineage` | `{ events: LineageEvent[] }` from `lineageTopicId`, oldest first. |
| `GET /v1/stats` | `{ sales, externalRevenue, internalRevenue, verifyFailed, resolutions, births, retirements, agents: { alive, retired } }` — sales/revenue summed over all agents' `summarize`, `verifyFailed` = decisions with action `VERIFY_FAILED`, `resolutions` = message count on `resolutionsTopicId` (0 if not configured), births/retirements from lineage event kinds. Any single source failing → that field `null`, not a 500. |

`publicFleet` / `GET /v1/fleet` unchanged.

## 3. Tests (no network)
In `app.test.ts` (or a new `reads.test.ts`): inject a fake `fetch` via `globalThis.fetch` swap (pattern in `packages/hedera/src/hcs.test.ts`) and check: ledger route returns parsed events and 404 for unknown agent; runway computes balance and runwayCalls; decisions newest first; stats sums revenue across two agents and counts VERIFY_FAILED; ens profile 503 without env; 503 when a topic is not configured; cache: two calls within TTL hit fetch once. Fleet round trip keeps the new topic ids; older file loads.

## Acceptance (repo root)
- `npx -y pnpm@12.26.0 install`, `typecheck`, `test`.
- `npx -y pnpm@12.26.0 --filter @darwin/api run setup` → prints decisions/lineage/resolutions ids (creates the two topics once; second run creates nothing).
- Start the API in the background (`cd apps/api && node --env-file=../../.env src/server.ts > "$TMPDIR/api.log" 2>&1 &`), `curl` each route for `news` (`/ledger`, `/runway`, `/v1/stats`, `/v1/lineage`, `/v1/trader/decisions`, `/v1/ens/profile?name=news`), paste short outputs, then stop the server (`pkill -f "node --env-file=../../.env src/server.ts"`).

Do not commit. Never print keys or `.env` values. Final message: changed files, check results, deviations, "AÇIK SORU:".
