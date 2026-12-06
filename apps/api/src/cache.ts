// Incremental SQLite cache for HCS topic reads (SPEC.md §9: "SQLite cache; HCS
// is the source of truth"). Every (topic, sequence number) is stored once with
// its raw payload and consensus timestamp, scoped by mirror URL so a different
// mirror (or a test's fake one) never sees another's rows. A read asks the mirror
// node only for
// messages after the highest cached sequence number, then parses the whole topic
// from the cache in sequence order.
//
// The cache is disposable: deleting data/cache.sqlite loses nothing, the next
// read rebuilds it from the mirror. If the database cannot be opened or used
// (node:sqlite missing, unreadable or corrupt file), reads go straight to the
// mirror and one warning is logged per process; a broken cache never fails a
// request. Mirror errors still reject, exactly as an uncached read does.
//
// Paging mirrors readTopicJson in @darwin/hedera (order=asc, limit=100,
// sequencenumber=gt:N, 404 = no messages) but keeps unparsable payloads, so a
// malformed message is stored once and skipped at parse time instead of being
// fetched again on every read.
//
// SEC-01: every row keeps the mirror's payer_account_id, and readTopic drops
// rows from payers outside DARWIN_ALLOWED_PAYERS at read time, so a change to
// the allowed list takes effect without rebuilding the cache.

import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fromAllowedPayers } from "@darwin/hedera";

/** Repo-root data/ (mounted at /app/data in docker-compose.yml). */
export const DEFAULT_CACHE_PATH = resolve(import.meta.dirname, "../../../data/cache.sqlite");

const PAGE_LIMIT = 100;
const SCHEMA_VERSION = 2;
// Bounds the "already warned" set for skipped messages.
const MAX_WARNED = 10_000;

interface RawMessage {
  sequenceNumber: number;
  consensusTimestamp: string;
  /** Who paid for the message; null if the mirror did not say. */
  payerAccountId: string | null;
  /** Decoded message text: the JSON the publisher submitted. */
  payload: string;
}

interface MirrorMessagesResponse {
  messages?: { sequence_number?: unknown; message?: unknown; consensus_timestamp?: unknown; payer_account_id?: unknown }[];
  links?: { next?: unknown };
}

export interface TopicCacheOptions {
  /** SQLite file; defaults to DEFAULT_CACHE_PATH. ":memory:" works for tests. */
  path?: string;
  /** Log sink for the one "cache disabled" warning and skipped messages. */
  warn?: (message: string) => void;
}

// A database failure, as opposed to a mirror failure: it turns the cache off
// instead of failing the read.
class CacheUnavailable extends Error {}

function dbStep<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw new CacheUnavailable(String(error), { cause: error });
  }
}

// Pages the topic after `after` oldest-first, handing each page to onPage. Stops
// on an empty page, on links.next === null, or when the mirror stops advancing.
async function fetchAfter(
  mirrorUrl: string,
  topicId: string,
  after: number,
  onPage: (page: RawMessage[]) => void,
): Promise<void> {
  let cursor = after;
  for (;;) {
    const query = `order=asc&limit=${PAGE_LIMIT}${cursor > 0 ? `&sequencenumber=gt:${cursor}` : ""}`;
    const res = await fetch(`${mirrorUrl}/api/v1/topics/${topicId}/messages?${query}`);
    // A just-created topic is not on the mirror node yet; that means "no messages", not an error.
    if (res.status === 404) return;
    if (!res.ok) throw new Error(`mirror query for topic ${topicId} failed: HTTP ${res.status}`);
    const body = (await res.json()) as MirrorMessagesResponse;
    const page: RawMessage[] = [];
    for (const message of body.messages ?? []) {
      const sequenceNumber = Number(message.sequence_number);
      if (!Number.isSafeInteger(sequenceNumber) || sequenceNumber <= cursor) continue;
      page.push({
        sequenceNumber,
        consensusTimestamp: String(message.consensus_timestamp),
        payerAccountId: typeof message.payer_account_id === "string" ? message.payer_account_id : null,
        payload: Buffer.from(String(message.message), "base64").toString("utf8"),
      });
    }
    if (page.length === 0) return;
    onPage(page);
    cursor = Math.max(...page.map((message) => message.sequenceNumber));
    if (body.links !== undefined && body.links.next === null) return;
  }
}

export class TopicCache {
  readonly #path: string;
  readonly #warn: (message: string) => void;
  /** undefined: not opened yet; null: disabled for this process. */
  #db: DatabaseSync | null | undefined;
  #opening: Promise<DatabaseSync | null> | undefined;
  readonly #inflight = new Map<string, Promise<RawMessage[]>>();
  readonly #warnedSkips = new Set<string>();

  constructor(options: TopicCacheOptions = {}) {
    this.#path = options.path ?? DEFAULT_CACHE_PATH;
    this.#warn = options.warn ?? ((message) => console.warn(message));
  }

