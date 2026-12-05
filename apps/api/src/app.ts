// Seller API (SPEC.md §4.1, §8). The paid signal route settles through x402
// `upfront` before the handler runs, so the real settlement tx id and payer are
// available when the ledger event is written.

import express from "express";
import { timingSafeEqual } from "node:crypto";
import type { Client } from "@hiero-ledger/sdk";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader, type HTTPRequestContext, type RoutesConfig } from "@x402/core/http";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { publishJson } from "@darwin/hedera";
import type { LedgerEvent, Signal } from "@darwin/shared";
import { buildSaleEvent, readAllLedgerEvents } from "@darwin/runway";
import { findAgent, publicFleet, saveAgentPrice, type Fleet, type FleetAgent } from "./fleet.ts";
import { registerReadRoutes } from "./reads.ts";
import { agentNameFromPath, autoPrice, counterpartyType, hbarToTinybars, quoteFor, signalHash } from "./pricing.ts";

const NETWORK = "hedera:testnet";
const HBAR = "0.0.0";

export interface AppDeps {
  fleet: Fleet;
  /** Operator client from @darwin/hedera; pays for the HCS publishes. */
  hedera: Client;
  operatorId: string;
  /** Facilitator clients to try, in order: the first is primary. */
  facilitatorUrls: string[];
  /**
   * Mirror node REST base for the free read endpoints (reads.ts); defaults to
   * the public testnet mirror. Optional only because scripts outside this
   * task's file list (smoke.ts) also call createApp.
   */
  mirrorUrl?: string;
  latestSignal: (agent: string) => Promise<Signal | null>;
  /** Manual evolution trigger (SPEC.md §8, T17): POST /v1/evolution/run. */
  runEvolution?: () => Promise<unknown>;
  /** Bearer token guarding the trigger; the server passes DARWIN_ADMIN_TOKEN. */
  adminToken?: string;
  /** data/fleet.json; with mirrorUrl, enables the price change after each sale (SPEC.md §5). */
  fleetFilePath?: string;
  now?: () => Date;
}

interface Settlement {
  transaction: string;
  payer: string | undefined;
}

