# Themes, cancellation and guided Rust generation

[Guide index](index.md) · [Record preview and CRUD](crud-and-data-preview.md) · [Migration workflow](postgres-workflow.md)

These features are development additions after 0.5.0. Use the matching development VSIX.

## Use your editor theme and keyboard

The designer follows VS Code's light, dark and high-contrast color tokens. Change the editor color theme normally; an open designer updates with it. Standard Tab/Shift-Tab navigation reaches controls. **Skip to workspace** moves focus past the explorer and toolbar. Table buttons announce the selected object and retain focus through saved layout changes.

![Designer using light editor color tokens](images/workflows/theme-light.png)

Focus a table title and press Enter/Space to select it. Arrow keys move the card by 20 pixels and retain focus. The table inspector exposes keys and expandable relationships as text; its **Go to** buttons navigate related tables. Generated source and result regions support keyboard scrolling. High-contrast themes add explicit borders and selection outlines.

![Designer using high-contrast editor color tokens](images/workflows/theme-high-contrast.png)

## Stop a long read

During a cancellable operation, **Cancel operation** remains enabled outside the locked designer controls. It stops catalog reads, comparisons, queries, migration review/preparation, temporary Rust previews, output checks and Cargo checks. **Stop loading rows** separately cancels the automatic record preview. Selecting another table also aborts the previous preview.

![Cancellation available during a controlled paused catalog read](images/workflows/operation-cancel.png)

Wait for cancellation to finish before starting another action. Late results are discarded and temporary preview/request files are removed. Catalog updates that completed before cancellation remain in the document. Refresh or run the query again to retry. Native file/credential dialogs must be closed through their own Cancel button.

Once **Apply migration**, an immutable migration save or a managed Rust file write begins, the progress message explains that the operation must finish; **Cancel operation** is unavailable. Use the existing migration recovery workflow after an interrupted connection. Closing the editor does not deliberately terminate these write phases. Cancellation does not undo completed writes, stop all server-side work instantly, or reverse an applied migration.

## Generate, configure and compile Rust

1. Open your application folder in VS Code, connect the design and select live objects.
2. Open **Rust preview**. Choose **Include CRUD** where available and preview the selected objects.
3. Click **Generate selected objects**. Select a dedicated directory, usually `src/db`, and **Generate safely**. Generation does not modify your Cargo manifest or application source.
4. Click **Open Rust setup guide** and select the application's `Cargo.toml`. The read-only guide provides provider dependency declarations and an exact `#[path = "..."] mod db;` declaration for conventional `src/main.rs` or `src/lib.rs` layouts. Merge dependencies into the existing manifest section and include the module yourself. Adjust the declaration for custom Cargo targets.
5. Configure application connections separately. The designer does not copy connection profiles or credentials into the project. Keep handwritten code outside the managed directory.
6. Click **Check Cargo project**, select `Cargo.toml`, and confirm **Run Cargo check**. VS Code opens a native task terminal running `cargo check --all-targets --manifest-path ...`. Compiler errors appear there; fix the project and retry. A successful check covers only modules included by the project's targets.
7. Use **Cancel operation** or VS Code's task termination action to stop the check. Checking does not run the generated application or CRUD functions, but Cargo can download dependencies and execute build scripts. Confirm only projects you trust.

![Successful Rust generation with setup and Cargo-check actions](images/workflows/rust-workflow.png)

PostgreSQL guidance uses `tokio-postgres`; SQLite/MariaDB CRUD uses SQLx, DuckDB CRUD needs its matching native library, and vector CRUD uses reqwest. Models-only output requires no database driver. Generated function signatures and the provider operation guide describe connection and write semantics. No `rust_orm_gen` runtime dependency is required.
