// Claim verification helper (SPEC.md §2, §4.2 steps 1-3, §6): recomputes a
// seller's ENS `metrics` claim from its HCS `ledger-<agent>` topic and logs
// `VERIFY_FAILED` to the HCS `decisions` topic on mismatch beyond tolerance.

import { randomUUID } from "node:crypto";
import { fromAllowedPayers, publishJson, readTopicJson, type TopicMessage } from "@darwin/hedera";
import { summarize, UNCOUNTED } from "@darwin/runway";
import {
  Claim,
  ClaimCheck,
  LedgerEvent,
  SignalDirection,
  TraderDecision,
  isCorrect,
  type Claim as ClaimType,
  type ClaimCheck as ClaimCheckType,
  type LedgerEvent as LedgerEventType,
  type TraderDecision as TraderDecisionType,
} from "@darwin/shared";
import { listLiveAgents, readAgentProfile, readAgentProfileByName, type EnsPublicClient } from "./client.ts";
import type { EnsAgentProfile } from "./records.ts";

export type HederaClient = Parameters<typeof publishJson>[0];

export const DEFAULT_CLAIM_TOLERANCE = 0.05;
// How much of the ledger a pinned claim may leave out, timed from the first message
// after asOfSeq: enough for ens-sync's minute and a Sepolia confirmation, too short
// for a seller to keep pointing at an older, better-looking moment.
export const MAX_CLAIM_LAG_MS = 10 * 60_000;

export const ZERO_CLAIM: ClaimType = {
  netPnl: 0,
  accuracy: 0,
  runwayCalls: 0,
  externalBuyers: 0,
};

export interface ResolutionSample {
  agent?: string;
  direction?: string;
  change?: number;
  correct?: boolean;
  hit?: boolean;
  brier?: number;
}

export interface RecomputeClaimOptions {
  resolutions?: readonly ResolutionSample[];
  runwayCallsOverride?: number;
}

export function recomputeClaim(events: LedgerEventType[], options?: RecomputeClaimOptions): ClaimType {
  const summary = summarize(events);

  const externalBuyers = new Set<string>();
  let latestRunwayCalls = 0;
  for (const event of events) {
    // Only costs carry the agent's runway; sales and reprice markers write 0, and
    // taking the last event of any kind made the claim flip between readers.
    // Blocked and replayed costs carry the real runway, so they count here.
    if (event.direction === "OUTBOUND_COST") latestRunwayCalls = event.runway_calls;
    if (UNCOUNTED.has(event.reconciliation)) continue;
    if (event.direction === "INBOUND_SALE" && event.counterparty_type === "EXTERNAL") {
      externalBuyers.add(event.counterparty);
    }
  }

  const accuracy = computeAccuracy(options?.resolutions ?? []);
  const runwayCalls = options?.runwayCallsOverride ?? latestRunwayCalls;

  return Claim.parse({
    netPnl: summary.netProfit,
    accuracy,
    runwayCalls,
    externalBuyers: externalBuyers.size,
  });
}

function computeAccuracy(resolutions: readonly ResolutionSample[]): number {
  if (resolutions.length === 0) return 0;
  let total = 0;
  let counted = 0;
  for (const sample of resolutions) {
    // Re-score from the recorded move (packages/shared scoring.ts) so resolutions
    // published under an older band count by the current rule.
    const direction = SignalDirection.safeParse(sample.direction);
    if (direction.success && typeof sample.change === "number" && Number.isFinite(sample.change)) {
      total += isCorrect(direction.data, sample.change) ? 1 : 0;
      counted += 1;
    } else if (typeof sample.correct === "boolean") {
      total += sample.correct ? 1 : 0;
      counted += 1;
    } else if (typeof sample.hit === "boolean") {
      total += sample.hit ? 1 : 0;
      counted += 1;
    } else if (typeof sample.brier === "number" && Number.isFinite(sample.brier)) {
      total += Math.min(1, Math.max(0, 1 - sample.brier));
      counted += 1;
    }
  }
  return counted === 0 ? 0 : Math.min(1, Math.max(0, total / counted));
}

