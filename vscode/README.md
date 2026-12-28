# Rust ORM Designer for VS Code

Explore a PostgreSQL schema, design additions visually, review migration SQL, and generate plain Rust models and CRUD functions from live tables.

![Rust ORM Designer with tables, foreign keys, and a new payment table](images/designer.png)

## Install the development preview

The extension is packaged as a VSIX. It requires VS Code 1.90 or newer and the development `rust_orm_gen` CLI with the new `inspect` command. **The crates.io 0.4.1 binary does not have that command.** Build this checkout first:

```sh
cargo build --release --locked
```

Install a VSIX downloaded from the `rust-orm-designer-vsix` artifact of a successful repository Actions run, or package it locally using Node.js 24.5 or newer:

```sh
cd vscode
npm ci --ignore-scripts
npm run package
code --install-extension rust-orm-designer-0.1.0.vsix
```

Open a trusted workspace. In Settings, set **Rust ORM Designer: Cli Path** to the absolute path of this checkout's `target/release/rust_orm_gen` (or `rust_orm_gen.exe` on Windows). Use the Command Palette command **Rust ORM: Open Visual Designer**. You can also open `vscode/` in VS Code and press F5 to launch an isolated extension development host.

This preview is not published on the VS Code Marketplace. The extension executes on the workspace machine in Remote SSH, containers, or Codespaces; build/install the CLI there too. Browser-only workspaces are unsupported.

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

The extension has no runtime npm dependencies. Packaging and tests use Node.js 24.5 or newer. The minimatch override pins a patched release for the VSIX packaging tool.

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
