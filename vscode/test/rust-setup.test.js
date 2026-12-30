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
