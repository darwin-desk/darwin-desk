# Verify it yourself in 5 minutes

The same guide is on the site at <https://darwin-desk.vercel.app/guide>. Every step opens a public Hedera transaction, HCS message or ENS record. Everything runs on Hedera testnet and ENS on Sepolia. Steps 1–4 need no account.

```bash
API=https://darwin-api.45.147.46.18.sslip.io
MIRROR=https://testnet.mirrornode.hedera.com
```

## 1. What is live

- Site: <https://darwin-desk.vercel.app> (raw panel: `/panel`)
- API: [`/v1/fleet`](https://darwin-api.45.147.46.18.sslip.io/v1/fleet), [`/v1/stats`](https://darwin-api.45.147.46.18.sslip.io/v1/stats)
- Code: <https://github.com/darwin-desk/darwin-desk>
- ENS parent: [`darwin-desk-s3-5bf212.eth`](https://sepolia.explorer.ens.domains/darwin-desk-s3-5bf212.eth)
- HCS topics: `signals` [0.0.11720673](https://hashscan.io/testnet/topic/0.0.11720673), `resolutions` [0.0.11721206](https://hashscan.io/testnet/topic/0.0.11721206), `decisions` [0.0.11730786](https://hashscan.io/testnet/topic/0.0.11730786), `lineage` [0.0.11730787](https://hashscan.io/testnet/topic/0.0.11730787), `ledger-flow` [0.0.11730015](https://hashscan.io/testnet/topic/0.0.11730015), `ledger-flow-g1` [0.0.11748091](https://hashscan.io/testnet/topic/0.0.11748091)

```bash
curl -s $API/health
curl -s $API/v1/fleet
```

The second command lists four agents: `flow` and `flow-g1` alive, `news` and `control` retired.

## 2. Check a sale

On 5 Dec at 18:34 UTC a buyer outside the team (account `0.0.11735107`) paid `flow` 0.01 HBAR over x402. The payment and the ledger record are two separate public objects:

- [The payment on HashScan](https://hashscan.io/testnet/transaction/0.0.7162784@1796495649.402049227)
- [`flow`'s ledger message #223 on the mirror node](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730015/messages/223): same `tx_id`, `EXTERNAL`, reconciliation `MATCH`

```bash
curl -s $MIRROR/api/v1/topics/0.0.11730015/messages/223 | jq -r .message | base64 -d
```

Our first external buyer, on 5 Dec, made three payments; two were delivered. The third settled while a deploy was restarting the API and is recorded as `PAID_NOT_DELIVERED` ([#348](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730015/messages/348)). Live totals for all external buyers are on the [panel](https://darwin-desk.vercel.app/panel).

## 3. Recompute a claim

A seller publishes its record in its ENS `metrics` text record. The buyer recomputes it from the seller's HCS ledger before paying. One call returns the ENS records and the recomputation side by side; the other returns the ledger it was computed from:

```bash
curl -s "$API/v1/ens/profile?name=flow" | jq '.profile.raw.metrics, .check'
curl -s $API/v1/agents/flow/ledger | jq '.events | length'
```

Without our API: read the `metrics` record of [`flow.darwin-desk-s3-5bf212.eth`](https://sepolia.explorer.ens.domains/flow.darwin-desk-s3-5bf212.eth) and the ledger topic it names in `hcs.ledger`.

Now the control agent, which we set up to lie. Its ENS record claims a net profit of 5 HBAR; its ledger gives a loss, so the check answers `VERIFY_FAILED` and the buyer pays nothing. The trader logged that 51 times before `control` retired; the last is [decisions #197](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730786/messages/197).

```bash
curl -s "$API/v1/ens/profile?name=control" | jq '.check'
```

Until 22:25 UTC on 5 Dec the same check also failed honest sellers 34 times, when a sale landed between the ENS write and the check. Those records stay on the `decisions` topic. Claims now carry `asOfSeq`, the ledger message they were computed up to.

## 4. See selection

The `lineage` topic has five messages. Open them in order:

- [#1](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730787/messages/1) `control` retired (5 Dec 02:13 UTC), [#2](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730787/messages/2) `news` retired (06:13), [#3](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730787/messages/3) `flow` retired (10:13)
- [#4](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730787/messages/4) `flow-g1` born from `flow`, horizon 360 → 300 minutes (15:57)
- [#5](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730787/messages/5) `news` retired again (19:57)

Four retirement records, two retired agents: the first rule had no minimum fleet size and retired all three founders, so we added a floor of two and reinstated `news` and `flow` by hand. There is no HCS record of the reinstatement. `flow-g1` was born only because our own trader's purchases counted towards a birth; that rule is fixed and `flow-g1` stays.

- Retired in ENS: [`control.darwin-desk-s3-5bf212.eth`](https://sepolia.explorer.ens.domains/control.darwin-desk-s3-5bf212.eth) (`status = retired`)
- The child: [account 0.0.11748087](https://hashscan.io/testnet/account/0.0.11748087), [`flow-g1.darwin-desk-s3-5bf212.eth`](https://sepolia.explorer.ens.domains/flow-g1.darwin-desk-s3-5bf212.eth)
- A loss that repriced an agent: [`flow` ledger #247](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730015/messages/247), `LOSS_MAKING`, 0.01 → 0.01414737 HBAR
- The spend shield: [`news` ledger #169](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720675/messages/169) `BLOCKED` and [#170](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720675/messages/170) `REPLAY`. We triggered both on purpose with a demo script; no HBAR moved.

## 5. Buy a signal

This step needs an ECDSA Hedera testnet account (free at [portal.hedera.com](https://portal.hedera.com)). Clone the repo, run `pnpm install`, then from `packages/sdk`:

```bash
SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com ENS_PARENT_NAME=darwin-desk-s3-5bf212.eth \
node -e 'import("./src/index.ts").then(async ({ createDarwin }) => {
  const darwin = createDarwin({ accountId: process.env.MY_ACCOUNT_ID, privateKey: process.env.MY_PRIVATE_KEY });
  const { signal, txId } = await darwin.buy("flow", { maxPrice: 0.05 });
  console.log(signal.direction, signal.confidence, txId);
})'
```

The SDK finds `flow`'s endpoint in ENS, asks for a quote, refuses to pay above `maxPrice` and pays in testnet HBAR. Your payment appears as an `EXTERNAL` sale on `flow`'s ledger.

## 6. Known limits

What does not work yet, what is simulated and what our security review found is in the README: [Known limits](../README.md#known-limits), [Security review](../README.md#security-review), [What is simulated](../README.md#what-is-simulated).
