# S3 — ENSv2 on Sepolia (result)

Run: `pnpm --filter @darwin/spike-ens start` (needs `SEPOLIA_RPC_URL`, `ENS_OWNER_PRIVATE_KEY`, optional `ENS_PARENT_NAME` in `.env`).

| | Result |
| :-- | :-- |
| Package | `viem` 2.58.8 (`^2.47.0`) |
| Network | Ethereum Sepolia (`11155111`) |
| Parent name | `darwin-desk-s3-5bf212.eth` |
| Subname | `news.darwin-desk-s3-5bf212.eth` (records-only) |
| Owner address | `0x97c019C01a29bC37B6Fc2D6D5851e068DD4C8C4C` |
| Agent address | `0x5d05E00B066CAE703D7b581100E925f16e4A0090` |
| Universal Resolver | `0xeeeeeeee14d718c2b47d9923deab1335e144eeee` (from `viem/chains` `sepolia`) |
| PermissionedResolver proxy | `0xBF3a11F5152004AD3eBeD067fD9E0d30D47F4092` (deployed via `VerifiableFactory`, discovered dynamically via `getEnsResolver`) |
| Step 3 (`agent-context`) | Read back via Universal Resolver `getEnsText`: `role=signal;pair=HBAR/SAUCE;source=mainnet-mirror;spike=S3` |
| Step 4 (record-scoped permission) | **Worked.** Agent key granted `ROLE_SET_TEXT` (`1n << 4n`) for `price`, `metrics`, `mode` only. Agent `multicall(setText)` succeeded and read back via Universal Resolver; `hasRoles` returned `true` for `price`/`metrics`/`mode` and `false` for `agent-context`/`status`; writes to `agent-context` and `status` reverted with `EACUnauthorizedAccountRoles`. |

## Contracts and functions used

| Contract | Address | Functions |
| :-- | :-- | :-- |
| `VerifiableFactory` | `0xda70306c98e97ece36f997a21368e53298572991` | `proxyLogic()`, `deployProxy(implementation, salt, initData)` |
| `PermissionedResolver` (impl) | `0x115eb53f0c60696633855f90b138178fb40b2b2c` | Proxy target for per-account resolver |
| `PermissionedResolver` (proxy) | `0xBF3a11F5152004AD3eBeD067fD9E0d30D47F4092` | `initialize(grants, calls)`, `setText(bytes name, string key, string value)`, `grantSetterRoles(bytes setter, address account)`, `hasRoles(uint256 resource, uint256 roleBitmap, address account)`, `multicall(bytes[] calls)` |
| `ETHRegistrar` | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` | `isAvailable`, `MIN_COMMITMENT_AGE`, `MIN_REGISTER_DURATION`, `getRegisterPrice`, `makeCommitment`, `commit`, `commitmentAt`, `register` |
| `MockUSDC` | `0x240b0316df57887dbbe58b586508b19e633a14aa` | `balanceOf`, `mint`, `approve` |
| `UniversalResolver` | `0xeeeeeeee14d718c2b47d9923deab1335e144eeee` | `viem` `getEnsResolver({ name })`, `getEnsText({ name, key })` |

## Transactions (Sepolia)

| Step | Block | Transaction |
| :-- | :-- | :-- |
| Deploy `PermissionedResolver` proxy | 12266268 | [`0x42fa606c...0bcbf080`](https://sepolia.etherscan.io/tx/0x42fa606cd6ad5380f106651a9bbcedea2414857c156299873e7a11e00bcbf080) |
| Mint `MockUSDC` | 12266269 | [`0xff6685d5...8a2d1a60`](https://sepolia.etherscan.io/tx/0xff6685d5fb778e4c1094d53117dfc8b5beb06fc0cfaca2469039ac638a2d1a60) |
| Approve `MockUSDC` to `ETHRegistrar` | 12266270 | [`0xf8137f4b...6c5e2804`](https://sepolia.etherscan.io/tx/0xf8137f4b99934661137ce9867b0ff502ea1868d6167f8f3a6b1dc56c6c5e2804) |
| Commit parent (`darwin-desk-s3-5bf212.eth`) | 12266271 | [`0x8e00327a...63b78b3e`](https://sepolia.etherscan.io/tx/0x8e00327aaea17795c763f5dd6d81466b7614e19b52acd8553be610cb63b78b3e) |
| Register parent (after 60 s commit age) | 12266278 | [`0x1aa87b44...08e50c19`](https://sepolia.etherscan.io/tx/0x1aa87b44c27a8d83a05f80c8cd8bac589d49b7d5a86d0ad851cdeb6008e50c19) |
| Set `agent-context` on `news.darwin-desk-s3-5bf212.eth` | 12266279 | [`0xda573fc8...64c5b43d`](https://sepolia.etherscan.io/tx/0xda573fc855f1097c408b1b3f0bf683552d795880e3fb9e2b5700007a64c5b43d) |
| Grant record-scoped roles (`price`, `metrics`, `mode`) | 12266280 | [`0x0d69e929...a2692fcf`](https://sepolia.etherscan.io/tx/0x0d69e9295515b24d1834cbe781ecebe512cd9b16a582b40327f1a5bfa2692fcf) |
| Fund agent key gas (0.002 ETH) | 12266282 | [`0x36aa4372...1a3de2a57`](https://sepolia.etherscan.io/tx/0x36aa43726b5d95f6d4dac08ecf47428e5c262618cf62d94d4e0e3b71a3de2a57) |
| Agent `multicall(setText)` for `price`, `metrics`, `mode` | 12266283 | [`0xc188e055...a806c212`](https://sepolia.etherscan.io/tx/0xc188e0558e3d046f6d30cd68e7ea248fab0048bf9108e174a1025aaae806c212) |
| Sweep leftover agent gas to owner | 12266284 | [`0xdd7c10e0...12dcfb9`](https://sepolia.etherscan.io/tx/0xdd7c10e05a0d126f0a8715b8e82a23cb7d99d929301cf3a81c490417b12dcfb9) |

## Notes for T07
- **Dynamic resolver lookup:** Always discover the resolver with `publicClient.getEnsResolver({ name: subname })`; never hard-code a resolver address. Because the parent points to the per-account `PermissionedResolver` proxy, records-only subnames inherit it automatically.
- **DNS wire encoding:** `PermissionedResolver.setText(bytes name, ...)` takes DNS-encoded bytes (`toHex(packetToBytes(normalize(subname)))`), not a namehash.
- **Record-scoped EAC grants:** Encode `setText('0x', key, '')` as the `setter` payload and call `grantSetterRoles(setter, agentAddress)` (batched via `multicall`). Resource ID for `hasRoles` is `BigInt(keccak256(toHex(key)))` with `ROLE_SET_TEXT = 1n << 4n`.
- **Registration cost:** 1 year (`31536000` s) cost `8000021` `MockUSDC` units (~8 USDC, free to mint on Sepolia) + Sepolia ETH gas; `MIN_COMMITMENT_AGE` is 60 s.
