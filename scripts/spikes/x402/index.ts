import express from "express";
import { AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { x402Client } from "@x402/core/client";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { wrapFetchWithPayment, x402HTTPClient } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { ExactHederaScheme as ServerScheme } from "@x402/hedera/exact/server";

const operatorId = process.env.HEDERA_OPERATOR_ID;
const operatorKey = process.env.HEDERA_OPERATOR_KEY;
const facilitatorUrl = process.env.X402_FACILITATOR_URL ?? "https://api.testnet.blocky402.com";
if (!operatorId || !operatorKey) throw new Error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY in .env");

const NETWORK = "hedera:testnet";
const HBAR = "0.0.0";
const PRICE_TINYBARS = "1000000"; // 0.01 HBAR
const PORT = 4021;

// The operator pays; a fresh account plays the seller so payer and payee differ.
const hedera = Client.forTestnet().setOperator(AccountId.fromString(operatorId), PrivateKey.fromStringECDSA(operatorKey));
const sellerKey = PrivateKey.generateECDSA();
const created = await new AccountCreateTransaction().setECDSAKeyWithAlias(sellerKey).setInitialBalance(new Hbar(1)).execute(hedera);
const sellerId = (await created.getReceipt(hedera)).accountId?.toString();
if (!sellerId) throw new Error("seller account was not created");
console.log("seller", sellerId);

const supported = await (await fetch(`${facilitatorUrl}/supported`)).json();
console.log("facilitator", facilitatorUrl, "supports", JSON.stringify(supported).includes(NETWORK) ? NETWORK : "NOT hedera:testnet");

let settledTx: string | undefined;
const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl }))
  .register(NETWORK, new ServerScheme())
  .onAfterSettle(async ({ phase, result }) => {
    settledTx = result.transaction;
    console.log(`settled (${phase}) tx=${result.transaction}`);
  });

const app = express();
app.use(
  paymentMiddleware(
    {
      "GET /signal": {
        accepts: {
          scheme: "exact",
          price: { amount: PRICE_TINYBARS, asset: HBAR },
          network: NETWORK,
          payTo: sellerId,
          extra: { paymentFlow: "upfront" },
        },
        description: "Spike signal",
        mimeType: "application/json",
      },
    },
    resourceServer,
  ),
);
app.get("/signal", (_req, res) => {
  console.log("handler runs; settled before handler:", settledTx !== undefined);
  res.send({ direction: "HOLD", settledTx });
});
const httpServer = app.listen(PORT);

// HBAR is not a default x402 asset, so the client must opt in to it; the cap keeps a buggy quote from draining the payer.
const buyer = x402Client.fromConfig({
  schemes: [
    {
      network: NETWORK,
      client: new ClientScheme(createClientHederaSigner(operatorId, PrivateKey.fromStringECDSA(operatorKey), { network: NETWORK })),
    },
  ],
  spendControls: { allowedAssets: [{ network: NETWORK, asset: HBAR, maxAmountPerPayment: "10000000" }] },
});
const response = await wrapFetchWithPayment(fetch, buyer)(`http://localhost:${PORT}/signal`);
const result = await new x402HTTPClient(buyer).processResponse(response);
console.log("status", response.status, "payment", result.paymentStatus);
console.log("body", JSON.stringify(result.body));
console.log("payment header", JSON.stringify(result.header));
if (settledTx) console.log(`hashscan https://hashscan.io/testnet/transaction/${settledTx}`);

httpServer.close();
hedera.close();
