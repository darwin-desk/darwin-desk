// Fresh check, paid once per signal (SPEC.md §5 says per sale; see FRESH_CHECK_REUSE_MS).
// After the buyer's payment settles and before the signal is delivered, a seller agent
// that is not in SURVIVAL buys HBAR/USD from hbar402 over x402 with its own Hedera
// account, behind the spend shield. The check never stops a sale: the buyer has already
// paid, and withholding the signal would be PAID_NOT_DELIVERED.

import { createBuyer, getBalanceHbar } from "@darwin/hedera";
import {
  averageCostPerCall,
  buildBlockedCostEvent,
  buildCostEvent,
  checkSpend,
  initialShieldState,
  readAllLedgerEvents,
  recordSpend,
  runwayCalls,
  type ShieldPolicy,
  type ShieldState,
} from "@darwin/runway";
import type { LedgerEvent } from "@darwin/shared";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import type { FleetAgent } from "./fleet.ts";
import { hbarToTinybars } from "./pricing.ts";

export const FRESH_CHECK_URL = "https://hbar402.vercel.app/api/v1/hbar-spot";
export const FRESH_CHECK_ACTION = "fresh check hbar402 hbar-spot";
export const FRESH_CHECK_TIMEOUT_ACTION = "fresh check hbar402 (timeout after payment)";
// Before the payment goes out (the quote and the unpaid 402), a slow hbar402 only
// costs the check, so it is cut short to keep the buyer's delivery quick.
export const FRESH_CHECK_QUOTE_TIMEOUT_MS = 5_000;
// Once the signed payment is sent, hbar402 answers only after the facilitator settles
// on chain; the first live check (5 Dec, 20:06 UTC) settled 5.1 s in, just past a
// single 5 s limit, and left a paid check without its tx id. Waiting longer costs
// delivery time but keeps the settled payment provable.
export const FRESH_CHECK_SETTLE_TIMEOUT_MS = 15_000;
// A signal is stale once HBAR/USD has moved more than 3% from its reference price:
// signals run for a 15 min horizon, and HBAR rarely moves 3% in that time, so a
// move this large means the market the signal read is gone.
export const STALE_MOVE = 0.03;
// Later sales of the same signal reuse its paid check for this long. Paying hbar402
// 0.01 HBAR on every 0.01 HBAR sale doubled the cost of a sale and priced flow out of
// an external buyer's catalogue; HBAR/USD rarely moves 3% in five minutes.
export const FRESH_CHECK_REUSE_MS = 5 * 60_000;

export interface FreshCheckOutcome {
  status: "skipped" | "blocked" | "unavailable" | "fresh" | "stale" | "reused";
  stale: boolean;
  /** HBAR this sale's check settled; 0 when nothing was paid, a reused check included. */
  marginalCost: number;
  /** The check's settlement tx: this sale's, or for "reused" the sale that paid it. */
  txId?: string;
}

export interface FreshCheckDeps {
  policy: ShieldPolicy;
  runwayCalls: (agent: FleetAgent) => Promise<number>;
  /** The unpaid 402: what hbar402 asks for, in HBAR, and to whom. */
  quote: (signal: AbortSignal) => Promise<{ amount: number; payTo: string }>;
  /**
   * Pays at most `amount` from the agent's own account; usd is undefined when the body
   * has none. onSent fires once the signed payment is about to be sent.
   */
  pay: (
    agent: FleetAgent,
    amount: number,
    signal: AbortSignal,
    onSent: () => void,
  ) => Promise<{ txId: string | undefined; usd: number | undefined }>;
  publish: (agent: FleetAgent, event: LedgerEvent) => Promise<void>;
  now: () => Date;
}

export type FreshCheck = (agent: FleetAgent, signalHash: string, saleTxId: string) => Promise<FreshCheckOutcome>;

