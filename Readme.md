# rust_orm_gen

[![Rust and PostgreSQL](https://github.com/TavruOS/rust_orm_gen/actions/workflows/ci.yml/badge.svg)](https://github.com/TavruOS/rust_orm_gen/actions/workflows/ci.yml)

Reverse engineer PostgreSQL tables into Rust structs and parameterized CRUD scaffolding. Inspect catalog-declared relationships and generate schema diagrams.

[Project site](https://tavruos.github.io/rust_orm_gen/) · [Development](DEVELOPMENT_SETUP.md) · [Visualization](VISUALIZATION_GUIDE.md) · [Review findings](REVIEW.md)

## Quick start

Use current stable Rust and a trusted local development PostgreSQL connection:

```sh
git clone https://github.com/TavruOS/rust_orm_gen.git
cd rust_orm_gen
export DATABASE_URL='postgres://localhost/mydb'
cargo run -- generate-schema "$DATABASE_URL"
```

`generate-schema` prints structs to standard output. It does not create files or apply schema changes. Bundled connection helpers use `NoTls`; they do not provide encrypted or verified remote connections. For verified TLS, establish your own connection and pass the client to the discovery API.

## Generate model and CRUD files

Add these dependencies to your application:

```toml
[dependencies]
rust_orm_gen = { git = "https://github.com/TavruOS/rust_orm_gen.git" }
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
tokio-postgres = { version = "0.7.18", features = ["with-chrono-0_4", "with-uuid-1", "with-serde_json-1"] }
serde = { version = "1", features = ["derive"] }
chrono = { version = "0.4", features = ["serde"] }
uuid = { version = "1", features = ["serde"] }
serde_json = "1"
```

```rust
use rust_orm_gen::context::DbContext;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::var("DATABASE_URL")?;
    let context = DbContext::new(&url).await?;
    context.reverse_engineer("src/db", "Your Name", "https://github.com/you/project").await?;
    Ok(())
}
```

Output contains sibling files such as `users.rs` and `users_crud.rs`. Declare `pub mod users;` and `pub mod users_crud;` in `src/db/mod.rs`, then `mod db;` in your application. Generated create/list functions use quoted public-schema identifiers and bound values. Get/update/delete are emitted only for a confirmed single-column primary key named `id`. Missing rows and decoding failures return errors; delete reports whether a row was removed. Low-level `generate_crud_operations` has no key metadata, so it emits only create/list.

Generation overwrites matching output files. Keep generated output separate from hand-maintained code and review it before use. Insert supplies every field, including serial/defaulted columns; defaults are not automatically applied.

## Supported generation scope

Generation handles base tables in `public`. Nullable columns become `Option<T>`; `metadata::get_columns` encodes nullable types with a `?` suffix for the generator.

| PostgreSQL | Rust |
| --- | --- |
| smallint / integer / bigint | i16 / i32 / i64 |
| boolean | bool |
| text / character varying / character | String |
| real / double precision | f32 / f64 |
| date | chrono::NaiveDate |
| time without time zone | chrono::NaiveTime |
| timestamp without time zone | chrono::NaiveDateTime |
| timestamp with time zone | chrono::DateTime&lt;chrono::Utc&gt; |
| uuid | uuid::Uuid |
| json / jsonb | serde_json::Value |
| bytea | Vec&lt;u8&gt; |

Introspection rejects unsupported codecs (including numeric, arrays, enums, and custom types), generated columns, and identity-always columns. Complex keys do not receive keyed CRUD. Normalized filename and field collisions are rejected.

## Discover relationships

`discovery::discover(&mut client, &schemas).await` reads declared foreign keys and primary/unique indexes in a read-only transaction. It preserves schema names, composite column order, nullability, validation/enforcement state, deferral, and update/delete rules. The caller owns connection and TLS policy. It does not read row data, generate files, or apply migrations. Select schemas explicitly. See [integration tests](tests/discovery_postgres.rs) for examples.

## Migrations and queries

`migrations::run_migrations(&mut client, &migrations).await` applies pending `Migration.up` SQL in slice order inside one transaction. It serializes runners with an advisory lock and records versions in `public.migrations`. Failure rolls back the batch and version records. Automatic `down` migrations are not implemented. SQL must be trusted and transaction-compatible; do not include transaction-control statements.

The `migrate` binary branch contains an empty migration list and only initializes bookkeeping. Define application migrations through the library API.

The SELECT builder requires a `query_builder::Model` implementation. Raw WHERE, HAVING, and join conditions are developer-provided SQL; never interpolate untrusted input. Use `bind_param` with PostgreSQL placeholders. Keep the builder in a variable while using references from `build()`.

## Visualization and tests

`cargo run --example visualization_example` generates HTML, JSON, DOT, Mermaid, and PlantUML from sample metadata. SVG/PDF/Visio exports return unsupported errors. Convert DOT externally or print HTML to PDF. Monitoring is a heartbeat simulation, not database change detection.

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
```

Database tests are ignored by default. Run only against a disposable database; fixtures create/drop schemas, tables, and a test role. See [development setup](DEVELOPMENT_SETUP.md). CI exercises PostgreSQL 16, 17, and 18.

MIT. Created by Tom Blanchard. See [LICENSE](LICENSE). The PDF and dated package notes are historical; use this guide for current APIs and limitations.
