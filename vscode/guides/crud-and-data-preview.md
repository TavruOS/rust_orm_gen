# Inspect records and generate provider CRUD

[Guide index](index.md) · [Models-only mappings](typed-models.md) · [PostgreSQL workflow](postgres-workflow.md)

Use the bottom data inspector to see a small read-only sample, then generate Rust models and database operations for use in your application. Schema migrations remain PostgreSQL-only. Generating source does not execute record writes; running generated `create`, `update`, `upsert` or `delete` functions does.

## Inspect the first ten records

1. Open a saved design and **Connect** to its database.
2. In **Design**, select an imported live table, collection or index. The bottom **Data preview · up to 10 rows** panel loads automatically. Draft tables have no database records.
3. Read the ordering/scope note. SQL tables use primary-key order when metadata provides a key; otherwise order is unspecified. “First” means that order, not the newest records.
4. For Pinecone, enter the desired **Namespace**; the initial value is `__default__`. Changing it refreshes the preview. This is one namespace, not an account-wide sample.
5. Use **Refresh rows** to reread the selected object's data. Toolbar **Refresh** instead rereads catalog metadata.

![PostgreSQL records shown below the diagram](images/workflows/data-postgres.png)

*The disposable PostgreSQL fixture demonstrates the bottom inspector. Selecting a connected live object reads records using your current connection's privileges.*

The panel shows at most ten records, 100 columns and 1,000 characters per cell. `NULL` has a distinct display. Large vector-store integer IDs are shown as exact text to avoid JavaScript rounding; older VS Code runtimes may need an update for these values. SQL values are text previews, not a lossless typed export; SQLite blobs display as hexadecimal. Records stay in memory and are not saved to `.orm.json`, history or migration plans. A row request never inserts, updates or deletes records. It can still incur read charges or expose sensitive data on screen; choose an appropriately scoped account.

Vector previews hide embedding columns. Chroma shows IDs, documents and metadata; Qdrant shows point IDs/payload in point-ID order; Weaviate shows IDs/properties; Milvus queries declared scalar fields. Pinecone lists IDs then fetches nonvector fields or metadata from a validated index data-plane host. **Legacy Pinecone fetch also transfers vector values**, although the panel hides them. Server order is unspecified unless the panel says otherwise. Nested payloads may contain sensitive content or arrays even when declared embedding columns are hidden.

Vector record requests have a 15-second deadline and a 1 MiB response limit. Oversized responses fail instead of producing a partial successful sample. Errors appear inline; check the selected live object, SELECT/read permissions, connectivity and response size, then retry. An empty sample may be a genuinely empty table, collection or namespace.

## Preview and generate operations

1. Connect, then check the imported objects you want to generate in the explorer. Older saved documents may need **Refresh** to acquire current typed record metadata.
2. Open **Rust preview**. For non-PostgreSQL providers, leave **Include CRUD** checked; uncheck it for [models only](typed-models.md). PostgreSQL retains its existing model-and-CRUD generator and does not show this option.
3. Click **Preview selected tables**. For a vector provider, this shared button uses the selected collections/indexes. Generation refreshes metadata; it does not infer fields from the bottom data sample.
4. In **Generated file**, inspect the model and its `<object>_crud.rs` module. Use **Open file in editor** for native Rust highlighting.
5. Click **Generate Rust**, choose a dedicated directory and **Generate safely (preserve changed files)**.
6. Add the required dependencies and connections to your application, then run `cargo check` there. Review generated write behavior before calling it against valuable data.
7. To verify regeneration without writing, generate again using **Check output without writing**. Review differences before choosing **Force regeneration (replace changed managed files)** and confirming **Regenerate**.

![SQLite model and generated CRUD module in Rust preview](images/workflows/crud-sqlite.png)

*The disposable SQLite fixture shows generated provider operations. Previewing or generating these functions does not execute them.*

Keep handwritten code outside the managed directory. Preserve the generation manifest. Force replaces modified managed output and removes stale managed files; it does not merge application edits. Use a separate output directory for each provider/generation set, including PostgreSQL. Independent generations own their own `mod.rs` and selected object set.

## CLI generation