export function createApp(deps: AppDeps): express.Express {
  // afterSettle runs before the handler (upfront flow); the handler later picks
  // the entry up by the request's raw payment header and deletes it.
  const settlements = new Map<string, Settlement>();

  const server = new x402ResourceServer(deps.facilitatorUrls.map((url) => new HTTPFacilitatorClient({ url })))
    .register(NETWORK, new ExactHederaScheme())
    .onAfterSettle(async ({ result, paymentPayload, transportContext }) => {
      const header = paymentHeaderOf(transportContext);
      if (header === undefined) {
        // No payment header on the transport context: fall back to the payload
        // the handler can recompute from its own copy of the header.
        settlements.set(JSON.stringify(paymentPayload.payload), { transaction: result.transaction, payer: result.payer });
        return;
      }
      settlements.set(header, { transaction: result.transaction, payer: result.payer });
    });

  const agentForPath = (path: string): FleetAgent => {
    const name = agentNameFromPath(path);
    const agent = name === null ? undefined : findAgent(deps.fleet, name);
    if (!agent) throw new Error("unknown agent");
    return agent;
  };

  const routes: RoutesConfig = {
    "GET /v1/agents/:name/signal": {
      accepts: {
        scheme: "exact",
        network: NETWORK,
        payTo: (context: HTTPRequestContext) => agentForPath(context.path).record.hederaAccountId,
        price: (context: HTTPRequestContext) => ({ amount: hbarToTinybars(agentForPath(context.path).record.price), asset: HBAR }),
        extra: { paymentFlow: "upfront" },
      },
      description: "Darwin Desk signal",
      mimeType: "application/json",
    },
  };

  const now = (): Date => deps.now?.() ?? new Date();

  // One reprice at a time, so two quick sales cannot both write fleet.json.
  let repricing: Promise<void> = Promise.resolve();
  const repriceAfterSale = (agent: FleetAgent, saleTxId: string): void => {
    const { fleetFilePath, mirrorUrl } = deps;
    if (fleetFilePath === undefined || mirrorUrl === undefined) return;
    repricing = repricing
      .then(async () => {
        const events = await readAllLedgerEvents(mirrorUrl, agent.ledgerTopicId);
        const change = autoPrice(agent, events, now(), `reprice_${saleTxId}`);
        if (change === null) return;
        if (change.event !== null) await publishJson(deps.hedera, agent.ledgerTopicId, change.event);
        const old = agent.record.price;
        agent.record = { ...agent.record, price: change.price };
        await saveAgentPrice(fleetFilePath, agent.record.name, change.price);
        console.log(`[price ${agent.record.name}] ${old} -> ${change.price} (${agent.record.mode})`);
      })
      .catch((error) => console.error(`[price ${agent.record.name}]`, error instanceof Error ? error.message : error));
  };

  const saleEvent = (agent: FleetAgent, payer: string, txId: string, ts: string): LedgerEvent =>
    buildSaleEvent({
      intentId: txId,
      agent: agent.record.ensName,
      counterparty: payer,
      counterpartyType: counterpartyType(payer, deps.fleet, deps.operatorId),
      quoted: agent.record.price,
      authorized: agent.record.price,
      settled: agent.record.price,
      marginalCost: 0,
      allocatedFixedCost: 0,
      stale: false,
      runwayCalls: 0,
      mode: agent.record.mode,
      txId,
      ts,
    });

  // A settled payment that could not be delivered must still leave a trace.
  const paidNotDelivered = (agent: FleetAgent, payer: string, txId: string, ts: string): LedgerEvent => ({
    ...saleEvent(agent, payer, txId, ts),
    reconciliation: "PAID_NOT_DELIVERED",
  });

  const app = express();
  // Behind one reverse proxy (Traefik) that terminates TLS: take the scheme from
  // X-Forwarded-Proto so the x402 resource URL is https.
  app.set("trust proxy", 1);

  // Unknown agent names must answer 404 before the payment middleware, which
  // would otherwise fail on the dynamic payTo/price functions.
  app.use((req, res, next) => {
    const name = agentNameFromPath(req.path);
    if (name !== null && !findAgent(deps.fleet, name)) {
      res.status(404).json({ error: "unknown agent" });
      return;
    }
    next();
  });

  // Free read endpoints (SPEC.md §7, §8), registered before the paid route so
  // the x402 middleware never sees them. The paid route itself is unchanged.
  registerReadRoutes(app, deps);

  app.use(paymentMiddleware(routes, server));

  app.get("/v1/fleet", (_req, res) => {
    res.json({ agents: publicFleet(deps.fleet) });
  });

  // Free liveness probe for the panel: no mirror calls, nothing can fail it.
  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      agents: deps.fleet.agents.filter((agent) => agent.record.status === "alive").length,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.post("/v1/evolution/run", async (req, res) => {
    // The trigger is admin-gated: without a configured token the route stays
    // disabled, and the token is compared in constant time so a wrong one
    // reveals nothing about the right one.
    if (!deps.adminToken) {
      res.status(503).json({ error: "evolution trigger disabled" });
      return;
    }
    const header = req.header("authorization");
    const provided = typeof header === "string" && header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    const expected = Buffer.from(deps.adminToken, "utf8");
    const candidate = Buffer.from(provided, "utf8");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    if (!deps.runEvolution) {
      res.status(503).json({ error: "evolution not configured" });
      return;
    }
    try {
      const result = await deps.runEvolution();
      res.status(200).json(result);
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : "evolution failed" });
    }
  });

  app.post("/v1/agents/:name/quote", (req, res) => {
    const agent = findAgent(deps.fleet, req.params.name);
    if (!agent) {
      res.status(404).json({ error: "unknown agent" });
      return;
    }
    res.json(quoteFor(agent, now()));
  });

  app.get("/v1/agents/:name/signal", async (req, res) => {
    const agent = findAgent(deps.fleet, req.params.name);
    if (!agent) {
      res.status(404).json({ error: "unknown agent" });
      return;
    }
    const settlement = takeSettlement(req.header("payment-signature") ?? req.header("x-payment"));
    if (settlement === undefined) {
      // The handler only runs after a settled payment; no record means the
      // linking between afterSettle and this request failed.
      res.status(503).json({ error: "no settlement" });
      return;
    }
    const payer = settlement.payer ?? HBAR;
    const ts = now().toISOString();
    try {
      const signal = await deps.latestSignal(req.params.name);
      if (signal === null) {
        await publishSwallowing(agent, paidNotDelivered(agent, payer, settlement.transaction, ts));
        res.status(503).json({ error: "no signal", txId: settlement.transaction });
        return;
      }
      // The fleet commits the hash to `signals` before it writes the signal file.
      const hash = signalHash(signal);
      await publishJson(deps.hedera, agent.ledgerTopicId, saleEvent(agent, payer, settlement.transaction, ts));
      res.status(200).json({ signal, commitment: hash, txId: settlement.transaction });
      repriceAfterSale(agent, settlement.transaction);
    } catch (error) {
      console.error("signal delivery failed after settlement:", error instanceof Error ? error.message : error);
      await publishSwallowing(agent, paidNotDelivered(agent, payer, settlement.transaction, ts));
      res.status(503).json({ error: "delivery failed", txId: settlement.transaction });
    }
  });

  return app;

  function paymentHeaderOf(transportContext: unknown): string | undefined {
    const header = (transportContext as { request?: { paymentHeader?: unknown } } | undefined)?.request?.paymentHeader;
    return typeof header === "string" && header !== "" ? header : undefined;
  }

  function takeSettlement(header: string | undefined): Settlement | undefined {
    if (header === undefined) return undefined;
    const direct = settlements.get(header);
    if (direct !== undefined) {
      settlements.delete(header);
      return direct;
    }
    let payloadKey: string;
    try {
      payloadKey = JSON.stringify(decodePaymentSignatureHeader(header).payload);
    } catch {
      return undefined;
    }
    const byPayload = settlements.get(payloadKey);
    if (byPayload !== undefined) {
      settlements.delete(payloadKey);
      console.log("[x402] transport context carried no payment header; settlement linked by payload");
    }
    return byPayload;
  }

  // Best effort: the buyer was already paid for; a failing publish must not
  // stop the response, and there is nowhere else left to record the failure.
  async function publishSwallowing(agent: FleetAgent, event: LedgerEvent): Promise<void> {
    try {
      await publishJson(deps.hedera, agent.ledgerTopicId, event);
    } catch (error) {
      console.error("failed to publish PAID_NOT_DELIVERED:", error instanceof Error ? error.message : error);
    }
  }
}
