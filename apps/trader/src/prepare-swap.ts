// Prepare and verify a Hedera testnet account for SaucerSwap V2 swaps.
// Safe to run locally or on the server: never touches fleet.json, ENS or HCS.
//
// Usage:
//   pnpm --filter @darwin/trader prepare-swap -- --fund-to 15 --verify-swap 0.1
//   pnpm --filter @darwin/trader prepare-swap -- --use-operator --verify-swap 0.1 --roundtrip

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHederaClient, readHederaEnv } from "@darwin/hedera";
import { AccountId, Hbar, TransferTransaction } from "@hiero-ledger/sdk";
import {
  ensureSauceAssociated,
  executeSwap,
  fetchAccountSwapStatus,
  quoteSwap,
  quoteSwapForProposal,
  SAUCERSWAP_TESTNET,
} from "./saucerswap.ts";

const HASHSCAN = "https://hashscan.io/testnet";
const SLIPPAGE_BPS = 200;

function readFlag(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  const next = args[index + 1];
  return next !== undefined && !next.startsWith("--") ? next : "";
}

function toMirrorTxId(txId: string): string {
  return txId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
}

async function waitForSauceDelta(
  mirrorUrl: string,
  accountId: string,
  beforeRaw: bigint,
  direction: "up" | "down",
): Promise<bigint | null> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 30_000) {
    const status = await fetchAccountSwapStatus(mirrorUrl, accountId);
    const delta = status.sauceBalanceRaw - beforeRaw;
    if ((direction === "up" && delta > 0n) || (direction === "down" && delta < 0n)) {
      return delta;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function fetchTxFee(mirrorUrl: string, txId: string): Promise<number | null> {
  const base = mirrorUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/transactions/${toMirrorTxId(txId)}`);
  if (!res.ok) return null;
  const body = (await res.json()) as { transactions?: { charged_tx_fee?: number }[] };
  return body.transactions?.[0]?.charged_tx_fee ?? null;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();

  const useOperator = args.includes("--use-operator");
  const roundtrip = args.includes("--roundtrip");
  const fundToRaw = readFlag(args, "--fund-to");
  const verifySwapRaw = readFlag(args, "--verify-swap");
  const accountFileArg = readFlag(args, "--account-file");

  const hederaEnv = readHederaEnv();
  const root = resolve(import.meta.dirname, "../../..");
  const accountFile = accountFileArg ? resolve(accountFileArg) : join(root, "data", "trader.json");

  let targetAccountId: string;
  let targetPrivateKey: string;
  if (useOperator) {
    targetAccountId = hederaEnv.operatorId;
    targetPrivateKey = hederaEnv.operatorKey;
  } else {
    const raw = JSON.parse(await readFile(accountFile, "utf8")) as Record<string, unknown>;
    if (typeof raw.accountId !== "string" || typeof raw.privateKey !== "string") {
      throw new Error(`${accountFile}: expected { accountId, privateKey }`);
    }
    targetAccountId = raw.accountId;
    targetPrivateKey = raw.privateKey;
  }

  const operatorClient = createHederaClient(hederaEnv);
  const targetClient = useOperator
    ? operatorClient
    : createHederaClient({
        operatorId: targetAccountId,
        operatorKey: targetPrivateKey,
        mirrorUrl: hederaEnv.mirrorUrl,
      });

  try {
    let status = await fetchAccountSwapStatus(hederaEnv.mirrorUrl, targetAccountId);
    console.log(
      `account ${targetAccountId} (${status.evmAddress}): ` +
        `HBAR=${(Number(status.hbarTinybars) / 1e8).toFixed(4)}, ` +
        `SAUCE associated=${status.sauceAssociated}, ` +
        `SAUCE=${(Number(status.sauceBalanceRaw) / 1e6).toFixed(6)}`,
    );

    if (fundToRaw !== undefined && fundToRaw !== "" && !useOperator) {
      const targetHbar = Number(fundToRaw);
      if (!Number.isFinite(targetHbar) || targetHbar <= 0) {
        throw new Error(`invalid --fund-to value: ${fundToRaw}`);
      }
      const targetTinybars = BigInt(Math.round(targetHbar * 1e8));
      if (status.hbarTinybars < targetTinybars) {
        const deficit = targetTinybars - status.hbarTinybars;
        const tx = await new TransferTransaction()
          .addHbarTransfer(AccountId.fromString(hederaEnv.operatorId), Hbar.fromTinybars(-Number(deficit)))
          .addHbarTransfer(AccountId.fromString(targetAccountId), Hbar.fromTinybars(Number(deficit)))
          .execute(operatorClient);
        await tx.getReceipt(operatorClient);
        console.log(
          `funded ${(Number(deficit) / 1e8).toFixed(4)} HBAR -> ${targetAccountId}: ` +
            `${HASHSCAN}/transaction/${tx.transactionId.toString()}`,
        );
        // Refresh status after funding (optimistically reflect deficit if mirror lags).
        status = { ...status, hbarTinybars: status.hbarTinybars + deficit };
      } else {
        console.log(`balance already >= ${targetHbar} HBAR; no top-up needed`);
      }
    }

    const assoc = await ensureSauceAssociated({
      client: targetClient,
      mirrorUrl: hederaEnv.mirrorUrl,
      accountId: targetAccountId,
    });
    if (assoc.alreadyAssociated) {
      console.log(`SAUCE (${SAUCERSWAP_TESTNET.sauceToken}) already associated with ${targetAccountId}`);
    } else if (assoc.txId) {
      console.log(`associated SAUCE (${SAUCERSWAP_TESTNET.sauceToken}): ${HASHSCAN}/transaction/${assoc.txId}`);
    }

    if (verifySwapRaw === undefined) return;

    const swapHbar = verifySwapRaw === "" ? 0.1 : Number(verifySwapRaw);
    if (!Number.isFinite(swapHbar) || swapHbar <= 0) {
      throw new Error(`invalid --verify-swap value: ${verifySwapRaw}`);
    }

    const quoted = await quoteSwapForProposal({
      mirrorUrl: hederaEnv.mirrorUrl,
      direction: "HBAR_TO_SAUCE",
      amountHbar: swapHbar,
      slippageBps: SLIPPAGE_BPS,
      accountStatus: status,
    });
    if (!quoted.ok) {
      throw new Error(`cannot quote HBAR_TO_SAUCE: ${quoted.reason} (${quoted.detail})`);
    }
    console.log(
      `quote HBAR_TO_SAUCE: ${swapHbar} HBAR -> ${(Number(quoted.quote.expectedOutRaw) / 1e6).toFixed(6)} SAUCE ` +
        `(min ${(Number(quoted.quote.amountOutMinimumRaw) / 1e6).toFixed(6)} SAUCE, slippage ${SLIPPAGE_BPS} bps)`,
    );

    const sauceBefore = status.sauceBalanceRaw;
    const swap = await executeSwap({
      client: targetClient,
      mirrorUrl: hederaEnv.mirrorUrl,
      operatorId: targetAccountId,
      quote: quoted.quote,
    });
    const delta = await waitForSauceDelta(hederaEnv.mirrorUrl, targetAccountId, sauceBefore, "up");
    const fee = await fetchTxFee(hederaEnv.mirrorUrl, swap.txId);
    console.log(
      `swap HBAR_TO_SAUCE OK: tx=${swap.txId} (${HASHSCAN}/transaction/${swap.txId}) ` +
        `out=${swap.amountOutRaw !== null ? (Number(swap.amountOutRaw) / 1e6).toFixed(6) : "unknown"} SAUCE ` +
        `mirrorDelta=${delta !== null ? `+${(Number(delta) / 1e6).toFixed(6)}` : "pending"} SAUCE ` +
        `gasUsed=${swap.gasUsed ?? "unknown"} fee=${fee !== null ? `${(fee / 1e8).toFixed(6)} HBAR` : "unknown"}`,
    );

    if (!roundtrip) return;

    const sellSauceRaw = swap.amountOutRaw && swap.amountOutRaw > 1n ? swap.amountOutRaw / 2n : 1_000_000n;
    const sellQuote = await quoteSwap({
      mirrorUrl: hederaEnv.mirrorUrl,
      direction: "SAUCE_TO_HBAR",
      amountInRaw: sellSauceRaw,
      slippageBps: SLIPPAGE_BPS,
    });
    console.log(
      `quote SAUCE_TO_HBAR: ${(Number(sellSauceRaw) / 1e6).toFixed(6)} SAUCE -> ` +
        `${(Number(sellQuote.expectedOutRaw) / 1e8).toFixed(6)} HBAR ` +
        `(min ${(Number(sellQuote.amountOutMinimumRaw) / 1e8).toFixed(6)} HBAR)`,
    );

    const beforeSell = (await fetchAccountSwapStatus(hederaEnv.mirrorUrl, targetAccountId)).sauceBalanceRaw;
    const sellSwap = await executeSwap({
      client: targetClient,
      mirrorUrl: hederaEnv.mirrorUrl,
      operatorId: targetAccountId,
      quote: sellQuote,
    });
    const sellDelta = await waitForSauceDelta(hederaEnv.mirrorUrl, targetAccountId, beforeSell, "down");
    const sellFee = await fetchTxFee(hederaEnv.mirrorUrl, sellSwap.txId);
    console.log(
      `swap SAUCE_TO_HBAR OK: tx=${sellSwap.txId} (${HASHSCAN}/transaction/${sellSwap.txId}) ` +
        `out=${sellSwap.amountOutRaw !== null ? (Number(sellSwap.amountOutRaw) / 1e8).toFixed(6) : "unknown"} HBAR ` +
        `mirrorDelta=${sellDelta !== null ? `${(Number(sellDelta) / 1e6).toFixed(6)}` : "pending"} SAUCE ` +
        `gasUsed=${sellSwap.gasUsed ?? "unknown"} fee=${sellFee !== null ? `${(sellFee / 1e8).toFixed(6)} HBAR` : "unknown"}`,
    );
  } finally {
    if (!useOperator) targetClient.close();
    operatorClient.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`prepare-swap failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
