import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TopicCache } from "./cache.ts";

const MIRROR = "https://mirror-sec01-cache.test";
const TOPIC = "0.0.5006";
const OPERATOR = "0.0.11703392";

// The cache stores every message with its payer and filters at read time, so a
// change to DARWIN_ALLOWED_PAYERS works without rebuilding the cache.
test("SEC-01: the topic cache drops messages from payers outside DARWIN_ALLOWED_PAYERS", async () => {
  const messages = [OPERATOR, "0.0.666", OPERATOR].map((payer, i) => ({
    sequence_number: i + 1,
    consensus_timestamp: `1700000000.00000000${i + 1}`,
    payer_account_id: payer,
    message: Buffer.from(JSON.stringify({ n: i + 1 }), "utf8").toString("base64"),
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const gt = /^gt:(\d+)$/.exec(url.searchParams.get("sequencenumber") ?? "");
    const page = messages.filter((m) => m.sequence_number > (gt ? Number(gt[1]) : 0));
    return new Response(JSON.stringify({ messages: page, links: { next: null } }), { status: 200 });
  }) as typeof fetch;
  const saved = process.env.DARWIN_ALLOWED_PAYERS;
  const dir = mkdtempSync(join(tmpdir(), "darwin-sec01-"));
  const path = join(dir, "cache.sqlite");
  const cache = new TopicCache({ path, warn: () => {} });
  const parse = (input: unknown) => (input as { n: number }).n;
  try {
    process.env.DARWIN_ALLOWED_PAYERS = `${OPERATOR},0.0.11730921`;
    assert.deepEqual(await cache.readTopic(MIRROR, TOPIC, parse), [1, 3]);

    // Stored unfiltered, with the payer: lifting the filter needs no rebuild.
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const payers = db
        .prepare("SELECT payer_account_id AS p FROM hcs_messages WHERE topic_id = ? ORDER BY sequence_number")
        .all(TOPIC)
        .map((row) => (row as { p: string }).p);
      assert.deepEqual(payers, [OPERATOR, "0.0.666", OPERATOR]);
    } finally {
      db.close();
    }
    delete process.env.DARWIN_ALLOWED_PAYERS;
    assert.deepEqual(await cache.readTopic(MIRROR, TOPIC, parse), [1, 2, 3]);
  } finally {
    cache.close();
    globalThis.fetch = originalFetch;
    if (saved === undefined) delete process.env.DARWIN_ALLOWED_PAYERS;
    else process.env.DARWIN_ALLOWED_PAYERS = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
