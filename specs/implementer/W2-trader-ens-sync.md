# Implementer spec — W2: ENS sync CLI + trader runner

Repository: current directory (darwin-desk). Read first: `SPEC.md` §2, §4.2, §6; `packages/ens/src/*` (T07/T08: `writeTreasuryRecords`, `writeAgentRecords`, `grantAgentRecordPermissions`, `recomputeClaim`, `discoverAndVerifyLiveAgents`, `readEnsEnv`); `scripts/spikes/ens/README.md` (what worked on Sepolia, incl. funding the agent key with gas); `apps/fleet/src/control.ts` (`inflatedClaimForControl`); `apps/trader/src/*` (T15: `runTraderCycle` and its options); `packages/sdk/src/index.ts`; `apps/api/src/naive-buyer.ts` (pattern for a local test account kept in `data/*.json`, mode 0o600, added to `fleet.internalAccounts`). Follow the local `AGENTS.md` and `CONTRIBUTING.md`. Limited steps: write each file once, then run the checks.

Another worker is editing `apps/api/**` at the same time. **Do not touch it.** Read `data/fleet.json` directly (JSON) instead of importing from `apps/api`.

## Files you may change
`packages/ens/src/sync.ts` (new CLI), `packages/ens/src/sync.test.ts`, `packages/ens/package.json` (script `"sync": "node --env-file=../../.env src/sync.ts"`, deps as needed from the workspace), `apps/trader/src/run.ts` (new), `apps/trader/src/run.test.ts`, `apps/trader/package.json` (scripts `"start": "node --env-file=../../.env src/run.ts"`, `"once": "node --env-file=../../.env src/run.ts --once"`; workspace deps as needed), `pnpm-lock.yaml`.

## 1. `packages/ens/src/sync.ts` — publish the fleet to ENS
Env: `readEnsEnv()` (`SEPOLIA_RPC_URL`, `ENS_OWNER_PRIVATE_KEY`, `ENS_PARENT_NAME`); `HEDERA_MIRROR_TESTNET` (default testnet mirror); `DARWIN_PUBLIC_API_URL` (default `http://localhost:4021`). Missing ENS env → clear message naming the variable, exit 1.
For every agent in `data/fleet.json`:
1. **Treasury records** (owner key) via `writeTreasuryRecords`: `agent-context` (role + one-line description + "data: mainnet SaucerSwap pool via mirror node"), `agent-endpoint[web]` = public API URL, `hcs.ledger` = ledger topic, Hedera account, `status`, `generation`, `parent`, `role`, with `agentAddress` = the agent key's EVM address (derive from its ECDSA raw hex with viem `privateKeyToAccount`). Skip the write when every record already equals the target (read first) → idempotent.
2. **Gas**: if the agent EVM address has < 0.001 Sepolia ETH, send 0.002 ETH from the owner (as in the S3 spike). Print tx hashes.
3. **Agent records** (agent's own key, record-scoped): `price` (record price), `mode`, `metrics`. `metrics` = `recomputeClaim(ledger events)` from the agent's ledger topic; for the `control` agent use `inflatedClaimForControl(actual)` — that is the deliberately false claim the demo exposes. Skip when unchanged.
Print one line per agent: subname, which records were written/skipped, tx hashes. Never print keys. `--dry-run` prints the planned records without sending.
Tests (no network): the record planning (target records per agent, the control inflation, skip-when-equal diff) as pure functions in `sync.ts`, exported and tested.

## 2. `apps/trader/src/run.ts` — trader runner
1. Trader account: `data/trader.json` (`{ accountId, privateKey }`, 0o600). Missing → `createAgentAccount(client, 5)`, save, add its id to `fleet.internalAccounts` in `data/fleet.json` (our own money → INTERNAL), print a hint to restart the API.
2. Topics from `data/fleet.json`: `decisionsTopicId` (missing → `createTopic(client, "darwin decisions")` and save it into `data/fleet.json` under that exact key), `resolutionsTopicId` (optional).
3. `sellerBetas`: from the `resolutions` topic, per agent `betaFromHistory(wins, losses)` over resolutions with `committed: true`; empty map when the topic is not configured.
4. `runTraderCycle` with: ENS `discoverAndVerifyLiveAgents` defaults (ENS public client from `SEPOLIA_RPC_URL`, `ENS_PARENT_NAME`); `buySignal` = `createDarwin({ accountId, privateKey, resolve })(...)` from `@darwin/sdk` where `resolve` returns the `endpoint` the cycle passes (falls back to ENS); `proposeTrade`: Gemini (`GEMINI_API_KEY`, `gemini-3.5-flash-lite`, JSON schema from `TradeProposal`, then `clampTradeProposal`) when the key is set, else `ruleBasedProposal`; guardrails: max position 1 HBAR, daily loss 2 HBAR, min edge as the T15 defaults, slippage 100 bps, approval threshold 0.5 HBAR; `publishDecision` → `publishJson` to the decisions topic.
5. `--once`: one cycle, print a compact summary (agents verified: name + VERIFIED/VERIFY_FAILED with recomputed vs claimed; signals bought with price and txId; proposal; guardrail verdict; swap tx or pending approval; decisions published), close the client, exit. Without `--once`: a cycle every 15 min.
6. `--no-swap` flag: skip `executeTrade` (decision still published as `NO_TRADE` with reason). Use it in acceptance unless S4's swap path is known to work with this account.
Tests (no network): betas from a fake resolutions list (committed only); the proposer falls back to rules without a key.

## Acceptance (repo root)
- `npx -y pnpm@12.26.0 install`, `typecheck`, `test`.
- If `SEPOLIA_RPC_URL`, `ENS_OWNER_PRIVATE_KEY`, `ENS_PARENT_NAME` are **all** set in `.env` (check only whether they are non-empty; never print them):
  1. `npx -y pnpm@12.26.0 --filter @darwin/ens run sync -- --dry-run`, then without `--dry-run`; run it a second time → everything skipped.
  2. Start the API in the background (`cd apps/api && node --env-file=../../.env src/server.ts > "$TMPDIR/api.log" 2>&1 &`), make sure `data/signals/{news,flow,control}.json` exist (if not, write a valid `Signal` for each, `createdAt` now, and commit its hash to `signalsTopicId` with a one-off script not left in the repo), run `npx -y pnpm@12.26.0 --filter @darwin/trader run once -- --no-swap`, paste the summary, stop the server.
  Expected: `control` → `VERIFY_FAILED` and **not paid**; `news`/`flow` → `VERIFIED` (claims recomputed from their own ledgers).
- If the ENS env is not set: stop after the tests and say so.

Do not commit. Never print keys or `.env` values. Final message: changed files, check results, deviations, "AÇIK SORU:".
