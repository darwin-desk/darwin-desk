# S4 — SaucerSwap testnet quote + HBAR→SAUCE swap (result)

Run: `pnpm --filter @darwin/spike-saucerswap start` (needs `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY` in `.env`).

| | Result |
| :-- | :-- |
| Packages | `@hiero-ledger/sdk` `2.90.1` (pinned to match `@x402/hedera`), `viem` `2.58.8` (ABI encoding/decoding only) |
| Network | Hedera Testnet |
| Quoter contract | `SaucerSwapV2QuoterV2` [`0.0.1390002`](https://hashscan.io/testnet/contract/0.0.1390002) |
| Router contract | `SaucerSwapV2SwapRouter` [`0.0.1414040`](https://hashscan.io/testnet/contract/0.0.1414040) |
| Tokens | `WHBAR` `0.0.15058` (8 decimals), `SAUCE` `0.0.1183558` (6 decimals); pool fee `3000` (0.30%) |
| Quote (Mirror Node, gas-free) | `1 HBAR` (`100_000_000` tinybar) → `48.230042 SAUCE` (`48230042` raw), `gasEstimate: 90713`, `amountOutMinimum: 47265441` (2% slippage) |
| Association tx | `SUCCESS` — [`0.0.11704239@1796345046.532174620`](https://hashscan.io/testnet/transaction/0.0.11704239@1796345046.532174620) (`TokenAssociateTransaction` for `SAUCE` `0.0.1183558`) |
| Swap tx | `SUCCESS` — [`0.0.11704239@1796345045.788021331`](https://hashscan.io/testnet/transaction/0.0.11704239@1796345045.788021331) |
| Actual output (contract + Mirror Node) | `48.230042 SAUCE` (`+48230042` raw delta verified on `/api/v1/accounts/0.0.11704239/tokens?token.id=0.0.1183558`) |
| Gas / fee | `gasUsed: 197126` (limit `400000`), `charged_tx_fee: 33117168` tinybar (`0.33117168 HBAR`) |

## Association and allowance requirements
- **Token association (required for output HTS token):** The receiving account must associate `SAUCE` (`0.0.1183558`) via `TokenAssociateTransaction` before the swap (unless already associated or auto-association slots are open), otherwise the swap reverts with `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`.
- **Router allowance:**
  - **HBAR → SAUCE (native HBAR input):** No HTS allowance is needed — HBAR is passed via `ContractExecuteTransaction.setPayableAmount(Hbar.fromTinybars(...))` and wrapped internally by `SaucerSwapV2SwapRouter` inside `multicall([exactInput, refundETH])`.
  - **SAUCE → HBAR (HTS token input, for T15 sells):** Requires `AccountAllowanceApproveTransaction().approveTokenAllowance(SAUCE, ownerId, routerId, amount)` to `0.0.1414040` before calling `multicall([exactInput, unwrapWHBAR])`.

## Notes for T15
- **Quoting:** Use Mirror Node `POST /api/v1/contracts/call` against `SaucerSwapV2QuoterV2` (`0.0.1390002`) calling `quoteExactInput(encodePacked([whbarEvm, 3000, sauceEvm]), amountIn)` — zero gas, no API key. Only the `3000` (0.30%) fee tier has liquidity on testnet for `WHBAR/SAUCE` (`500`, `1500`, `10000` revert).
- **Units:** `WHBAR` and `ContractExecuteTransaction.setPayableAmount` use tinybars (8 decimals); `SAUCE` uses 6 decimals.
- **Recipient EVM address:** Read `evm_address` from Mirror Node `/api/v1/accounts/{accountId}` so ECDSA alias accounts receive HTS transfers cleanly.
- **Gas limit:** Actual `gasUsed` was `197,126` (higher than the quoter's `90,713` estimate because of WHBAR wrap + HTS transfer + `refundETH`); `350,000`–`400,000` is a safe gas limit.
