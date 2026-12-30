# PostgreSQL: design, migrate and generate Rust

[Guide index](index.md) · [Troubleshooting](troubleshooting.md)

Use a disposable database for your first migration. This walkthrough adds an optional `customers.phone` field to an existing demonstration schema. Substitute your own schema and table names; the screenshot names are examples, not an automatically provisioned database.

## Connect to the schema

1. Create a **PostgreSQL** design for the existing schema, or open its saved `.orm.json`.
2. Click **Connect** and enter its PostgreSQL URL in the masked prompt.
3. Choose **System certificate authorities**, **Choose a private CA PEM**, or the saved private CA option if available. Certificate and hostname verification are enabled by default.
4. Choose session-only use or SecretStorage after the connection succeeds.
5. Check the displayed server/database/schema before editing. Expand **Keys & relationships** in the inspector to review keys, ordered foreign-key mappings and available constraint details. **Go to…** selects the related table.

A catalog connection needs schema usage and table SELECT permissions. Connect and Refresh inspect metadata. Selecting a connected imported table separately reads up to ten records in the bottom [data inspector](crud-and-data-preview.md#inspect-the-first-ten-records); those records are not saved with the design. Imported tables and columns are read-only; the inspector's insert-behavior labels explain which fields are defaulted, generated or included in generated insert inputs.

## Design a nullable field

1. Select `customers`.
2. In **Add a column**, enter `phone`, choose `text`, and keep **Nullable** checked.
3. Click **Add column**. The field appears as a draft. Existing-table additions have required/default/identity/primary-key controls restricted to the supported safe subset.
4. Use the field's **Edit** action to revise it. **Save column** commits the edit; **Cancel edit** discards the form changes. Invalid input leaves the edit form available for correction.
5. Save the design. This has not changed PostgreSQL.

![PostgreSQL schema with a draft customer phone column](images/workflows/postgres-design.png)

*The imported catalog and draft addition coexist. The field becomes imported only after successful application and refresh.*

To create a table instead, choose **＋ Add table** and enter its name. New tables start with a draft identity primary key. Add fields through the inspector; the **References** list offers compatible single-column immediate primary/unique targets. **Rename draft table**, field Edit/remove actions and **Remove draft table** revise drafts. Remove dependent draft references before removing a referenced draft object.

New-table identities require a non-null integer field without a default. Defaults are restricted to SQL literals, `now()` or `gen_random_uuid()`; arbitrary SQL expressions are unavailable. Primary-key fields cannot be nullable.

For a new schema, create a new design using an unused schema name (or choose **Example design**). Connect to the intended database, then follow the same review/apply flow. A missing schema is a planned addition, not permission to overwrite an existing schema.

## Review and save the migration

1. Open **Changes** to see pending additions before SQL is generated.
2. Click **Review migration** and enter a description such as “Add customer phone.”
3. Check the review summary: database/server/schema, description, migration ID, checksum and saved/preview state. Inspect before/after column details and lock notes. Search **Find a table, column or SQL operation…** to narrow the operation list; filtering does not remove operations from the saved migration. The exact read-only SQL also opens beside the diagram. For this example the addition should be:

   ```sql
   ALTER TABLE "codegen_demo"."customers" ADD COLUMN "phone" text;
   ```

4. Confirm the displayed target and choose **Save migration** in the notification. Cancelling leaves the database unchanged.

![Structured changes and exact SQL for the saved migration](images/workflows/postgres-changes.png)

*Review produces a typed additive plan. Moving a card retains reviewed SQL; changing the schema clears obsolete SQL and requires another review.*

The immutable plan is saved beside the design under `.orm-migrations/<project-id>/<migration-id>.json`, and the design's recovery pointer is saved. Keep both files together. Do not edit the SQL, checksum, target or baseline in the plan. Changes to the SQL or bound plan contents are rejected. After reopening a saved planned migration, **Review migration** opens its saved SQL again.

## Apply and verify

1. Click **Apply migration**.
2. Read the native confirmation: database, schema, server and number of operations must be the target you intend to change.
3. Choose **Apply migration** to proceed, or cancel to leave the database unchanged.
4. Wait for the result. Success refreshes the catalog, advances the baseline and turns `phone` into an imported field.
5. Open **Migration history** and verify the migration's description, timestamp and checksum.

![Applied field shown in the refreshed imported catalog](images/workflows/postgres-applied.png)

*After a successful Apply and refresh, the addition is part of the live baseline rather than a pending draft.*

![Migration history for the design](images/workflows/postgres-history.png)

*History is scoped to the saved project's schema. It is recorded separately from an application's own migration tables.*

Apply rechecks the saved target, checksum and baseline. DDL and its migration-ledger entry commit in one transaction; an unchanged retry is idempotent. Lock waits are bounded to five seconds and SQL statements to sixty seconds. Additive DDL can still acquire locks, so review against your workload before using a production database.

If an operation reports an uncertain outcome or says **migration committed; refresh failed**, keep the plan and recovery pointer. Use **Refresh** to reconcile the bound migration history before planning another change. See [recovery](troubleshooting.md#apply-was-interrupted-or-committed-but-refresh-failed). Do not assume a committed change rolled back.

## Preview the exact Rust output

1. Return to **Design** and check the live tables you want in the explorer. Draft tables cannot be selected for generation.
2. Open **Rust preview → Preview selected tables**.
3. Select a model, CRUD or `mod.rs` file in **Generated file**.
4. Use **Open file in editor** for a read-only Rust source editor with native syntax highlighting.

![Exact model and insert-input Rust preview](images/workflows/postgres-rust.png)

*Preview uses the bundled generator in a temporary directory. It leaves the chosen output directory unchanged and excludes unapplied drafts.*

After applying the example, the `Customers` model should contain `pub phone: Option<String>`. The generated `NewCustomers` input omits identity, computed and defaulted fields. A native design edit invalidates the source preview; preview again to see current output. Unsupported codec/precision errors appear before files are written to your chosen directory.

## Generate, check and regenerate safely

1. Click **Generate Rust**.
2. Choose a dedicated generated-code directory. Keep handwritten application code outside it.
3. Choose **Generate safely (preserve changed files)** for the initial output.
4. Open the files in VS Code's explorer. The directory contains `mod.rs`, a model file and a CRUD file per table, plus a generation manifest.
5. Repeat **Generate Rust** for the same directory and choose **Check output without writing**. Unchanged output reports that it is up to date.

![Generation completed for the selected live tables](images/workflows/postgres-generated.png)

*The result applies to the selected live tables and output directory. Inspect the files in VS Code before integrating them into an application.*

![Read-only check confirms generated output is up to date](images/workflows/postgres-check.png)

*Check compares the selected live tables with the existing output and writes nothing.*

![Safe generation refuses to replace differing output](images/workflows/postgres-protected.png)

*The protected-output example preserves the existing file. Review its contents before choosing Force.*

If generated output differs, safe mode refuses to replace it. Review the diff first. Choose **Force regeneration (replace changed managed files)** only when you intend to replace modified managed files and remove stale managed files; the native confirmation action is **Regenerate**. Check mode writes nothing. Keep the generation manifest with the generated directory, and preserve application edits outside that directory.

![Explicit force regeneration completes after confirmation](images/workflows/postgres-force.png)

*Force is a deliberate replacement of managed output after the native Regenerate confirmation, not an automatic conflict merge.*

## Use generated files in your application

For a conventional application layout, generate into the crate's `src/db` directory. The output's `mod.rs` declares the generated model and CRUD modules. Add this declaration to `src/main.rs` or `src/lib.rs`:

```rust
mod db;
```

If you choose another directory, expose its generated `mod.rs` through your application's module structure. Keep each model with its corresponding CRUD file; do not copy only an individual model and expect the generated module declarations to resolve. Keep handwritten application code outside the generated directory.

Add these dependencies to the application's `Cargo.toml`, retaining only codecs used by the selected tables:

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

The PostgreSQL driver features enable date/time, UUID and JSON codecs. `rust_decimal` supplies the NUMERIC codec for supported bounded precision. Nullable columns use `Option<T>`; supported one-dimensional arrays use `Vec<Option<T>>` to preserve nullable elements. The preview reports unsupported codecs or precision before output is written.

No `rust_orm_gen` runtime dependency is required. Generated functions such as those in `db::customers_crud` accept a configured `tokio_postgres::Client` or transaction. The generated [application context](application-context.md) adds typed table access, custom SQL projections, bounded streaming/batches and operation cancellation. Your application owns the connection, connection-task lifecycle, TLS configuration, pooling and transaction policy. The designer's connection and SecretStorage profile are not transferred to the generated application.

For a remote application connection, configure certificate and hostname verification with a PostgreSQL TLS adapter. If you choose the native-TLS adapter used by the generator, add these entries under `[dependencies]`:

```toml
native-tls = "0.2"
postgres-native-tls = "0.5"
```

The dependency declarations alone do not configure TLS; your application must construct and pass the verified connector when establishing its client. Keep credentials outside committed source and configuration. Inspect the generated `NewCustomers` fields for the actual schema before constructing insert inputs: after the example migration, `phone` is an optional input, while identity, computed and defaulted columns are omitted.

From the application crate, run `cargo check` to verify module paths and enabled codecs before adding application calls. This guide covers using the generated modules, not provisioning a complete application or connection pool.

## Current migration limits

Supported operations are new schemas/tables, primary keys and bounded defaults on new tables, nullable columns without defaults on existing tables, and compatible single-column foreign keys on new columns. Imported composite relationships remain visible, but composite relationship editing is unavailable.

Imported renames, drops, type/default/nullability changes, non-null additions/backfills, index or enum/domain design, arbitrary SQL and down migrations are unavailable. Undo reverses document edits, not a committed database migration. Use a separately reviewed follow-up migration for an applied change.

[Relational explorers](relational-explorers.md) · [Vector explorers](vector-explorers.md) · [Troubleshooting](troubleshooting.md)
