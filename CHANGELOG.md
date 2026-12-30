# Changes

## Unreleased

- Add opt-in PostgreSQL tracked contexts with owned entity handles, original snapshots, changed-column updates, generated-key acceptance after commit, transactional save_changes and xmin optimistic concurrency.
- Preserve pending edits after confirmed rollback and poison contexts after uncertain or dropped saves; qualify conflicts, cancellation, lost connections and delayed commits in downstream generated applications.

- Add a self-contained relational application context with typed table access, named row mapping, parameterized SQL, bounded streaming/batches, explicit transactions, cancellation and deadlines; retain standalone CRUD APIs.
- Exercise generated contexts against disposable PostgreSQL, SQLite, MariaDB and DuckDB databases, including joins, rollback, missing rows and cancellation.

- Follow VS Code light, dark and high-contrast themes; retain keyboard focus through diagram edits and provide accessible controls and relationship navigation.
- Cancel metadata reads, queries, record previews, Rust previews and native Cargo checks. Protect migration application and managed file writes once they begin.
- Guide Rust generation through provider dependencies, exact module setup and explicitly confirmed native Cargo tasks with compiler output.

- Retain known key referenceability differences in schema comparison and include declared primary keys in documentation exports.

- Preserve original files when exporting to linked paths, reject stale CSV exports, and compare missing schemas and declared/imported constraints correctly.

- Add saved diagrams with independent membership/layout, bounded relational SELECT tools and CSV results, directional schema comparison, and offline HTML/Markdown documentation exports.

- Search table and column names across the explorer and diagram, focus direct relationships, arrange/fit visible objects and select generation matches.
- Show migration target/checksum/recovery details, before/after column definitions, lock notes and searchable exact SQL.
- Qualify authenticated Milvus 3.0.8 inspection, data previews and actual generated Rust CRUD; prepare explicit read-only hosted Pinecone/Zilliz qualification commands and a manual workflow.

## 0.5.0

- Fix DuckDB catalog discovery when a schema contains views; base-table previews and generation remain available, and view-only schemas open with an empty table list.

- Add optional provider CRUD generation with bound SQL values, composite keys, safe inserts and provider-native vector operations; compile and exercise generated clients against disposable database/API fixtures.
- Add a bottom read-only data grid that automatically samples up to 10 rows or records from the selected live object, with bounded cells, safe rendering, transient results and stale-selection protection.

- Add typed-models-only Rust generation for DuckDB, MariaDB, SQLite, ChromaDB, Pinecone, Qdrant, Weaviate and Zilliz/Milvus, with refreshed metadata previews, Serde models, protected regeneration, and downstream compilation checks.
- Add illustrated offline guides covering every provider and typed-model generation workflow.

- Add read-only Pinecone index and Qdrant, Weaviate, Zilliz/Milvus collection explorers with provider-specific authentication, bounded metadata reads and API-contract/server tests.
- Add provider-aware saved designs and read-only DuckDB, MariaDB, SQLite and ChromaDB explorers, with explicit capability guards and real-engine integration checks.
- Add exact Rust model/CRUD previews through the bundled generator, read-only source editors, and stale-preview protection.
- Add relationship/key inspection and navigation, fit-to-view, insert-behavior labels, draft summaries and catalog freshness status.
- Preserve draft edit forms after validation errors and provide explicit Cancel edit.
- Add native `.orm.json` custom-editor documents with separate baseline/desired state, Save/undo/redo, durable layout/generation settings, and credential-free connection profiles.
- Add database-bound, checksummed additive plans, confirmed transactional application, migration history, drift checks, and recovery after interrupted or committed-but-unrefreshed application.
- Preserve compatible draft changes when reconnecting or refreshing; support draft column edits and table renames.
- Protect edits and Save during pending designer operations, including cancellation and errors.
- Reject deferrable foreign-key targets while preserving imported keys and older saved designs.
- Verify original release assets during retries and reject incomplete or corrupt downloads without overwriting public files.

- Add a VS Code visual schema designer with table diagrams, foreign-key relationships, local design files, additive migration SQL preview, and safe Rust generation from live PostgreSQL.
- Add a read-only `inspect` command that emits versioned JSON catalog metadata in a bounded repeatable-read transaction.
- Verify fresh registry installs, TLS acceptance/rejection, safe regeneration, and generated application compilation/CRUD before GitHub release creation.
- Bundle prebuilt CLI binaries with platform-specific VS Code extensions for Linux x64, Windows x64, and macOS Intel/Apple Silicon.
- Publish standalone CLI archives and VSIX packages with the GitHub release.
- Test and package the VS Code extension in CI.

## 0.4.1

- Automate crates.io publication from version tags using GitHub Actions and short-lived Trusted Publishing credentials.
- Create GitHub releases from the matching changelog after successful registry publication.
- Validate release tags, package contents, and PostgreSQL 16/17/18 compatibility before publishing, with source verification when retrying an interrupted release.
- Update the README and website installation instructions to 0.4.1.

The CLI, TLS, and safe regeneration behavior is unchanged from 0.4.0.

## 0.4.0

Focused PostgreSQL-to-Rust generation:

- One `generate` command with help/version, DATABASE_URL, output directory, schema/table selection, and module declarations.
- Verified TLS by default, system trust/hostname checks, and optional private CA PEM. Plaintext requires explicit sslmode=disable.
- Full row and separate NewRow inputs. Database defaults, generated IDs, and computed columns are respected.
- Arbitrary/composite primary keys, deterministic keyed lists, bounded Decimal numerics, and scalar arrays with nullable elements.
- Stable output, no-clobber default, read-only --check, explicit --force, tracked stale-file cleanup, and staged file replacements.
- Realistic runnable demo, generated downstream compilation/CRUD, and TLS acceptance/rejection fixtures.

Compatibility: NewRow replaces full rows as create input in the metadata-based workflow. `reverse_engineer` now writes mod.rs/manifest and protects changed output; use `generate` with force explicitly to regenerate. Its author/link parameters no longer affect output. Connections now require TLS unless disabled explicitly. Numeric declarations must fit bounded Decimal precision. Existing low-level string generators remain for callers maintaining old scaffolding.

Crates.io publication requires an authenticated publisher; consult the registry for the currently available version.
