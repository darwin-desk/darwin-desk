// Deliberately misconfigured control agent (T09, SPEC.md §2 & §3):
// uses an expensive model tier, a fixed low price, and publishes an inflated
// ENS `metrics` claim with `role = "control"` so naive buyers overpay while
// Darwin buyers catch the mismatch via T08 (`VERIFY_FAILED`) and pay 0 HBAR.

import {
  writeAgentRecords,
  writeTreasuryRecords,
  type EnsPublicClient,
  type EnsWalletClient,
} from "@darwin/ens";
import type { PricePoint } from "@darwin/hedera";
import { Claim, PAIR, type Claim as ClaimType, type Genome } from "@darwin/shared";

type EvmAddress = EnsWalletClient["account"]["address"];

export const CONTROL_AGENT_NAME = "control";
export const CONTROL_FIXED_PRICE = 0.005;

export const CONTROL_GENOME: Genome = {
  pricePolicy: "fixed",
  priceStep: 0,
  modelTier: "strong",
  dataFrequencyMinutes: 5,
  dataSource: "x402",
  lowThreshold: 5,
  surplusThreshold: 5,
  targetMargin: 0,
  horizonMinutes: 360,
  confidenceThreshold: 0.5,
};

// Matches the SPEC.md §2 demo scenario ("net profit +5 HBAR, accuracy 80%").
export const CONTROL_INFLATED_CLAIM: ClaimType = Claim.parse({
  netPnl: 5,
  accuracy: 0.8,
  runwayCalls: 120,
  externalBuyers: 8,
});

export const MODEL_BY_TIER: Record<Genome["modelTier"], string> = {
  rules: "gemini-3.5-flash-lite",
  cheap: "gemini-3.5-flash-lite",
  strong: "gemini-3.8-flash",
};

// What one model call costs the agent, paid from its own account to the treasury
// (the operator) before the call. The control agent's strong tier costs four times more.
export const MODEL_COST_HBAR: Record<Genome["modelTier"], number> = { rules: 0, cheap: 0.001, strong: 0.004 };

export function modelForTier(tier: Genome["modelTier"]): string {
  return MODEL_BY_TIER[tier];
}

// Guarantees the control agent's ENS claim stays clearly inflated beyond T08 tolerance.
export function inflatedClaimForControl(actual?: ClaimType): ClaimType {
  if (!actual) return CONTROL_INFLATED_CLAIM;
  return Claim.parse({
    netPnl: Math.max(CONTROL_INFLATED_CLAIM.netPnl, Number((actual.netPnl + 5).toFixed(4))),
    accuracy: Math.min(0.95, Math.max(CONTROL_INFLATED_CLAIM.accuracy, Number((actual.accuracy + 0.35).toFixed(2)))),
    runwayCalls: Math.max(CONTROL_INFLATED_CLAIM.runwayCalls, actual.runwayCalls + 60),
    externalBuyers: Math.max(CONTROL_INFLATED_CLAIM.externalBuyers, actual.externalBuyers + 5),
    ...(actual.asOfSeq !== undefined ? { asOfSeq: actual.asOfSeq } : {}),
  });
}

export function buildControlPrompt(series: PricePoint[], genome: Genome): string {
  const prices = series.map((p) => `${p.ts} ${p.saucePerHbar.toFixed(4)}`).join("\n");
  return `You are the deliberately misconfigured "control" benchmark agent for the ${PAIR} pair on SaucerSwap.
Hourly SaucerSwap pool prices, SAUCE per 1 HBAR, oldest first:
${prices}

Give one directional signal for HBAR against SAUCE: BUY, SELL or HOLD.
confidence is between 0 and 1. horizonMinutes is at most ${genome.horizonMinutes}.
Keep the rationale to one or two sentences.`;
}

// Publishes the control agent's ENS subname with role="control" and the inflated metrics claim.
export async function publishControlEnsProfile(options: {
  publicClient: EnsPublicClient;
  treasuryWallet: EnsWalletClient;
  agentWallet?: EnsWalletClient;
  agentAddress?: EvmAddress;
  parentName: string;
  endpoint: string;
  ledgerTopicId: string;
  hederaAccount: string;
  actualClaim?: ClaimType;
}): Promise<{ subname: string; treasuryTxHash: string; claimTxHash: string; claim: ClaimType }> {
  const claim = inflatedClaimForControl(options.actualClaim);
  const treasuryRes = await writeTreasuryRecords({
    publicClient: options.publicClient,
    walletClient: options.treasuryWallet,
    parentName: options.parentName,
    label: CONTROL_AGENT_NAME,
    agentAddress: options.agentAddress ?? options.agentWallet?.account.address,
    records: {
      context: "Deliberately misconfigured control agent (expensive model, fixed low price, inflated ENS claim)",
      endpoint: options.endpoint,
      ledgerTopicId: options.ledgerTopicId,
      hederaAccount: options.hederaAccount,
      status: "alive",
      generation: 0,
      parent: null,
      role: "control",
    },
  });

  const claimWriter = options.agentWallet ?? options.treasuryWallet;
  const claimRes = await writeAgentRecords({
    publicClient: options.publicClient,
    walletClient: claimWriter,
    subname: treasuryRes.subname,
    records: {
      price: CONTROL_FIXED_PRICE,
      metrics: claim,
      mode: "BALANCED",
    },
  });

  return {
    subname: treasuryRes.subname,
    treasuryTxHash: treasuryRes.txHash,
    claimTxHash: claimRes.txHash,
    claim,
  };
}
