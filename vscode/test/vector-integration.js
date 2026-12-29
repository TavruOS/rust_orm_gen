"use strict";
const { execFileSync } = require("node:child_process");
const http = require("node:http");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const P = require("../src/providers");
const D = require("../src/design-document");
const containers = [];
const docker = (args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 60000,
    stdio: ["ignore", "pipe", "pipe"],
  });
const properties = (doc) =>
  Object.fromEntries(
    doc.tables[0].columns.map((column) => [column.name, column.dataType]),
  );
async function ready(check) {
  for (let n = 0; n < 60; n++) {
    try {
      if (await check()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw Error("Vector fixture did not become ready");
}
async function send(origin, route, method, body, headers = {}) {
  const response = await fetch(origin + route, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(response.ok, await response.text());
}
async function contracts(onSnapshot) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push({
      route: req.url,
      method: req.method,
      headers: req.headers,
      body: raw ? JSON.parse(raw) : null,
    });
    let data;
    if (
      req.method === "GET" &&
      req.url === "/indexes" &&
      req.headers["api-key"] === "fixture-cloud-token"
    )
      data = {
        indexes: [
          {
            name: "cloud-index",
            status: { state: "Ready" },
            schema: {
              fields: {
                embedding: {
                  type: "dense_vector",
                  dimension: 8,
                  metric: "cosine",
                },
              },
            },
          },
        ],
        incompatible_indexes: [],
      };
    else if (
      req.method === "POST" &&
      req.url === "/v2/vectordb/collections/list" &&
      req.headers.authorization === "Bearer fixture-cloud-token"
    )
      data = { code: 0, data: ["cloud_collection"] };
    else if (
      req.method === "POST" &&
      req.url === "/v2/vectordb/collections/describe" &&
      req.headers.authorization === "Bearer fixture-cloud-token"
    )
      data = {
        code: 0,
        data: {
          collectionName: "cloud_collection",
          autoId: false,
          fields: [
            { name: "id", type: "Int64", primaryKey: true },
            {
              name: "embedding",
              type: "FloatVector",
              params: [{ key: "dim", value: "8" }],
            },
          ],
          indexes: [],
        },
      };
    else if (
      req.method === "GET" &&
      req.url === "/indexes/cloud-index" &&
      req.headers["api-key"] === "fixture-cloud-token"
    )
      data = {
        name: "cloud-index",
        host: req.headers.host,
        schema: {
          fields: { embedding: { type: "dense_vector", dimension: 8 } },
        },
      };
    else if (
      req.method === "POST" &&
      req.url === "/namespaces/__default__/documents/list"
    )
      data = { documents: [{ id: "demo-record" }] };
    else if (
      req.method === "POST" &&
      req.url === "/namespaces/__default__/documents/fetch"
    )
      data = { documents: { "demo-record": { _id: "demo-record" } } };
    else if (req.method === "POST" && req.url === "/v2/vectordb/entities/query")
      data = { code: 0, data: [{ id: 1 }] };
    else {
      res.writeHead(405);
      res.end('{"error":"unexpected metadata request"}');
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    const snapshots = [];
    for (const id of ["pinecone", "milvus"]) {
      const doc = await P.inspect(
        { provider: id, url, token: "fixture-cloud-token" },
        "scope",
      );
      assert.equal(doc.tables.length, 1);
      snapshots.push({ id, doc });
      assert.deepEqual(
        D.parseDocument(
          D.serializeDocument(
            D.rebase(D.createDesign("scope", false, id), doc),
          ),
        ).baseline,
        doc,
      );
    }
    assert.equal(calls.length, 3);
    assert.equal(calls[0].headers["x-pinecone-api-version"], "2026-10");
    assert.deepEqual(calls[1].body, { dbName: "scope" });
    assert.deepEqual(calls[2].body, {
      dbName: "scope",
      collectionName: "cloud_collection",
    });
    for (const { id, doc } of snapshots)
      await onSnapshot(id, doc, {
        provider: id,
        url,
        token: "fixture-cloud-token",
      });
    console.log(
      "PASS: Pinecone and Zilliz/Milvus documented HTTP contracts over real local HTTP; no cloud account used",
    );
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
}
async function main({ onSnapshot: capture = async () => {} } = {}) {
  const onSnapshot = async (id, doc, profile) => {
    await require("./models-fixture")(doc);
    await capture(id, doc, profile);
  };
  try {
    await contracts(onSnapshot);
    const qdrant = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "QDRANT__SERVICE__API_KEY=fixture-vector-token",
      "-p",
      "127.0.0.1::6333",
      "qdrant/qdrant@sha256:2cbc4543e574deb7df55e41eea0acfe577765ed5c3eebd850e9b6000466aeb23",
    ]).trim();
    containers.push(qdrant);
    const qport = docker(["port", qdrant, "6333/tcp"]).trim().split(":").at(-1);
    const qorigin = "http://127.0.0.1:" + qport;
    const headers = { "api-key": "fixture-vector-token" };
    await ready(
      async () => (await fetch(qorigin + "/collections", { headers })).ok,
    );
    await send(
      qorigin,
      "/collections/fixture_vectors",
      "PUT",
      {
        vectors: { dense: { size: 8, distance: "Cosine" } },
        sparse_vectors: { keywords: {} },
      },
      headers,
    );
    await send(
      qorigin,
      "/collections/fixture_vectors/index?wait=true",
      "PUT",
      { field_name: "topic", field_schema: "keyword" },
      headers,
    );
    const calls = [];
    const trace = async (url, options) => {
      calls.push({ path: url.pathname, method: options.method });
      return fetch(url, options);
    };
    const qdoc = await P.inspect(
      { provider: "qdrant", url: qorigin, token: "fixture-vector-token" },
      "qdrant",
      {},
      { fetch: trace },
    );
    assert.equal(qdoc.tables[0].name, "fixture_vectors");
    assert.match(properties(qdoc)["Vector dense"], /dimensions 8/);
    assert.equal(properties(qdoc)["Sparse vector keywords"], "sparse");
    assert.equal(properties(qdoc)["Payload field topic"], "keyword");
    assert.deepEqual(
      calls.map((c) => c.path),
      ["/collections", "/collections/fixture_vectors"],
    );
    assert.ok(calls.every((c) => c.method === "GET"));
    await assert.rejects(
      P.inspect(
        { provider: "qdrant", url: qorigin, token: "wrong-token" },
        "qdrant",
      ),
      /HTTP (401|403)/,
    );
    await onSnapshot("qdrant", qdoc, {
      provider: "qdrant",
      url: qorigin,
      token: "fixture-vector-token",
    });
    console.log(
      "PASS: Qdrant 1.21.0 real named/sparse vector and payload schema, API-key authentication, metadata-only reads",
    );
    const weaviate = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "AUTHENTICATION_ANONYMOUS_ACCESS_ENABLED=true",
      "-e",
      "DEFAULT_VECTORIZER_MODULE=none",
      "-e",
      "CLUSTER_HOSTNAME=fixture-node",
      "-e",
      "DISABLE_TELEMETRY=true",
      "-p",
      "127.0.0.1::8080",
      "cr.weaviate.io/semitechnologies/weaviate@sha256:e300d41faf1cff599b567b3120c658a5bb7edc7eef8334951316cafb2ae814c2",
    ]).trim();
    containers.push(weaviate);
    const wport = docker(["port", weaviate, "8080/tcp"])
      .trim()
      .split(":")
      .at(-1);
    const worigin = "http://127.0.0.1:" + wport;
    await ready(
      async () => (await fetch(worigin + "/v1/.well-known/ready")).ok,
    );
    await send(worigin, "/v1/schema", "POST", {
      class: "FixtureArticle",
      properties: [{ name: "title", dataType: ["text"] }],
      vectorConfig: {
        semantic: {
          vectorizer: { none: {} },
          vectorIndexType: "hnsw",
          vectorIndexConfig: { distance: "cosine" },
        },
      },
    });
    calls.length = 0;
    const wdoc = await P.inspect(
      { provider: "weaviate", url: worigin },
      "weaviate",
      {},
      { fetch: trace },
    );
    assert.equal(wdoc.tables[0].name, "FixtureArticle");
    assert.equal(properties(wdoc)["Field title"], "text");
    assert.match(properties(wdoc)["Vector semantic"], /cosine/);
    assert.deepEqual(calls, [{ path: "/v1/schema", method: "GET" }]);
    await onSnapshot("weaviate", wdoc, { provider: "weaviate", url: worigin });
    console.log(
      "PASS: Weaviate 1.41.3 real collection property/named-vector schema, metadata-only reads",
    );
  } finally {
    for (const id of containers.reverse())
      try {
        docker(["rm", "-f", id]);
      } catch {}
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

module.exports = { main };
