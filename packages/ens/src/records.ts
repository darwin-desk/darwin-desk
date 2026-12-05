import { AGENT_WRITABLE_KEYS, Claim, ENS_KEYS, Mode, type Claim as ClaimType, type Mode as ModeType } from "@darwin/shared";
import { normalize } from "viem/ens";

// Text record on the parent name that lists registered agent labels so callers
// can discover live agents through the Universal Resolver without event scans.
export const AGENTS_INDEX_KEY = "agents";

export const DEFAULT_AGENT_WRITE_INTERVAL_MS = 5 * 60_000;

export type AgentStatus = "alive" | "retired";
export type AgentRole = "signal" | "control";

export interface TreasuryRecordsInput {
  context: string;
  endpoint: string;
  ledgerTopicId: string;
  hederaAccount: string;
  status: AgentStatus;
  generation: number;
  parent: string | null;
  role: AgentRole;
}

export interface AgentRecordsInput {
  price?: number;
  metrics?: ClaimType;
  mode?: ModeType;
}

export interface EnsAgentProfile {
  label: string;
  ensName: string;
  context: string | null;
  endpoint: string | null;
  price: number | null;
  metrics: ClaimType | null;
  mode: ModeType | null;
  ledgerTopicId: string | null;
  hederaAccount: string | null;
  status: AgentStatus | null;
  generation: number | null;
  parent: string | null;
  role: AgentRole | null;
  raw: Record<string, string | null>;
}

const VALID_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function subnameFor(label: string, parentName: string): string {
  const cleanLabel = label.trim().toLowerCase();
  if (!VALID_LABEL.test(cleanLabel)) {
    throw new Error(`invalid agent subname label: "${label}"`);
  }
  const cleanParent = normalize(parentName.trim());
  if (!cleanParent.includes(".")) {
    throw new Error(`invalid ENS parent name: "${parentName}"`);
  }
  return normalize(`${cleanLabel}.${cleanParent}`);
}

export function parseAgentList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of raw.split(",")) {
    const label = part.trim().toLowerCase();
    if (!label || !VALID_LABEL.test(label) || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

export function formatAgentList(labels: readonly string[]): string {
  return parseAgentList(labels.join(",")).join(",");
}

export function formatPrice(priceHbar: number): string {
  if (!Number.isFinite(priceHbar) || priceHbar < 0) {
    throw new Error(`invalid HBAR price: ${priceHbar}`);
  }
  return `${priceHbar} HBAR`;
}

export function parsePrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)(?:\s*HBAR)?$/i);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function formatMetrics(claim: ClaimType): string {
  return JSON.stringify(Claim.parse(claim));
}

export function parseMetrics(raw: string | null | undefined): ClaimType | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  // Accept both shared camelCase and SPEC.md §6 snake_case claim JSON.
  const normalized = {
    netPnl: obj.netPnl ?? obj.net_pnl,
    accuracy: obj.accuracy,
    runwayCalls: obj.runwayCalls ?? obj.runway_calls,
    externalBuyers: obj.externalBuyers ?? obj.external_buyers,
    ...(obj.asOfSeq !== undefined ? { asOfSeq: obj.asOfSeq } : {}),
  };
  const result = Claim.safeParse(normalized);
  return result.success ? result.data : null;
}

export function encodeTreasuryRecords(input: TreasuryRecordsInput): Record<string, string> {
  if (!Number.isInteger(input.generation) || input.generation < 0) {
    throw new Error(`invalid generation: ${input.generation}`);
  }
  if (!input.context.trim()) throw new Error("context must be non-empty");
  if (!input.endpoint.trim()) throw new Error("endpoint must be non-empty");
  if (!input.ledgerTopicId.trim()) throw new Error("ledgerTopicId must be non-empty");
  if (!input.hederaAccount.trim()) throw new Error("hederaAccount must be non-empty");

  return {
    [ENS_KEYS.context]: input.context.trim(),
    [ENS_KEYS.endpoint]: input.endpoint.trim().replace(/\/$/, ""),
    [ENS_KEYS.ledger]: input.ledgerTopicId.trim(),
    [ENS_KEYS.hederaAccount]: input.hederaAccount.trim(),
    [ENS_KEYS.status]: input.status,
    [ENS_KEYS.generation]: String(input.generation),
    [ENS_KEYS.parent]: input.parent ? input.parent.trim() : "",
    [ENS_KEYS.role]: input.role,
  };
}

