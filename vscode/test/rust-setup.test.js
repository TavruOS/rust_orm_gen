"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { guide } = require("../src/rust-setup");
test("Rust setup describes provider dependencies, exact module paths and compile boundaries", () => {
  const root = path.resolve("project");
  for (const provider of [
    "postgres",
    "sqlite",
    "duckdb",
    "mariadb",
    "chromadb",
    "pinecone",
    "qdrant",
    "weaviate",
    "milvus",
  ]) {
    const output = path.join(root, "src", "data models");
    const contents = guide(
      { provider, crud: true, output },
      path.join(root, "Cargo.toml"),
    );
    assert.match(contents, /#\[path = "data models\/mod.rs"\]/);
    assert.match(contents, /does not copy its connection profile or secrets/);
    assert.match(
      contents,
      /successful cargo check validates only modules included/,
    );
    assert.match(
      contents,
      /Force regeneration replaces modified managed files/,
    );
    const driver =
      provider === "postgres"
        ? "tokio-postgres"
        : provider === "duckdb"
          ? "duckdb ="
          : ["sqlite", "mariadb"].includes(provider)
            ? "sqlx ="
            : "reqwest =";
    assert.ok(contents.includes(driver), provider);
    const models = guide({ provider: "sqlite", crud: false, output });
    assert.ok(!models.includes("sqlx ="));
    assert.match(models, /Models only/);
  }
  assert.throws(
    () => guide({ provider: "invalid", crud: true, output: root }),
    /Unsupported/,
  );
});

test("relational CRUD setup includes application context and streaming requirements without changing models-only or vector contracts", () => {
  for (const provider of ["postgres", "sqlite", "mariadb", "duckdb"]) {
    const text = guide({ provider, crud: true, output: "/project/src/db" });
    assert.match(text, /AppContext/);
    assert.match(text, /explicit transaction for atomic batches/);
    assert.match(text, /server-side work may continue/);
    assert.equal(text.includes("futures-util"), provider !== "duckdb");
  }
  assert.ok(
    !guide({
      provider: "sqlite",
      crud: false,
      output: "/project/src/db",
    }).includes("AppContext"),
  );
  assert.ok(
    !guide({
      provider: "qdrant",
      crud: true,
      output: "/project/src/db",
    }).includes("futures-util"),
  );
});

test("tracked save guidance is PostgreSQL-only and explains conflicts and uncertain outcomes", () => {
  const pg = guide({
    provider: "postgres",
    crud: true,
    output: "/project/src/db",
  });
  for (const phrase of [
    "TrackedContext",
    "save_changes",
    "original xmin",
    "confirmed rollback",
    "discard context and connection",
    "reload explicitly discards",
  ])
    assert.ok(pg.includes(phrase), phrase);
  for (const provider of ["sqlite", "mariadb", "duckdb", "qdrant"])
    assert.ok(
      !guide({ provider, crud: true, output: "/project/src/db" }).includes(
        "TrackedContext",
      ),
      provider,
    );
});
