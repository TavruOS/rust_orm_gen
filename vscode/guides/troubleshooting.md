# Troubleshooting and migration recovery

[Guide index](index.md) · [Typed-models guide](typed-models.md)

Start with the status message below the canvas and the displayed connection target. Save your design before closing or switching versions. A failed connection, validation or refresh must not be treated as permission to discard pending work.

## The designer does not open or shows old controls

| Symptom | Next step |
| --- | --- |
| `.orm.json` opens as text | **Reopen Editor With… → Rust ORM Designer** |
| New providers or Rust preview are absent | Save current work, install the supplied current VSIX, then **Developer: Reload Window** |
| Workspace Trust is required | Review the workspace, trust it only if appropriate, then reopen the designer |
| The bundled CLI is missing | Install the matching platform VSIX; leave **Cli Path** empty unless intentionally overriding it |
| An override lacks `inspect`, `plan` or other commands | Remove the stale **Cli Path** override or point it at the matching preview CLI |

Installing a CLI from crates.io does not update the extension. An old CI artifact may not contain the latest preview workflows. See [installation](getting-started.md#install-the-matching-preview-package).

## A database will not connect

| Message or situation | What to check |
| --- | --- |
| Official client not found | Install it on the workspace host or set `duckdbPath`, `mariadbPath` or `sqlitePath` to its executable |
| File missing or inaccessible | Select an existing readable DuckDB/SQLite file; inspection does not create it |
| File is locked | Close the other application's writer connection, then reconnect |
| Certificate or hostname verification fails | Check server hostname, certificate validity and trusted CA; supply the correct private CA for PostgreSQL/MariaDB |
| MariaDB URL database differs | Make the URL's database match the design's database name |
| MariaDB key metadata is hidden | Ask the administrator for appropriately scoped `SELECT` and `REFERENCES` metadata privileges |
| Vector endpoint is rejected | Supply only an origin; use HTTPS except on loopback; do not include an API path, query, URL credentials or redirect |
| HTTP 401/403 | Reconnect with a valid credential permitted to list/describe the relevant catalog |
| Vector API code/unsupported response | Check provider/API compatibility and the selected Milvus database; do not interpret the error as an empty catalog |
| Inspection limit exceeded | Use a smaller supported database/schema/scope; oversized catalogs are rejected rather than silently truncated |

Do not disable verification to work around an untrusted remote certificate. The explicit SQL URL `sslmode=disable` is intended for trusted local plaintext tests. Vector private-CA configuration and OIDC refresh are not implemented; expired bearer tokens need to be replaced through Connect.

## Controls are disabled

For DuckDB, MariaDB, SQLite and vector providers, schema editing and migrations are intentionally unavailable. Rust preview/generation supports models and optional provider CRUD; it does not change schemas or execute generated record writes. Read the capability text below the view buttons. You can still inspect, navigate, arrange, save and refresh.

Connect is required before preview/generation. Select at least one imported object in the explorer. PostgreSQL also requires Connect for Review/Apply. Draft tables become live only after successful Apply and refresh. An unresolved Apply blocks planning/generation until recovery is reconciled. Controls also pause while an operation is pending; cancellation or completion restores them.

## Refresh reports a design conflict

A live dependency changed, an imported schema disappeared or a draft name now collides with a live object. The current design is retained. Inspect the external change and preserve a copy of your design before revising the draft. Do not hand-edit the baseline or erase imports to suppress the conflict. Reconnect/Refresh against the intended database and reconcile the draft explicitly.

![A stale PostgreSQL baseline blocks planning or application](images/workflows/postgres-drift.png)

*The displayed drift failure preserves the design for reconciliation. It does not authorize discarding the baseline.*

Schema edits after SQL review invalidate the old reviewed SQL. Layout-only edits retain the plan. Native edits made while a host operation is pending can require a retry; the operation reports that the current file was preserved.

## Apply was interrupted or committed but refresh failed

1. Keep the design and its `.orm-migrations/<project-id>/` plan files together.
2. Save current document edits if possible. Reconnect to the same reviewed database/server.
3. Click **Refresh**. Recovery verifies the saved plan, target identity, checksum and database-bound migration history.
4. If the ledger confirms the change, refresh advances the baseline and retains compatible later drafts. If no matching application is recorded and the baseline still agrees, the plan can return to a planned state.
5. Review the result before retrying Apply or planning another migration. If the target, checksum or history disagrees, stop and reconcile it; do not delete the recovery pointer to bypass the error.

![A retained migration requiring outcome reconciliation](images/workflows/postgres-recovery.png)

*Illustrative recovery state in the rendered designer. The example does not prove your database committed or rolled back; Refresh verifies its saved plan against history.*

A message saying **migration committed** means the database change is already durable. Refresh, Save or generation can fail afterward without rolling back that commit. If the design could not save after commit, preserve the current document or reopen its on-disk recovery record and reconnect/Refresh. Native Undo is not a database rollback.

An unchanged verified retry is idempotent. A changed checksum, edited plan, different target or baseline drift is an error requiring review, not permission to regenerate the same migration ID manually.

## Data preview fails

Select a connected imported object rather than a draft table. Use **Refresh rows** to retry the bottom inspector; use toolbar **Refresh** if the schema changed. Verify SELECT/read privileges, server connectivity and response size. Empty results may mean the table/collection or selected Pinecone namespace contains no records. Preview errors stay inline; they do not prevent saving a diagram. Records are transient, limited and read-only; this is not an export or query editor.

## Rust preview or generation fails

| Symptom | Next step |
| --- | --- |
| No imported object selected | Check the intended imported tables, collections or indexes in the explorer |
| A newly designed field is absent | Apply and refresh its schema addition first; previews/generation use live tables |
| Preview is stale | Run **Preview selected tables** again after a document edit |
| Typed record schema is absent | Refresh the provider connection; old display-only snapshots are insufficient for vector model generation |
| Models compile but do not call the database | Check **Include CRUD** and regenerate for provider operations; unchecked models-only output requires application-owned integration |
| Vector serialization/length does not match the provider | Validate declared dimensions, sparse lengths and provider encodings in application code; models-only structs do not perform those checks; optional CRUD validates supported write encodings |
| Unsupported codec/type/precision | Review the named table/column and use supported types or exclude the table; the generator does not silently coerce unknown codecs |
| Output differs in safe mode | Review the existing files and generated differences before choosing Force |
| Check reports stale output | Check writes nothing; regenerate only after reviewing the intended changes |
| Force was cancelled | No forced replacement was performed; keep the existing output and review first |

Keep handwritten code outside the dedicated generated directory. Preserve its generation manifest so managed files can be identified. **Force regeneration (replace changed managed files)** replaces changed managed output and removes stale managed files after the **Regenerate** confirmation; it is not a merge operation.

When reporting a problem, include the provider, extension/CLI version, action, exact redacted status text and a minimal schema-only reproduction. Exclude passwords, API keys, connection URLs containing credentials and application records. Treat saved schema defaults and metadata as potentially sensitive too.
