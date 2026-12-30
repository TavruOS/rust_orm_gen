# Rust ORM Designer for VS Code

Design PostgreSQL schemas, review and apply saved additive migrations, and preview/generate plain Rust models and CRUD functions. Explore other relational and vector databases, inspect up to ten records in a read-only bottom panel, save durable diagram layouts, and generate typed Rust models with optional provider CRUD.

![PostgreSQL schema and draft additions in the visual designer](guides/images/workflows/postgres-design.png)

## Illustrated workflow guides

Run **Rust ORM: Open User Guide** to open the bundled guides in VS Code's Markdown preview, including when offline.

- [Install and save your first design](guides/getting-started.md): VSIX installation, provider selection, connections, Save/Undo and reopening.
- [Organize, query, compare and export](guides/workbench.md): saved diagram groups, relational queries, schema reports and offline documentation.
- [Themes, cancellation and guided Rust generation](guides/development-workflow.md): editor themes, keyboard access, cancellable reads and native Cargo checks.
- [Navigate a large schema](guides/schema-navigation.md): search columns, focus direct relationships, fit visible objects and select generation subsets.
- [PostgreSQL: design, migrate and generate Rust](guides/postgres-workflow.md): draft editing, exact SQL review, saved plans, confirmed Apply, history, source preview, generation/check/force.
- [DuckDB, MariaDB and SQLite](guides/relational-explorers.md): official client setup and read-only relational exploration.
- [Read records and generate provider CRUD](guides/crud-and-data-preview.md): the bottom data inspector, generated operations, driver setup and limits.
- [Application queries and a lightweight context](guides/application-context.md): typed repositories, named projections, bound SQL, streaming, batches and explicit transactions.
- [Typed models for other providers](guides/typed-models.md): Serde model preview/generation, type mappings and application responsibilities.
- [ChromaDB, Pinecone, Qdrant, Weaviate and Zilliz/Milvus](guides/vector-explorers.md): connection scope, authentication and index/collection metadata.
- [Troubleshooting and migration recovery](guides/troubleshooting.md): TLS, permissions, drift, interrupted Apply and protected output.

[Open the guide index](guides/index.md) for the complete workflow map and screenshot provenance. Captures run the extension host against demonstration databases or local API-contract fixtures, with native VS Code APIs simulated; native authentication/confirmation dialogs are described in the steps, not fabricated in the images. Pinecone images use API-contract examples; Milvus images use an authenticated disposable Milvus 3.0.8 server. Hosted Pinecone and Zilliz acceptance remains separate.

Saved diagrams, query tools, schema comparison, documentation exports and the enhanced navigation/migration review below are development changes after 0.5.0. Use the matching development VSIX to test them.

## Install 0.5.0

Download the matching platform-specific VSIX from the [0.5.0 GitHub release](https://github.com/TavruOS/rust_orm_gen/releases/tag/v0.5.0), then run **Extensions: Install from VSIX…**. Save current work before **Developer: Reload Window** when replacing an installed version.

Each platform package includes the prebuilt CLI for PostgreSQL workflows and metadata-based model/CRUD generation. Rust, Cargo and a source checkout are unnecessary for using the VSIX. Leave **Rust ORM Designer: Cli Path** empty to use the bundled binary. Open a trusted local workspace and run **Rust ORM: Open Visual Designer**.

Packages target Linux x64 (glibc 2.35+ and OpenSSL 3), Windows x64 and macOS Intel/Apple Silicon. VS Code 1.90+ is required. Database integration tests run on Linux; native CLI packaging checks run on all four target platforms. Browser-only workspaces and Alpine Linux are unsupported. With Remote SSH or containers, install the extension and required database clients on the workspace host. An explicit **Cli Path** override must point to a matching 0.5.0 CLI; installing a standalone crates.io CLI does not update the extension.

## Database capabilities

| Provider | Explore and save layout | Rust preview/generation | Schema migration |
| --- | --- | --- | --- |
| PostgreSQL | Tables, columns, keys, relationships | Models and CRUD | Validated additive plans and confirmed Apply |
| DuckDB | Existing file catalog | Models + optional CRUD | Read-only |
| MariaDB | Database catalog | Models + optional CRUD | Read-only |
| SQLite | Existing file, `main` schema | Models + optional CRUD | Read-only |
| ChromaDB | Collection metadata | Models + optional CRUD | Read-only |
| Pinecone | Project index definitions | Models + optional CRUD | Read-only |
| Qdrant | Collection/vector definitions | Models + optional CRUD | Read-only |
| Weaviate | Property/vector definitions | Models + optional CRUD | Read-only |
| Zilliz / Milvus | Collection/field/index definitions | Models + optional CRUD | Read-only |

Optional CRUD supports the schemas/codecs described in the [operation guide](guides/crud-and-data-preview.md); unsupported codecs fail explicitly. Selecting a connected imported object reads a transient sample of up to ten records. Record edits and similarity search are unavailable in the designer.

DuckDB, MariaDB and SQLite require their official prebuilt client executable on the workspace host; these clients are not bundled. Vector explorers use built-in HTTP support. Reopening a document within the same extension-host session can retain its connection. After Reload Window or a restart, use Connect again; a remembered profile can prefill the prompts. Credentials remain in session memory or optional VS Code SecretStorage, outside `.orm.json` files.

PostgreSQL migrations support new schemas/tables, keys/defaults on new tables, nullable columns without defaults on existing tables, and eligible single-column foreign keys. Existing objects remain read-only. Destructive alterations, imported renames/type changes, backfills, arbitrary SQL and down migrations are unavailable. Read the [migration walkthrough](guides/postgres-workflow.md) before Apply; additive DDL can acquire locks.

Local adapter qualification includes DuckDB CLI 2.0.1, SQLite CLI 3.45.1, MariaDB client 10.11/server 11.4 with TLS trust/hostname tests, a Chroma v2 fixture reporting 1.0.0, Qdrant 1.21.0 and Weaviate 1.41.3. Milvus 3.0.8 has authenticated live metadata/preview and generated-CRUD checks, including exact Int64 IDs, nullable fields and dynamic metadata. Pinecone API `2026-10` and Zilliz REST v2 have local HTTP-contract checks; hosted accounts remain unverified. See the provider guides for limits and unsupported authentication modes.

## Development and verification

The extension has no runtime npm dependencies. For development, build the CLI with `cargo build --locked`, set **Cli Path** to its absolute `target/debug/rust_orm_gen` path, open `vscode/` in VS Code and press F5 for an isolated extension development host. Packaging and tests use Node.js 24.5 or newer.

```sh
npm ci --ignore-scripts
npm test
npx playwright install --with-deps chromium
npm run test:ui
npm run test:host
# Linux without a display:
xvfb-run -a npm run test:host
# Requires the built CLI and disposable Docker fixtures:
npm run test:postgres
# Requires Docker, OpenSSL and official clients on PATH:
npm run test:providers
# Requires Docker; cloud APIs use local contract fixtures:
npm run test:vectors
npm run package
```

Unit/browser checks cover document persistence, edit/version conflicts, credential handling, provider capabilities and rendered workflows. Real VS Code checks cover native custom-editor persistence. Disposable database tests cover metadata, migration atomicity/recovery, exact Rust previews, TLS and generated-code compilation/CRUD. Qualification does not establish production readiness for an untested server version or hosted account.

MIT. Created by Tom Blanchard.