  /** Every message of the topic, oldest first; messages `parse` rejects are skipped. */
  async readTopic<T>(mirrorUrl: string, topicId: string, parse: (input: unknown) => T): Promise<T[]> {
    const rows = (await this.#rows(mirrorUrl, topicId)).map((row) => ({
      sequenceNumber: row.sequenceNumber,
      consensusTimestamp: row.consensusTimestamp,
      ...(row.payerAccountId !== null ? { payerAccountId: row.payerAccountId } : {}),
      value: row.payload,
    }));
    const values: T[] = [];
    for (const row of fromAllowedPayers(topicId, rows)) {
      try {
        values.push(parse(JSON.parse(row.value)));
      } catch (error) {
        this.#warnSkip(topicId, row.sequenceNumber, error);
      }
    }
    return values;
  }

  close(): void {
    if (this.#db) this.#db.close();
    this.#db = undefined;
    this.#opening = undefined;
  }

  async #rows(mirrorUrl: string, topicId: string): Promise<RawMessage[]> {
    const db = await this.#open();
    if (db === null) return this.#readDirect(mirrorUrl, topicId);
    // Concurrent reads of one topic share a single sync: one mirror fetch, one insert.
    const key = `${mirrorUrl}\u0000${topicId}`;
    let pending = this.#inflight.get(key);
    if (pending === undefined) {
      pending = this.#sync(db, mirrorUrl, topicId).finally(() => this.#inflight.delete(key));
      this.#inflight.set(key, pending);
    }
    try {
      return await pending;
    } catch (error) {
      if (!(error instanceof CacheUnavailable)) throw error;
      this.#disable(error.cause ?? error);
      return this.#readDirect(mirrorUrl, topicId);
    }
  }

  async #sync(db: DatabaseSync, mirrorUrl: string, topicId: string): Promise<RawMessage[]> {
    const last = dbStep(() => {
      const row = db
        .prepare(
          "SELECT COALESCE(MAX(sequence_number), 0) AS last FROM hcs_messages WHERE mirror_url = ? AND topic_id = ?",
        )
        .get(mirrorUrl, topicId) as { last: number } | undefined;
      return Number(row?.last ?? 0);
    });
    const insert = dbStep(() =>
      db.prepare(
        "INSERT OR IGNORE INTO hcs_messages (mirror_url, topic_id, sequence_number, consensus_timestamp, payer_account_id, payload) VALUES (?, ?, ?, ?, ?, ?)",
      ),
    );
    await fetchAfter(mirrorUrl, topicId, last, (page) =>
      dbStep(() => {
        db.exec("BEGIN");
        try {
          for (const m of page) insert.run(mirrorUrl, topicId, m.sequenceNumber, m.consensusTimestamp, m.payerAccountId, m.payload);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }),
    );
    return dbStep(() =>
      (
        db
          .prepare(
            "SELECT sequence_number, consensus_timestamp, payer_account_id, payload FROM hcs_messages WHERE mirror_url = ? AND topic_id = ? ORDER BY sequence_number",
          )
          .all(mirrorUrl, topicId) as {
          sequence_number: number;
          consensus_timestamp: string;
          payer_account_id: string | null;
          payload: string;
        }[]
      ).map((row) => ({
        sequenceNumber: Number(row.sequence_number),
        consensusTimestamp: row.consensus_timestamp,
        payerAccountId: row.payer_account_id,
        payload: row.payload,
      })),
    );
  }

  async #readDirect(mirrorUrl: string, topicId: string): Promise<RawMessage[]> {
    const rows: RawMessage[] = [];
    await fetchAfter(mirrorUrl, topicId, 0, (page) => rows.push(...page));
    return rows;
  }

  async #open(): Promise<DatabaseSync | null> {
    // A deleted cache file is rebuilt from the mirror; without this check the
    // open handle would keep writing to the unlinked file until a restart.
    if (this.#db && this.#path !== ":memory:" && !existsSync(this.#path)) this.close();
    if (this.#db !== undefined) return this.#db;
    this.#opening ??= (async () => {
      try {
        const { DatabaseSync } = await import("node:sqlite");
        if (this.#path !== ":memory:") mkdirSync(dirname(this.#path), { recursive: true });
        const db = new DatabaseSync(this.#path);
        try {
          db.exec("PRAGMA busy_timeout = 2000");
          const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
          if (version !== SCHEMA_VERSION) {
            // Older or foreign layout: the cache is disposable, start over.
            db.exec("DROP TABLE IF EXISTS hcs_messages");
            db.exec(`CREATE TABLE hcs_messages (
              mirror_url TEXT NOT NULL,
              topic_id TEXT NOT NULL,
              sequence_number INTEGER NOT NULL,
              consensus_timestamp TEXT NOT NULL,
              payer_account_id TEXT,
              payload TEXT NOT NULL,
              PRIMARY KEY (mirror_url, topic_id, sequence_number)
            ) WITHOUT ROWID`);
            db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
          }
        } catch (error) {
          db.close();
          throw error;
        }
        this.#db = db;
      } catch (error) {
        this.#disable(error);
      }
      this.#opening = undefined;
      return this.#db ?? null;
    })();
    return this.#opening;
  }

  #disable(error: unknown): void {
    if (this.#db === null) return;
    try {
      this.#db?.close();
    } catch {
      // already unusable
    }
    this.#db = null;
    this.#warn(`HCS cache disabled (${this.#path}): ${String(error)}; reading the mirror node directly`);
  }

  #warnSkip(topicId: string, sequenceNumber: number, error: unknown): void {
    const key = `${topicId}:${sequenceNumber}`;
    if (this.#warnedSkips.has(key)) return;
    if (this.#warnedSkips.size >= MAX_WARNED) this.#warnedSkips.clear();
    this.#warnedSkips.add(key);
    this.#warn(`topic ${topicId} seq ${sequenceNumber} skipped: ${String(error)}`);
  }
}

let defaultCache: TopicCache | undefined;

/** Replaces the process-wide cache (tests point it at ":memory:"). */
export function configureTopicCache(options: TopicCacheOptions = {}): void {
  defaultCache?.close();
  defaultCache = new TopicCache(options);
}

/**
 * Drop-in for reads.ts readAllTopicValues: every message of the topic, oldest
 * first, through the process-wide cache at DEFAULT_CACHE_PATH.
 */
export function readTopicCached<T>(mirrorUrl: string, topicId: string, parse: (input: unknown) => T): Promise<T[]> {
  defaultCache ??= new TopicCache();
  return defaultCache.readTopic(mirrorUrl, topicId, parse);
}
