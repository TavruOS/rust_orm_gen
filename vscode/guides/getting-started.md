# Install and save your first design

[Guide index](index.md) · [Next: PostgreSQL workflow](postgres-workflow.md)

## Install the matching preview package

1. Obtain the supplied, platform-specific **0.5.0 preview VSIX**. Use a package that contains these guides. Older CI artifacts may predate the current features. There is no published 0.5.0 Marketplace listing or GitHub release to install from.
2. In VS Code, open the Command Palette and run **Extensions: Install from VSIX…**. Select the supplied file.
3. Save any work in the current designer. If replacing an installed preview, run **Developer: Reload Window** to load the replacement.
4. Open a local workspace folder you trust. The extension requires Workspace Trust.
5. Run **Rust ORM: Open Visual Designer**.

To read these guides offline from the installed extension, run **Rust ORM: Open User Guide**. It opens the bundled guide index in VS Code's Markdown preview.

The platform package bundles the CLI for PostgreSQL workflows and metadata-based model/CRUD generation. Leave **Rust ORM Designer: Cli Path** empty to use it. You do not need Rust, Cargo or a source checkout to use the VSIX. Installing a standalone CLI does not install or update the VS Code extension.

VS Code 1.90 or newer is required. Packages target Linux x64, Windows x64 and macOS Intel/Apple Silicon. The current multi-provider preview has local Linux validation; other platforms need qualification. Linux packages require glibc 2.35+ and OpenSSL 3; Alpine and browser-only workspaces are unsupported. With Remote SSH or a container workspace, install the matching extension and any required database client on the **workspace host**.

## Create or open a document

1. Choose **New design**.
2. Choose the database provider.
3. Enter the schema/database name or connection label shown by the prompt. PostgreSQL defaults to `public`; DuckDB and SQLite default to `main`. The [provider guides](index.md#choose-the-supported-workflow) explain the scope for each database.
4. Save the new document as a distinct `*.orm.json` file in your workspace.

The command also offers **Open design** and **Example design**. Example design creates a PostgreSQL draft; give it a new schema name and filename. Choosing a filename that already exists opens that file rather than replacing it. To start another design, use **New** in the toolbar or run the command again.

![A saved design ready to connect](images/workflows/start.png)

*The saved document is the starting point. Connect loads metadata into this document; it does not apply a migration.*

If VS Code opens JSON text, choose **Reopen Editor With… → Rust ORM Designer**. Use the ordinary text editor when you need to inspect the saved format; the document remains the same file.

## Connect without putting credentials in the project

Click **Connect** and follow the provider-specific prompts:

- [PostgreSQL](postgres-workflow.md#connect-to-the-schema): connection URL and TLS trust.
- [DuckDB or SQLite](relational-explorers.md): an existing local database file.
- [MariaDB](relational-explorers.md#mariadb): connection URL with a matching database and TLS trust.
- [Vector services](vector-explorers.md): server origin, scope where required, and a masked API credential.

After a successful connection, choose **Use for this session only** or **Remember in VS Code secret storage**. Session-only use is the default. Remembered credentials are stored in SecretStorage, not in the design document. Reopening a document within the same extension-host session can retain its connection. After Reload Window or a restart, use Connect again; a remembered profile can prefill the prompts.

Use verified TLS for remote SQL servers. The explicit URL option `sslmode=disable` is for a trusted local plaintext database. Vector servers require HTTPS except on loopback hosts. Do not paste a password/API key into a schema name, connection label, filename or diagram field.

## Arrange, save and return later

1. Select an explorer entry or a card to inspect it. For a connected imported object, selection also reads up to ten records into the bottom **Data preview** panel. Use **Find a table…** to filter explorer entries; see [record-preview limits](crud-and-data-preview.md#inspect-the-first-ten-records).
2. Drag a card by its title. Arrow keys on a focused card title move it; Enter or Space selects it.
3. Use **Fit diagram** to bring the cards into view. **Auto layout** resets positions through an undoable document edit.
4. Use native **Save** (`Ctrl+S`/`Cmd+S`) or **Save design**. Native Undo/Redo also works; the diagram's arrow buttons perform those document actions.
5. Close and reopen the `.orm.json`; reconnect if it is disconnected. Layout, provider, imported baseline and PostgreSQL drafts are retained. Selected generation objects and the workspace-relative output directory are retained.
6. Click **Refresh** to inspect the current catalog. PostgreSQL refresh retains compatible drafts and reports conflicts; read-only explorers update their imported metadata while retaining compatible layout.

Saving changes the design file, not the database. Previewed records stay in memory and are not saved in the document. Generated CRUD can modify records only when you run it in your application. PostgreSQL **Apply migration** is the explicit database-changing action. Controls pause while an operation is pending and re-enable after completion or cancellation.

Keep a PostgreSQL design with its `.orm-migrations/<project-id>/` directory when moving or versioning it. Schema names, defaults and metadata can be sensitive even though credentials are excluded. Older flat design files upgrade when opened; save the upgraded document before closing.

[Continue with PostgreSQL](postgres-workflow.md) · [Explore another database](relational-explorers.md)
