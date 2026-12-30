# Application queries and a lightweight context

The development generator emits a self-contained `__orm_db.rs` for relational CRUD: PostgreSQL, SQLite, MariaDB and DuckDB. Preview `mod.rs` to find the available `table_NAME()` accessors. Generate into `src/db`, then declare `mod db;` in your application. Existing standalone CRUD functions remain available.

![Generated PostgreSQL context exports and typed table accessors](images/workflows/application-context.png)

This is an explicit SQL and typed mapping foundation. The application owns connections, TLS, pools, transactions and when writes occur. `AppContext` executes writes immediately and has no change tracking. PostgreSQL also provides the opt-in tracked workflow below. Neither context automatically loads relationships or retries writes. Vector providers retain their provider-native HTTP operations.

## Dependencies

Use the [PostgreSQL dependency list](postgres-workflow.md#use-generated-files-in-your-application) or [relational driver setup](crud-and-data-preview.md#add-a-relational-driver). Async relational output requires `futures-util = "0.3"` and Tokio features `macros`, `rt-multi-thread`, `sync` and `time`. DuckDB uses its synchronous native driver and needs neither Tokio nor futures-util for this context.

## Typed table operations

For the demo `customers` table after adding the nullable `phone` column, PostgreSQL emits:

```rust
let context = db::AppContext::new(&client);
let customer = context.table_customers().create(
    &db::customers::NewCustomers { name: "Ada".into(), email: None, phone: None },
).await?;
let key = db::customers_crud::CustomersKey { customer_id: customer.customer_id };
let loaded = context.table_customers().get(&key).await?;
let page = context.table_customers().list(10, 0).await?;
```

Use the exact fields in your preview. `get` returns `Option<Model>`; missing rows produce `None`. Lists take an explicit limit from 1 to 1,000 and nonnegative offset. Composite key structs contain every declared key column. Tables without keys omit keyed operations.

`create_many(&[new, ...])` inserts sequentially, with at most 1,000 inputs. PostgreSQL create/update return rows (update is optional when missing); SQLite, MariaDB and DuckDB return affected counts. Their insert/update/key types live in the table's `_crud` module. PostgreSQL insert types live in the model module. Delete returns an affected count. The [CRUD guide](crud-and-data-preview.md#relational-operation-semantics) describes defaults and writable fields.

## Explicit queries and projections

PostgreSQL accepts SQL and a separate parameter slice:

```rust
let rows = context.query::<db::customers::Customers>(
    "SELECT email, customer_id, name, phone FROM codegen_demo.customers WHERE name = $1",
    &[&"Ada"],
).await?;
```

Generated `FromRow` implementations map by column name, so projection order can change. Include every required model field. For joins or aggregate results, define a small projection:

```rust
struct CustomerSummary { name: String, count: i64 }
impl db::FromRow for CustomerSummary {
    fn from_row(row: &tokio_postgres::Row) -> db::DbResult<Self> {
        Ok(Self {
            name: row.try_get("name").map_err(db::DbError::database)?,
            count: row.try_get("count").map_err(db::DbError::database)?,
        })
    }
}
let summaries = context.query::<CustomerSummary>(
    "SELECT c.name, count(o.order_id) AS count FROM codegen_demo.customers c LEFT JOIN codegen_demo.orders o USING(customer_id) GROUP BY c.customer_id, c.name",
    &[],
).await?;
```

`query` collects bounded typed rows. `query_each` streams rows through a synchronous fallible callback; earlier deliveries remain visible if a later row fails. Callbacks must return promptly. `query_optional` requires zero or one row and rejects multiple rows; `query_one` additionally reports `DbError::NotFound` for zero rows. Decode failures retain the native error through `std::error::Error::source`.

For SQLite and MariaDB, borrow a mutable connection and pass a bound SQLx query:

```rust
let mut context = db::AppContext::new(&mut connection);
let rows = context.query::<db::customers::Customers>(
    sqlx::query("SELECT * FROM customers WHERE name = ?").bind("Ada"),
).await?;
```

Their custom `FromRow` takes `&sqlx::sqlite::SqliteRow` or `&sqlx::mysql::MySqlRow`; use `sqlx::Row::try_get`. DuckDB calls are synchronous, take `&Connection`, SQL and native params: `context.query::<Model>(sql, duckdb::params![value])?`. Its mapper takes `&duckdb::Row<'_>`.

Some model codecs need SQL casts. Relational `_crud` modules expose `SELECT_COLUMNS` with the required casts and original column aliases; reuse it when selecting generated models with DuckDB lists or MariaDB transformed types. Custom projections can instead decode the driver's native types explicitly. Bind values; do not interpolate untrusted values or identifiers into SQL.

## Writes, batches and transactions

`execute` returns affected rows. PostgreSQL `execute_many(sql, parameter_sets)` prepares once and binds each set. SQLx `execute_many(vec![sqlx::query(...).bind(...), ...])` executes bound queries. DuckDB `execute_many(sql, &[parameter_sets])` prepares once. All batches reject more than 1,000 commands before execution. Empty batches return zero. No batch starts or commits a transaction implicitly; earlier successful writes can remain after a later failure.

For atomic PostgreSQL work, borrow a transaction:

```rust
let transaction = client.transaction().await?;
{
    let context = db::AppContext::new(&transaction);
    context.execute("UPDATE codegen_demo.customers SET name = $1 WHERE customer_id = $2", &[&"Ada", &1_i64]).await?;
}
transaction.commit().await?;
```

Handle failures by explicitly rolling back. SQLx takes `AppContext::new(&mut transaction)` through deref coercion; DuckDB takes `AppContext::new(&transaction)`. End the context borrow before committing or rolling back. Existing PostgreSQL free CRUD functions also accept a native transaction.

## Tracked PostgreSQL unit of work

Development PostgreSQL CRUD output also exports `TrackedContext`, `TrackedEntity`, `EntityHandle` and `EntityState`. Generated models with primary keys implement the tracking contract; keyless models and other providers continue to use explicit `AppContext` operations. The tracked context borrows a mutable native `tokio_postgres::Client` and owns a new transaction for each save. Do not start a transaction manually on that client or pass an outer transaction. Pool checkout and connection-task/TLS setup remain application responsibilities.

For the illustrated demo after adding nullable `phone`:

```rust
let mut context = db::TrackedContext::new(&mut client);
let added = context.add::<db::customers::Customers>(
    db::customers::NewCustomers {
        name: "Ada".into(), email: None, phone: None,
    },
)?;
assert_eq!(context.state(&added)?, db::EntityState::Added);
context.save_changes().await?;
let customer_id = context.get(&added)?.customer_id;
context.edit(&added)?.name = "Ada Lovelace".into();
context.save_changes().await?;
```

`add` queues an insert input. Use `insert_input(&handle)` to inspect or `edit_insert(&handle)` to change that input before saving; the full row and generated key become available through `get` only after a confirmed commit. Database defaults and generated columns are read from the returned row. Identity sequences may have gaps after rollback.

`find::<Model>(&key).await?` queries the database and returns an optional typed handle. Finding an already-tracked identity returns its existing handle and preserves local edits and the original version. `get` borrows the current entity; `edit` borrows it mutably through the context. Handles are owned, cloneable and specific to their originating context. They do not expose shared mutable references or trigger background database I/O.

`state` reports Added, Unchanged, Modified, Deleted or Detached. `remove` queues deletion of a loaded row, or cancels an unsaved insert. A successful delete detaches its handle. `reload(&handle).await?` explicitly discards pending edits/deletion and reads a new snapshot using the original key; a row that no longer exists becomes Detached. Added rows cannot be reloaded before their first save.

### Atomic saves and conflicts

`save_changes` returns the number of entity writes committed. It validates primary-key/identity/generated fields before writing, updates only changed mutable columns and skips unchanged rows. PostgreSQL NaN scalars and array elements are stable snapshots; NULL and NaN remain distinct. All queued operations execute in handle insertion order in one transaction. Relationship dependency ordering and automatic graph inserts/deletes are not implemented; add or load dependent operations in a valid order and save generated parent keys before constructing dependent insert inputs.

Updates and deletes compare the original PostgreSQL `xmin` row version along with every primary-key column. A changed, removed or newly replaced row returns `DbError::ConcurrencyConflict { table }` instead of silently overwriting it. Concurrent edits to different columns of the same row still conflict. Versions are opaque and intended for short-lived contexts; do not persist them across restores or transaction-ID wraparound. Custom concurrency columns and disconnected attach are not supported in this first provider implementation.

A confirmed rollback leaves all original snapshots and pending edits intact, including insert inputs. Earlier writes and generated return values are not accepted into the tracker after a later failure. Resolve a conflict explicitly, for example by inspecting the edits and calling `reload` before reapplying a chosen change. Reload discards those edits. There are no automatic retries.

Cancellation or a deadline before commit attempts rollback with a separate five-second cleanup timeout. The operation deadline may therefore be exceeded while rollback completes. When rollback is confirmed, the context remains usable, but its cancellation signal stays cancelled until replaced. A dropped save future, failed rollback or uncertain begin/commit leaves the context poisoned. `SaveOutcomeUnknown` reports uncertain database outcomes; further database operations and mutations return `ContextPoisoned`. `is_poisoned`, `state`, `get` and `insert_input` remain available to inspect or copy local drafts; those values do not confirm what committed. Discard both the context and its underlying connection and reconcile database outcomes using a fresh connection before retrying. For pooled clients, invalidate the checkout rather than returning an uncertain connection to the pool. A commit can succeed after the caller stops waiting.

Read limits also bound the number of allocated tracking slots; detached slots are not reused. A unit of work rejects more than 1,000 pending writes before any I/O. Use short-lived contexts. Mixing immediate SQL/CRUD writes with tracked snapshots requires explicit reload or conflict handling; immediate operations do not update a tracker's originals.

## Bounds and cancellation

`context.options` defaults to a 1,000-row bound and 30-second timeout per operation. A result exceeding the row bound returns `DbError::RowLimitExceeded`; it is not silently truncated. `query_each` may already have delivered the allowed rows. Set a positive `row_limit` and nonzero `timeout` before a call. Typed list limits must also fit the row bound. Batches remain capped at 1,000 independently of the read limit.

Clone `context.options.cancellation` before starting a call, then call `cancel()` from another task/thread. Cancellation is sticky; assign a new `db::Cancellation::new()` to start a fresh scope. Already cancelled operations fail before I/O. Cancellation is checked between streamed rows and batch commands.

Async cancellation and deadlines stop waiting and drop the future; they do not prove the server stopped a query or rolled back a write. Reconcile uncertain writes and transaction state before reuse or retry; discard a connection when its state is uncertain. There are no automatic retries. DuckDB uses a native interrupt watchdog which is stopped and joined before returning, preventing an old deadline from interrupting a later operation. Synchronous mapping/callback work cannot be preempted by either API.

The generated-code regression suite runs commit/rollback, custom joins, reordered columns, missing/multiple rows, decoding failures, bounds, cancellation and failed batches against disposable PostgreSQL, MariaDB, SQLite and DuckDB databases. This does not qualify every production codec, pool integration or server version.
