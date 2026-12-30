# Application queries and a lightweight context

The development generator emits a self-contained `__orm_db.rs` for relational CRUD: PostgreSQL, SQLite, MariaDB and DuckDB. Preview `mod.rs` to find the available `table_NAME()` accessors. Generate into `src/db`, then declare `mod db;` in your application. Existing standalone CRUD functions remain available.

![Generated PostgreSQL context exports and typed table accessors](images/workflows/application-context.png)

This is an explicit SQL and typed mapping foundation. The application owns connections, TLS, pools, transactions and when writes occur. There is no change tracking, `SaveChanges`, automatic relationship loading or retry policy. Vector providers retain their provider-native HTTP operations.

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

## Bounds and cancellation

`context.options` defaults to a 1,000-row bound and 30-second timeout per operation. A result exceeding the row bound returns `DbError::RowLimitExceeded`; it is not silently truncated. `query_each` may already have delivered the allowed rows. Set a positive `row_limit` and nonzero `timeout` before a call. Typed list limits must also fit the row bound. Batches remain capped at 1,000 independently of the read limit.

Clone `context.options.cancellation` before starting a call, then call `cancel()` from another task/thread. Cancellation is sticky; assign a new `db::Cancellation::new()` to start a fresh scope. Already cancelled operations fail before I/O. Cancellation is checked between streamed rows and batch commands.

Async cancellation and deadlines stop waiting and drop the future; they do not prove the server stopped a query or rolled back a write. Reconcile uncertain writes and transaction state before reuse or retry; discard a connection when its state is uncertain. There are no automatic retries. DuckDB uses a native interrupt watchdog which is stopped and joined before returning, preventing an old deadline from interrupting a later operation. Synchronous mapping/callback work cannot be preempted by either API.

The generated-code regression suite runs commit/rollback, custom joins, reordered columns, missing/multiple rows, decoding failures, bounds, cancellation and failed batches against disposable PostgreSQL, MariaDB, SQLite and DuckDB databases. This does not qualify every production codec, pool integration or server version.
