# Implementation plan

Source of truth for the product: [`SPEC.md`](../SPEC.md). This file splits it into tasks. Each task is a GitHub issue; tasks with a spec file link to it.

## How the pool works

1. Take the **first open, unblocked** task in the current milestone that you can do. Assign yourself on the issue.
2. Read the task file (`specs/tasks/<ID>.md`) and `SPEC.md`. Work only in the files the task lists.
3. Done = the task's acceptance checks pass. Commit small and often and close the issue with the commit link.
4. Stuck for 2 hours: say so in the team chat, pair with someone or move to the next task.
5. Changing `packages/shared` or an API contract: announce in the chat first, one commit.

Labels: area (`area:hedera`, `area:ens`, `area:runway`, `area:agents`, `area:web`, `area:infra`), `spike`, `blocked`.

### Commands

```bash
R=hazarkasap/darwin-desk

# 1. See open, unassigned tasks in a milestone
gh issue list --repo $R --milestone "M0 Foundations and spikes" --search "no:assignee"

# 2. Take one (check it is still unassigned, then tell the team chat)
gh issue edit <N> --repo $R --add-assignee @me

# 3. Work on main, in small commits; reference the issue
git pull --rebase
git commit -m "T05: add replay protection (#10)"
git push

# 4. Share what others need (spike results, decisions, addresses) on the issue
gh issue comment <N> --repo $R --body "Facilitator: blocky402 works with upfront; tx: <HashScan link>"

# 5. Finish: last commit says "Closes #<N>", or close by hand
gh issue close <N> --repo $R --comment "Done in <commit link>"

# Blocked
gh issue edit <N> --repo $R --add-label blocked
gh issue comment <N> --repo $R --body "Blocked by #<M>: <reason>"
```

- Pull before every push (`git pull --rebase`) to avoid conflicts on `main`.
- Spike results go in the spike folder's `README.md` **and** as a short comment on the issue, so the task that depends on it can start.
- Board view: https://github.com/darwin-desk/darwin-desk/issues · milestones: https://github.com/darwin-desk/darwin-desk/milestones

## Milestones and tasks

### M0 — Foundations and spikes (Fri Dec 4, until 06:00 TRT)

Spikes are throwaway scripts in `scripts/spikes/`; they prove an integration works and record the exact calls that worked. Everything else builds on them.

| ID | Task | Area | Depends on |
| :-- | :-- | :-- | :-- |
| T01 | Monorepo tooling: TypeScript, workspace packages, test runner | infra | — |
| T02 | Shared types and schemas (`packages/shared`) | infra | T01 |
| S1 | Spike: one x402 payment on Hedera testnet with `upfront` flow | hedera | — |
| S2 | Spike: HCS topic create, submit, read back via mirror node | hedera | — |
| S3 | Spike: ENSv2 on Sepolia: parent name, subname, text record, record-scoped permission | ens | — |
| S4 | Spike: SaucerSwap testnet quote + HBAR→SAUCE swap | hedera | — |
| S5 | Spike: mainnet HBAR/SAUCE price + one Gemini structured-JSON call | agents | — |

### M1 — One seller end to end (Fri 13:00)

| ID | Task | Area | Depends on |
| :-- | :-- | :-- | :-- |
| T03 | Hedera rail: accounts, HCS publish/read, mirror queries | hedera | T02, S2 |
| T04 | Seller API: `quote` + x402 `signal` route per agent (`apps/api`) | hedera | T03, S1 |
| T05 | Runway core: spend shield, replay, ledger event builder, reconciliation states (pure, tested) | runway | T02 |
| T06 | `news` signal agent: produce signal, commit hash to `signals` | agents | T02, S5 |
| T07 | ENS claim records: write/read `price`, `metrics`, `mode`, `hcs.ledger` | ens | T02, S3 |

### M2 — Demo scene (Fri 22:00)

| ID | Task | Area | Depends on |
| :-- | :-- | :-- | :-- |
| T08 | Claim verification: recompute claim from HCS ledger, compare with ENS → `VERIFIED` / `VERIFY_FAILED` to `decisions` | ens | T03, T07 |
| T09 | `flow` agent + control agent (inflated claim) | agents | T06 |
| T10 | Web panel: side-by-side scene, ledger table, HashScan links | web | T02 |
| T11 | x402 buyer client + naive buyer script | hedera | T04 |
| T12 | SDK: 3-line client `darwin.buy('news', { maxPrice })` + README snippet | web | T11 |

### M3 — Economy and trading (Sat 14:00)

| ID | Task | Area | Depends on |
| :-- | :-- | :-- | :-- |
| T13 | Runway pricing, modes, counterparty types | runway | T05 |
| T14 | Resolver: mainnet price at expiry, Brier score → `resolutions` | agents | T06 |
| T15 | Trader: Beta accuracy buy rule, guardrails, SaucerSwap trade, approval threshold | agents | T08, S4 |
| T16 | Mirror node reconciliation (60 s check) wired into the ledger | runway | T03, T05 |

### M4 — Evolution and freeze (Sat 22:00)

| ID | Task | Area | Depends on |
| :-- | :-- | :-- | :-- |
| T17 | Evolution: retire (sweep, ENS `status`), birth (account pool, subname, mutation), `lineage`; manual trigger | runway | T07, T13 |
| T18 | Panel: lineage view, proof counters (`/v1/stats`) | web | T10, T17 |
| T19 | Deploy: API + fleet running 24/7, web hosted | infra | T04, T10 |

### M5 — Submission (Sun)

README final, `THIRD_PARTY.md`, HashScan links, video (2–4 min), submission form.

## Tonight's suggested first picks

Foundations first, then spikes in parallel; each person then continues from the pool.

| Person | First | Then |
| :-- | :-- | :-- |
| Hazar | T01 → T02 (unblocks everyone) | S1, S2 |
| Naol | S3 (highest risk) | S4 |
| Beyza | S5 | T10 skeleton on mock data from T02 types |
