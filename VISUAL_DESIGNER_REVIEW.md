# Visual ORM designer and migration workflow review

Date: 2026-12-28. Scope: the actual unpublished Linux x64 VSIX and its bundled CLI, reviewed by an independent ORM designer specialist. This is a product and architecture review; it does not implement the proposed features.

## Implementation update

Stages 1 and 2 have now been implemented locally: native durable documents, draft editing, conflict-aware refresh, immutable typed migration plans, confirmed transactional apply, database-bound recovery and migration history. The artifact hashes and gap assessment below describe the earlier reviewed package, not the replacement package. The replacement remains unpublished pending local testing. Broader alteration and down migrations remain outside this increment.

## Original review conclusion

The current package is a credible PostgreSQL diagram and additive SQL-preview tool. It does not yet support a complete design → migrate → refresh → generate workflow inside VS Code. The smallest useful next increment is to complete that loop for additive changes, using the existing canvas and bundled Rust CLI.

Stages 1 and 2 below are the minimum coherent product. Broader schema alteration belongs after those stages. Continue describing the present version as a preview rather than a complete migration tool.

## Artifact evidence

- Package: `dist/rust-orm-designer-0.5.0-linux-x64.vsix`.
- VSIX SHA256: `8907438864a6cf79a1f58ad10e8f1b79e61f27d7434b6837d559cf2dccb9be76`.
- Bundled CLI SHA256: `87abd292a609ed56a3925ed0774a45f7da4b63208fc9c061cab78c37c309b14b`.
- Packaged extension JS, HTML, CSS, package metadata and CLI helper match the working source byte for byte. The bundled executable matches the release-mode build.
- This package includes the recent operation-lock/handshake and foreign-key eligibility corrections. Those fixes remain local and uncommitted; this review does not imply a published 0.5.0 release.
- Extracted CLI help succeeds and advertises `generate`, `inspect`, and the legacy empty-list `migrate` command.

## Practical gaps

| User task | Current behavior | Required outcome |
| --- | --- | --- |
| Resume yesterday's design | Opening a saved design clears the connection; Load replaces the document. | Reconnect to a saved baseline without discarding desired changes. |
| Edit a field | New fields can be added or removed, but there is no ordinary edit action. | Edit draft fields/table names and undo the action; imported changes initially remain restricted. |
| Refresh a database | Replaces the design rather than reconciling it. | Preserve layout and compatible draft changes; show explicit conflicts for incompatible live changes. |
| Apply a migration | SQL opens in an untitled editor and must be applied elsewhere. | Review a named migration, confirm its target, apply it, and view its recorded status inside VS Code. |
| Verify what happened | No migration history/checksums or saved baseline comparison. | Report pending/applied/failed status; detect drift and edited applied migration files. |
| Generate Rust for a change | Only live tables are selectable; application and reload are external. | After successful apply, advance the baseline and offer Rust generation with type/name previews and clear unsupported-type diagnostics. |

