import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeReserves, longZeroAddress, priceFromReserves } from "./market.ts";

test("long-zero EVM address of the SAUCE/WHBAR pool", () => {
  assert.equal(longZeroAddress("0.0.1461945"), "0x0000000000000000000000000000000000164eb9");
});

test("decodes getReserves and prices SAUCE in HBAR", () => {
  const word = (n: bigint) => n.toString(16).padStart(64, "0");
  const result = `0x${word(33662286193890n)}${word(512962157613784n)}${word(1796342000n)}`;
  const { sauce, whbar } = decodeReserves(result);
  assert.equal(sauce, 33662286193890n);
  assert.equal(whbar, 512962157613784n);
  const price = priceFromReserves(sauce, whbar);
  assert.ok(Math.abs(price.saucePerHbar - 6.5623) < 1e-3);
  assert.ok(Math.abs(price.hbarPerSauce - 0.152385) < 1e-5);
});

test("rejects a short result and empty reserves", () => {
  assert.throws(() => decodeReserves("0x00"));
  assert.throws(() => priceFromReserves(0n, 1n));
});
