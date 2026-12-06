// Free read endpoints (SPEC.md §7, §8): mirror-node views over the shared HCS
// topics, per-agent ledger/runway, ENS profile verification and proof
// counters. None of these routes are x402-protected. The panel polls them, so
// every mirror fetch goes through a tiny in-memory URL-keyed cache.

import type express from "express";
import { getBalanceHbar } from "@darwin/hedera";
import { averageCostPerCall, runwayCalls, summarize } from "@darwin/runway";
import { createEnsPublicClient, readEnsEnv, verifyAgentByLabel } from "@darwin/ens";
import {
  LedgerEvent,
  LineageEvent,
  TraderDecision,
  type LedgerEvent as LedgerEventType,
  type LineageEvent as LineageEventType,
  type TraderDecision as TraderDecisionType,
} from "@darwin/shared";
import type { Fleet, FleetAgent } from "./fleet.ts";
import { readTopicCached } from "./cache.ts";

export interface ReadDeps {
  fleet: Fleet;
  /** Mirror node REST base; the server passes HEDERA_MIRROR_TESTNET. */
  mirrorUrl?: string;
  /** Operator account; the stats accountsCreated counter must not count it. */
  operatorId?: string;
}

// Same default as readHederaEnv: public testnet mirror.
const DEFAULT_MIRROR_URL = "https://testnet.mirrornode.hedera.com";
const CACHE_TTL_MS = 15_000;
// Tiny on purpose: clear wholesale rather than growing without bound.
const CACHE_MAX_ENTRIES = 256;
const LEDGER_LIMIT_MAX = 500;

// readTopicJson (and, through it, the ENS verify helper) call the global
// fetch, so wrapping globalThis.fetch for mirror URLs is the one place every
// mirror read passes through without a new dependency. Non-mirror requests
// (facilitator, Sepolia RPC) are passed through untouched.
const MIRROR_CACHE = Symbol("darwin-mirror-cache");
const mirrorPrefixes = new Set<string>();
const cache = new Map<string, { at: number; status: number; body: unknown }>();

function mirrorResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installMirrorCache(mirrorUrl: string): void {
  mirrorPrefixes.add(mirrorUrl);
  const current = globalThis.fetch as typeof fetch & { [MIRROR_CACHE]?: true };
  if (current[MIRROR_CACHE]) return;
  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET" || ![...mirrorPrefixes].some((prefix) => url.startsWith(prefix))) {
      return current(input, init);
    }
    const hit = cache.get(url);
    if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) return mirrorResponse(hit.status, hit.body);
    const res = await current(input, init);
    // Failures are never cached; the next request retries the mirror.
    if (!res.ok) return res;
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return res;
    }
    if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
    cache.set(url, { at: Date.now(), status: res.status, body });
    return mirrorResponse(res.status, body);
  }) as unknown as typeof fetch & { [MIRROR_CACHE]?: true };
  wrapped[MIRROR_CACHE] = true;
  globalThis.fetch = wrapped;
}

// Whole topic oldest-first through the incremental SQLite cache (cache.ts):
// only messages after the highest cached sequence number come from the mirror.
const readAllTopicValues = readTopicCached;

// Mirror GET /api/v1/balances?account.id=… ; tinybars → HBAR.
// Mirror GET /api/v1/topics/<id>/messages?order=desc&limit=1: the topic's
// latest sequence number. A just-created topic is not on the mirror yet (404)
// and an empty one has no messages; both mean 0, not an error.
async function latestSequenceNumber(mirrorUrl: string, topicId: string): Promise<number> {
  const res = await fetch(`${mirrorUrl}/api/v1/topics/${topicId}/messages?order=desc&limit=1`);
  if (res.status === 404) return 0;
  if (!res.ok) throw new Error(`mirror query for topic ${topicId} failed: HTTP ${res.status}`);
  const body = (await res.json()) as { messages?: { sequence_number?: unknown }[] };
  const latest = (body.messages ?? [])[0];
  return latest === undefined ? 0 : Number(latest.sequence_number ?? 0);
}

interface StatsResponse {
  sales: number | null;
  externalRevenue: number | null;
  internalRevenue: number | null;
  /** Distinct EXTERNAL payers over all ledgers (issue #23 proof counter). */
  externalCounterparties: number | null;
  /** Distinct accounts we created; the operator is not one of them. */
  accountsCreated: number | null;
  verifyFailed: number | null;
  /** VERIFY_FAILED against control agents; the rest rejected honest sellers. */
  verifyFailedControl: number | null;
  resolutions: number | null;
  births: number | null;
  retirements: number | null;
  /** Latest sequence numbers summed over every configured topic. */
  hcsMessages: number | null;
  agents: { alive: number; retired: number };
}

