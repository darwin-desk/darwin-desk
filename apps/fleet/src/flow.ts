// Flow signal agent helpers (T09, SPEC.md §3): reads recent mainnet Mirror Node
// transfers on the SaucerSwap V1 SAUCE/WHBAR pool and pairs them with pool
// reserve prices to produce a flow-driven trading signal prompt.

import { MAINNET_MIRROR, SAUCE_WHBAR_POOL, type PricePoint } from "@darwin/hedera";
import { PAIR, type Genome } from "@darwin/shared";
import { SCORING_RULE } from "./signal.ts";

export const SAUCE_TOKEN_MAINNET = "0.0.731861";
export const WHBAR_TOKEN_MAINNET = "0.0.1456986";
const SAUCE_DECIMALS = 6;
const WHBAR_DECIMALS = 8;

export const FLOW_GENOME: Genome = {
  pricePolicy: "demand",
  priceStep: 0.1,
  modelTier: "cheap",
  dataFrequencyMinutes: 15,
  dataSource: "free",
  lowThreshold: 10,
  surplusThreshold: 0.2,
  targetMargin: 0.2,
  horizonMinutes: 360,
  confidenceThreshold: 0.55,
};

export interface MirrorTokenTransfer {
  token_id?: string;
  account?: string;
  amount?: number;
}

export interface MirrorPoolTransaction {
  consensus_timestamp?: string;
  result?: string;
  token_transfers?: MirrorTokenTransfer[];
}

export interface PoolFlowSummary {
  txCount: number;
  /** Positive = traders sending SAUCE into the pool (buying HBAR). */
  netSauceIn: number;
  /** Positive = traders sending WHBAR into the pool (selling HBAR for SAUCE). */
  netWhbarIn: number;
  grossSauceVolume: number;
  grossWhbarVolume: number;
  largestWhbarTransfer: number;
  oldestTs: string | null;
  newestTs: string | null;
}

function consensusToIso(ts: string | undefined): string | null {
  if (!ts) return null;
  const secs = Number(ts.split(".")[0]);
  return Number.isFinite(secs) ? new Date(secs * 1000).toISOString() : null;
}

export function summarizePoolFlow(
  transactions: readonly MirrorPoolTransaction[],
  poolAccountId: string = SAUCE_WHBAR_POOL,
): PoolFlowSummary {
  let txCount = 0;
  let netSauceRaw = 0;
  let netWhbarRaw = 0;
  let grossSauceRaw = 0;
  let grossWhbarRaw = 0;
  let largestWhbarRaw = 0;
  let oldestRaw: string | undefined;
  let newestRaw: string | undefined;

  for (const tx of transactions) {
    if (tx.result && tx.result !== "SUCCESS") continue;
    let touched = false;
    for (const transfer of tx.token_transfers ?? []) {
      if (transfer.account !== poolAccountId || typeof transfer.amount !== "number") continue;
      if (transfer.token_id === SAUCE_TOKEN_MAINNET) {
        netSauceRaw += transfer.amount;
        grossSauceRaw += Math.abs(transfer.amount);
        touched = true;
      } else if (transfer.token_id === WHBAR_TOKEN_MAINNET) {
        netWhbarRaw += transfer.amount;
        grossWhbarRaw += Math.abs(transfer.amount);
        largestWhbarRaw = Math.max(largestWhbarRaw, Math.abs(transfer.amount));
        touched = true;
      }
    }
    if (touched) {
      txCount += 1;
      if (tx.consensus_timestamp) {
        if (!oldestRaw || tx.consensus_timestamp < oldestRaw) oldestRaw = tx.consensus_timestamp;
        if (!newestRaw || tx.consensus_timestamp > newestRaw) newestRaw = tx.consensus_timestamp;
      }
    }
  }

  return {
    txCount,
    netSauceIn: netSauceRaw / 10 ** SAUCE_DECIMALS,
    netWhbarIn: netWhbarRaw / 10 ** WHBAR_DECIMALS,
    grossSauceVolume: grossSauceRaw / 10 ** SAUCE_DECIMALS,
    grossWhbarVolume: grossWhbarRaw / 10 ** WHBAR_DECIMALS,
    largestWhbarTransfer: largestWhbarRaw / 10 ** WHBAR_DECIMALS,
    oldestTs: consensusToIso(oldestRaw),
    newestTs: consensusToIso(newestRaw),
  };
}

export async function fetchPoolTransfers(
  mirrorUrl: string = MAINNET_MIRROR,
  limit = 25,
  poolAccountId: string = SAUCE_WHBAR_POOL,
): Promise<MirrorPoolTransaction[]> {
  const base = mirrorUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/transactions?account.id=${poolAccountId}&limit=${limit}&order=desc`);
  if (!res.ok) throw new Error(`mainnet mirror transfers -> HTTP ${res.status}`);
  const body = (await res.json()) as { transactions?: MirrorPoolTransaction[] };
  return body.transactions ?? [];
}

export function buildFlowPrompt(series: PricePoint[], flow: PoolFlowSummary, genome: Genome): string {
  const prices = series.map((p) => `${p.ts} ${p.saucePerHbar.toFixed(4)}`).join("\n");
  const first = series[0]?.saucePerHbar;
  const last = series[series.length - 1]?.saucePerHbar;
  const pctChange = first && last ? (((last - first) / first) * 100).toFixed(2) : "0.00";

  return `You are the "flow" on-chain order-flow signal agent for the ${PAIR} pair on SaucerSwap.
Hourly SaucerSwap mainnet pool prices, SAUCE per 1 HBAR (higher = HBAR stronger), oldest first (${pctChange}% over window):
${prices}

Recent mainnet SAUCE/WHBAR pool (${SAUCE_WHBAR_POOL}) transfer flow (${flow.txCount} transfers${
    flow.oldestTs && flow.newestTs ? `, ${flow.oldestTs} to ${flow.newestTs}` : ""
  }):
- Net WHBAR into pool: ${flow.netWhbarIn.toFixed(2)} HBAR (positive = HBAR selling pressure; negative = HBAR buying pressure)
- Net SAUCE into pool: ${flow.netSauceIn.toFixed(2)} SAUCE (positive = SAUCE selling / HBAR buying)
- Gross volume: ${flow.grossWhbarVolume.toFixed(2)} HBAR / ${flow.grossSauceVolume.toFixed(2)} SAUCE
- Largest single WHBAR pool transfer: ${flow.largestWhbarTransfer.toFixed(2)} HBAR

Give one signal for HBAR against SAUCE: BUY (HBAR will rise vs SAUCE), SELL (fall) or HOLD.
${SCORING_RULE}
confidence is your probability of being right (0-1). horizonMinutes is how long the signal holds, at most ${genome.horizonMinutes}.
Keep the rationale to one or two sentences based only on the reserve prices and pool flow above.`;
}
