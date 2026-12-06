// One-command purchase for a buyer outside the team: discovers the seller through ENS, refuses a
// quote above the cap, pays over x402 on Hedera testnet and prints where to check the payment.
//   MY_ACCOUNT_ID=0.0.x MY_PRIVATE_KEY=0x... node packages/sdk/src/buy.ts [agent] [maxPriceHbar]
// Never prints the key.

import { createDarwin, PriceAboveMax } from "./index.ts";

const [agent = "flow", cap = "0.05"] = process.argv.slice(2);
const accountId = process.env.MY_ACCOUNT_ID;
const privateKey = process.env.MY_PRIVATE_KEY;
if (!accountId || !privateKey) {
  console.error("Set MY_ACCOUNT_ID and MY_PRIVATE_KEY to an ECDSA Hedera testnet account (free at portal.hedera.com).");
  process.exit(1);
}
// Public defaults, so two variables are enough; both can still be overridden.
process.env.SEPOLIA_RPC_URL ??= "https://ethereum-sepolia-rpc.publicnode.com";
process.env.ENS_PARENT_NAME ??= "darwin-desk-s3-5bf212.eth";

try {
  const { signal, txId, price, endpoint } = await createDarwin({ accountId, privateKey }).buy(agent, {
    maxPrice: Number(cap),
  });
  console.log(`bought from ${agent} (${endpoint}) for ${price} HBAR`);
  console.log(`signal: ${signal.direction}, confidence ${signal.confidence}`);
  if (txId) console.log(`payment: https://hashscan.io/testnet/transaction/${txId}`);
  console.log(`the sale appears as EXTERNAL on the seller's ledger: ${endpoint}/v1/ens/profile?name=${agent}`);
} catch (error) {
  if (!(error instanceof PriceAboveMax)) throw error;
  console.error(`not bought: ${agent} quotes ${error.quoted} HBAR, above your cap of ${error.maxPrice} HBAR. Nothing was paid.`);
  process.exit(1);
}