export function compareClaims(
  claimed: ClaimType,
  recomputed: ClaimType,
  tolerance: number = DEFAULT_CLAIM_TOLERANCE,
): ClaimCheckType {
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error(`invalid claim tolerance: ${tolerance}`);
  }
  const c = Claim.parse(claimed);
  const r = Claim.parse(recomputed);

  const pnlAllowed = Math.max(tolerance, Math.abs(r.netPnl) * tolerance);
  const pnlOk = Math.abs(c.netPnl - r.netPnl) <= pnlAllowed;

  const accuracyOk = Math.abs(c.accuracy - r.accuracy) <= tolerance;

  const externalAllowed = Math.floor(r.externalBuyers * tolerance);
  const externalOk = Math.abs(c.externalBuyers - r.externalBuyers) <= externalAllowed;

  // Allow +/- 1 call drift from the ENS batch write interval.
  const runwayAllowed = Math.max(1, Math.ceil(r.runwayCalls * tolerance));
  const runwayOk = Math.abs(c.runwayCalls - r.runwayCalls) <= runwayAllowed;

  const status = pnlOk && accuracyOk && externalOk && runwayOk ? "VERIFIED" : "VERIFY_FAILED";
  return ClaimCheck.parse({ status, claimed: c, recomputed: r, tolerance });
}

export function buildVerifyFailedDecision(options: {
  seller: string;
  claimCheck: ClaimCheckType;
  id?: string;
  ts?: string;
  reason?: string;
}): TraderDecisionType {
  return TraderDecision.parse({
    id: options.id ?? `verify_${Date.now()}_${randomUUID().slice(0, 8)}`,
    ts: options.ts ?? new Date().toISOString(),
    action: "VERIFY_FAILED",
    seller: options.seller,
    rationaleHash: null,
    // claimed/recomputed; the full ClaimCheck is in the same message.
    reason:
      options.reason ??
      `CLAIM_MISMATCH netPnl=${options.claimCheck.claimed.netPnl}/${options.claimCheck.recomputed.netPnl} ` +
      `accuracy=${Math.round(options.claimCheck.claimed.accuracy * 100)}%/${Math.round(options.claimCheck.recomputed.accuracy * 100)}%`,
    signalsUsed: [],
    claimCheck: options.claimCheck,
    txId: null,
  });
}

async function readAllTopicJson<T>(
  mirrorUrl: string,
  topicId: string,
  parse: (input: unknown) => T,
  pageSize = 100,
): Promise<TopicMessage<T>[]> {
  const items: TopicMessage<T>[] = [];
  let afterSequence: number | undefined;
  while (true) {
    const page = await readTopicJson(mirrorUrl, topicId, parse, { afterSequence, limit: pageSize });
    items.push(...fromAllowedPayers(topicId, page));
    if (page.length < pageSize) break;
    const last = page[page.length - 1];
    if (!last || last.sequenceNumber === afterSequence) break;
    afterSequence = last.sequenceNumber;
  }
  return items;
}

function parseResolutionSample(input: unknown): ResolutionSample {
  if (typeof input !== "object" || input === null) throw new Error("expected object");
  return input as ResolutionSample;
}

export interface VerifyAgentClaimOptions {
  profile: EnsAgentProfile;
  mirrorUrl: string;
  tolerance?: number;
  resolutionsTopicId?: string;
  /** When set with hederaClient (or publishDecision), VERIFY_FAILED is published to HCS decisions. */
  decisionsTopicId?: string;
  hederaClient?: HederaClient;
  now?: () => Date;
  /** Dependency injection hooks for pure tests. */
  readLedger?: (topicId: string) => Promise<TopicMessage<LedgerEventType>[]>;
  readResolutions?: (topicId: string) => Promise<ResolutionSample[]>;
  publishDecision?: (decision: TraderDecisionType) => Promise<{ sequenceNumber: number; txId: string }>;
}

export interface VerifyAgentClaimResult {
  verified: boolean;
  profile: EnsAgentProfile;
  check: ClaimCheckType;
  eventCount: number;
  reason?: string;
  decision?: TraderDecisionType;
  decisionTxId?: string;
  decisionSequenceNumber?: number;
}

