# 0.5.0 release-readiness review

Date: 2026-12-28. Reviewed source: `1c473a35eef62c1ec1ab21a34bf42ac54582ba80`.

Two independent specialist reviews covered release engineering and the VS Code extension. **Recommendation: keep publication on hold until the pending-operation data-loss bug is fixed.** Also fix foreign-key eligibility before publishing the designer. Version 0.5.0 is an unpublished local/CI preview; 0.4.1 remains the public stable crate.

## Open findings

### P1 — Loading a database or design can discard intervening edits

References: [replacement guard](vscode/media/designer.js#L67), [Load/Open handlers](vscode/media/designer.js#L461), [document replacement](vscode/media/designer.js#L486), [host busy guard](vscode/src/extension.js#L94).

The replacement confirmation runs before the asynchronous host operation, while editing and Save remain enabled. A later document reply replaces both the current design and its persisted webview state. The host silently discards any Save message received while busy.

Reproduced in an isolated Chromium fixture: start Load from an empty design, add a draft table before the reply, then complete loading. Both the displayed and persisted table count change from one to zero. A separate host harness confirmed that Save during a pending Load opens no save dialog and gets no acknowledgement.

Fix: coordinate pending operations across host and webview; prevent conflicting edits/actions or check document revisions and reconfirm replacement. Save must be prevented visibly or acknowledged and retained. Add regression coverage for edit-during-load, Save-during-load, cancellation, and failures. This is distinct from the documented explicit-save requirement before closing a panel.

### P2 — Deferrable unique keys produce invalid foreign-key previews

References: [catalog key discovery](src/discovery.rs#L46), [reference picker](vscode/media/designer.js#L361), [reference validation](vscode/media/model.js#L140).

Discovery includes valid unique indexes backing deferrable UNIQUE/PK constraints, but does not record whether PostgreSQL permits them as foreign-key targets. The picker and validation therefore accept invalid targets.

Reproduced with an independent PostgreSQL 17 fixture:

```sql
CREATE TABLE parent (id bigint UNIQUE DEFERRABLE);
-- A designed child referencing parent.id is accepted by the model.
-- Applying its generated foreign key fails:
-- ERROR: cannot use a deferrable unique constraint for referenced table "parent"
```

The index has `indisunique=true`, `indisvalid=true`, and `indimmediate=false`. Preserve keys for visualization, carry foreign-key eligibility separately, and enforce it in both picker and model validation. Cover deferrable UNIQUE and primary keys.

### P2 — Existing public releases bypass native asset completeness checks

Reference: [existing-release branch](.github/workflows/release.yml#L121).

An existing public release with missing or deleted CLI ZIP, VSIX, or checksum files is accepted as complete. The workflow succeeds without restoring or rejecting missing downloads; Marketplace publication later fails when it tries to download them.

Fix: preserve release notes, but compare the expected asset set and checksums before declaring an existing release complete. Restore only missing verified files or fail with a precise recovery instruction; do not silently replace existing binaries. This is recovery hardening, not evidence that normal GitHub CLI upload failures leave partial public releases.

## Documentation corrections made after review

- Removed links and installation commands that incorrectly presented 0.5.0 as published. Stable installation instructions now point to 0.4.1; preview downloads point to the verified CI package run. The absent 0.5.0 release/tag explains the reported 404.
- Marked the 0.5.0 changelog as unreleased.
- Updated release instructions to synchronize Cargo metadata, the extension manifest, and the npm lockfile. Previously, following the Cargo-only instructions caused the next native package build to reject mismatched versions.

These documentation corrections do not fix the open runtime/workflow findings above or change the installed local extension.

## Evidence and limits

Existing JavaScript unit checks and eight Python release/Marketplace tests passed. The VS Code reviewer reproduced the asynchronous data-loss/Save behavior in isolated browser and host fixtures, and the foreign-key failure in its own PostgreSQL 17 container, removed afterward. The user's open designer and demo database were not changed.

Release review checked Linux package checksums, executable permissions, VSIX identity/version, and shared-library compatibility. It source-reviewed version gates, isolated OIDC permissions, exact registry source/checksum retry checks, artifact verification, and generated-application checks.

Previously completed hosted evidence, separately verified through GitHub:

- [Rust/PostgreSQL 16/17/18 and designer CI](https://github.com/TavruOS/rust_orm_gen/actions/runs/52348569079).
- [Native packages for Linux x64, Windows x64, macOS Intel, and macOS Apple Silicon](https://github.com/TavruOS/rust_orm_gen/actions/runs/52348571611).

Those passing runs do not cover the newly reproduced failures. The reviews did not independently repeat Windows/macOS runtime tests, validate signing/notarization, or verify Marketplace publisher registration and live Trusted Publishing policies. Local actionlint could not be repeated because the temporary executable was no longer present. No crate/Marketplace publication, tag creation, extension reinstall, or live VS Code interaction was performed during this review.
