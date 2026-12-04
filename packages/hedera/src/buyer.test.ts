import { test } from "node:test";
import assert from "node:assert/strict";
import { PrivateKey } from "@hiero-ledger/sdk";
import { createBuyer } from "./index.ts";

test("createBuyer returns a buyer without touching the network", () => {
  const key = PrivateKey.generateECDSA();
  const buyer = createBuyer(
    { accountId: "0.0.4321", privateKey: key.toStringRaw() },
    { maxTinybarPerPayment: "10000000" },
  );
  assert.equal(typeof buyer.buy, "function");
});
