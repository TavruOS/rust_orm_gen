# Explore DuckDB, MariaDB and SQLite

[Guide index](index.md) · [Getting started](getting-started.md)

These providers import an existing catalog for inspection. You can filter objects, inspect columns and relationships, arrange cards, save/reopen the diagram and Refresh. Schema editing and migration remain unavailable. Rust preview and generation produce typed row models and, with **Include CRUD** checked, provider operations for your application. Disabled controls do not indicate a connection failure.

## Prepare the official client

Install the database's official prebuilt command-line client on the VS Code workspace host. These clients are not bundled with the extension. Leave its executable on PATH or set the corresponding VS Code user setting to its absolute executable path:

| Provider | Executable on PATH | Override setting |
| --- | --- | --- |
| DuckDB | `duckdb` | `rustOrmDesigner.duckdbPath` |
| MariaDB | `mariadb` | `rustOrmDesigner.mariadbPath` |
| SQLite | `sqlite3` | `rustOrmDesigner.sqlitePath` |

In Settings, search for **Rust ORM Designer** to find the path controls. In Remote SSH or a container workspace, paths refer to that remote host. Installing a client on your laptop does not make it available in the remote workspace.

## DuckDB

1. Run **Rust ORM: Open Visual Designer → New design → DuckDB**.
2. Enter the schema name. Use `main` unless your file uses another schema.
3. Save a new `.orm.json` document.
4. Click **Connect** and select the existing DuckDB database file.
5. Choose session-only use or SecretStorage when prompted.
6. Select a table to inspect its columns. Expand **Keys & relationships** and use **Go to…** where a related table is present.
7. Arrange the cards and Save. Reopen, reconnect if needed and use **Refresh** to inspect current metadata.

![DuckDB catalog with imported key and relationship metadata](images/workflows/duckdb.png)

*Rendered exploration of a disposable DuckDB fixture. Cards represent imported tables; database-changing controls are disabled; model generation writes source files only.*

![Typed DuckDB row model in Rust preview](images/workflows/models-duckdb.png)

*Select imported tables to preview typed row models. The [models-only workflow](typed-models.md) writes source files without database clients, codecs or CRUD.*

DuckDB imports base tables only. Views are excluded from column discovery and do not block table inspection, data previews or generation. A schema containing only views opens with an empty table list.

DuckDB opens in read-only safe mode with startup scripts disabled. Inspection does not create a missing file or execute schema changes. If another application holds a write lock, close its database connection before reconnecting here. Unsupported or oversized metadata produces an error rather than an incomplete saved design.

Reference: [DuckDB CLI](https://duckdb.org/docs/current/clients/cli/overview).

## MariaDB

1. Choose **New design → MariaDB**.
2. Enter the actual database name and save the design.
3. Click **Connect**. Enter a URL whose database matches that name:

   ```text
   mariadb://reader:YOUR_PASSWORD@db.example.com:3306/app
   ```

4. Choose system trust, a private CA PEM, or the saved private CA option. TLS certificates and hostnames are verified by default.
5. Choose session-only use or SecretStorage.
6. Inspect tables, keys and ordered foreign-key mappings. Arrange the diagram and Save; use Refresh after external schema changes.

![MariaDB database catalog and composite relationship details](images/workflows/mariadb.png)

*Rendered exploration of a disposable MariaDB fixture. The database name in the design must match the connection URL.*

![Typed MariaDB row model in Rust preview](images/workflows/models-mariadb.png)

*Select imported tables to preview typed row models. The [models-only workflow](typed-models.md) writes source files without database clients, codecs or CRUD.*

Use an account with `SELECT` and `REFERENCES` privileges for key/foreign-key metadata. Ask your database administrator for the appropriate scope; do not broaden privileges automatically. If the adapter detects column key hints whose constraint metadata is hidden, it reports the missing metadata instead of silently omitting the keys. Catalog visibility follows the account's privileges.

For a trusted local plaintext server only, append `?sslmode=disable`. `sslmode=require` is not a substitute for verification in this adapter: supported modes are verified TLS or explicit disable. Passwords stay out of process arguments and design documents; the client receives them through a private temporary configuration file removed after inspection.

MariaDB migrations are unavailable. Its [implicit DDL commits](https://mariadb.com/docs/server/reference/sql-statements/transactions/sql-statements-that-cause-an-implicit-commit) require a different implementation from the PostgreSQL transaction/recovery workflow.

## SQLite

1. Choose **New design → SQLite**.
2. Keep the schema name `main`; attached databases are not included.
3. Save the `.orm.json`, click **Connect**, and choose the existing SQLite file.
4. Choose session-only use or SecretStorage.
5. Inspect tables, primary/unique keys and foreign-key column order. Arrange cards, Save and reopen as needed.

![SQLite main-schema explorer with imported tables](images/workflows/sqlite.png)

*Rendered exploration of a disposable SQLite fixture. Selecting an imported table can also load its read-only bottom data preview.*

![Typed SQLite row model in Rust preview](images/workflows/models-sqlite.png)

*Select imported tables to preview typed row models. The [models-only workflow](typed-models.md) writes source files without database clients, codecs or CRUD.*

SQLite opens in read-only mode with an empty startup file. Missing files are rejected rather than created. Partial or expression-based unique indexes are not presented as ordinary column-only unique keys. Constraint timing/validation details unavailable through the provider's metadata are not inferred.

Reference: [SQLite catalog pragmas](https://www.sqlite.org/pragma.html).

## Generate models and optional CRUD

After connecting, select imported tables in the explorer, open **Rust preview → Preview selected tables**, then inspect a model file or `_crud.rs` module. **Include CRUD** is checked by default; uncheck it for models only. **Generate Rust** writes to a dedicated directory. Safe generation, Check and explicit Force use the same protected-output workflow as PostgreSQL. See [provider CRUD and the data inspector](crud-and-data-preview.md) for operation semantics and driver dependencies, or [typed-models generation](typed-models.md) for model mappings.

Preview/generation refreshes metadata before compiling. Unsupported declared types or precision stop generation before writing. No rows are sampled to guess a missing type. SQLite declared affinities do not guarantee runtime storage classes; application decoding remains your responsibility.

## Save and refresh any relational explorer

Use **Fit diagram**, **Auto layout**, native Undo/Redo and **Save design** just as in the PostgreSQL canvas. Layout edits change the `.orm.json`, not the source database. After reopening, reconnect if disconnected, then Refresh to update imported metadata. Reload Window or a restart clears session connections. Saving does not export or copy database rows.

Exploration is bounded to 200 objects and 10,000 columns. If a catalog exceeds the limits, the operation fails; it is not silently truncated. See [troubleshooting](troubleshooting.md) for client, lock, permission and TLS errors.

Local qualification used DuckDB CLI 2.0.1, SQLite CLI 3.45.1 and MariaDB client 10.11 against MariaDB 11.4. Other versions/platforms need qualification; a PostgreSQL-compatible SQL feature is not automatically supported by another provider.
