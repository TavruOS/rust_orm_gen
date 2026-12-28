"use strict";
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const assert = require("node:assert/strict");
const M = require("../media/model");
const docker = (args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 60000 });
const container = docker([
  "run",
  "-d",
  "--rm",
  "-e",
  "POSTGRES_USER=orm_fixture",
  "-e",
  "POSTGRES_PASSWORD=orm_fixture_only",
  "-e",
  "POSTGRES_DB=orm_fixture",
  "-p",
  "127.0.0.1::5432",
  "postgres:17-bookworm",
]).trim();
const sql = (content) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "orm_fixture",
      "-d",
      "orm_fixture",
    ],
    { input: content, encoding: "utf8", timeout: 30000 },
  );
(async () => {
  try {
    let ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        docker([
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "orm_fixture",
          "-d",
          "orm_fixture",
        ]);
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    assert.ok(ready, "database ready");
    const draft = M.example();
    sql(M.migration(draft));
    const port = docker(["port", container, "5432/tcp"])
      .trim()
      .split(":")
      .at(-1);
    const cli =
      process.env.ORM_CLI_PATH ||
      path.resolve(__dirname, "../../target/debug/rust_orm_gen");
    const inspect = () =>
      JSON.parse(
        execFileSync(cli, ["inspect", "--schema", "app"], {
          encoding: "utf8",
          env: {
            ...process.env,
            DATABASE_URL: `postgres://orm_fixture:orm_fixture_only@localhost:${port}/orm_fixture?sslmode=disable`,
          },
          timeout: 30000,
        }),
      );
    const live = inspect();
    assert.equal(live.tables.length, 2);
    assert.equal(live.catalog.relationships.length, 1);
    live.tables
      .find((t) => t.name === "customers")
      .columns.push({
        name: "phone",
        dataType: "text",
        nullable: true,
        draft: true,
      });
    live.tables.push({
      name: "notes",
      draft: true,
      columns: [
        {
          name: "id",
          dataType: "bigint",
          nullable: false,
          identity: true,
          primaryKey: true,
        },
        {
          name: "customer_id",
          dataType: "bigint",
          nullable: false,
          reference: { table: "customers", column: "customer_id" },
        },
      ],
    });
    sql(M.migration(live));
    const updated = inspect();
    assert.equal(updated.tables.length, 3);
    assert.equal(updated.catalog.relationships.length, 2);
    assert.ok(
      updated.tables
        .find((t) => t.name === "customers")
        .columns.some((c) => c.name === "phone"),
    );
    console.log(
      "PASS: designer SQL applies to PostgreSQL; CLI imports tables, additions, keys and relationships.",
    );
  } finally {
    docker(["rm", "-f", container]);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
