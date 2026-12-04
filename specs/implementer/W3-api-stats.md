# Implementer spec — W3: /v1/stats proof counters, evolution admin token, /health

Repository: current directory (darwin-desk). Read first: `apps/api/src/{app,reads,server,fleet}.ts` and their tests, `packages/hedera/src/hcs.ts`, issue context below. Follow the local `AGENTS.md` and `CONTRIBUTING.md`. Limited steps: write each file once, then run the checks.

## Files you may change
`apps/api/src/{app.ts,reads.ts,server.ts}`, `apps/api/src/*.test.ts`, `.env.example` (add `DARWIN_ADMIN_TOKEN=` with a one-line comment). Nothing else.

## 1. New `/v1/stats` fields (requested by the panel, issue #23)
Keep every existing field. Add, each `null` if its source fails (never a 500), all through the existing 15 s mirror cache:
- `externalCounterparties`: number of distinct `counterparty` values with `counterparty_type === "EXTERNAL"` over all agents' ledger events (the events `sales` already reads).
- `accountsCreated`: number of distinct account ids among fleet agent accounts (alive and retired), `fleet.internalAccounts`, and every account that appears as `counterparty` with type `INTERNAL` in the ledgers (operator excluded: `deps.operatorId`).
- `hcsMessages`: sum over all our topics — `signalsTopicId`, each agent's ledger topic, `decisionsTopicId`, `resolutionsTopicId`, `lineageTopicId` (skip unconfigured ones) — of the latest `sequence_number`, read with mirror `GET /api/v1/topics/<id>/messages?order=desc&limit=1` (0 for an empty or 404 topic).

## 2. Admin token on `POST /v1/evolution/run`
`AppDeps.adminToken?: string` (server passes `process.env.DARWIN_ADMIN_TOKEN`). No token configured → 503 `{ error: "evolution trigger disabled" }`. Header `Authorization: Bearer <token>` must match (constant-time compare with `crypto.timingSafeEqual` on equal-length buffers) else 401 `{ error: "unauthorized" }`. Then the existing behaviour.

## 3. `GET /health`
Free, no mirror calls: `{ ok: true, agents: <alive count>, uptimeSeconds }`.

## Tests (no network)
Stats: two agents' ledgers with repeated and distinct EXTERNAL payers → correct `externalCounterparties`; `accountsCreated` counts fleet + internalAccounts + INTERNAL counterparties without the operator and without duplicates; `hcsMessages` sums latest sequence numbers across topics with one topic 404 → counted as 0; one failing source → that field `null`. Evolution: no token → 503, wrong/missing header → 401, right header → runs. Health returns ok.

## Acceptance (repo root)
`npx -y pnpm@12.26.0 typecheck` and `npx -y pnpm@12.26.0 test` pass. Then start the API locally in the background (`cd apps/api && PORT=4031 node --env-file=../../.env src/server.ts > "$TMPDIR/api.log" 2>&1 &`), `curl -s localhost:4031/v1/stats` and `curl -s localhost:4031/health`, paste the output, stop it with `kill` on that PID (not a pattern that could match your own shell). Do not start the fleet, resolver, trader or ens-sync.

Do not commit. Never print keys or `.env` values. Final message: changed files, check results, deviations, "AÇIK SORU:".
