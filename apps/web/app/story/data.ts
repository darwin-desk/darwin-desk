import { decodeTopicMessage } from "@darwin/hedera";
import { LedgerEvent, LineageEvent, TraderControl, TraderDecision } from "@darwin/shared";
import { parseStats, type Stats } from "../lineage.tsx";

// Copied from config/testnet.json.
export const PARENT = "darwin-desk-s3-5bf212.eth";
export const TOPICS = { newsLedger: "0.0.11720675", decisions: "0.0.11730786", lineage: "0.0.11730787" };

export const HASHSCAN = "https://hashscan.io/testnet";
export const ENS_APP = "https://sepolia.app.ens.domains";
export const MIRROR = process.env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";

// A slow source must not hold the page; a missing value renders as its placeholder or is left out.
const TIMEOUT_MS = 4000;

export const messageUrl = (topicId: string, seq: number) => `${MIRROR}/api/v1/topics/${topicId}/messages/${seq}`;

async function readApi<T>(path: string, parse: (body: unknown) => T): Promise<T | null> {
  try {
    const res = await fetch(`${API_URL}${path}`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? parse(await res.json()) : null;
  } catch {
    return null;
  }
}

export const loadStats = (): Promise<Stats | null> => readApi("/v1/stats", parseStats);
export const loadTraderControl = () => readApi("/v1/trader/control", (body) => TraderControl.parse(body));

interface TopicMessage<T> {
  seq: number;
  value: T;
}

// Newest first, up to `pages` x 100 messages; messages that do not parse are skipped.
// History does not change, so a short revalidate window keeps repeat renders fast.
async function readTopic<T>(topicId: string, parse: (input: unknown) => T, pages: number): Promise<TopicMessage<T>[]> {
  const out: TopicMessage<T>[] = [];
  let next: string | null = `/api/v1/topics/${topicId}/messages?order=desc&limit=100`;
  try {
    for (let page = 0; page < pages && next !== null; page++) {
      const res = await fetch(`${MIRROR}${next}`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) break;
      const body = (await res.json()) as {
        messages?: { message?: unknown; sequence_number?: unknown }[];
        links?: { next?: string | null };
      };
      for (const m of body.messages ?? []) {
        try {
          out.push({ seq: Number(m.sequence_number), value: decodeTopicMessage(String(m.message), parse) });
        } catch {
          // not a message of this type
        }
      }
      next = body.links?.next ?? null;
    }
  } catch {
    // keep what was read before the failure
  }
  return out;
}

export type StoryTone = "money" | "proof" | "refuse" | "muted";
export interface StoryEvent {
  code: string;
  tone: StoryTone;
  text: string;
  href: string;
}

export interface StoryData {
  sale: LedgerEvent | null;
  // stage event cards per chapter, built only from real HCS records
  events: Record<number, StoryEvent[]>;
  trader: {
    decision: TopicMessage<TraderDecision> | null;
    swap: TopicMessage<TraderDecision> | null;
  };
}

// Event cards name agents by their label; the stage already shows each full ENS name.
const short = (name: string) => name.replace(`.${PARENT}`, "");

export async function loadStory(): Promise<StoryData> {
  const [ledger, decisions, lineage] = await Promise.all([
    readTopic(TOPICS.newsLedger, LedgerEvent.parse, 5),
    readTopic(TOPICS.decisions, TraderDecision.parse, 6),
    readTopic(TOPICS.lineage, LineageEvent.parse, 1),
  ]);

  // Reconciliation re-publishes an intent; the newest MATCH record is a settled sale.
  const sales = ledger.filter((m) => m.value.direction === "INBOUND_SALE" && m.value.reconciliation === "MATCH");
  const sale = sales[0] ?? null;
  const externalSale = sales.find((m) => m.value.counterparty_type === "EXTERNAL") ?? null;
  const reprice = ledger.find((m) => m.value.action_taken?.startsWith("AUTO_REPRICE")) ?? null;
  const controlFailed =
    decisions.find((m) => m.value.action === "VERIFY_FAILED" && m.value.seller?.startsWith("control.")) ?? null;
  const retired = lineage.find((m) => m.value.type === "RETIREMENT" && m.value.agent.startsWith("control.")) ?? null;
  const born = lineage.find((m) => m.value.type === "BIRTH" && m.value.agent.startsWith("flow-g1.")) ?? null;

  const earn: StoryEvent[] = [];
  const shownSale = externalSale ?? sale;
  if (shownSale?.value.tx_id) {
    const s = shownSale.value;
    earn.push({
      code: "SALE",
      tone: "money",
      text: `+${s.settled} HBAR from ${s.counterparty} · ${s.counterparty_type}`,
      href: `${HASHSCAN}/transaction/${s.tx_id}`,
    });
  }
  // action_taken reads "AUTO_REPRICE <old> -> <new>"
  const prices = reprice?.value.action_taken?.match(/AUTO_REPRICE ([\d.]+) -> ([\d.]+)/);
  if (reprice && prices) {
    earn.push({
      code: Number(prices[2]) > Number(prices[1]) ? "PRICE_UP" : "PRICE_DOWN",
      tone: "money",
      text: `${prices[1]} → ${prices[2]} HBAR`,
      href: messageUrl(TOPICS.newsLedger, reprice.seq),
    });
  }

  const verify: StoryEvent[] = controlFailed
    ? [
        {
          code: "VERIFY_FAILED",
          tone: "refuse",
          text: `${short(controlFailed.value.seller ?? "")}${controlFailed.value.reason ? ` · ${controlFailed.value.reason}` : ""} · no payment`,
          href: messageUrl(TOPICS.decisions, controlFailed.seq),
        },
      ]
    : [];

  const evolve: StoryEvent[] = [];
  if (retired) {
    evolve.push({
      code: "RETIRED",
      tone: "muted",
      text: `${short(retired.value.agent)} · ${retired.value.reason}`,
      href: messageUrl(TOPICS.lineage, retired.seq),
    });
  }
  if (born) {
    evolve.push({
      code: "BORN",
      tone: "money",
      text: `${short(born.value.agent)} · generation ${born.value.generation} · parent ${short(born.value.parent ?? "none")}`,
      href: messageUrl(TOPICS.lineage, born.seq),
    });
  }

  return {
    sale: sale?.value ?? null,
    events: { 1: earn, 2: verify, 3: evolve },
    trader: {
      decision: decisions.find((m) => m.value.action === "TRADE" || m.value.action === "NO_TRADE") ?? null,
      swap: decisions.find((m) => m.value.action === "TRADE" && m.value.txId !== null) ?? null,
    },
  };
}
