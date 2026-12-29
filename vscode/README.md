# Rust ORM Designer for VS Code

Explore a PostgreSQL schema, design additions visually, review migration SQL, and generate plain Rust models and CRUD functions from live tables.

![Rust ORM Designer with tables, foreign keys, and a new payment table](images/designer.png)

## Install the unpublished 0.5.0 preview

The designer is available as a local/CI preview. Version 0.5.0 has not been published to crates.io, GitHub Releases, or the VS Code Marketplace. Download the matching platform artifact from the [verified native-package build](https://github.com/TavruOS/rust_orm_gen/actions/runs/52348571611) (GitHub sign-in required), extract its VSIX, then use **Extensions: Install from VSIX** in VS Code. CI artifacts expire; these preview downloads are not permanent release assets.

Each platform package includes the prebuilt 0.5.0 CLI. Rust, Cargo, and a source checkout are not needed. Leave **Rust ORM Designer: Cli Path** empty to use the bundled executable. Open a trusted workspace and run **Rust ORM: Open Visual Designer** from the Command Palette.

Supported packages: Linux x64 (glibc 2.35+ and OpenSSL 3), Windows x64, macOS Intel, and macOS Apple Silicon. VS Code 1.90 or newer is required. Browser-only workspaces and Alpine Linux are unsupported. For Remote SSH or containers, install the extension on the workspace host; it uses that host's platform package.

To use the preview CLI separately, extract its platform ZIP and checksum from the same CI artifact and place the executable on your PATH. There is currently no crates.io installation command for 0.5.0.

An explicit **Cli Path** overrides the bundled binary, for example when developing from a checkout or using another supported build. CLI versions before 0.5.0 lack the required `inspect` command.

## Design and explore

- Start with **Example** or **New**, or **Load database** to inspect an existing PostgreSQL schema. Loading reads catalogs only and never application rows.
- The connection prompt is password-masked. Choose system trust or a private CA PEM. TLS and hostname verification remain enabled by default. Explicit `sslmode=disable` is intended only for trusted local databases. Session-only connections are the default; saving a connection uses VS Code secret storage, never the design file or command arguments.
- Drag cards to arrange the canvas. Use the explorer to select a table, filter tables, and choose which live tables to generate. PK/FK badges and lines show relationships, including imported composite relationships. Cross-schema relationships remain in the design document but are not drawn on this single-schema canvas.
- Add tables and columns through the inspector. New tables support composite primary keys, integer identities, nullable fields, SQL literal defaults, `now()`, and `gen_random_uuid()`. New relationships reference a single-column primary/unique key with a matching type. Remove draft columns/tables to revise a design. Referenced objects must have their draft references removed first.
- **Save design** writes a `.orm.json` file containing schema metadata, draft additions, and positions. Treat catalog defaults and schema names as potentially sensitive. Saved designs do not reconnect automatically. Save before replacing a design or closing the editor; webview restoration is best effort, and a reopened editor must reconnect to generate.
- **Preview SQL** opens a SQL document beside the diagram. It includes a transaction, quoted identifiers, new tables, added columns, primary keys, and foreign keys. Save/review it and apply it with your usual migration tooling. The extension never executes migration SQL.
- **Generate Rust** uses selected live tables. Choose safe generation, read-only output checks, or explicit force regeneration. Output goes into a directory you select. Force requires confirmation. Apply migrations externally and reload the database before generating code for newly designed additions.

Existing columns, types, keys, indexes, and constraints are read-only in this first version. Renames, drops, type changes, index design, enum/domain editing, and automatic database migration are not implemented. Adding a non-null column to populated tables may require a backfill; review defaults and locking before applying SQL. Unsupported code-generation types remain visible in the diagram, but generation will report the CLI's codec/precision errors.

## Development and verification

The extension has no runtime npm dependencies. For source development, build the CLI with `cargo build --locked` and set **Cli Path** to its absolute `target/debug/rust_orm_gen` path. Open `vscode/` in VS Code and press F5 to launch an isolated extension development host. Packaging and tests use Node.js 24.5 or newer. The minimatch override pins a patched release for the VSIX packaging tool.

```sh
npm ci --ignore-scripts
npm test
npx playwright install --with-deps chromium
npm run test:ui
npm run test:host
# Linux CI without a display: xvfb-run -a npm run test:host
# Build ../target/debug/rust_orm_gen first; requires Docker:
npm run test:postgres
npm run package
```

Unit checks cover SQL quoting, defaults, relationships, credentials, workspace trust, safe subprocess arguments, and force cancellation. Browser tests exercise editing, dragging, SQL preview, and hostile identifiers. A real VS Code extension host checks activation, the command, CSP, and resource restrictions. The PostgreSQL test applies designed migrations and imports them through the CLI. The repository's Rust test matrix covers PostgreSQL 16/17/18, TLS, generated code, and the inspector's read-only metadata output.

VS Code webview and trust handling follow the official [webview guidance](https://code.visualstudio.com/api/extension-guides/webview) and [Workspace Trust API](https://code.visualstudio.com/api/extension-guides/workspace-trust).

MIT. Created by Tom Blanchard.