export function createFreshCheck(deps: FreshCheckDeps): FreshCheck {
  // Held in this process only: the fleet process keeps its own shield state, so
  // each process's daily limit is counted separately.
  const shields = new Map<string, ShieldState>();
  // The reference price of each agent's current signal is the one its first sale
  // paid for: a signal carries no HBAR/USD of its own, so that first sale is never stale.
  const references = new Map<string, { hash: string; usd: number }>();
  // Each agent's latest paid check, by signal. Concurrent sales of one signal wait for the
  // same check instead of each paying; a failed check (null) is retried by the next sale.
  const lastChecks = new Map<string, { hash: string; at: number; paid: Promise<{ stale: boolean; txId: string } | null> }>();

  const check: FreshCheck = async (agent, signalHash, saleTxId) => {
    const { record } = agent;
    const ts = deps.now().toISOString();
    const day = ts.slice(0, 10);
    const intentId = `fresh_${saleTxId}`;
    const controller = new AbortController();
    const abort = controller.signal;
    const timeoutAfter = (ms: number) =>
      setTimeout(() => controller.abort(new Error(`hbar402 timed out after ${ms} ms`)), ms);
    let timer = timeoutAfter(FRESH_CHECK_QUOTE_TIMEOUT_MS);
    let marginalCost = 0;
    let sent = false;
    let unverified: LedgerEvent | null = null;
    try {
      const [runway, quote] = await Promise.all([deps.runwayCalls(agent), deps.quote(abort)]);
      const request = { intentId, vendor: quote.payTo, amount: quote.amount, expectedBenefit: record.price };
      const state = shields.get(record.name) ?? initialShieldState(day);
      const verdict = checkSpend(deps.policy, state, request, day);
      const common = {
        intentId,
        agent: record.ensName,
        vendor: quote.payTo,
        estimated: quote.amount,
        cap: deps.policy.perCallLimit,
        runwayCalls: runway,
        mode: record.mode,
        ts,
      };
      if (verdict.decision !== "ALLOW") {
        const reason = verdict.decision === "BLOCK" ? verdict.reason : "REPLAY";
        await deps.publish(agent, buildBlockedCostEvent({ ...common, outcome: verdict.decision === "REPLAY" ? "REPLAY" : "BLOCKED", reason }));
        return { status: "blocked", stale: false, marginalCost: 0 };
      }
      // Counted before paying: a payment that times out may still have settled.
      shields.set(record.name, recordSpend(state, request, day));
      // Prepared now, published only if the call fails after the payment went out: it
      // may have settled, so the cost is counted (no tx id, never reconciled).
      unverified = {
        ...buildCostEvent({ ...common, settled: quote.amount, txId: "-", actionTaken: FRESH_CHECK_TIMEOUT_ACTION }),
        tx_id: null,
        reconciliation: "UNVERIFIED",
      };
      const paid = await deps.pay(agent, quote.amount, abort, () => {
        sent = true;
        clearTimeout(timer);
        timer = timeoutAfter(FRESH_CHECK_SETTLE_TIMEOUT_MS);
      });
      if (paid.txId === undefined) throw new Error("hbar402 did not settle");
      marginalCost = quote.amount;
      await deps.publish(agent, buildCostEvent({ ...common, settled: quote.amount, txId: paid.txId, actionTaken: FRESH_CHECK_ACTION }));
      if (paid.usd === undefined) throw new Error("hbar402 answered without a usd price");
      const reference = references.get(record.name);
      if (reference?.hash !== signalHash) {
        references.set(record.name, { hash: signalHash, usd: paid.usd });
        return { status: "fresh", stale: false, marginalCost, txId: paid.txId };
      }
      const stale = Math.abs(paid.usd / reference.usd - 1) > STALE_MOVE;
      return { status: stale ? "stale" : "fresh", stale, marginalCost, txId: paid.txId };
    } catch (error) {
      console.warn(`[fresh check ${record.name}] unavailable:`, error instanceof Error ? error.message : error);
      if (sent && marginalCost === 0 && unverified !== null) {
        marginalCost = unverified.settled;
        await deps.publish(agent, unverified).catch((publishError: unknown) =>
          console.error(`[fresh check ${record.name}] cost not recorded:`, publishError instanceof Error ? publishError.message : publishError),
        );
      }
      return { status: "unavailable", stale: false, marginalCost };
    } finally {
      clearTimeout(timer);
    }
  };

  return async (agent, signalHash, saleTxId) => {
    const { record } = agent;
    if (record.mode === "SURVIVAL") return { status: "skipped", stale: false, marginalCost: 0 };
    const at = deps.now().getTime();
    for (;;) {
      const last = lastChecks.get(record.name);
      if (last?.hash !== signalHash || at - last.at >= FRESH_CHECK_REUSE_MS) break;
      const paid = await last.paid;
      if (paid !== null) return { status: "reused", stale: paid.stale, marginalCost: 0, txId: paid.txId };
      // That check failed; unless another sale has started a new one meanwhile, this sale pays.
      if (lastChecks.get(record.name) === last) break;
    }
    const outcome = check(agent, signalHash, saleTxId);
    lastChecks.set(record.name, {
      hash: signalHash,
      at,
      paid: outcome.then((o) => (o.txId !== undefined ? { stale: o.stale, txId: o.txId } : null)),
    });
    return outcome;
  };
}

// The live hbar402 wiring for server.ts; the mirror gives the agent's real runway.
export function hbar402Deps(mirrorUrl: string): Pick<FreshCheckDeps, "runwayCalls" | "quote" | "pay"> {
  return {
    async runwayCalls(agent) {
      const [balance, events] = await Promise.all([
        getBalanceHbar(mirrorUrl, agent.keys.accountId),
        readAllLedgerEvents(mirrorUrl, agent.ledgerTopicId),
      ]);
      return runwayCalls(balance, averageCostPerCall(events));
    },
    async quote(signal) {
      const res = await fetch(FRESH_CHECK_URL, { signal });
      const header = res.headers.get("payment-required");
      if (res.status !== 402 || header === null) throw new Error(`hbar402 answered HTTP ${res.status} without a 402`);
      const hbar = decodePaymentRequiredHeader(header).accepts.find((a) => a.network === "hedera:testnet" && a.asset === "0.0.0");
      if (hbar === undefined) throw new Error("hbar402 offers no HBAR payment");
      return { amount: Number(hbar.amount) / 1e8, payTo: hbar.payTo };
    },
    async pay(agent, amount, signal, onSent) {
      const buyer = createBuyer(agent.keys, { maxTinybarPerPayment: hbarToTinybars(amount), onPaymentCreated: onSent });
      const purchase = await buyer.buy<{ usd?: unknown }>(FRESH_CHECK_URL, { signal });
      const usd = purchase.body?.usd;
      return { txId: purchase.txId, usd: typeof usd === "number" && usd > 0 ? usd : undefined };
    },
  };
}
