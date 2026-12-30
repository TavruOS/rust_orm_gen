"use strict";
const fs = require("node:fs/promises"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "../.."),
  dir = path.join(root, "artifacts/crud-generated");
const cli =
  process.env.ORM_CLI_PATH || path.join(root, "target/debug/rust_orm_gen");
const column = (name, dataType, nullable = false, extra = {}) => ({
  name,
  dataType,
  nullable,
  ...extra,
});
async function prepare() {
  await fs.mkdir(path.join(dir, "src"), { recursive: true });
  const fixtures = {
    duckdb: {
      columns: [
        column("tenant", "INTEGER"),
        column("id", "INTEGER"),
        column("name", "VARCHAR", false, { default: "'default name'" }),
        column("note", "VARCHAR", true),
        column("tags", "INTEGER[]", true),
      ],
      primaryKey: ["tenant", "id"],
    },
    mariadb: {
      columns: [
        column("tenant", "INT"),
        column("id", "BIGINT UNSIGNED"),
        column("name", "VARCHAR(100)", false, { default: "'default name'" }),
        column("note", "TEXT", true),
      ],
      primaryKey: ["tenant", "id"],
    },
    sqlite: {
      columns: [
        column("tenant", "INTEGER"),
        column("id", "INTEGER"),
        column("name", "TEXT", false, { default: "'default name'" }),
        column("note", "TEXT", true),
      ],
      primaryKey: ["tenant", "id"],
    },
    chromadb: { recordSchema: { kind: "chroma", dimension: 3 } },
    pinecone: {
      recordSchema: {
        kind: "pinecone",
        fields: {
          title: { dataType: "string" },
          embedding: { dataType: "dense_vector", dimension: 3 },
          keywords: { dataType: "sparse_vector" },
        },
      },
    },
    pinecone_legacy: {
      provider: "pinecone",
      recordSchema: { kind: "pinecone", dimension: 3, vectorType: "dense" },
    },
    qdrant: {
      recordSchema: {
        kind: "qdrant",
        single: false,
        vectors: { dense: { dimension: 3, multi: false } },
        sparse: ["keywords"],
      },
    },
    qdrant_single: {
      provider: "qdrant",
      recordSchema: {
        kind: "qdrant",
        single: true,
        vectors: { "": { dimension: 3, multi: false } },
        sparse: [],
      },
    },
    weaviate: {
      recordSchema: {
        kind: "weaviate",
        fields: [
          { name: "title", dataTypes: ["text"] },
          { name: "tags", dataTypes: ["text[]"] },
        ],
      },
    },
    milvus: {
      recordSchema: {
        kind: "milvus",
        dynamic: true,
        fields: [
          { name: "id", dataType: "Int64", nullable: false, primaryKey: true },
          {
            name: "embedding",
            dataType: "FloatVector",
            nullable: false,
            dimension: 3,
          },
          { name: "title", dataType: "VarChar", nullable: true },
        ],
      },
    },
  };
  const codecs = {
    duckdb: [
      "TINYINT",
      "SMALLINT",
      "INTEGER",
      "BIGINT",
      "HUGEINT",
      "UTINYINT",
      "USMALLINT",
      "UINTEGER",
      "UBIGINT",
      "UHUGEINT",
      "BOOLEAN",
      "FLOAT",
      "DOUBLE",
      "BLOB",
      "UUID",
      "JSON",
      "DATE",
      "TIME",
      "TIMESTAMP",
      "TIMESTAMPTZ",
      "DECIMAL(20,2)",
    ],
    mariadb: [
      "TINYINT",
      "SMALLINT",
      "INT",
      "BIGINT",
      "TINYINT UNSIGNED",
      "SMALLINT UNSIGNED",
      "INT UNSIGNED",
      "BIGINT UNSIGNED",
      "BOOLEAN",
      "FLOAT",
      "DOUBLE",
      "BLOB",
      "BIT(8)",
      "JSON",
      "DATE",
      "TIME(6)",
      "DATETIME",
      "TIMESTAMP",
      "YEAR",
      "DECIMAL(20,2)",
    ],
    sqlite: ["INTEGER", "REAL", "BOOLEAN", "BLOB", "JSON", "DATE", "DATETIME"],
  };
  let lib = "";
  for (const [id, table] of Object.entries(fixtures)) {
    const request = path.join(dir, id + ".json"),
      provider = table.provider || id;
    await fs.writeFile(
      request,
      JSON.stringify({
        formatVersion: 1,
        crud: true,
        provider,
        schema:
          provider === "mariadb"
            ? "app"
            : provider === "milvus"
              ? "default"
              : "main",
        tables: [
          {
            name: provider === "weaviate" ? "Items" : "items",
            columns: [],
            ...table,
          },
          ...(codecs[provider]
            ? [
                {
                  name: "CrudResult",
                  columns: codecs[provider].map((type, index) =>
                    column("value_" + index, type, true),
                  ),
                },
                ...["AppContext", "Repository", "query"].map((name) => ({
                  name,
                  columns: [
                    column(
                      "id",
                      provider === "sqlite" ? "INTEGER" : "BIGINT",
                      false,
                    ),
                  ],
                  primaryKey: ["id"],
                })),
              ]
            : [{ ...table, name: "Value", columns: [] }]),
        ],
      }),
    );
    const files = JSON.parse(
      execFileSync(cli, ["models", "--request", request, "--preview"], {
        encoding: "utf8",
      }),
    );
    const folder = path.join(dir, "src", id);
    await fs.mkdir(folder, { recursive: true });
    for (const [name, source] of Object.entries(files))
      await fs.writeFile(path.join(folder, name), source);
    lib += "pub mod " + id + ";\n";
  }
  await fs.writeFile(
    path.join(dir, "src/lib.rs"),
    lib +
      (await fs.readFile(
        path.join(__dirname, "crud-sql-check.rs.txt"),
        "utf8",
      )) +
      (await fs.readFile(
        path.join(__dirname, "application-check.rs.txt"),
        "utf8",
      )),
  );
  await fs.copyFile(
    path.join(__dirname, "crud-http-check.rs.txt"),
    path.join(dir, "src/main.rs"),
  );
  await fs.writeFile(
    path.join(dir, "Cargo.toml"),
    `[package]\nname="orm_crud_check"\nversion="0.0.0"\nedition="2024"\n[dependencies]\nfutures-util="0.3"\nserde={version="1",features=["derive"]}\nserde_json="1"\nchrono={version="0.4",features=["serde"]}\nuuid={version="1",features=["serde"]}\nrust_decimal={version="1",features=["serde"]}\nsqlx={version="=0.8.6",default-features=false,features=["runtime-tokio","tls-native-tls","mysql","sqlite","chrono","rust_decimal","json"]}\nduckdb={version="=1.20001.0",features=["chrono","uuid","serde_json","rust_decimal"]}\nreqwest={version="=0.12.28",features=["json"]}\ntokio={version="1",features=["full"]}\n`,
  );
  return dir;
}
if (require.main === module)
  prepare()
    .then((dir) => console.log(dir))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
module.exports = { prepare, dir };
