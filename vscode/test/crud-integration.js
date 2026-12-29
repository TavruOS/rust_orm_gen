"use strict";
const assert = require("node:assert/strict"),
  http = require("node:http"),
  path = require("node:path");
const { once } = require("node:events"),
  { promisify } = require("node:util"),
  { execFile } = require("node:child_process");
const run = promisify(execFile),
  P = require("../src/providers"),
  { prepare, dir } = require("./crud-generated");
const root = path.resolve(__dirname, "../.."),
  binary = path.join(root, "target/crud-smoke/debug/orm_crud_check");
async function check(id, url, token = "", ...args) {
  const result = await run(binary, [id, url, token, ...args], {
    timeout: 60000,
    maxBuffer: 1024 * 1024,
  });
  console.log(result.stdout.trim());
}
async function send(url, route, method, body, headers = {}) {
  const response = await fetch(url + route, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw Error(
      "Fixture HTTP " + response.status + ": " + (await response.text()),
    );
  return response.json();
}
async function contracts() {
  const state = { pinecone: new Map(), milvus: new Map() },
    calls = [];
  let failure;
  const server = http.createServer(async (req, res) => {
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : {},
        route = req.url;
      calls.push(route);
      let data;
      if (route.startsWith("/namespaces/fixture/documents/")) {
        assert.equal(req.headers["api-key"], "fixture-token");
        assert.equal(req.headers["x-pinecone-api-version"], "2026-10");
        assert.equal(req.method, "POST");
        const operation = route.split("/").at(-1),
          stored = state.pinecone;
        if (operation === "upsert") {
          assert.equal(body.documents.length, 1);
          for (const row of body.documents) stored.set(row._id, row);
          data = { upserted_count: 1 };
        } else if (operation === "fetch")
          data = {
            documents: Object.fromEntries(
              body.ids
                .filter((id) => stored.has(id))
                .map((id) => [id, stored.get(id)]),
            ),
          };
        else if (operation === "list") {
          assert.equal(body.limit, 10);
          data = {
            documents: [...stored.keys()].map((id) => ({ id })),
            pagination: null,
          };
        } else if (operation === "delete") {
          assert.equal(body.ids.length, 1);
          body.ids.forEach((id) => stored.delete(id));
          data = {};
        }
      } else if (route.startsWith("/v2/vectordb/entities/")) {
        assert.equal(req.headers.authorization, "Bearer fixture-token");
        assert.equal(req.method, "POST");
        assert.equal(body.dbName, "default");
        assert.equal(body.collectionName, "items");
        const operation = route.split("/").at(-1),
          stored = state.milvus;
        if (operation === "insert" || operation === "upsert") {
          assert.equal(body.data.length, 1);
          for (const row of body.data) stored.set(row.id, row);
          data = { code: 0, data: { insertCount: 1 } };
        } else if (operation === "get")
          data = {
            code: 0,
            data: body.id
              .filter((id) => stored.has(id))
              .map((id) => stored.get(id)),
          };
        else if (operation === "query") {
          assert.equal(body.limit, 10);
          assert.equal(body.filter, "");
          data = { code: 0, data: [...stored.values()] };
        } else if (operation === "delete") {
          assert.match(body.filter,/^id in \[.*\]$/);
          stored.delete(JSON.parse(body.filter.slice("id in ".length))[0]);
          data = { code: 0, data: { deleteCount: 1 } };
        }
      }
      assert.ok(data, "unexpected CRUD request");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    } catch (error) {
      failure = error;
      res.writeHead(500);
      res.end("{}");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    await check("pinecone", url, "fixture-token");
    await check("milvus", url, "fixture-token");
    if (failure) throw failure;
    assert.equal(state.pinecone.size, 0);
    assert.equal(state.milvus.size, 0);
    assert.equal(calls.length, 14);
    console.log(
      "PASS: generated Pinecone and Milvus clients use documented HTTP contracts (no hosted accounts)",
    );
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
}
async function main() {
  await prepare();
  await run(
    "cargo",
    [
      "test",
      "--manifest-path",
      path.join(dir, "Cargo.toml"),
      "--target-dir",
      path.join(root, "target/crud-smoke"),
    ],
    { timeout: 600000, maxBuffer: 4 * 1024 * 1024 },
  );
  await run(
    "cargo",
    [
      "build",
      "--manifest-path",
      path.join(dir, "Cargo.toml"),
      "--target-dir",
      path.join(root, "target/crud-smoke"),
    ],
    { timeout: 600000, maxBuffer: 4 * 1024 * 1024 },
  );
  console.log(
    "PASS: all generated modules compile; SQLite and DuckDB composite-key/default/array CRUD executes",
  );
  await contracts();
  await require("./providers-integration").main({
    onSnapshot: async (id, doc, profile) => {
      const sample = await P.sample(profile, doc.schema, doc.tables[0].name, {
        duckdb: process.env.DUCKDB_CLI,
        mariadb: process.env.MARIADB_CLI,
        sqlite: process.env.SQLITE_CLI,
      });
      assert.ok(sample.rows.length <= 10);
      assert.ok(sample.columns.length <= 100);
      if (id === "mariadb") {
        const url = new URL(profile.url);
        url.protocol = "mysql:";
        url.hostname = "127.0.0.1";
        url.username = "root";
        url.password = "fixture_only";
        url.search = "?ssl-mode=disabled";
        await check(id, url.toString());
      }
      if (id === "chromadb") {
        const collection = await send(
          profile.url,
          "/api/v2/tenants/default_tenant/databases/default_database/collections",
          "POST",
          { name: "items" },
        );
        await check(id, profile.url, "", collection.id);
      }
      console.log(
        "PASS: " + id + " selected-table data preview is bounded and read-only",
      );
    },
  });
  await require("./vector-integration").main({
    onSnapshot: async (id, doc, profile) => {
      if (!["qdrant", "weaviate"].includes(id)) return;
      const sample = await P.sample(profile, doc.schema, doc.tables[0].name);
      assert.ok(sample.rows.length <= 10);
      if (id === "qdrant")
        await send(
          profile.url,
          "/collections/items",
          "PUT",
          {
            vectors: { dense: { size: 3, distance: "Cosine" } },
            sparse_vectors: { keywords: {} },
          },
          { "api-key": profile.token },
        );
      else
        await send(profile.url, "/v1/schema", "POST", {
          class: "Items",
          vectorizer: "none",
          properties: [
            { name: "title", dataType: ["text"] },
            { name: "tags", dataType: ["text[]"] },
          ],
        });
      await check(id, profile.url, profile.token || "");
      console.log(
        "PASS: " +
          id +
          " read-only data preview and real generated CRUD lifecycle",
      );
    },
  });
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
