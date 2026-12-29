"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../src/providers");
const D = require("../src/design-document");
const response = (data) => new Response(JSON.stringify(data));
const profile = (id) => ({
  provider: id,
  url: "https://vectors.example",
  token: "fixture-secret",
});
const properties = (doc) =>
  Object.fromEntries(
    doc.tables[0].columns.map((column) => [column.name, column.dataType]),
  );
function durable(id, doc) {
  let wrapper = D.rebase(D.createDesign(doc.schema, false, id), doc);
  wrapper.design.tables[0].position = { x: 40, y: 90 };
  assert.deepEqual(D.parseDocument(D.serializeDocument(wrapper)), wrapper);
  assert.equal(P.provider(id).editable, false);
}
test("Pinecone indexes use project-key headers and pinned API, preserve schema types and discard unrelated configuration", async () => {
  let call;
  const doc = await P.inspect(
    profile("pinecone"),
    "project",
    {},
    {
      fetch: async (url, options) => {
        call = { url, options };
        return response({
          indexes: [
            {
              name: "articles",
              status: { state: "Ready" },
              schema: {
                fields: {
                  embedding: {
                    type: "dense_vector",
                    dimension: 1536,
                    metric: "cosine",
                  },
                  title: { type: "string" },
                },
              },
              tags: { secret: "not-catalog-data" },
              embed: { api_key: "must-not-be-saved" },
            },
          ],
          incompatible_indexes: [],
        });
      },
    },
  );
  assert.equal(call.url.pathname, "/indexes");
  assert.equal(call.options.method, "GET");
  assert.equal(call.options.headers["Api-Key"], "fixture-secret");
  assert.equal(call.options.headers["X-Pinecone-Api-Version"], "2026-10");
  assert.equal(call.options.redirect, "error");
  assert.match(properties(doc)["Field embedding"], /1536/);
  assert.equal(properties(doc)["Field title"], "string");
  assert.ok(!JSON.stringify(doc).includes("must-not-be-saved"));
  assert.ok(!JSON.stringify(doc).includes("not-catalog-data"));
  durable("pinecone", doc);
  await assert.rejects(
    P.inspect({ ...profile("pinecone"), token: "" }, "project"),
    /API key is required/,
  );
  await assert.rejects(
    P.inspect(
      profile("pinecone"),
      "project",
      {},
      {
        fetch: async () =>
          response({ indexes: [], incompatible_indexes: [{ name: "legacy" }] }),
      },
    ),
    /incompatible/,
  );
});
test("Qdrant named dense/sparse vectors and payload schema are metadata-only, even for a vector named size", async () => {
  const calls = [];
  const doc = await P.inspect(
    profile("qdrant"),
    "instance",
    {},
    {
      fetch: async (url, options) => {
        calls.push({ url, options });
        return response(
          url.pathname === "/collections"
            ? { status: "ok", result: { collections: [{ name: "documents" }] } }
            : {
                status: "ok",
                result: {
                  status: "green",
                  config: {
                    params: {
                      vectors: {
                        size: { size: 8, distance: "Cosine" },
                        text: { size: 32, distance: "Dot" },
                      },
                      sparse_vectors: { keywords: {} },
                    },
                  },
                  payload_schema: { topic: { data_type: "keyword" } },
                  payload: { secret: "not-schema-data" },
                },
              },
        );
      },
    },
  );
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.method, "GET");
    assert.equal(call.options.headers["api-key"], "fixture-secret");
    assert.ok(!call.url.pathname.includes("points"));
  }
  assert.match(properties(doc)["Vector size"], /dimensions 8/);
  assert.equal(properties(doc)["Sparse vector keywords"], "sparse");
  assert.equal(properties(doc)["Payload field topic"], "keyword");
  assert.ok(!JSON.stringify(doc).includes("not-schema-data"));
  durable("qdrant", doc);
});
test("Qdrant supports unnamed vector configuration and rejects unsafe names before describe requests", async () => {
  const doc = await P.inspect(
    profile("qdrant"),
    "instance",
    {},
    {
      fetch: async (url) =>
        response(
          url.pathname === "/collections"
            ? { status: "ok", result: { collections: [{ name: "single" }] } }
            : {
                status: "ok",
                result: {
                  config: {
                    params: { vectors: { size: 4, distance: "Euclid" } },
                  },
                },
              },
        ),
    },
  );
  assert.match(properties(doc)["Vector default"], /dimensions 4/);
  let calls = 0;
  await assert.rejects(
    P.inspect(
      profile("qdrant"),
      "instance",
      {},
      {
        fetch: async () => {
          calls++;
          return response({
            status: "ok",
            result: { collections: [{ name: ".." }] },
          });
        },
      },
    ),
    /Invalid/,
  );
  assert.equal(calls, 1);
});
test("Weaviate displays property definitions and named vector settings without storing module configuration or data values", async () => {
  let call;
  const doc = await P.inspect(
    profile("weaviate"),
    "cluster",
    {},
    {
      fetch: async (url, options) => {
        call = { url, options };
        return response({
          classes: [
            {
              class: "Article",
              properties: [
                { name: "title", dataType: ["text"] },
                { name: "author", dataType: ["Person"] },
              ],
              vectorConfig: {
                semantic: {
                  vectorIndexType: "hnsw",
                  vectorIndexConfig: { distance: "cosine" },
                  vectorizer: {
                    "text2vec-openai": {
                      apiKey: "private-provider-credential",
                    },
                  },
                },
              },
              moduleConfig: { secret: "never-store" },
            },
          ],
        });
      },
    },
  );
  assert.equal(call.url.pathname, "/v1/schema");
  assert.equal(call.options.headers.Authorization, "Bearer fixture-secret");
  assert.equal(call.options.method, "GET");
  assert.equal(properties(doc)["Field author"], "Person");
  assert.match(properties(doc)["Vector semantic"], /cosine/);
  assert.ok(!JSON.stringify(doc).includes("private-provider-credential"));
  assert.ok(!JSON.stringify(doc).includes("never-store"));
  durable("weaviate", doc);
});
test("Zilliz/Milvus uses only list/describe POSTs with the selected database and preserves vector field types", async () => {
  const calls = [];
  const doc = await P.inspect(
    profile("milvus"),
    "tenant_database",
    {},
    {
      fetch: async (url, options) => {
        calls.push({ url, options });
        const data = url.pathname.endsWith("/list")
          ? ["articles"]
          : {
              collectionName: "articles",
              autoId: false,
              enableDynamicField: true,
              consistencyLevel: "Bounded",
              fields: [
                { name: "id", type: "Int64", primaryKey: true },
                {
                  name: "embedding",
                  type: "FloatVector",
                  params: [{ key: "dim", value: "384" }],
                },
              ],
              indexes: [
                {
                  fieldName: "embedding",
                  indexName: "semantic",
                  metricType: "COSINE",
                },
              ],
              properties: [{ key: "credential", value: "never-store" }],
            };
        return response({ code: 0, data });
      },
    },
  );
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.method, "POST");
    assert.equal(call.options.headers.Authorization, "Bearer fixture-secret");
    assert.equal(JSON.parse(call.options.body).dbName, "tenant_database");
    assert.match(call.url.pathname, /\/(list|describe)$/);
  }
  assert.equal(JSON.parse(calls[1].options.body).collectionName, "articles");
  assert.match(properties(doc)["Field embedding"], /384/);
  assert.match(properties(doc)["Field id"], /primary key/);
  assert.ok(!JSON.stringify(doc).includes("never-store"));
  durable("milvus", doc);
  await assert.rejects(
    P.inspect(
      profile("milvus"),
      "tenant_database",
      {},
      {
        fetch: async () =>
          response({ code: 1800, message: "private-server-details" }),
      },
    ),
    (error) =>
      /API code 1800/.test(error.message) &&
      !error.message.includes("private-server-details"),
  );
});
test("vector readers reject remote plaintext, redirects, oversized/malformed results, partial catalogs and wrong identities", async () => {
  for (const id of ["pinecone", "qdrant", "weaviate", "milvus"])
    await assert.rejects(
      P.inspect({ ...profile(id), url: "http://remote.example" }, "scope"),
      /HTTPS/,
    );
  await assert.rejects(
    P.inspect(
      profile("pinecone"),
      "scope",
      {},
      {
        fetch: async () =>
          new Response("redirect", {
            status: 302,
            headers: { location: "https://other.example" },
          }),
      },
    ),
    /HTTP 302/,
  );
  await assert.rejects(
    P.inspect(
      profile("pinecone"),
      "scope",
      {},
      { fetch: async () => new Response("private-response-text") },
    ),
    (error) =>
      /malformed/.test(error.message) &&
      !error.message.includes("private-response-text"),
  );
  await assert.rejects(
    P.inspect(
      profile("pinecone"),
      "scope",
      {},
      { fetch: async () => new Response("x".repeat(4 * 1024 * 1024 + 1)) },
    ),
    /size limits/,
  );
  await assert.rejects(
    P.inspect(
      profile("weaviate"),
      "scope",
      {},
      {
        fetch: async () =>
          response({
            classes: Array.from({ length: 201 }, (_, i) => ({
              class: "c" + i,
            })),
          }),
      },
    ),
    /limit exceeded/,
  );
  await assert.rejects(
    P.inspect(
      profile("milvus"),
      "scope",
      {},
      {
        fetch: async (url) =>
          response({
            code: 0,
            data: url.pathname.endsWith("/list")
              ? ["one"]
              : { collectionName: "other", fields: [] },
          }),
      },
    ),
    /identity differs/,
  );
});

test("Milvus rejects malformed dimensions instead of silently dropping typed metadata", async () => {
  for (const dimension of ["not-a-number", 0, 1.5, 1000001])
    await assert.rejects(
      P.inspect(
        profile("milvus"),
        "default",
        {},
        {
          fetch: async (url) =>
            response({
              code: 0,
              data: url.pathname.endsWith("/list")
                ? ["items"]
                : {
                    collectionName: "items",
                    fields: [
                      {
                        name: "vector",
                        type: "FloatVector",
                        params: { dim: dimension },
                      },
                    ],
                  },
            }),
        },
      ),
      /dimensions/,
    );
});
