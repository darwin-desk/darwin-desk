// Mirror node reconciliation wired into HCS `ledger-<agent>` (T16, SPEC.md §5).
// Waits 60 s after settlement, queries Mirror Node once per due intent, transitions
// PENDING/QUOTE_STALE/COST_OVERRUN/UNVERIFIED -> MATCH | MISMATCH | UNVERIFIED,
// appends changed states to HCS, and trips fail-closed on outbound spend on MISMATCH.

import {
  fromAllowedPayers,
  getTransaction,
  hbarReceivedBy,
  publishJson,
  readTopicJson,
  type MirrorTransaction,
} from "@darwin/hedera";
import { LedgerEvent, type LedgerEvent as LedgerEventType, type Reconciliation } from "@darwin/shared";
import { latestByIntent } from "./economics.ts";
import { reconcile, shouldFailClosed, type MirrorObservation } from "./reconcile.ts";
import { setFailClosed, type ShieldState } from "./shield.ts";

export type RunwayHederaClient = Parameters<typeof publishJson>[0];

export const RECONCILE_DELAY_MS = 60_000;

const DUE_STATES: ReadonlySet<Reconciliation> = new Set<Reconciliation>([
  "PENDING",
  "QUOTE_STALE",
  "COST_OVERRUN",
  "UNVERIFIED",
]);

export function isDueForReconciliation(
  event: LedgerEventType,
  nowMs: number,
  delayMs: number = RECONCILE_DELAY_MS,
): boolean {
  if (!event.tx_id) return false;
  if (!DUE_STATES.has(event.reconciliation)) return false;
  const eventMs = Date.parse(event.ts);
  if (!Number.isFinite(eventMs)) return false;
  return nowMs - eventMs >= delayMs;
}

// Inbound sales check HBAR received by the seller account. Outbound costs check
// HBAR that left the agent, less the network fee when the agent paid it: the
// vendor may itself be the fee payer (the treasury sponsors model-call fees),
// so its net receipt would not match.
export function observedAmountForEvent(
  tx: MirrorTransaction,
  event: LedgerEventType,
  agentAccountId: string,
): number {
  if (event.direction === "INBOUND_SALE") return hbarReceivedBy(tx, agentAccountId);
  const agentPaidFee = tx.id.startsWith(`${agentAccountId}-`);
  return -hbarReceivedBy(tx, agentAccountId) - (agentPaidFee ? tx.chargedFeeTinybar / 1e8 : 0);
}

export async function observeTransaction(
  mirrorUrl: string,
  event: LedgerEventType,
  agentAccountId: string,
  getTx: (mirror: string, txId: string) => Promise<MirrorTransaction | null> = getTransaction,
): Promise<MirrorObservation> {
  if (!event.tx_id) return { kind: "not_found" };
  let tx: MirrorTransaction | null;
  try {
    tx = await getTx(mirrorUrl, event.tx_id);
  } catch {
    return { kind: "unreachable" };
  }
  if (tx === null) return { kind: "not_found" };
  if (tx.result !== "SUCCESS") return { kind: "found", amount: 0 };
  return { kind: "found", amount: observedAmountForEvent(tx, event, agentAccountId) };
}

export async function readAllLedgerEvents(mirrorUrl: string, topicId: string, pageSize = 100): Promise<LedgerEventType[]> {
  const events: LedgerEventType[] = [];
  let afterSequence: number | undefined;
  while (true) {
    const page = await readTopicJson(mirrorUrl, topicId, (x) => LedgerEvent.parse(x), {
      afterSequence,
      limit: pageSize,
    });
    for (const msg of fromAllowedPayers(topicId, page)) events.push(msg.value);
    if (page.length < pageSize) break;
    const last = page[page.length - 1];
    if (!last || last.sequenceNumber === afterSequence) break;
    afterSequence = last.sequenceNumber;
  }
  return events;
}

export interface ReconcileLedgerOptions {
  agentAccountId: string;
  ledgerTopicId: string;
  mirrorUrl: string;
  hederaClient?: RunwayHederaClient;
  shieldState?: ShieldState;
  delayMs?: number;
  now?: () => Date;
  /** Dependency injection hooks for pure unit tests. */
  readLedger?: (topicId: string) => Promise<LedgerEventType[]>;
  getTx?: (mirrorUrl: string, txId: string) => Promise<MirrorTransaction | null>;
  publishEvent?: (event: LedgerEventType) => Promise<{ sequenceNumber: number; txId: string }>;
}

