// The fleet's spend shield policy, kept free of env and network so the fleet loop
// and scripts/shield-demo.ts check spends against the same rules.

import { buildBlockedCostEvent, checkSpend, initialShieldState, type ShieldPolicy } from "@darwin/runway";
import type { LedgerEvent, Mode } from "@darwin/shared";

// hbar402's revenue account: the seller API pays it for the per-sale fresh check.
export const HBAR402_PAY_TO = "0.0.9841120";

// Outbound spend goes to two payees only: model calls to the treasury (fleet) and the
// per-sale fresh check to hbar402 (seller API). Each process keeps its own shield state.
export function fleetShieldPolicy(treasury: string): ShieldPolicy {
  return { perCallLimit: 0.01, dailyLimit: 2, allowedVendors: [treasury, HBAR402_PAY_TO] };
}

export interface ShieldDemoInput {
  treasury: string;
  agent: string; // ENS name, as on the agent's other ledger events
  ledger: readonly LedgerEvent[]; // the agent's HCS ledger, oldest first
  blockIntentId: string;
  runwayCalls: number;
  mode: Mode;
  ts: string;
}

// One deliberately refused spend of each kind, labelled "demo:". The live limits sit far
// above real model costs, so the fleet never trips them on its own.
export function buildShieldDemoEvents(input: ShieldDemoInput): { block: LedgerEvent; replay: LedgerEvent } {
  const policy = fleetShieldPolicy(input.treasury);
  const day = input.ts.slice(0, 10);
  // Replay protection from the HCS ledger, not process memory: every model call that settled.
  const paid = input.ledger.filter(
    (e) => e.direction === "OUTBOUND_COST" && e.intent_id.startsWith("model_") && e.tx_id !== null && e.settled > 0,
  );
  const original = paid.at(-1);
  if (!original) throw new Error(`no paid model call on the ${input.agent} ledger to replay`);
  const state = { ...initialShieldState(day), seenIntents: paid.map((e) => e.intent_id) };
  const common = { agent: input.agent, runwayCalls: input.runwayCalls, mode: input.mode, ts: input.ts };

  const amount = policy.perCallLimit * 5;
  const blockVerdict = checkSpend(
    policy,
    state,
    { intentId: input.blockIntentId, vendor: input.treasury, amount, expectedBenefit: amount },
    day,
  );
  if (blockVerdict.decision !== "BLOCK") throw new Error(`expected BLOCK, shield said ${blockVerdict.decision}`);

  const replayVerdict = checkSpend(
    policy,
    state,
    { intentId: original.intent_id, vendor: original.counterparty, amount: original.settled, expectedBenefit: original.settled },
    day,
  );
  if (replayVerdict.decision !== "REPLAY") throw new Error(`expected REPLAY, shield said ${replayVerdict.decision}`);

  return {
    block: buildBlockedCostEvent({
      ...common,
      intentId: input.blockIntentId,
      vendor: input.treasury,
      estimated: amount,
      cap: policy.perCallLimit,
      outcome: "BLOCKED",
      reason: `demo: ${blockVerdict.reason} (${amount} HBAR > ${policy.perCallLimit} HBAR per call)`,
    }),
    // Its own intent id: ledger readers keep the latest event per intent_id, and a
    // REPLAY under the original id would hide that call's settled cost.
    replay: buildBlockedCostEvent({
      ...common,
      intentId: `demo_replay_${original.intent_id}`,
      vendor: original.counterparty,
      estimated: original.settled,
      cap: original.settled,
      outcome: "REPLAY",
      reason: `demo: REPLAY of ${original.intent_id} (already paid in ${original.tx_id})`,
    }),
  };
}