export async function verifyAgentClaim(options: VerifyAgentClaimOptions): Promise<VerifyAgentClaimResult> {
  const tolerance = options.tolerance ?? DEFAULT_CLAIM_TOLERANCE;
  const { profile } = options;
  const now = options.now?.() ?? new Date();

  let check: ClaimCheckType;
  let eventCount = 0;
  let reason: string | undefined;
  let staleReason: string | undefined;

  if (!profile.metrics) {
    reason = `missing or malformed ENS metrics record for ${profile.ensName}`;
    check = ClaimCheck.parse({
      status: "VERIFY_FAILED",
      claimed: ZERO_CLAIM,
      recomputed: ZERO_CLAIM,
      tolerance,
    });
  } else if (!profile.ledgerTopicId) {
    reason = `missing ENS hcs.ledger record for ${profile.ensName}`;
    check = ClaimCheck.parse({
      status: "VERIFY_FAILED",
      claimed: profile.metrics,
      recomputed: ZERO_CLAIM,
      tolerance,
    });
  } else {
    const readLedger =
      options.readLedger ?? ((topicId: string) => readAllTopicJson(options.mirrorUrl, topicId, (x) => LedgerEvent.parse(x)));
    const messages = await readLedger(profile.ledgerTopicId);
    const { asOfSeq } = profile.metrics;
    const pinned = asOfSeq === undefined ? messages : messages.filter((m) => m.sequenceNumber <= asOfSeq);
    eventCount = pinned.length;

    let resolutions: ResolutionSample[] = [];
    if (options.resolutionsTopicId) {
      const readRes =
        options.readResolutions ??
        (async (topicId: string) =>
          (await readAllTopicJson(options.mirrorUrl, topicId, parseResolutionSample)).map((m) => m.value));
      const allResolutions = await readRes(options.resolutionsTopicId);
      resolutions = allResolutions.filter(
        (r) => !r.agent || r.agent === profile.label || r.agent === profile.ensName,
      );
    }

    const recomputed = recomputeClaim(pinned.map((m) => m.value), { resolutions });
    check = compareClaims(profile.metrics, asOfSeq === undefined ? recomputed : { ...recomputed, asOfSeq }, tolerance);

    // Staleness is timed from the first message the claim leaves out, not from asOfSeq
    // itself: a quiet seller pinned to its newest message covers the whole ledger.
    if (asOfSeq !== undefined) {
      const leftOut = messages.find((m) => m.sequenceNumber > asOfSeq);
      if (!messages.some((m) => m.sequenceNumber === asOfSeq)) {
        staleReason = `STALE_CLAIM asOfSeq=${asOfSeq} is not on the ledger`;
      } else if (leftOut && now.getTime() - Number(leftOut.consensusTimestamp) * 1000 > MAX_CLAIM_LAG_MS) {
        staleReason = `STALE_CLAIM asOfSeq=${asOfSeq} leaves out ledger messages from seq ${leftOut.sequenceNumber} on, older than ${MAX_CLAIM_LAG_MS / 60_000} min`;
      }
    }
    if (staleReason) {
      reason = staleReason;
      check = { ...check, status: "VERIFY_FAILED" };
    } else if (check.status === "VERIFY_FAILED") {
      reason = `ENS claim mismatch beyond tolerance (${tolerance}) for ${profile.ensName}`;
    }
  }

  if (check.status === "VERIFIED") {
    return { verified: true, profile, check, eventCount };
  }

  const decision = buildVerifyFailedDecision({
    seller: profile.ensName,
    claimCheck: check,
    ts: now.toISOString(),
    ...(staleReason ? { reason: staleReason } : {}),
  });

  let decisionTxId: string | undefined;
  let decisionSequenceNumber: number | undefined;
  if (options.publishDecision) {
    const published = await options.publishDecision(decision);
    decisionTxId = published.txId;
    decisionSequenceNumber = published.sequenceNumber;
  } else if (options.decisionsTopicId && options.hederaClient) {
    const published = await publishJson(options.hederaClient, options.decisionsTopicId, decision);
    decisionTxId = published.txId;
    decisionSequenceNumber = published.sequenceNumber;
  }

  return {
    verified: false,
    profile,
    check,
    eventCount,
    ...(reason ? { reason } : {}),
    decision,
    ...(decisionTxId ? { decisionTxId } : {}),
    ...(decisionSequenceNumber !== undefined ? { decisionSequenceNumber } : {}),
  };
}

export async function verifyAgentByName(
  options: Omit<VerifyAgentClaimOptions, "profile"> & {
    publicClient: EnsPublicClient;
    ensName: string;
  },
): Promise<VerifyAgentClaimResult> {
  const profile = await readAgentProfileByName(options.publicClient, options.ensName);
  return verifyAgentClaim({ ...options, profile });
}

export async function verifyAgentByLabel(
  options: Omit<VerifyAgentClaimOptions, "profile"> & {
    publicClient: EnsPublicClient;
    label: string;
    parentName: string;
  },
): Promise<VerifyAgentClaimResult> {
  const profile = await readAgentProfile(options.publicClient, options.label, options.parentName);
  return verifyAgentClaim({ ...options, profile });
}

// SPEC.md §4.2 steps 1-3: discover all live agents from ENS and verify each claim against HCS before buying.
export async function discoverAndVerifyLiveAgents(
  options: Omit<VerifyAgentClaimOptions, "profile"> & {
    publicClient: EnsPublicClient;
    parentName: string;
  },
): Promise<VerifyAgentClaimResult[]> {
  const liveAgents = await listLiveAgents(options.publicClient, options.parentName);
  return Promise.all(liveAgents.map((profile) => verifyAgentClaim({ ...options, profile })));
}
