"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  { sampleVector, grid } = require("../src/data-preview");
const response = (value) => new Response(JSON.stringify(value));
test("record grids bound rows, columns, cell sizes and preserve NULL without HTML rendering", () => {
  const result = grid(
    Array.from({ length: 20 }, (_, id) => ({
      id,
      text: "x".repeat(4000),
      null: null,
      nested: { html: "<script>" },
    })),
    "sample",
  );
  assert.equal(result.rows.length, 10);
  assert.equal(result.rows[0][1].length, 1000);
  assert.equal(result.rows[0][2], null);
  assert.match(result.rows[0][3], /<script>/);
});
test("Qdrant preview requests ten payloads without vectors and uses protected transport", async () => {
  let called;
  const data = await sampleVector(
    { provider: "qdrant", url: "https://vectors.example", token: "secret" },
    "scope",
    "a/b",
    async (url, options) => {
      called = { url, options };
      return response({
        status: "ok",
        result: {
          points: Array.from({ length: 15 }, (_, id) => ({
            id,
            payload: { text: "example" },
          })),
        },
      });
    },
  );
  assert.equal(called.url.pathname, "/collections/a%2Fb/points/scroll");
  assert.deepEqual(JSON.parse(called.options.body), {
    limit: 10,
    with_payload: true,
    with_vector: false,
  });
  assert.equal(called.options.redirect, "error");
  assert.equal(data.rows.length, 10);
});
test("Pinecone preview rejects untrusted data hosts before sending credentials", async () => {
  let calls = 0;
  await assert.rejects(
    sampleVector(
      { provider: "pinecone", url: "https://api.pinecone.io", token: "secret" },
      "scope",
      "items",
      async () => {
        calls++;
        return response({ name: "items", host: "evil.example" });
      },
    ),
    /Untrusted/,
  );
  assert.equal(calls, 1);
});
test("record reads reject unbounded responses and remote plaintext", async () => {
  await assert.rejects(
    sampleVector(
      { provider: "qdrant", url: "http://remote.example" },
      "scope",
      "items",
      async () => {
        throw Error("must not connect");
      },
    ),
    /HTTPS/,
  );
  await assert.rejects(
    sampleVector(
      { provider: "qdrant", url: "https://example.com" },
      "scope",
      "items",
      async () => response({ payload: "x".repeat(1024 * 1024 + 1) }),
    ),
    /size limits/,
  );
});

test("record property names do not fall through to object prototypes", () => {
  const value = grid([{ constructor: "label" }, { text: "normal" }], "test");
  assert.equal(value.rows[1][0], null);
});

test("vector previews preserve large integer IDs exactly instead of rounding through JavaScript numbers", async () => {
  const data = await sampleVector(
    { provider: "qdrant", url: "https://vectors.example" },
    "scope",
    "items",
    async () =>
      new Response(
        '{"status":"ok","result":{"points":[{"id":18446744073709551615,"payload":{"big":9007199254740993}}]}}',
      ),
  );
  assert.equal(data.rows[0][0], "18446744073709551615");
  assert.ok(data.rows[0][1].includes("9007199254740993"));
});
