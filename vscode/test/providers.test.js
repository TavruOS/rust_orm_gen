"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const P = require("../src/providers");
const D = require("../src/design-document");
const M = require("../media/model");
async function file(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "orm-provider-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "example db");
  await fs.writeFile(file, "");
  return file;
}
const rows = [
  { kind: "schema", name: "app" },
  { kind: "table", name: "parent" },
  { kind: "table", name: "child" },
  {
    kind: "column",
    table: "parent",
    name: "id",
    type: "INTEGER",
    nullable: false,
  },
  {
    kind: "column",
    table: "child",
    name: "parent_id",
    type: "INTEGER",
    nullable: true,
  },
  {
    kind: "key",
    table: "parent",
    name: "PRIMARY",
    column: "id",
    primary: true,
  },
  {
    kind: "fk",
    table: "child",
    name: "child_parent",
    column: "parent_id",
    toTable: "parent",
    toColumn: "id",
  },
];
test("provider catalogs retain key/FK order and survive durable save/reopen", () => {
  for (const id of ["mariadb", "duckdb", "sqlite"]) {
    const snapshot = P.documentFor(id, "app", rows);
    assert.equal(snapshot.catalog.keys[0].columns[0], "id");
    assert.equal(snapshot.catalog.relationships[0].columns[0].to, "id");
    assert.equal(
      snapshot.catalog.relationships[0].deferrable,
      id === "mariadb" ? false : null,
    );
    let wrapper = D.rebase(D.createDesign("app", false, id), snapshot);
    wrapper.design.tables[0].position = { x: 20, y: 30 };
    wrapper = D.parseDocument(D.serializeDocument(wrapper));
    assert.equal(wrapper.provider, id);
    assert.equal(wrapper.design.tables[0].position.x, 20);
    assert.throws(() => M.migration(wrapper.design), /PostgreSQL/);
    const edited = structuredClone(wrapper.design);
    edited.tables.push({ name: "bad", draft: true, columns: [] });
    assert.throws(() => D.updateDesign(wrapper, edited));
    assert.throws(() => D.rebase(wrapper, M.empty("app")), /schema differs/);
  }
  assert.equal(
    D.createDesign("public").provider,
    undefined,
    "legacy PostgreSQL identity is unchanged",
  );
});
test("DuckDB uses safe read-only client flags, suppresses startup files and reads catalogs only", async (t) => {
  const name = await file(t);
  const calls = [];
  const exec = async (binary, args) => {
    calls.push({ binary, args });
    const sql = args.at(-1);
    return {
      stdout: JSON.stringify(
        sql.includes("information_schema.schemata")
          ? [
              { kind: "schema", name: "app" },
              { kind: "table", name: "users" },
            ]
          : sql.includes("information_schema.columns")
            ? [
                {
                  table_name: "users",
                  column_name: "id",
                  data_type: "INTEGER",
                  is_nullable: "NO",
                  column_default: null,
                },
              ]
            : [
                {
                  table_name: "users",
                  constraint_name: "users_pk",
                  constraint_type: "PRIMARY KEY",
                  constraint_column_names: ["id"],
                },
              ],
      ),
    };
  };
  const doc = await P.inspect(
    { provider: "duckdb", file: name },
    "app",
    { duckdb: "/official/duckdb" },
    { exec },
  );
  assert.equal(doc.tables[0].columns[0].dataType, "INTEGER");
  assert.equal(doc.catalog.keys[0].primary, true);
  for (const call of calls) {
    assert.equal(call.binary, "/official/duckdb");
    for (const flag of ["-safe", "-readonly", "-no-init"])
      assert.ok(call.args.includes(flag));
    assert.ok(call.args.at(-1).startsWith("SELECT"));
  }
});
test("MariaDB keeps passwords off arguments, uses verified TLS and removes its private credential file", async () => {
  const profile = {
    provider: "mariadb",
    url: "mariadb://reader:p%22ass%0Aword@localhost/app",
    ca: "/private/ca.pem",
  };
  let config, args;
  const exec = async (_, a) => {
    args = a;
    config = a[0].slice("--defaults-file=".length);
    const content = await fs.readFile(config, "utf8");
    assert.ok(content.includes('password="p\\"ass\\nword"'));
    assert.ok(!a.join(" ").includes('p"ass'));
    return { stdout: rows.map((r) => JSON.stringify(r)).join("\n") };
  };
  const doc = await P.inspect(profile, "app", {}, { exec });
  assert.equal(doc.tables.length, 2);
  assert.ok(args.includes("--ssl-verify-server-cert"));
  assert.ok(args.includes("--ssl-ca=/private/ca.pem"));
  assert.ok(args.at(-1).includes("START TRANSACTION READ ONLY"));
  assert.ok(args.at(-1).includes("CONVERT(0x617070 USING utf8mb4)"));
  await assert.rejects(fs.stat(config), { code: "ENOENT" });
  await assert.rejects(
    P.inspect(
      {
        ...profile,
        url: "mariadb://reader:secret@localhost/app?sslmode=require",
      },
      "app",
    ),
    /sslmode/,
  );
});
test("MariaDB default verified TLS supplies explicit trust roots and removes the bundle afterward", async () => {
  let ca, config;
  await P.inspect(
    { provider: "mariadb", url: "mariadb://reader:fixture@localhost/app" },
    "app",
    {},
    {
      exec: async (_, args) => {
        config = args[0].slice("--defaults-file=".length);
        ca = args
          .find((arg) => arg.startsWith("--ssl-ca="))
          ?.slice("--ssl-ca=".length);
        assert.ok(
          ca,
          "verification must use explicit CA trust instead of password-based certificate acceptance",
        );
        assert.ok(args.includes("--ssl-verify-server-cert"));
        assert.match(
          await fs.readFile(ca, "utf8"),
          /-----BEGIN CERTIFICATE-----/,
        );
        if (process.platform !== "win32")
          assert.equal((await fs.stat(ca)).mode & 0o777, 0o600);
        return { stdout: rows.map((row) => JSON.stringify(row)).join("\n") };
      },
    },
  );
  await assert.rejects(fs.stat(ca), { code: "ENOENT" });
  await assert.rejects(fs.stat(config), { code: "ENOENT" });
});
test("external client errors redact stderr and clean credential files", async () => {
  let config;
  await assert.rejects(
    P.inspect(
      { provider: "mariadb", url: "mariadb://user:secret@localhost/app" },
      "app",
      {},
      {
        exec: async (_, args) => {
          config = args[0].slice("--defaults-file=".length);
          throw { stderr: "secret password leaked", message: "secret" };
        },
      },
    ),
    (error) =>
      !error.message.includes("secret") &&
      /inspection failed/.test(error.message),
  );
  await assert.rejects(fs.stat(config), { code: "ENOENT" });
});
test("Chroma inspects collection metadata only with bounded responses, encoded scope and protected transport", async () => {
  let call;
  const http = async (url, options) => {
    call = { url, options };
    return new Response(
      JSON.stringify([
        {
          name: "a".repeat(80),
          id: "collection-id",
          dimension: 384,
          metadata: { api_key: "must-never-be-saved" },
        },
      ]),
    );
  };
  const doc = await P.inspect(
    {
      provider: "chromadb",
      url: "https://chroma.example",
      tenant: "tenant/one",
      token: "private-token",
    },
    "default_database",
    {},
    { fetch: http },
  );
  assert.equal(doc.dialect, "chromadb");
  assert.equal(doc.tables[0].name.length, 80);
  assert.ok(call.url.pathname.includes("tenant%2Fone"));
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.headers.Authorization, "Bearer private-token");
  assert.ok(!JSON.stringify(doc).includes("must-never-be-saved"));
  assert.ok(!JSON.stringify(doc).includes("private-token"));
  assert.ok(!call.url.pathname.includes("query"));
  await assert.rejects(
    P.inspect(
      { provider: "chromadb", url: "http://remote.example" },
      "app",
      {},
      { fetch: http },
    ),
    /HTTPS/,
  );
  await assert.rejects(
    P.inspect(
      { provider: "chromadb", url: "https://user:secret@example.com" },
      "app",
      {},
      { fetch: http },
    ),
    /without credentials/,
  );
  await assert.rejects(
    P.inspect(
      { provider: "chromadb", url: "http://localhost:8000" },
      "app",
      {},
      { fetch: async () => new Response("[]", { status: 401 }) },
    ),
    /HTTP 401/,
  );
});