The `models` command accepts a credential-free catalog request; it does not connect to a database. See the [request example and limits](typed-models.md#cli-use). Add `--crud`, or set `"crud": true` in the request, to include provider operations:

```sh
rust_orm_gen models --request catalog-models.json --crud --preview
rust_orm_gen models --request catalog-models.json --crud --output src/db
rust_orm_gen models --request catalog-models.json --crud --output src/db --check
```

`--preview` prints a JSON filename-to-source map. `--check` compares output without writing. `--force` is an explicit replacement option and cannot be combined with `--check`. Keep credentials out of requests and generated source.

## Relational operation semantics

DuckDB uses synchronous functions taking `&duckdb::Connection`. MariaDB and SQLite use async functions taking `&mut sqlx::MySqlConnection` or `&mut sqlx::SqliteConnection`. SQL values are bound parameters; identifiers are quoted from imported metadata.

| Generated item | Behavior |
| --- | --- |
| Row model | Includes imported fields, including defaults, identity and generated columns |
| `New<Model>` | Insert input omitting fields with defaults, identity or generated expressions; ordinary required fields remain required |
| `create(client, &new)` | Inserts one row and returns affected count, not a fetched row or generated ID |
| `list(client, limit, offset)` | Returns typed rows; limit must be 1–1,000 and offset nonnegative; primary-key order where available |
| `<Model>Key` and `get(client, &key)` | Uses all primary-key columns, including composite keys; returns `Option<Model>` |
| `Update<Model>` and `update(client, &key, &entity)` | Full replacement values for mutable columns; excludes primary keys, identity and generated columns; returns affected count |
| `delete(client, &key)` | Deletes matching primary key and returns affected count |

Without a primary key, the generator emits create/list and omits get/update/delete. A key-only table has no update operation. An affected count of zero is not a returned row. Defaults omitted from `New<Model>` are supplied by the database; overriding them requires application-owned SQL or reviewed source customization.

CRUD codecs have narrower support than domain models: SQLite Decimal decoding is unavailable; DuckDB lists are limited to supported basic JSON-compatible scalar elements. Lists containing 128-bit integers, Chrono, Decimal or JSON values are rejected for CRUD. Unsupported codecs stop generation; uncheck **Include CRUD** to retain supported models-only output rather than accepting a lossy conversion.

### Add a relational driver

Use the [model dependencies](typed-models.md#use-the-generated-modules), then add the driver for your provider. These versions match the generated-code checks; retain only the features your output needs.

```toml
# MariaDB: MySqlConnection; SQLite: SqliteConnection.
sqlx = { version = "=0.8.6", default-features = false, features = ["runtime-tokio", "tls-native-tls", "mysql", "sqlite", "chrono", "rust_decimal", "json"] }
futures-util = "0.3"
tokio = { version = "1", features = ["macros", "rt-multi-thread", "sync", "time"] }
```

For DuckDB instead:

```toml
duckdb = { version = "=1.20001.0", features = ["chrono", "uuid", "serde_json", "rust_decimal"] }
```

DuckDB also requires the matching native library/build setup for that crate. Your application owns connection strings, TLS trust, pooling, transaction boundaries and credentials. The designer's remembered connection does not become application configuration.

For example, if a SQLite `customers` table has ordinary nonnullable `id INTEGER` and `name TEXT` columns with `id` as its primary key, generate into `src/db` and use the emitted API:

```rust
mod db;

async fn show_customers(
    connection: &mut sqlx::SqliteConnection,
) -> db::customers_crud::CrudResult<()> {
    let rows = db::customers_crud::list(connection, 10, 0).await?;
    for row in rows {
        println!("{}: {}", row.id, row.name);
    }
    let key = db::customers_crud::CustomersKey { id: 1 };
    let _customer = db::customers_crud::get(connection, &key).await?;
    Ok(())
}
```

Type/module names follow normalized object names. Check your own preview rather than copying this example's table shape. No `rust_orm_gen` runtime dependency is needed.

## Vector operation semantics

All generated vector operations are async and use a shared `__orm_http` module with reqwest. A `<collection>_crud::client(origin, token)` helper constructs its client; supply the actual instance/data-plane origin, not a schema label. Chroma additionally takes tenant, database and collection ID; Pinecone takes an explicit namespace; Milvus embeds the selected database/collection metadata.

| Provider | Generated operations and important limits |
| --- | --- |
| ChromaDB | create/add, update, typed get/list, delete. Writes include only present embedding/document/metadata fields; this is not a universal patch or null-clearing API. |
| Pinecone | Full-record upsert, typed get, ID-list response and delete. Upsert may replace an existing record. `list` returns raw JSON so IDs and pagination tokens remain available; fetch records with typed `get`. Use the index data-plane origin, not `api.pinecone.io`. |
| Qdrant | Full-point upsert, typed get/list and delete, using the generated numeric-or-UUID point ID. Upsert replaces vectors/payload; it is not a strict insert-only operation. |
| Weaviate | create, full-property update, typed get/list and delete. Object UUID is a separate argument. Record models contain properties; they do not automatically load references or preserve the outer object envelope. |
| Zilliz / Milvus | create/insert, full-record upsert, typed get/list and delete for supported manual-primary-key schemas. Keys must be Int64 or VarChar. Auto-ID and binary/half/bfloat/int8 vector CRUD are rejected; use models-only output for those schemas. |

List limits are 1–1,000. Pagination and update semantics follow each provider rather than a fabricated uniform SQL contract. Vector search, embedding generation, relationship loading, batching, retry policies and application transactions are not generated. Schemaless metadata/payload remains JSON; it is not inferred from sampled records.

Generated write validation checks supported dense-vector dimensions/finite values and sparse index/value agreement, valid unique indices and finite values. Models-only structs do not perform these checks. Application validation, required-field rules and provider constraints still apply. Optional fields deserialize absent or null as `None` and serialize `None` by omission; they do not preserve explicit-null presence.

### Add HTTP dependencies and authenticate

Alongside the [model dependencies](typed-models.md#use-the-generated-modules), use:

```toml
reqwest = { version = "=0.12.28", features = ["json"] }
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

Use `uuid` with Serde for Weaviate's IDs and model types that require it. The generated client uses verified HTTPS except loopback HTTP, refuses redirects, has a 30-second timeout and caps request/response bodies at 4 MiB. It does not accept URL credentials, paths, query strings or fragments in the origin. Header values are marked sensitive; store tokens in application secrets or environment configuration, not generated source.

For a Qdrant collection named `articles`, generated into `src/db`, a read-only application call is:

```rust
mod db;

async fn list_articles(origin: &str, token: &str) -> db::__orm_http::CrudResult<()> {
    let client = db::articles_crud::client(origin, token)?;
    let rows = db::articles_crud::list(&client, 10, None).await?;
    println!("{} articles", rows.len());
    Ok(())
}
```

Read/write permissions for the designer and your application are separate decisions. Running generated writes can modify records and invoke provider-side embedding configuration or incur service charges. Test with disposable data and review the provider's operation contract before integrating write calls. Milvus 3.0.8 has live generated-CRUD qualification for manual Int64 primary keys, dense FloatVector fields, nullable scalar fields and dynamic metadata. Other Milvus codecs/deployments and hosted Pinecone/Zilliz acceptance remain separate.
