# Rust ORM Designer workflow guides

Use Rust ORM Designer to design PostgreSQL additions, review and apply a saved migration, and generate plain Rust models and CRUD functions. Other supported databases provide catalog exploration, durable diagram layouts, read-only record previews and typed Rust models with optional provider CRUD.

These guides track the current development source. Saved diagrams, query/comparison/export tools and enhanced navigation/migration review are unreleased additions after 0.5.0; use the matching development VSIX to try them. The [0.5.0 GitHub release](https://github.com/TavruOS/rust_orm_gen/releases/tag/v0.5.0) contains its own bundled guides and prebuilt CLI.

| Start here | What you will do |
| --- | --- |
| [Install and save your first design](getting-started.md) | Install a VSIX, choose a provider, connect, arrange objects, save and reopen |
| [Organize, query, compare and export](workbench.md) | Save multiple diagrams, run bounded SELECTs, compare schemas and export HTML/Markdown |
| [Themes, cancellation and guided Rust generation](development-workflow.md) | Use editor themes and keyboard navigation, stop reads and compile generated Rust |
| [Navigate a large schema](schema-navigation.md) | Search table/column names, focus relationships and select generation subsets |
| [PostgreSQL: design, migrate and generate Rust](postgres-workflow.md) | Add a draft field/table, review SQL, apply, inspect history, preview and generate Rust |
| [DuckDB, MariaDB and SQLite](relational-explorers.md) | Configure an official client and explore an existing relational catalog |
| [Read records and generate provider CRUD](crud-and-data-preview.md) | Inspect up to ten records and generate database operations for application use |
| [Application queries and a lightweight context](application-context.md) | Use typed table access, SQL projections, streaming, bounded batches and explicit transactions |
| [Typed models for other providers](typed-models.md) | Preview/generate Serde models from imported relational or vector definitions |
| [ChromaDB, Pinecone, Qdrant, Weaviate and Zilliz/Milvus](vector-explorers.md) | Connect to a vector service and inspect index/collection definitions |
| [Troubleshooting and migration recovery](troubleshooting.md) | Resolve connection, drift, checksum, interrupted-Apply and generation problems |

## Choose the supported workflow

| Provider | Explore and save layout | Rust preview/generation | Schema migration |
| --- | --- | --- | --- |
| PostgreSQL | Tables, columns, keys and relationships | Models and CRUD | Validated additive plans with confirmed Apply |
| DuckDB | Existing file catalog | Models + optional CRUD | Read-only |
| MariaDB | Database catalog | Models + optional CRUD | Read-only |
| SQLite | Existing file, `main` schema | Models + optional CRUD | Read-only |
| ChromaDB | Collection metadata | Models + optional CRUD | Read-only |
| Pinecone | Project index definitions | Models + optional CRUD | Read-only |
| Qdrant | Collection and vector definitions | Models + optional CRUD | Read-only |
| Weaviate | Property and vector definitions | Models + optional CRUD | Read-only |
| Zilliz / Milvus | Collection, field and index definitions | Models + optional CRUD | Read-only |

Optional CRUD is subject to the [supported codecs and operation semantics](crud-and-data-preview.md). Selecting a connected imported object reads a transient sample of up to ten records in the bottom inspector.

Disabled controls reflect the provider's capabilities. A read-only explorer still supports filtering, object selection, relationship navigation where available, arranging cards, native Save/Undo/Redo, reopening and Refresh. Model generation writes source files to your chosen directory; it does not execute database changes. Only PostgreSQL applies schema migrations. Generated CRUD runs in your application; the designer does not edit records.

## About the screenshots

Screenshots show the current, rendered designer webview driven by the extension host against disposable demonstration databases or local API-contract fixtures. Native VS Code APIs are simulated; the captures do not use a customer's database. Native installation, connection, file-picker and confirmation dialogs are described in the steps rather than pictured. Credentials are omitted.

Pinecone screenshots use API-contract example metadata. Milvus screenshots use an authenticated disposable Milvus 3.0.8 server. Neither establishes hosted Pinecone or Zilliz acceptance. The recovery screenshot illustrates a retained recovery state; always verify your own database's outcome before retrying Apply.
