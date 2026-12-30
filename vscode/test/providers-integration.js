"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const P = require("../src/providers");
const D = require("../src/design-document");
const clients = {
  duckdb: process.env.DUCKDB_CLI || "duckdb",
  mariadb: process.env.MARIADB_CLI || "mariadb",
  sqlite: process.env.SQLITE_CLI || "sqlite3",
};
const docker = (args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 60000,
    stdio: ["ignore", "pipe", "pipe"],
  });
const cli = (binary, args) =>
  execFileSync(binary, args, { encoding: "utf8", timeout: 30000 });
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
const containers = [];
async function ready(check) {
  for (let n = 0; n < 60; n++) {
    try {
      if (await check()) return;
    } catch {}
    await pause();
  }
  throw Error("Fixture did not become ready");
}
async function main({ onSnapshot: capture = async () => {} } = {}) {
  const onSnapshot = async (id, doc, profile) => {
    await require("./models-fixture")(doc);
    await capture(id, doc, profile);
  };
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "orm-providers-live-"));
  try {
    for (const id of ["duckdb", "sqlite"]) {
      const file = path.join(temp, id + ".db");
      const schema = id === "duckdb" ? "app" : "main";
      const sql =
        (id === "duckdb" ? "CREATE SCHEMA app;" : "") +
        `CREATE TABLE ${schema}.parent(a INTEGER,b INTEGER,PRIMARY KEY(a,b));CREATE TABLE ${schema}.child(a INTEGER,b INTEGER,note TEXT DEFAULT 'example',FOREIGN KEY(a,b) REFERENCES parent(a,b));`;
      cli(
        clients[id],
        id === "duckdb"
          ? ["-no-init", file, sql]
          : ["-init", os.devNull, file, sql],
      );
      if (id === "sqlite")
        cli(clients[id], [
          "-init",
          os.devNull,
          file,
          "CREATE UNIQUE INDEX expression_unique ON child(lower(note),a)",
        ]);
      cli(
        clients[id],
        id === "duckdb"
          ? [
              "-no-init",
              file,
              `INSERT INTO ${schema}.parent VALUES ${Array.from({ length: 15 }, (_, n) => `(${n + 1},${n + 1})`).join(",")}; INSERT INTO ${schema}.child SELECT a,b,'preview example' FROM ${schema}.parent;`,
            ]
          : [
              "-init",
              os.devNull,
              file,
              `INSERT INTO parent VALUES ${Array.from({ length: 15 }, (_, n) => `(${n + 1},${n + 1})`).join(",")}; INSERT INTO child SELECT a,b,'preview example' FROM parent;`,
            ],
      );
      if (id === "duckdb") {
        cli(clients[id], [
          "-no-init",
          file,
          'CREATE VIEW app.child_view AS SELECT * FROM app.child; CREATE VIEW app."parent view" AS SELECT * FROM app.parent; CREATE SCHEMA views_only; CREATE VIEW views_only.parent AS SELECT * FROM app.parent;',
        ]);
      }
      const before = hash(await fs.readFile(file));
      const snapshot = await P.inspect({ provider: id, file }, schema, clients);
      assert.equal(snapshot.tables.length, 2, id);
      assert.ok(
        !snapshot.catalog.keys.some((key) => key.name === "expression_unique"),
        "expression indexes are not misrepresented as column-only unique keys",
      );
      assert.deepEqual(
        snapshot.catalog.keys.find((k) => k.primary && k.table === "parent")
          .columns,
        ["a", "b"],
      );
      assert.deepEqual(
        snapshot.catalog.relationships[0].columns.map((c) => [c.from, c.to]),
        [
          ["a", "a"],
          ["b", "b"],
        ],
      );
      assert.equal(
        hash(await fs.readFile(file)),
        before,
        id + " inspection is read-only",
      );
      if (id === "duckdb") {
        assert.deepEqual(
          snapshot.tables.map((table) => table.name),
          ["child", "parent"],
          "views must not enter the base-table catalog",
        );
        const sample = await P.sample(
          { provider: id, file },
          schema,
          "child",
          clients,
        );
        assert.equal(
          sample.rows.length,
          10,
          "views do not block selected-table data previews",
        );
        assert.deepEqual(sample.columns, ["a", "b", "note"]);
        await assert.rejects(
          P.sample({ provider: id, file }, schema, "child_view", clients),
          /missing or inaccessible/,
          "unsupported views cannot be sampled as tables",
        );
        const viewsOnly = await P.inspect(
          { provider: id, file },
          "views_only",
          clients,
        );
        assert.deepEqual(
          viewsOnly.tables,
          [],
          "a schema containing only views has an empty base-table catalog",
        );
        assert.deepEqual(viewsOnly.catalog.keys, []);
        assert.deepEqual(viewsOnly.catalog.relationships, []);
      }
      const request = {
        schema,
        table: "child",
        columns: ["a", "note"],
        limit: 3,
        orderBy: "a",
        descending: true,
        filter: { column: "note", operator: "contains", value: "preview" },
      };
      const queried = await P.query({ provider: id, file }, request, clients);
      assert.equal(queried.rows.length, 3);
      assert.equal(queried.rows[0][0], "15");
      assert.equal(
        (
          await P.query(
            { provider: id, file },
            {
              ...request,
              filter: {
                ...request.filter,
                operator: "equals",
                value: "' OR 1=1; --",
              },
            },
            clients,
          )
        ).rows.length,
        0,
      );
      await assert.rejects(
        P.query(
          { provider: id, file },
          { ...request, columns: ["note; DROP TABLE child"] },
          clients,
        ),
        /accessible/,
      );
      await onSnapshot(id, snapshot, { provider: id, file });
      assert.equal(
        hash(await fs.readFile(file)),
        before,
        id + " data sampling does not mutate the database file",
      );
      const wrapper = D.rebase(D.createDesign(schema, false, id), snapshot);
      assert.deepEqual(D.parseDocument(D.serializeDocument(wrapper)), wrapper);
      const missing = path.join(temp, "missing-" + id);
      await assert.rejects(
        P.inspect({ provider: id, file: missing }, schema, clients),
        /missing or inaccessible/,
      );
      await assert.rejects(fs.stat(missing), { code: "ENOENT" });
      console.log(
        "PASS:",
        id,
        "read-only catalog, ordered composite keys/FKs, durable document, missing-file protection",
      );
    }
    const certs = path.join(temp, "tls");
    await fs.mkdir(certs, { mode: 0o755 });
    const key = path.join(certs, "server.key");
    execFileSync(
      "bash",
      [path.resolve(__dirname, "../../scripts/create-tls-fixture.sh"), certs],
      { stdio: "ignore" },
    );
    const ca = path.join(certs, "ca.crt");
    await fs.chmod(key, 0o644);
    const maria = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "MARIADB_ROOT_PASSWORD=fixture_only",
      "-v",
      certs + ":/fixture-tls:ro",
      "-p",
      "127.0.0.1::3306",
      "mariadb@sha256:a106fece95d9c406df814614fb6c7922df0687a04b38810c794223e12758eca0",
      "--ssl-cert=/fixture-tls/server.crt",
      "--ssl-key=/fixture-tls/server.key",
      "--ssl-ca=/fixture-tls/ca.crt",
    ]).trim();
    containers.push(maria);
    await ready(() => {
      try {
        return (
          docker([
            "exec",
            maria,
            "mariadb",
            "--protocol=tcp",
            "--host=127.0.0.1",
            "--skip-ssl",
            "-uroot",
            "-pfixture_only",
            "--batch",
            "--skip-column-names",
            "--execute",
            "SELECT 1",
          ]).trim() === "1"
        );
      } catch {
        return false;
      }
    });
    docker([
      "exec",
      maria,
      "mariadb",
      "-uroot",
      "-pfixture_only",
      "--execute",
      "CREATE DATABASE app;CREATE TABLE app.parent(a INT,b INT,PRIMARY KEY(a,b));CREATE TABLE app.child(a INT,b INT,note VARCHAR(50) DEFAULT 'example',FOREIGN KEY(a,b) REFERENCES parent(a,b));INSERT INTO app.parent VALUES(1,1),(2,2),(3,3);INSERT INTO app.child SELECT a,b,'preview example' FROM app.parent;CREATE USER 'orm_reader'@'%' IDENTIFIED BY 'fixture_read_only';GRANT SELECT ON app.* TO 'orm_reader'@'%';",
    ]);
    const mariaPort = docker(["port", maria, "3306/tcp"])
      .trim()
      .split(":")
      .at(-1);
    const profile = {
      provider: "mariadb",
      url: `mariadb://orm_reader:fixture_read_only@127.0.0.1:${mariaPort}/app?sslmode=disable`,
    };
    await assert.rejects(
      P.inspect(profile, "app", clients),
      /REFERENCES/,
      "hidden key metadata is reported instead of silently disappearing",
    );
    docker([
      "exec",
      maria,
      "mariadb",
      "-uroot",
      "-pfixture_only",
      "--execute",
      "GRANT REFERENCES ON app.* TO 'orm_reader'@'%';",
    ]);
    const mariaDoc = await P.inspect(profile, "app", clients);
    assert.equal(mariaDoc.tables.length, 2);
    assert.deepEqual(mariaDoc.catalog.keys[0].columns, ["a", "b"]);
    assert.deepEqual(
      mariaDoc.catalog.relationships[0].columns.map((c) => [c.from, c.to]),
      [
        ["a", "a"],
        ["b", "b"],
      ],
    );
    await assert.rejects(
      P.inspect(
        { ...profile, url: profile.url.replace("?sslmode=disable", "") },
        "app",
        clients,
      ),
      /inspection failed/,
      "verified TLS must not silently downgrade",
    );
    const trusted = {
      ...profile,
      url: profile.url
        .replace("127.0.0.1", "localhost")
        .replace("?sslmode=disable", ""),
      ca,
    };
    assert.equal(
      (await P.inspect(trusted, "app", clients)).tables.length,
      2,
      "private CA and matching hostname connect",
    );
    const cert = path.join(certs, "server.crt");
    const originalCertificate = await fs.readFile(cert);
    const reloadTls = () =>
      docker([
        "exec",
        maria,
        "mariadb",
        "-uroot",
        "-pfixture_only",
        "--execute",
        "FLUSH SSL;",
      ]);
    try {
      // A loopback IP is not a reliable DNS mismatch across clients.
      const csr = path.join(certs, "wrong-host.csr"),
        ext = path.join(certs, "wrong-host.ext");
      execFileSync(
        "openssl",
        [
          "req",
          "-new",
          "-key",
          key,
          "-subj",
          "/CN=wrong.fixture.invalid",
          "-out",
          csr,
        ],
        { stdio: "ignore" },
      );
      await fs.writeFile(
        ext,
        "subjectAltName=DNS:wrong.fixture.invalid\nextendedKeyUsage=serverAuth\n",
      );
      execFileSync(
        "openssl",
        [
          "x509",
          "-req",
          "-in",
          csr,
          "-CA",
          ca,
          "-CAkey",
          path.join(certs, "ca.key"),
          "-CAcreateserial",
          "-days",
          "1",
          "-sha256",
          "-extfile",
          ext,
          "-out",
          cert,
        ],
        { stdio: "ignore" },
      );
      reloadTls();
      await assert.rejects(
        P.inspect(trusted, "app", clients),
        /inspection failed/,
        "a CA-trusted certificate for the wrong DNS identity is rejected",
      );
    } finally {
      await fs.writeFile(cert, originalCertificate);
      reloadTls();
    }
    console.log(
      "PASS: MariaDB SELECT+REFERENCES account, hidden-metadata detection, ordered composite relationships, TLS trust/hostname acceptance and rejection",
    );
    const mariaRequest = {
      schema: "app",
      table: "child",
      columns: ["a", "note"],
      limit: 2,
      orderBy: "a",
      descending: true,
      filter: { column: "note", operator: "contains", value: "preview" },
    };
    const mariaRows = await P.query(trusted, mariaRequest, clients);
    assert.equal(mariaRows.rows.length, 2);
    assert.equal(mariaRows.rows[0][0], "3");
    assert.equal(
      (
        await P.query(
          trusted,
          {
            ...mariaRequest,
            filter: {
              ...mariaRequest.filter,
              operator: "equals",
              value: "' OR 1=1; --\\",
            },
          },
          clients,
        )
      ).rows.length,
      0,
    );
    await onSnapshot("mariadb", mariaDoc, trusted);
    const chroma = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "ANONYMIZED_TELEMETRY=False",
      "-p",
      "127.0.0.1::8000",
      "chromadb/chroma@sha256:1e0b73a187a28757c572acba508c46f48c9e8b0acaf5c20e6d95cdedce1acdf6",
    ]).trim();
    containers.push(chroma);
    const port = docker(["port", chroma, "8000/tcp"]).trim().split(":").at(-1);
    const origin = "http://127.0.0.1:" + port;
    await ready(async () => (await fetch(origin + "/api/v2/heartbeat")).ok);
    console.log(
      "Chroma fixture version:",
      await (await fetch(origin + "/api/v2/version")).text(),
    );
    const created = await fetch(
      origin +
        "/api/v2/tenants/default_tenant/databases/default_database/collections",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "fixture_knowledge",
          metadata: { private_note: "not-a-schema-field" },
        }),
      },
    );
    assert.ok(created.ok, await created.text());
    const chromaDoc = await P.inspect(
      { provider: "chromadb", url: origin },
      "default_database",
    );
    assert.equal(chromaDoc.tables.length, 1);
    assert.equal(chromaDoc.tables[0].name, "fixture_knowledge");
    assert.ok(!JSON.stringify(chromaDoc).includes("not-a-schema-field"));
    assert.equal(chromaDoc.catalog.relationships.length, 0);
    await onSnapshot("chromadb", chromaDoc, {
      provider: "chromadb",
      url: origin,
    });
    console.log(
      "PASS: Chroma v2 collection metadata, no document/embedding retrieval or metadata values",
    );
  } finally {
    for (const container of containers.reverse())
      try {
        docker(["rm", "-f", container]);
      } catch {}
    await fs.rm(temp, { recursive: true, force: true });
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

module.exports = { main };
