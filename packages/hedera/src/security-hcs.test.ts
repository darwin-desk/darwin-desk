import { test } from "node:test";
import assert from "node:assert/strict";
import { fromAllowedPayers, readTopicJson } from "./index.ts";

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

// Topics are created without a submit key, so anyone can publish to them; the
// mirror tells who paid for each message, and readers need that to filter.
test("SEC-01: readTopicJson exposes who paid for each message so readers can drop strangers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      messages: [
        {
          sequence_number: 1,
          consensus_timestamp: "1796340425.673344551",
          payer_account_id: "0.0.666",
          message: encode({ agent: "news", committed: true }),
        },
      ],
    }),
  })) as unknown as typeof fetch;
  try {
    const [message] = await readTopicJson("https://mirror.example.test", "0.0.123", (value) => value);
    assert.ok(message);
    assert.equal((message as unknown as { payerAccountId?: string }).payerAccountId, "0.0.666");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SEC-01: messages from payers outside DARWIN_ALLOWED_PAYERS are dropped, unset keeps all", async () => {
  const operator = "0.0.11703392";
  const page = [operator, "0.0.666", operator].map((payer, i) => ({
    sequence_number: i + 1,
    consensus_timestamp: `1796340425.00000000${i}`,
    payer_account_id: payer,
    message: encode({ seq: i + 1 }),
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ messages: page }) })) as unknown as typeof fetch;
  const saved = process.env.DARWIN_ALLOWED_PAYERS;
  try {
    const read = await readTopicJson("https://mirror.example.test", "0.0.123", (value) => value as { seq: number });

    process.env.DARWIN_ALLOWED_PAYERS = `${operator}, 0.0.11730921`;
    assert.deepEqual(
      fromAllowedPayers("0.0.123", read).map((m) => m.value.seq),
      [1, 3],
    );

    delete process.env.DARWIN_ALLOWED_PAYERS;
    assert.equal(fromAllowedPayers("0.0.123", read).length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    if (saved === undefined) delete process.env.DARWIN_ALLOWED_PAYERS;
    else process.env.DARWIN_ALLOWED_PAYERS = saved;
  }
});