export function encodeAgentRecords(input: AgentRecordsInput): Record<string, string> {
  const entries: Record<string, string> = {};
  if (input.price !== undefined) {
    entries[ENS_KEYS.price] = formatPrice(input.price);
  }
  if (input.metrics !== undefined) {
    entries[ENS_KEYS.metrics] = formatMetrics(input.metrics);
  }
  if (input.mode !== undefined) {
    entries[ENS_KEYS.mode] = Mode.parse(input.mode);
  }
  const keys = Object.keys(entries);
  if (keys.length === 0) {
    throw new Error(`agent update must include at least one of: ${AGENT_WRITABLE_KEYS.join(", ")}`);
  }
  return entries;
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function decodeAgentProfile(
  label: string,
  ensName: string,
  raw: Record<string, string | null>,
): EnsAgentProfile {
  const statusRaw = nonEmpty(raw[ENS_KEYS.status]);
  const status: AgentStatus | null = statusRaw === "alive" || statusRaw === "retired" ? statusRaw : null;

  const roleRaw = nonEmpty(raw[ENS_KEYS.role]);
  const role: AgentRole | null = roleRaw === "signal" || roleRaw === "control" ? roleRaw : null;

  const modeRaw = nonEmpty(raw[ENS_KEYS.mode]);
  const modeResult = modeRaw ? Mode.safeParse(modeRaw) : null;
  const mode: ModeType | null = modeResult?.success ? modeResult.data : null;

  const genRaw = nonEmpty(raw[ENS_KEYS.generation]);
  const genNum = genRaw !== null && /^\d+$/.test(genRaw) ? Number(genRaw) : null;

  return {
    label,
    ensName,
    context: nonEmpty(raw[ENS_KEYS.context]),
    endpoint: nonEmpty(raw[ENS_KEYS.endpoint]),
    price: parsePrice(raw[ENS_KEYS.price]),
    metrics: parseMetrics(raw[ENS_KEYS.metrics]),
    mode,
    ledgerTopicId: nonEmpty(raw[ENS_KEYS.ledger]),
    hederaAccount: nonEmpty(raw[ENS_KEYS.hederaAccount]),
    status,
    generation: genNum,
    parent: nonEmpty(raw[ENS_KEYS.parent]),
    role,
    raw,
  };
}

export type BatchFlushResult<T> =
  | { flushed: false; reason: "empty" }
  | { flushed: false; reason: "throttled"; nextAllowedAt: number }
  | { flushed: true; written: AgentRecordsInput; result: T };

export interface AgentWriteBatcher<T> {
  queue(patch: AgentRecordsInput): void;
  pending(): AgentRecordsInput;
  flushIfDue(): Promise<BatchFlushResult<T>>;
}

// Coalesces repeated price/metrics/mode updates and enforces the 5-minute write cap (SPEC.md §5, T07).
export function createAgentWriteBatcher<T>(options: {
  flush: (records: AgentRecordsInput) => Promise<T>;
  minIntervalMs?: number;
  now?: () => number;
}): AgentWriteBatcher<T> {
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_AGENT_WRITE_INTERVAL_MS;
  const now = options.now ?? Date.now;
  let queued: AgentRecordsInput = {};
  let lastFlushedAt: number | null = null;

  return {
    queue(patch: AgentRecordsInput): void {
      if (patch.price !== undefined) queued = { ...queued, price: patch.price };
      if (patch.metrics !== undefined) queued = { ...queued, metrics: patch.metrics };
      if (patch.mode !== undefined) queued = { ...queued, mode: patch.mode };
    },
    pending(): AgentRecordsInput {
      return { ...queued };
    },
    async flushIfDue(): Promise<BatchFlushResult<T>> {
      if (queued.price === undefined && queued.metrics === undefined && queued.mode === undefined) {
        return { flushed: false, reason: "empty" };
      }
      const ts = now();
      if (lastFlushedAt !== null && ts - lastFlushedAt < minIntervalMs) {
        return { flushed: false, reason: "throttled", nextAllowedAt: lastFlushedAt + minIntervalMs };
      }
      const snapshot: AgentRecordsInput = { ...queued };
      // Validate before clearing or submitting on-chain.
      encodeAgentRecords(snapshot);
      const result = await options.flush(snapshot);
      queued = {};
      lastFlushedAt = now();
      return { flushed: true, written: snapshot, result };
    },
  };
}
