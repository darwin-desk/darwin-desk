import { decodeTopicMessage } from "@darwin/hedera";
import { LedgerEvent } from "@darwin/shared";
import { parseStats, type Stats } from "../lineage.tsx";

// Copied from config/testnet.json.
export const PARENT = "darwin-desk-s3-5bf212.eth";
export const TOPICS = { newsLedger: "0.0.11720675", decisions: "0.0.11730786", lineage: "0.0.11730787" };

export const HASHSCAN = "https://hashscan.io/testnet";
export const ENS_APP = "https://sepolia.app.ens.domains";
export const MIRROR = process.env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";

// A slow source must not hold the page; a missing value renders as its placeholder.
const TIMEOUT_MS = 4000;

export async function loadStats(): Promise<Stats | null> {
  try {
    const res = await fetch(`${API_URL}/v1/stats`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? parseStats(await res.json()) : null;
  } catch {
    return null;
  }
}

// The newest settled sale on the news ledger, read straight from the public mirror node.
export async function loadLatestSale(): Promise<LedgerEvent | null> {
  try {
    const res = await fetch(`${MIRROR}/api/v1/topics/${TOPICS.newsLedger}/messages?order=desc&limit=25`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { messages?: { message?: unknown }[] };
    for (const m of body.messages ?? []) {
      try {
        const event = decodeTopicMessage(String(m.message), LedgerEvent.parse);
        if (event.direction === "INBOUND_SALE" && event.reconciliation === "MATCH") return event;
      } catch {
        // skip messages that are not ledger events
      }
    }
    return null;
  } catch {
    return null;
  }
}