export function registerReadRoutes(app: express.Express, deps: ReadDeps): void {
  const { fleet } = deps;
  const mirrorUrl = deps.mirrorUrl ?? DEFAULT_MIRROR_URL;
  installMirrorCache(mirrorUrl);

  // Ledger views serve retired agents too; only names outside the fleet 404.
  const anyAgent = (name: string): FleetAgent | undefined =>
    fleet.agents.find((agent) => agent.record.name === name);

  // Upstream messages can carry secrets (viem prints the RPC URL with its key),
  // so the detail goes to the server log and the client gets a fixed text.
  const errorMessage = (error: unknown, fallback: string): string => {
    console.error(`[${fallback}]`, error instanceof Error ? error.message : error);
    return fallback;
  };

  // Optional ?limit=N keeps the newest N events, still oldest-first; without it the whole ledger.
  app.get("/v1/agents/:name/ledger", async (req, res) => {
    const agent = anyAgent(req.params.name);
    if (!agent) {
      res.status(404).json({ error: "unknown agent" });
      return;
    }
    const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
    if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= LEDGER_LIMIT_MAX)) {
      res.status(400).json({ error: `limit must be an integer from 1 to ${LEDGER_LIMIT_MAX}` });
      return;
    }
    try {
      const events = await readAllTopicValues<LedgerEventType>(mirrorUrl, agent.ledgerTopicId, LedgerEvent.parse);
      res.json({ agent: agent.record.name, events: limit === undefined ? events : events.slice(-limit) });
    } catch (error) {
      res.status(500).json({ error: errorMessage(error, "ledger read failed") });
    }
  });

  app.get("/v1/agents/:name/runway", async (req, res) => {
    const agent = anyAgent(req.params.name);
    if (!agent) {
      res.status(404).json({ error: "unknown agent" });
      return;
    }
    try {
      const [balance, events] = await Promise.all([
        getBalanceHbar(mirrorUrl, agent.record.hederaAccountId),
        readAllTopicValues<LedgerEventType>(mirrorUrl, agent.ledgerTopicId, LedgerEvent.parse),
      ]);
      const summary = summarize(events);
      res.json({
        agent: agent.record.name,
        balance,
        summary,
        runwayCalls: runwayCalls(balance, averageCostPerCall(events)),
        mode: agent.record.mode,
        price: agent.record.price,
      });
    } catch (error) {
      res.status(500).json({ error: errorMessage(error, "runway read failed") });
    }
  });

  // Optional ?action= filters before the 100-row cut, so an old VERIFY_FAILED stays
  // reachable after newer decisions push it out of the unfiltered list.
  app.get("/v1/trader/decisions", async (req, res) => {
    const topicId = fleet.decisionsTopicId;
    if (!topicId) {
      res.status(503).json({ error: "decisions topic not configured" });
      return;
    }
    const action = req.query.action;
    const parsedAction = TraderDecision.shape.action.safeParse(action);
    if (action !== undefined && !parsedAction.success) {
      res.status(400).json({ error: `action must be one of ${TraderDecision.shape.action.options.join(", ")}` });
      return;
    }
    try {
      const decisions = await readAllTopicValues<TraderDecisionType>(mirrorUrl, topicId, TraderDecision.parse);
      const selected = parsedAction.success ? decisions.filter((d) => d.action === parsedAction.data) : decisions;
      // The mirror pages oldest-first; the panel wants the newest on top.
      res.json({ decisions: selected.reverse().slice(0, 100) });
    } catch (error) {
      res.status(500).json({ error: errorMessage(error, "decisions read failed") });
    }
  });

  app.get("/v1/lineage", async (_req, res) => {
    const topicId = fleet.lineageTopicId;
    if (!topicId) {
      res.status(503).json({ error: "lineage topic not configured" });
      return;
    }
    try {
      const events = await readAllTopicValues<LineageEventType>(mirrorUrl, topicId, LineageEvent.parse);
      res.json({ events });
    } catch (error) {
      res.status(500).json({ error: errorMessage(error, "lineage read failed") });
    }
  });

  app.get("/v1/ens/profile", async (req, res) => {
    const name = req.query.name;
    if (typeof name !== "string" || name.trim() === "") {
      res.status(400).json({ error: "missing name" });
      return;
    }
    if (!anyAgent(name)) {
      res.status(404).json({ error: "unknown agent" });
      return;
    }
    let ensEnv: ReturnType<typeof readEnsEnv>;
    try {
      ensEnv = readEnsEnv();
    } catch {
      res.status(503).json({ error: "ENS not configured" });
      return;
    }
    try {
      // Read-only view: no hederaClient, so a mismatch answers VERIFY_FAILED
      // here without publishing to `decisions` (that is the trader's job).
      const result = await verifyAgentByLabel({
        publicClient: createEnsPublicClient(ensEnv.rpcUrl),
        label: name,
        parentName: ensEnv.parentName,
        mirrorUrl,
        ...(fleet.resolutionsTopicId ? { resolutionsTopicId: fleet.resolutionsTopicId } : {}),
      });
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: errorMessage(error, "ENS lookup failed") });
    }
  });

  app.get("/v1/stats", async (_req, res) => {
    const stats: StatsResponse = {
      sales: null,
      externalRevenue: null,
      internalRevenue: null,
      externalCounterparties: null,
      accountsCreated: null,
      verifyFailed: null,
      verifyFailedControl: null,
      // Counted even when the topic is not configured (SPEC.md §8 proof counters).
      resolutions: 0,
      births: null,
      retirements: null,
      hcsMessages: null,
      agents: {
        alive: fleet.agents.filter((agent) => agent.record.status === "alive").length,
        retired: fleet.agents.filter((agent) => agent.record.status === "retired").length,
      },
    };

    // One failing source nulls only its own fields; the rest still renders.
    try {
      let sales = 0;
      let externalRevenue = 0;
      let internalRevenue = 0;
      const externalCounterparties = new Set<string>();
      // Every account we created: agent accounts (alive and retired),
      // internalAccounts and INTERNAL ledger payers; the operator is not ours.
      const accounts = new Set<string>(fleet.internalAccounts ?? []);
      for (const agent of fleet.agents) {
        accounts.add(agent.record.hederaAccountId);
        const events = await readAllTopicValues<LedgerEventType>(mirrorUrl, agent.ledgerTopicId, LedgerEvent.parse);
        const summary = summarize(events);
        sales += summary.sales;
        externalRevenue += summary.externalRevenue;
        internalRevenue += summary.revenue.INTERNAL;
        for (const event of events) {
          // Payers only: a cost's vendor (the treasury, for model calls) is not a buyer.
          if (event.direction === "INBOUND_SALE" && event.counterparty_type === "EXTERNAL") {
            externalCounterparties.add(event.counterparty);
          }
          if (event.counterparty_type === "INTERNAL") accounts.add(event.counterparty);
        }
      }
      if (deps.operatorId !== undefined) accounts.delete(deps.operatorId);
      stats.sales = sales;
      stats.externalRevenue = externalRevenue;
      stats.internalRevenue = internalRevenue;
      stats.externalCounterparties = externalCounterparties.size;
      stats.accountsCreated = accounts.size;
    } catch {
      // sales / revenue / externalCounterparties / accountsCreated stay null.
    }

    if (fleet.decisionsTopicId) {
      try {
        const decisions = await readAllTopicValues<TraderDecisionType>(
          mirrorUrl,
          fleet.decisionsTopicId,
          TraderDecision.parse,
        );
        const failed = decisions.filter((decision) => decision.action === "VERIFY_FAILED");
        const controls = new Set(fleet.agents.filter((a) => a.record.role === "control").map((a) => a.record.ensName));
        stats.verifyFailed = failed.length;
        stats.verifyFailedControl = failed.filter((decision) => controls.has(decision.seller ?? "")).length;
      } catch {
        // stays null
      }
    }

    if (fleet.resolutionsTopicId) {
      try {
        // Identity parse: the counter must not skip malformed payloads.
        stats.resolutions = (await readAllTopicValues(mirrorUrl, fleet.resolutionsTopicId, (value) => value)).length;
      } catch {
        stats.resolutions = null;
      }
    }

    if (fleet.lineageTopicId) {
      try {
        const events = await readAllTopicValues<LineageEventType>(mirrorUrl, fleet.lineageTopicId, LineageEvent.parse);
        stats.births = events.filter((event) => event.type === "BIRTH").length;
        stats.retirements = events.filter((event) => event.type === "RETIREMENT").length;
      } catch {
        // stays null
      }
    }

    // Total proof volume: every configured topic's latest sequence number,
    // summed. Unconfigured topics are skipped; one failing read nulls the
    // whole sum, because a partial total would undercount the proof.
    try {
      const topicIds = [
        fleet.signalsTopicId,
        ...fleet.agents.map((agent) => agent.ledgerTopicId),
        fleet.decisionsTopicId,
        fleet.resolutionsTopicId,
        fleet.lineageTopicId,
      ].filter((topicId): topicId is string => typeof topicId === "string");
      let hcsMessages = 0;
      for (const topicId of topicIds) {
        hcsMessages += await latestSequenceNumber(mirrorUrl, topicId);
      }
      stats.hcsMessages = hcsMessages;
    } catch {
      // stays null
    }

    res.json(stats);
  });
}
