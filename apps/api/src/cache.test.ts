// Incremental HCS cache (cache.ts) against a fake mirror node: fetch is swapped
// on globalThis (pattern from packages/hedera/src/hcs.test.ts), so no network.
// Each test gets its own temp directory for the SQLite file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TopicCache } from "./cache.ts";

const MIRROR = "https://mirror.test";
const TOPIC = "0.0.5005";

interface Payload {
  n: number;
}

// Stand-in for a zod schema's parse: throws on anything that is not { n: number }.
function parsePayload(input: unknown): Payload {
  if (typeof input !== "object" || input === null || typeof (input as Payload).n !== "number") {
    throw new Error("invalid payload");
  }
  return { n: (input as Payload).n };
}

interface FakeMirror {
  /** Topic id → raw message texts, oldest first (sequence number = index + 1). */
  topics: Map<string, string[]>;
  /** Every mirror URL requested, in order. */
  urls: string[];
  /** Messages returned over all responses. */
  served: number;
  /** HTTP status override per topic (e.g. 500). */
  status: Map<string, number>;
  restore: () => void;
}

function fakeMirror(): FakeMirror {
  const mirror: FakeMirror = {
    topics: new Map(),
    urls: [],
    served: 0,
    status: new Map(),
    restore: () => {},
  };
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    mirror.urls.push(url.href);
    const match = /^\/api\/v1\/topics\/([^/]+)\/messages$/.exec(url.pathname);
    if (!match) return new Response("not found", { status: 404 });
    const topicId = match[1]!;
    const status = mirror.status.get(topicId);
    if (status !== undefined) return new Response("{}", { status });
    const texts = mirror.topics.get(topicId);
    if (texts === undefined) return new Response("{}", { status: 404 });
    // Let the event loop interleave concurrent readers, like a real network call.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const gt = /^gt:(\d+)$/.exec(url.searchParams.get("sequencenumber") ?? "");
    const after = gt ? Number(gt[1]) : 0;
    const page = texts.slice(after, after + limit).map((text, i) => ({
      sequence_number: after + i + 1,
      consensus_timestamp: `1700000000.${String(after + i + 1).padStart(9, "0")}`,
      message: Buffer.from(text, "utf8").toString("base64"),
    }));
    mirror.served += page.length;
    const more = after + limit < texts.length;
    const next = more ? `/api/v1/topics/${topicId}/messages?limit=${limit}&sequencenumber=gt:${after + limit}` : null;
    return new Response(JSON.stringify({ messages: page, links: { next } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  mirror.restore = () => {
    globalThis.fetch = original;
  };
  return mirror;
}

const payloads = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, i) => JSON.stringify({ n: from + i }));

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "darwin-cache-"));
}

function rowCount(path: string, topicId = TOPIC): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Number((db.prepare("SELECT COUNT(*) AS c FROM hcs_messages WHERE topic_id = ?").get(topicId) as { c: number }).c);
  } finally {
    db.close();
  }
}

// Reference: the uncached read as reads.ts readAllTopicValues + hcs.ts
// readTopicJson do it today (page whole topic, skip what parse rejects).
async function readUncached<T>(topicId: string, parse: (input: unknown) => T): Promise<T[]> {
  const values: T[] = [];
  let after: number | undefined;
  for (;;) {
    const query = `order=asc&limit=100${after !== undefined ? `&sequencenumber=gt:${after}` : ""}`;
    const res = await fetch(`${MIRROR}/api/v1/topics/${topicId}/messages?${query}`);
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { messages: { sequence_number: number; message: string }[] };
    let last: number | undefined;
    for (const message of body.messages) {
      last = message.sequence_number;
      try {
        values.push(parse(JSON.parse(Buffer.from(message.message, "base64").toString("utf8"))));
      } catch {
        // skipped
      }
    }
    if (last === undefined || last === after) break;
    after = last;
  }
  return values;
}

