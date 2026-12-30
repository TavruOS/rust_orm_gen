"use strict";
const path = require("node:path");
const { provider } = require("./providers");

function guide({ provider: id, crud, output }, manifest) {
  const label = provider(id).label;
  const dependencies = [
    'serde = { version = "1", features = ["derive"] }',
    'serde_json = "1"',
    'chrono = { version = "0.4", features = ["serde"] }',
    'uuid = { version = "1", features = ["serde"] }',
    `rust_decimal = { version = "1", features = [${id === "postgres" ? '"db-tokio-postgres", ' : ""}"serde"] }`,
  ];
  let connection =
    "Models only: the generated structs do not open a database connection.";
  if (crud || id === "postgres") {
    if (id !== "duckdb")
      dependencies.push(
        'tokio = { version = "1", features = ["macros", "rt-multi-thread", "sync", "time"] }',
      );
    if (["postgres", "sqlite", "mariadb"].includes(id))
      dependencies.push('futures-util = "0.3"');
    if (id === "postgres") {
      dependencies.push(
        'tokio-postgres = { version = "0.7.18", features = ["with-chrono-0_4", "with-uuid-1", "with-serde_json-1"] }',
      );
      connection =
        "Pass a configured tokio_postgres::Client or Transaction to the generated functions. Your application owns the connection task, TLS verification, pooling and transactions.";
    } else if (id === "duckdb") {
      dependencies.push(
        'duckdb = { version = "=1.20001.0", features = ["chrono", "uuid", "serde_json", "rust_decimal"] }',
      );
      connection =
        "Pass a duckdb::Connection. Install the native DuckDB library matching this crate and configure its library path before compiling.";
    } else if (["sqlite", "mariadb"].includes(id)) {
      dependencies.push(
        `sqlx = { version = "=0.8.6", default-features = false, features = ["runtime-tokio", "tls-native-tls", "${id === "sqlite" ? "sqlite" : "mysql"}", "chrono", "rust_decimal", "json"] }`,
      );
      connection = `Pass a mutable sqlx::${id === "sqlite" ? "SqliteConnection" : "MySqlConnection"}. Your application owns credentials, TLS, pooling and transactions.`;
    } else {
      dependencies.push(
        'reqwest = { version = "=0.12.28", features = ["json"] }',
      );
      connection =
        "Use the generated collection CRUD client helper with a verified HTTPS instance/data-plane origin and an application-owned token. Pinecone takes a namespace; Chroma also takes tenant/database/collection identity. Check the emitted function signatures. Writes may replace existing records.";
    }
  }
  const relational =
    ["postgres", "sqlite", "mariadb", "duckdb"].includes(id) &&
    (crud || id === "postgres");
  const application = relational
    ? "The generated mod.rs exports AppContext, FromRow, DbResult, DbError, QueryOptions and Cancellation. Use context.table_NAME() for typed CRUD, query/query_one/query_optional for custom projections, query_each for row-by-row callbacks, and execute_many for up to 1,000 bound commands. AppContext borrows your configured connection or transaction and never commits implicitly. Defaults are 1,000 result rows and a 30-second deadline; options are configurable. SQLx contexts take sqlx::query(...).bind(...) builders. PostgreSQL and DuckDB take SQL plus bound parameters. Review each generated signature. Cancellation/timeouts may leave writes completed or partial: reconcile before retrying and use an explicit transaction for atomic batches. Cancelled async requests stop waiting; server-side work may continue. DuckDB uses its native interrupt handle and a scoped watchdog. Callbacks must return promptly. AppContext is explicit, untracked data access."
    : "";
  const tracked =
    id === "postgres"
      ? "PostgreSQL primary-key models also implement TrackedEntity. TrackedContext borrows &mut Client and owns each save transaction; do not start an outer transaction on that client. Use add/find for typed EntityHandle values, get/edit for context-owned rows, remove to queue deletes and save_changes to commit atomically. Added rows expose an insert_input until their first save succeeds, then generated keys/defaults become available. Updates write changed columns and check the original xmin version; ConcurrencyConflict leaves pending edits intact after confirmed rollback. reload explicitly discards edits and fetches a fresh version. A dropped save future or uncertain begin/commit/rollback poisons the context: inspect is_poisoned/state and copy local drafts through get/insert_input, discard context and connection, and reconcile writes using a fresh connection before retrying. There are no automatic retries, graph ordering or disconnected attach. See Application queries and a lightweight context in the bundled User Guide for the full tracked workflow."
      : "";
  let module =
    "Choose your application's Cargo.toml with Check Cargo project to calculate the exact module path.";
  if (manifest) {
    const relative = path.relative(
      path.join(path.dirname(manifest), "src"),
      path.join(output, "mod.rs"),
    );
    module =
      "Add this to src/main.rs or src/lib.rs (adjust for custom Cargo targets):\n\n```rust\n#[path = " +
      JSON.stringify(relative.split(path.sep).join("/")) +
      "]\nmod db;\n```";
  }
  return `# Rust setup: ${label}\n\nGenerated directory:\n\n    ${JSON.stringify(output)}\n\n## 1. Configure dependencies\n\nMerge the following entries under the existing [dependencies] section in your Cargo.toml. Retain features used by your selected models; do not add a second dependencies section. No rust_orm_gen runtime dependency is required.\n\n\`\`\`toml\n${dependencies.join("\n")}\n\`\`\`\n\n## 2. Include the generated module\n\n${module}\n\nA successful cargo check validates only modules included in your targets. Keep handwritten code outside the managed output directory.\n\n## 3. Configure application connections\n\n${connection}\n\n${application}\n\n${tracked}\n\nThe designer does not copy its connection profile or secrets into your application. Use environment or secret configuration and verified TLS. Review generated write semantics before running code against valuable data.\n\n## 4. Compile\n\nChoose Check Cargo project in the designer, select this crate's Cargo.toml and confirm the command. Compiler output opens in a native VS Code task terminal. Cargo can download dependencies and execute build scripts; only check a trusted project. Checking does not run your application or generated CRUD, but build scripts execute project/dependency code.\n\n## 5. Repeat safely\n\nPreview changes, then Generate safely. Use Check output without writing to detect stale output. Force regeneration replaces modified managed files only after confirmation.\n`;
}
module.exports = { guide };
