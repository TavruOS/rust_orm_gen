# rust_orm_gen

[![Rust and PostgreSQL](https://github.com/TavruOS/rust_orm_gen/actions/workflows/ci.yml/badge.svg)](https://github.com/TavruOS/rust_orm_gen/actions/workflows/ci.yml)

Generate readable Rust models and CRUD functions from an existing PostgreSQL database, with no additional ORM runtime dependency. Output uses `tokio-postgres`, Serde, and ordinary Rust codec crates. You own the generated source.

[Project site](https://tavruos.github.io/rust_orm_gen/) · [Demo](examples/README.md) · [Development](DEVELOPMENT_SETUP.md) · [Changes](CHANGELOG.md) · [Releasing](RELEASING.md)

The long-term goal is an integrated Rust ORM with typed queries, tracked units of work, relationship loading and model-driven migrations, supported by the VS Code designer. See the [development roadmap](ROADMAP.md) for milestones and the distinction between current functionality and planned capabilities.

## Generate code with one command

Install the published **0.5.0** release from [crates.io](https://crates.io/crates/rust_orm_gen/0.5.0):

```sh
cargo install rust_orm_gen --version 0.5.0 --locked
export DATABASE_URL='postgres://user:password@localhost/mydb?sslmode=disable'
rust_orm_gen generate --output src/db
```

The example explicitly permits plaintext for a trusted local database. Remote connections require verified TLS by default:

```sh
export DATABASE_URL='postgres://user:password@db.example.com/mydb'
rust_orm_gen generate --schema app --table customers --table orders --output src/db
# For a private certificate authority:
rust_orm_gen generate --ssl-root-cert /path/to/ca.pem --output src/db
```

System trust and hostname verification remain enabled. The default `sslmode=prefer` is upgraded to required TLS; only explicit `sslmode=disable` permits plaintext. Never put credentials in committed files. `--database-url` is available; using `DATABASE_URL` keeps secrets out of command arguments.

Run `rust_orm_gen --help` for all options. One schema is selected per run, defaulting to `public`; repeat `--table` to limit tables. Introspection requires schema usage and table SELECT permissions, and does not read application rows or modify the database.

## VS Code visual designer (0.5.0)

The [VS Code extension](vscode/README.md) displays PostgreSQL tables, keys, and relationships on a draggable canvas. Create new tables, add columns and relationships, save durable VS Code design documents, review and apply safe additive migrations, preview exact Rust models and CRUD before writing, navigate keys and relationships, and generate Rust from selected live tables. Connection credentials stay in the extension host and can be remembered in VS Code secret storage. The extension also provides read-only DuckDB, MariaDB, SQLite, ChromaDB, Pinecone, Qdrant, Weaviate, and Zilliz/Milvus explorers; these connections support typed Rust models with optional provider CRUD and a read-only ten-record inspector. Schema migrations remain PostgreSQL-only. See the [CRUD and data-preview guide](vscode/guides/crud-and-data-preview.md) for operation semantics and dependencies, or the [typed-models guide](vscode/guides/typed-models.md) for mappings and models-only output. Saved PostgreSQL migration plans bind SQL and checksums to the database target; confirmed application, history, refresh, and recovery run inside VS Code. Existing objects remain read-only.

Download the matching platform VSIX from the [0.5.0 GitHub release](https://github.com/TavruOS/rust_orm_gen/releases/tag/v0.5.0) and run **Extensions: Install from VSIX…**. Each platform package includes its prebuilt CLI, so Rust and a source checkout are not required. Start with the [illustrated workflow guides](vscode/guides/index.md), or run **Rust ORM: Open User Guide** in the installed extension. See the [extension overview](vscode/README.md) for capabilities and platform requirements.

For DuckDB, MariaDB, SQLite or the supported vector providers, use the [provider CRUD workflow](vscode/guides/crud-and-data-preview.md), or uncheck Include CRUD for the illustrated [models-only workflow](vscode/guides/typed-models.md). The bundled CLI also accepts a credential-free catalog request with `rust_orm_gen models --request FILE --preview` or `--output DIR`; add `--crud` to emit provider operations. Generation does not connect to those databases itself.

## Use the output

Relational CRUD output includes `mod.rs`, `__orm_db.rs`, a model file, and a CRUD file per table. Add `mod db;` to your application. Add these dependencies, retaining only codecs your schema uses:

```toml
[dependencies]
futures-util = "0.3"
tokio = { version = "1", features = ["macros", "rt-multi-thread", "sync", "time"] }
tokio-postgres = { version = "0.7.18", features = ["with-chrono-0_4", "with-uuid-1", "with-serde_json-1"] }
serde = { version = "1", features = ["derive"] }
chrono = { version = "0.4", features = ["serde"] }
uuid = { version = "1", features = ["serde"] }
serde_json = "1"
rust_decimal = { version = "1", features = ["db-tokio-postgres", "serde"] }
```

No `rust_orm_gen` runtime dependency is required. Supply a configured `tokio_postgres::Client` to generated functions; your application owns connection, TLS, pooling, and transaction policy.

For a table `customers(customer_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, email text)`, the output contains full row `Customers` and insert input `NewCustomers`:

```rust,ignore
let customer = db::customers_crud::create_customers(
    &client,
    &db::customers::NewCustomers { name: "Ada".into(), email: None },
).await?;
let loaded = db::customers_crud::get_customers(&client, customer.customer_id).await?;
```

The database supplies generated IDs and defaults. Insert inputs omit columns with defaults, identity, or computed expressions; to override defaults, customize the generated source or write explicit SQL. Update uses a full row and excludes primary keys, identity, and computed fields. Missing rows and decoding failures return errors; delete reports whether a row was removed.

Arbitrary and composite primary keys receive get/delete/update methods; key arguments follow declared primary-key order. Tables without primary keys receive create/list only. Update is omitted when there are no writable non-key columns. Keyed lists order by primary key; unkeyed list order is unspecified.

The development generator also provides [application queries and a lightweight context](vscode/guides/application-context.md): typed table access, explicit SQL projections, streaming reads, bounded batches and caller-owned transactions. PostgreSQL additionally supports opt-in `TrackedContext` units of work with transactional `save_changes` and optimistic concurrency; see the [tracked workflow](vscode/guides/application-context.md#tracked-postgresql-unit-of-work).

## Regenerate safely

```sh
rust_orm_gen generate --output src/db --check
rust_orm_gen generate --output src/db --force
```

Identical output is left untouched. Changed files are refused by default. `--check` writes nothing and exits nonzero for missing, changed, or stale output, making it suitable for CI. Generated content has no timestamps.

Keep generated files in a dedicated directory and application code outside it. `--force` replaces changed files and removes stale files recorded in `.rust_orm_gen.json` only when they retain the generator marker. Unrelated files are preserved. Non-regular file targets and invalid manifest paths are refused. Schema validation completes before writing; staged files are individually renamed, but the whole directory update is not atomic. Review changes in version control.

## Supported schema features

Supports schema/table selection, nullable fields, defaulted columns, identity/generated columns, and arbitrary/composite primary keys. Identifiers are quoted in SQL and normalized for Rust; collisions are rejected.

| PostgreSQL | Rust |
| --- | --- |
| smallint / integer / bigint | i16 / i32 / i64 |
| boolean | bool |
| text / varchar / char | String |
| real / double precision | f32 / f64 |
| date / time / timestamp | chrono::NaiveDate / NaiveTime / NaiveDateTime |
| timestamp with time zone | chrono::DateTime&lt;chrono::Utc&gt; |
| uuid / json / jsonb / bytea | uuid::Uuid / serde_json::Value / Vec&lt;u8&gt; |
| NUMERIC(p,s), 1 ≤ p ≤ 28 and 0 ≤ s ≤ p | rust_decimal::Decimal |
| supported scalar arrays | Vec&lt;Option&lt;T&gt;&gt; |

Nullable columns wrap their type in `Option`. Array elements may be NULL. PostgreSQL's driver Vec codec supports one-dimensional arrays with ordinary lower bounds; multidimensional or nonstandard-bound data is unsupported. Unbounded/wider numeric declarations are rejected to prevent Decimal precision loss. Enums, domains, intervals, views, and other custom codecs remain unsupported. Select supported tables explicitly when a schema includes unsupported tables.

## Library and other utilities

`context::DbContext::generate(output_path, &GenerateOptions)` provides the same workflow. `generator::generate_table(&TableMetadata)` returns model/CRUD strings for callers with verified metadata. `metadata::get_table_metadata(client, schema, table)` provides the catalog model. Compatibility `reverse_engineer` delegates to safe generation; its author/link arguments no longer affect output.

`discovery::discover(&mut client, &schemas)` inspects declared keys/foreign keys in a bounded read-only transaction, preserving schema names, column order, nullability, deferral, validation/enforcement, and update/delete rules. It accepts caller-owned connections/TLS.

The existing migration and query-builder utilities remain library APIs. Raw clauses and migration SQL must be trusted. The separate designer `plan`, `apply`, and `history` commands accept validated additive JSON plans; they do not execute arbitrary migration SQL or provide down migrations. The legacy migrate command still has an empty migration list. Visualization text/HTML utilities are documented [separately](VISUALIZATION_GUIDE.md). Monitoring remains simulated; direct SVG/PDF/Visio exporters are unsupported.

## Validation and license

See [development setup](DEVELOPMENT_SETUP.md) for ordinary tests and disposable PostgreSQL/TLS fixtures. CI covers PostgreSQL 16, 17, and 18, generated application compilation/CRUD, and trusted/untrusted/hostname TLS checks. [User evaluation](USER_EVALUATION.md) describes how to validate usefulness with developers.

See the [0.5.0 readiness review](REVIEW_0.5.0.md) for open preview findings.

MIT. Created by Tom Blanchard. See [LICENSE](LICENSE). Historical review/package notes and the PDF describe earlier releases.