test("second read fetches only the messages after the cached ones", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const warnings: string[] = [];
  const cache = new TopicCache({ path: join(dir, "cache.sqlite"), warn: (m) => warnings.push(m) });
  try {
    mirror.topics.set(TOPIC, payloads(1, 150));
    const first = await cache.readTopic(MIRROR, TOPIC, parsePayload);
    assert.equal(first.length, 150);
    assert.equal(mirror.served, 150);

    mirror.topics.get(TOPIC)!.push(...payloads(151, 3));
    mirror.urls.length = 0;
    mirror.served = 0;
    const second = await cache.readTopic(MIRROR, TOPIC, parsePayload);
    assert.deepEqual(
      second.map((p) => p.n),
      Array.from({ length: 153 }, (_, i) => i + 1),
    );
    assert.equal(mirror.served, 3, "only the three new messages come from the mirror");
    assert.equal(mirror.urls.length, 1);
    assert.match(mirror.urls[0]!, /sequencenumber=gt%3A150|sequencenumber=gt:150/);

    // Nothing new: one request, nothing served, same answer.
    mirror.served = 0;
    assert.deepEqual(await cache.readTopic(MIRROR, TOPIC, parsePayload), second);
    assert.equal(mirror.served, 0);
    assert.equal(rowCount(join(dir, "cache.sqlite")), 153);
    assert.deepEqual(warnings, []);
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cached result equals the uncached read, malformed messages skipped the same way", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const warnings: string[] = [];
  const cache = new TopicCache({ path: join(dir, "cache.sqlite"), warn: (m) => warnings.push(m) });
  try {
    const texts = [...payloads(1, 120), "not json {", JSON.stringify({ wrong: true }), ...payloads(200, 5)];
    mirror.topics.set(TOPIC, texts);
    const expected = await readUncached(TOPIC, parsePayload);
    assert.equal(expected.length, 125);

    const cold = await cache.readTopic(MIRROR, TOPIC, parsePayload);
    const warm = await cache.readTopic(MIRROR, TOPIC, parsePayload);
    assert.deepEqual(cold, expected);
    assert.deepEqual(warm, expected);
    // Both bad messages are stored (raw) and skipped at parse time, warned once each.
    assert.equal(rowCount(join(dir, "cache.sqlite")), 127);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0]!, /seq 121 skipped/);
    assert.match(warnings[1]!, /seq 122 skipped/);

    // Identity parse (the resolutions counter) sees the JSON-valid malformed one.
    const identity = await cache.readTopic(MIRROR, TOPIC, (v) => v);
    assert.deepEqual(identity, await readUncached(TOPIC, (v) => v));
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt cache file falls back to the mirror with one warning", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const warnings: string[] = [];
  const path = join(dir, "cache.sqlite");
  writeFileSync(path, "this is not a sqlite database, just garbage bytes ".repeat(100));
  const cache = new TopicCache({ path, warn: (m) => warnings.push(m) });
  try {
    mirror.topics.set(TOPIC, payloads(1, 30));
    const expected = await readUncached(TOPIC, parsePayload);
    assert.deepEqual(await cache.readTopic(MIRROR, TOPIC, parsePayload), expected);
    assert.deepEqual(await cache.readTopic(MIRROR, TOPIC, parsePayload), expected);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /HCS cache disabled/);
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unopenable cache path falls back to the mirror with one warning", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const warnings: string[] = [];
  // A directory where the database file should be: SQLite cannot open it.
  const cache = new TopicCache({ path: dir, warn: (m) => warnings.push(m) });
  try {
    mirror.topics.set(TOPIC, payloads(1, 10));
    const [a, b] = await Promise.all([
      cache.readTopic(MIRROR, TOPIC, parsePayload),
      cache.readTopic(MIRROR, TOPIC, parsePayload),
    ]);
    assert.equal(a.length, 10);
    assert.deepEqual(a, b);
    assert.equal(warnings.length, 1);
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mirror errors still reject and 404 still means no messages", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const cache = new TopicCache({ path: join(dir, "cache.sqlite"), warn: () => {} });
  try {
    assert.deepEqual(await cache.readTopic(MIRROR, "0.0.404", parsePayload), []);
    mirror.status.set(TOPIC, 500);
    await assert.rejects(cache.readTopic(MIRROR, TOPIC, parsePayload), /HTTP 500/);
    // The cache is still on after a mirror failure.
    mirror.status.delete(TOPIC);
    mirror.topics.set(TOPIC, payloads(1, 4));
    assert.equal((await cache.readTopic(MIRROR, TOPIC, parsePayload)).length, 4);
    assert.equal(rowCount(join(dir, "cache.sqlite")), 4);
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent reads do not duplicate rows", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const path = join(dir, "cache.sqlite");
  const cache = new TopicCache({ path, warn: () => {} });
  // A second instance on the same file, like a second process.
  const other = new TopicCache({ path, warn: () => {} });
  try {
    mirror.topics.set(TOPIC, payloads(1, 250));
    const [a, b] = await Promise.all([
      cache.readTopic(MIRROR, TOPIC, parsePayload),
      cache.readTopic(MIRROR, TOPIC, parsePayload),
    ]);
    assert.equal(a.length, 250);
    assert.deepEqual(a, b);
    assert.equal(mirror.served, 250, "one shared sync, not two");

    mirror.topics.get(TOPIC)!.push(...payloads(251, 120));
    const [c, d] = await Promise.all([
      cache.readTopic(MIRROR, TOPIC, parsePayload),
      other.readTopic(MIRROR, TOPIC, parsePayload),
    ]);
    assert.equal(c.length, 370);
    assert.deepEqual(c, d);
    assert.equal(rowCount(path), 370);
  } finally {
    cache.close();
    other.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleting the cache file rebuilds it from the mirror", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const path = join(dir, "cache.sqlite");
  const cache = new TopicCache({ path, warn: () => {} });
  try {
    mirror.topics.set(TOPIC, payloads(1, 40));
    const before = await cache.readTopic(MIRROR, TOPIC, parsePayload);
    rmSync(path);
    mirror.served = 0;
    const after = await cache.readTopic(MIRROR, TOPIC, parsePayload);
    assert.deepEqual(after, before);
    assert.equal(mirror.served, 40, "whole topic fetched again");
    assert.equal(rowCount(path), 40);
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the same topic on two mirror URLs keeps separate rows", async () => {
  const dir = tempDir();
  const mirror = fakeMirror();
  const cache = new TopicCache({ path: join(dir, "cache.sqlite"), warn: () => {} });
  try {
    mirror.topics.set(TOPIC, payloads(1, 5));
    assert.equal((await cache.readTopic(MIRROR, TOPIC, parsePayload)).length, 5);
    // A second fake mirror (another test, another network) with a shorter topic.
    mirror.topics.set(TOPIC, payloads(100, 2));
    const other = await cache.readTopic("https://other-mirror.test", TOPIC, parsePayload);
    assert.deepEqual(
      other.map((p) => p.n),
      [100, 101],
    );
    assert.equal(rowCount(join(dir, "cache.sqlite")), 7);
  } finally {
    cache.close();
    mirror.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});