test("cancellation terminates a real relational client process", async (t) => {
  const { execFile } = require("node:child_process");
  const { promisify } = require("node:util");
  const run = promisify(execFile);
  const controller = new AbortController();
  const name = await file(t);
  let started, closed;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pending = P.inspect(
    { provider: "sqlite", file: name },
    "main",
    {},
    {
      signal: controller.signal,
      exec: (_binary, _args, options) => {
        const task = run(
          process.execPath,
          ["-e", 'process.stdout.write("ready"); setInterval(()=>{},1000)'],
          options,
        );
        task.child.stdout.once("data", started);
        closed = new Promise((resolve) => task.child.once("close", resolve));
        return task;
      },
    },
  );
  await ready;
  controller.abort();
  await assert.rejects(pending, /aborted/i);
  await closed;
});

test("cancellation aborts vector HTTP reads before accepting metadata", async () => {
  const controller = new AbortController();
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pending = P.inspect(
    { provider: "qdrant", url: "https://vectors.example", token: "private" },
    "qdrant",
    {},
    {
      signal: controller.signal,
      fetch: async (_url, options) => {
        started(options.signal);
        await new Promise((resolve) =>
          options.signal.addEventListener("abort", resolve, { once: true }),
        );
        options.signal.throwIfAborted();
      },
    },
  );
  const signal = await ready;
  controller.abort();
  await assert.rejects(pending, /aborted/i);
  assert.equal(signal.aborted, true);
});
