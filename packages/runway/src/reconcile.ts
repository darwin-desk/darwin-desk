// Reconciliation state machine (SPEC.md §5). The facilitator's settlement tx is
// the primary evidence; the mirror node is only checked once, later. Mirror lag
// or outage is infrastructure trouble, not a ledger error: it stays UNVERIFIED
// and is retried, while a real amount difference is a MISMATCH.

import type { LedgerEvent, Reconciliation } from "@darwin/shared";
import { amountsEqual } from "./ledger.ts";

export type MirrorObservation =
  | { kind: "found"; amount: number }
  | { kind: "not_found" }
  | { kind: "unreachable" };

const RECONCILABLE: readonly Reconciliation[] = ["PENDING", "QUOTE_STALE", "COST_OVERRUN", "UNVERIFIED"];

export function reconcile(event: LedgerEvent, observation: MirrorObservation): LedgerEvent {
  if (!RECONCILABLE.includes(event.reconciliation)) return { ...event };
  const next: Reconciliation =
    observation.kind === "found"
      ? amountsEqual(observation.amount, event.settled)
        ? "MATCH"
        : "MISMATCH"
      : "UNVERIFIED";
  // Leaving QUOTE_STALE or COST_OVERRUN must not erase why the event was flagged.
  const actionTaken =
    event.reconciliation === "QUOTE_STALE" || event.reconciliation === "COST_OVERRUN"
      ? `${event.reconciliation}; ${event.action_taken ?? ""}`.replace(/; $/, "")
      : event.action_taken;
  const result: LedgerEvent = { ...event, reconciliation: next };
  if (actionTaken !== undefined) result.action_taken = actionTaken;
  return result;
}

export function shouldFailClosed(event: LedgerEvent): boolean {
  return event.reconciliation === "MISMATCH";
}