export interface ReconcileLedgerResult {
  checked: number;
  updated: LedgerEventType[];
  matched: number;
  mismatched: number;
  unverified: number;
  failClosed: boolean;
  shieldState?: ShieldState;
  publishedTxIds: string[];
}

export async function reconcileAgentLedger(options: ReconcileLedgerOptions): Promise<ReconcileLedgerResult> {
  const now = options.now ?? (() => new Date());
  const nowDate = now();
  const nowMs = nowDate.getTime();
  const delayMs = options.delayMs ?? RECONCILE_DELAY_MS;

  const events = options.readLedger
    ? await options.readLedger(options.ledgerTopicId)
    : await readAllLedgerEvents(options.mirrorUrl, options.ledgerTopicId);

  const latest = latestByIntent(events);
  const due = latest.filter((e) => isDueForReconciliation(e, nowMs, delayMs));
  // One payment settles one intent: a tx already matched (now or in an earlier
  // cycle) cannot MATCH a second intent, or one payment would count as two sales.
  const matchedTxIds = new Set(
    latest.filter((e) => e.reconciliation === "MATCH" && e.tx_id !== null).map((e) => e.tx_id),
  );

  const updated: LedgerEventType[] = [];
  const publishedTxIds: string[] = [];
  let matched = 0;
  let mismatched = 0;
  let unverified = 0;
  let failClosed = options.shieldState?.failClosed ?? false;
  let nextShieldState = options.shieldState;

  for (const event of due) {
    const observation = await observeTransaction(options.mirrorUrl, event, options.agentAccountId, options.getTx);
    let reconciled = reconcile(event, observation);
    if (reconciled.reconciliation === "MATCH" && event.tx_id !== null) {
      if (matchedTxIds.has(event.tx_id)) {
        reconciled = { ...reconciled, reconciliation: "MISMATCH", action_taken: `tx ${event.tx_id} already matched another intent` };
      } else {
        matchedTxIds.add(event.tx_id);
      }
    }

    if (reconciled.reconciliation === "MATCH") matched += 1;
    else if (reconciled.reconciliation === "MISMATCH") mismatched += 1;
    else if (reconciled.reconciliation === "UNVERIFIED") unverified += 1;

    if (shouldFailClosed(reconciled)) {
      failClosed = true;
      if (nextShieldState) nextShieldState = setFailClosed(nextShieldState, true);
    }

    // Do not spam HCS when an already-UNVERIFIED event remains UNVERIFIED; it will be retried next cycle.
    if (reconciled.reconciliation === event.reconciliation) continue;

    const record = LedgerEvent.parse({ ...reconciled, ts: nowDate.toISOString() });
    updated.push(record);

    if (options.publishEvent) {
      const pub = await options.publishEvent(record);
      publishedTxIds.push(pub.txId);
    } else if (options.hederaClient) {
      const pub = await publishJson(options.hederaClient, options.ledgerTopicId, record);
      publishedTxIds.push(pub.txId);
    }
  }

  return {
    checked: due.length,
    updated,
    matched,
    mismatched,
    unverified,
    failClosed,
    ...(nextShieldState ? { shieldState: nextShieldState } : {}),
    publishedTxIds,
  };
}

export function startReconciliationLoop(
  options: ReconcileLedgerOptions & {
    intervalMs?: number;
    onCycle?: (result: ReconcileLedgerResult) => void;
    onError?: (error: unknown) => void;
  },
): { runOnce: () => Promise<ReconcileLedgerResult | null>; stop: () => void } {
  let activeState = options.shieldState;
  const runOnce = async (): Promise<ReconcileLedgerResult | null> => {
    try {
      const result = await reconcileAgentLedger({ ...options, shieldState: activeState });
      if (result.shieldState) activeState = result.shieldState;
      options.onCycle?.(result);
      return result;
    } catch (error) {
      options.onError?.(error);
      return null;
    }
  };
  const timer = setInterval(() => void runOnce(), options.intervalMs ?? RECONCILE_DELAY_MS);
  return {
    runOnce,
    stop: () => clearInterval(timer),
  };
}
