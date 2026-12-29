# Changes

## 0.5.0

Unreleased; available as a local/CI preview.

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
