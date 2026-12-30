# Rust ORM development roadmap

The product goal is an EF Core-style ORM for Rust, with an integrated VS Code visual designer. A developer should be able to define or reverse-engineer a model, query typed entities, edit related data, save a unit of work, and review and apply model migrations through one coherent workflow.

This is the destination. The current generator and lightweight application context are its foundation; the milestones below describe planned capabilities, not shipped APIs or release commitments.

## Current foundation

- Self-contained generated models and explicit CRUD, with protected regeneration.
- Relational `AppContext`, named row mapping, parameterized SQL, streaming callbacks, bounded batches, deadlines and cancellation for PostgreSQL, SQLite, MariaDB and DuckDB.
- Caller-owned connections and transactions for explicit CRUD. PostgreSQL also provides opt-in tracked contexts with atomic `save_changes`, original snapshots, generated keys and `xmin` concurrency checks; other providers remain untracked.
- VS Code diagrams, data inspection, bounded queries, schema comparison, documentation exports and guided Rust generation.
- Durable, reviewed additive PostgreSQL migrations. General model-to-database migration generation is not implemented.
- Provider-native vector clients and explorers. Their capabilities and qualification remain distinct from relational ORM behavior.

## Milestones

### 1. Typed model metadata and composable queries

Build on the existing metadata and query utilities. Generate a consistent entity/key/column description used by query construction and later tracking, rather than maintaining unrelated model representations.

Provide typed filtering, sorting, projections, pagination and joins with bound values and explicit translation errors. Keep raw SQL available through the existing context. Queries must not silently switch to client-side evaluation. Preserve schema-qualified identifiers, composite keys, nullability, codecs and provider capability checks.

Acceptance: a downstream application can compose and execute common queries without handwritten SQL; invalid field/type combinations fail during compilation where supported, and unsupported translations fail explicitly. Run generated applications against real supported databases.

### 2. Tracked context and transactional save (PostgreSQL core implemented)

Add an opt-in tracked application context with entity states, original-value snapshots and identity resolution. Provide add, attach, update, remove and `save_changes` semantics with a documented context lifetime and Rust ownership model. Prefer owned tracked handles and explicit edits; do not rely on unrestricted shared mutable entity aliases or background mutation.

Save a unit of work atomically on providers that support the required transaction behavior. Define behavior for caller-owned transactions and savepoints. Handle generated keys, unchanged entities, changed columns, deletes and dependency ordering. Add optimistic concurrency tokens and distinguish conflicts from missing records and driver errors. Update snapshots only when the relevant save/transaction outcome is known; cancellation or an uncertain commit must not mark work successfully saved or silently retry it.

Acceptance: load, edit, add and delete related records, then save them together. Prove commit, rollback, concurrent-update conflicts, generated-key propagation and recovery after failures with downstream integration tests. Preserve explicit untracked reads for read-heavy workloads.

The PostgreSQL core is available in development. Disconnected attach, caller-owned savepoint integration, relationship dependency ordering and additional tracked providers remain planned. The explicit-query foundation remains a supported low-level path.

### 3. Relationship loading and graph behavior

Generate explicit relationship metadata and typed navigation handles. Add eager loading and batched explicit loading, with observable SQL and query counts. Define identity resolution, relationship updates, required/optional relationships and configured cascade behavior. Avoid hidden database I/O when accessing an ordinary Rust field.

Acceptance: common parent/child and many-to-many workflows run with bounded query counts, correct key propagation and tested insert/delete ordering. Cyclic graphs and unsupported mappings produce actionable errors.

### 4. Model-driven development and migrations

Support model-first Rust declarations and database-first reverse engineering using one validated intermediate model. Define which source is authoritative for each operation; resolve differences explicitly rather than automatically overwriting Rust code or database objects.

Generate versioned model snapshots and migration operations, with rename intent, SQL previews, drift detection and migration history. Extend beyond additive PostgreSQL changes only after data conversion and destructive-operation review are implemented. Require explicit review of destructive changes. Produce reverse migrations only when they can be expressed safely, and identify irreversible steps.

Connect declarations, snapshots, schema comparison, migration review and application in VS Code. Keep execution checks and confirmation tied to the exact target and reviewed SQL.

Acceptance: change a model, generate and inspect a migration, apply it to a disposable database, regenerate or compile the application, and verify data preservation. Migration behavior must be qualified separately for each provider.

### 5. Production runtime and provider maturity

Provide application configuration, pool integration, structured diagnostics, SQL/parameter redaction, transaction policies and documented cancellation/connection recovery. Keep the explicit generated-code mode compatible. Tracking may use a small optional runtime crate; applications choosing the existing generated functions must not acquire an implicit ORM runtime requirement.

Qualify PostgreSQL first for the complete tracked/migration workflow, then SQLite and MariaDB. Keep DuckDB's synchronous and analytical workload characteristics explicit. Publish a tested capability matrix instead of assuming identical transactions, concurrency tokens, DDL and type support across providers.

Retain vector services as companion collection/search integrations. Relational joins, tracked graph saves and transactional migrations must not be promised for services that cannot supply those semantics.

Acceptance: maintain repeatable fresh-install, downstream compilation, native VS Code, real-database, concurrency, migration and failure-recovery tests; document supported versions and limitations. Measure query counts, memory and latency on representative workloads. Validate onboarding and repeat use with independent developers.

## Completion standard

The first complete ORM workflow must let a developer:

1. Install the CLI and VS Code extension without building the tools from source.
2. Define a model or import an existing relational schema, including keys and relationships.
3. Generate and compile a working application context with clear dependency setup.
4. Query typed entities, load related records and choose tracked or untracked reads.
5. Edit an entity graph and save an atomic unit of work, with concurrency-conflict handling.
6. Change the model, review generated migration SQL and apply a versioned migration safely.
7. Diagnose SQL, query counts and failures without exposing credentials or parameter values by default.
8. Repeat generation and migrations without losing handwritten application code or silently losing data.

Completing the explicit-query layer alone does not meet this goal. Broad EF Core feature parity, a C# LINQ syntax clone and identical behavior across all database products are not acceptance claims.

## Reference model

The intended workflow draws on the [EF Core overview](https://learn.microsoft.com/en-us/ef/core/), its [context and unit-of-work lifecycle](https://learn.microsoft.com/en-us/ef/core/dbcontext-configuration/), and [optimistic concurrency handling](https://learn.microsoft.com/en-us/ef/core/saving/concurrency). Rust APIs and ownership rules should fit Rust applications rather than reproduce C# object lifetimes mechanically.
