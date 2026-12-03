# Contributing

Read [`SPEC.md`](SPEC.md) and [`specs/plan.md`](specs/plan.md) before changing anything.

## Rules
- Build from `SPEC.md`; do not bring in code from other repositories.
- Install only the packages named in `SPEC.md` §9 or below; ask the team before adding any other dependency.
- Testnet only. Private keys, API keys and `.env` contents never go into code, logs, commits or docs.
- Work in the files your task lists. Announce changes to `packages/shared` or an API contract before making them.
- Small, frequent commits under your own name. No commits after submission.

## Package names (use these, not older ones)
- Hedera SDK: `@hiero-ledger/sdk` pinned to `2.90.1`, the exact version `@x402/hedera` depends on (a second SDK version breaks `PrivateKey` types). Not `@hashgraph/sdk`.
- Hedera Agent Kit: `@hashgraph/hedera-agent-kit` v4, plugins from `@hashgraph/hedera-agent-kit/plugins`
- x402: `@x402/hedera`; seller routes use `extra: { paymentFlow: "upfront" }`
- Scaffold: `npx scaffold-hbar@latest`
- ENS: ENSv2 on Sepolia via viem; never hard-code a resolver address

## Docs
- Hedera: https://docs.hedera.com
- ENS: https://docs.ens.domains
- Uniswap: https://developers.uniswap.org

## Done means
The task's acceptance checks pass, tests for pure logic pass, and the change runs against testnet where relevant.