Relevant source: [Open clears the live connection](vscode/src/extension.js#L182), [SQL preview](vscode/src/extension.js#L199), [live-only generation](vscode/src/extension.js#L210), [diagram editing](vscode/media/designer.js), and [supported code-generation types](src/metadata.rs).

These are missing capabilities under the present preview contract, not claims that its previously fixed defects are still present.

## Stage 1 — Make the design a durable VS Code document

Use the existing JSON design format as the basis of a versioned document, with separate baseline and desired state. Persist layout, table selection, workspace-relative generation destination, document revision, and a credential-free connection profile identifier. Keep credentials in SecretStorage and ask to reconnect; never store a password or full credential-bearing URL in the project file.

Prefer a `CustomTextEditorProvider` for `.orm.json`: keep the current webview, but express edits through the VS Code TextDocument and workspace edit APIs. This supplies a natural path to ordinary Save, dirty state, undo/redo, and text-file recovery rather than inventing a second document lifecycle. Commit drag layout changes at the end of a drag, not on every pointer move. See the official [Custom Editor API](https://code.visualstudio.com/api/extension-guides/custom-editors).

Separate **Open design**, **Connect**, and **Refresh**. Reconnecting establishes a target without replacing the desired model. Refresh compares a new catalog snapshot to the saved baseline, retains compatible additions, and explicitly reports conflicts; it must not silently discard or reinterpret changes.

Add normal edit and rename actions for draft tables/columns. Keep imported objects read-only initially. Unsupported or corrupt document versions must produce an error, not silently replace the user's work with the example.

Acceptance:

- Save, close, reopen, reconnect and refresh preserve every draft, relationship, layout and selected generation target.
- Undo/redo works for semantic edits and layout changes.
- A live schema change conflicting with a draft leaves both available for review.
- Cancelled/failed actions retain the design and connection state coherently.
- Saving a file never modifies the database.

## Stage 2 — Close the additive migration loop

Target this single path:

**Design → Review changes → Save migration → Apply → Refresh → Generate Rust**

Keep the backend in the bundled Rust CLI. Introduce one deterministic, validated operation plan shared by SQL preview and application. The webview is an editor for the plan; it should not become a second authoritative PostgreSQL migration engine. First support new tables, nullable column additions and carefully bounded relationships. Keep unsupported operations disabled with a reason.

Write named, versioned migration files in the workspace. Their identities and checksums belong in a dedicated, namespaced migration ledger, including project/schema identity, description and application time. Do not silently reuse or change an application's existing `public.migrations` table. The current library API must retain its compatibility contract.

Provide a Changes view with the structured operation list, exact SQL, warnings, and the selected connection/database/schema. Apply requires an explicit target confirmation. Re-inspect and compare the relevant baseline under the migration lock before executing; a stale baseline blocks application and opens reconciliation. Advisory locks serialize cooperating runners but are not protection against arbitrary external DDL, so concurrency tests must include external changes too.

Use bounded lock and statement waits. PostgreSQL distinguishes [lock acquisition timeouts and statement timeouts](https://www.postgresql.org/docs/current/runtime-config-client.html); report timeout and permission failures clearly rather than leaving the editor indefinitely busy.

After commit, inspect again, advance the baseline, clear applied pending operations, preserve layout, and offer generation. If refresh or generation fails afterward, say **migration committed; refresh/generation failed**. Never imply the committed database change rolled back.

### Critical prerequisite: one transaction owner

Do not pass the current preview string directly into the existing migration runner:

- [model.migration](vscode/media/model.js#L253) emits `BEGIN` and `COMMIT`.
- [run_migrations](src/migrations.rs#L15) starts its own transaction and batch-executes the supplied `up` SQL before recording the version.

An embedded preview `COMMIT` can end the runner's transaction before bookkeeping. A shared planner should produce transaction-free operations/statements, and exactly one application layer must own DDL and ledger commit/rollback. This is an implementation trap for the future Apply feature, not an assertion that the current preview-only extension executes migrations.

### Existing-data checks

The current preview can produce a required column without a default or backfill. That is acceptable only as manually reviewed SQL; automatic Apply must reject such a change on populated tables unless an explicit supported strategy is selected. Do not disguise a table scan or rewrite as a harmless additive operation. Foreign-key application similarly needs validation and lock planning.

For the first version, apply only tool-generated, validated plans. Do not add an unrestricted raw-SQL executor and claim it has the same transaction and safety guarantees.

Acceptance:

- From both an existing database and an empty/new schema, complete the entire path without an external terminal or SQL client.
- Reapplying the same migration is a checksum-verified no-op.
- DDL failure rolls back both the schema changes and ledger entry.
- Concurrent application executes each migration once.
- Schema drift and edited applied migration files block application with actionable diagnostics.
- A failed post-commit refresh can be retried without applying the migration twice.
- Required-column changes cannot bypass the existing-data strategy.

## Stage 3 — Complete practical relationship and alteration editing

Add table-level, ordered primary/unique key editors and ordered composite foreign-key mappings. Show constraint names, delete/update actions, deferrability/validation where relevant, and affected dependencies before removal. The current per-column `reference` representation is insufficient for a general composite relationship editor.

Then introduce explicit rename, default and nullability changes. A rename must be represented as a rename, not inferred from similar names or emitted as drop-and-create. Backfill-dependent changes require a distinct reviewable strategy. Destructive changes should remain a later, separately qualified feature.

Each field should show PostgreSQL type, generated Rust name/type and insert behavior (required/defaulted/identity/computed). Unsupported enum/domain/custom-codec generation should be visible before the user reaches Generate. Preserve plain Rust models and explicit CRUD; relationships should not imply nested objects, eager loading or entity tracking.

Acceptance:

- Composite key/FK order survives save/load and matches PostgreSQL.
- Explicit rename preserves existing data.
- Changes cannot remove a referenced object without identifying its dependents.
- Generation selection and output destination survive reopening.
- Unsupported mappings explain what to change or exclude before generation.

## Suggested interface

Use three views: **Design**, **Changes**, and **Migration history**. Keep the diagram and inspector as the design view; show pending operations and SQL together in Changes. Use native document Save/Undo instead of an expanding toolbar of custom file commands.

Always display the credential-free target connection name, database/schema, catalog freshness and pending-change count. Distinguish offline design, connected baseline, pending changes and committed state. Keep the existing canvas, theme/keyboard support, safe generation and operation locks.

## Defer

Do not start with a new canvas framework, SQL parser, additional database engines, data browser, inferred renames, automatic destructive migrations, automatic rollback of applied migrations, or ORM identity/entity tracking. On failure, transaction rollback is appropriate; after successful application, use an explicit reviewed follow-up migration.

## Review limits

The specialist inspected/extracted the actual VSIX, checked package/source and CLI parity, ran the source Node unit checks, and asserted packaged model behavior. It did not interact with the user's live VS Code, execute database migrations, change the running demo, reinstall software, or publish anything. The recommendations above are a staged implementation proposal; they are not features already present or newly validated migration guarantees.
