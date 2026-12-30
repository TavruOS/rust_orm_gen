"use strict";
const vscode = require("vscode");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const D = require("./design-document");
const P = require("./providers");
const S = require("./schema-tools");
const Q = require("./query-builder");
const RustSetup = require("./rust-setup");
const CargoCheck = require("./cargo-check");
const { cliPath } = require("./cli");
const exec = promisify(execFile);
const VIEW = "rustOrmDesigner.design";
const normalizedTables = (tables) =>
  JSON.stringify(
    tables.map((table) => ({
      name: table.name,
      draft: !!table.draft,
      columns: table.columns.map((column) => ({
        name: column.name,
        dataType: column.dataType,
        nullable: !!column.nullable,
        default: column.default || null,
        identity: !!column.identity,
        generated: !!column.generated,
        primaryKey: !!column.primaryKey,
        draft: !!column.draft,
        reference: column.reference || null,
      })),
    })),
  );

async function writeExport(file, contents) {
  const temp = await fs.mkdtemp(path.join(path.dirname(file), ".orm-export-"));
  try {
    const staged = path.join(temp, "document");
    await fs.writeFile(staged, contents, { mode: 0o600, flag: "wx" });
    // Replace the selected entry, never truncate a linked file's target.
    await fs.rename(staged, file);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

class DesignerEditor {
  constructor(context) {
    this.context = context;
    this.sessions = new Map();
    this.previews = new Map();
  }
  async open(example = false) {
    if (!vscode.workspace.isTrusted)
      throw Error("Trust this workspace to use the designer.");
    const action = example
      ? "Example design"
      : await vscode.window.showQuickPick(
          ["New design", "Open design", "Example design"],
          { title: "Rust ORM Designer" },
        );
    if (!action) return;
    if (action === "Open design") {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { "ORM design": ["json"] },
      });
      if (picked)
        await vscode.commands.executeCommand(
          "vscode.openWith",
          picked[0],
          VIEW,
        );
      return;
    }
    const label =
      action === "Example design"
        ? "PostgreSQL"
        : await vscode.window.showQuickPick(
            Object.values(P.providers).map((p) => p.label),
            { title: "Database provider" },
          );
    if (!label) return;
    const engine = Object.keys(P.providers).find(
      (id) => P.providers[id].label === label,
    );
    const capabilities = P.provider(engine);
    const schema = await vscode.window.showInputBox({
      title:
        capabilities.scopeTitle ||
        (engine === "mariadb" ? "Database name" : "Design schema"),
      value: action === "Example design" ? "app" : capabilities.schema,
    });
    if (!schema) return;
    const wrapper = D.createDesign(schema, action === "Example design", engine);
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const safe = schema.replace(/[^a-zA-Z0-9_-]/g, "_") || "schema";
    const uri = await vscode.window.showSaveDialog({
      title: "Create a durable design file",
      defaultUri: folder
        ? vscode.Uri.joinPath(folder, safe + ".orm.json")
        : undefined,
      filters: { "ORM design": ["orm.json"] },
    });
    if (!uri) return;
    let exists = false;
    try {
      await vscode.workspace.fs.stat(uri);
      exists = true;
    } catch (error) {
      if (error.code !== "FileNotFound" && error.code !== "ENOENT") throw error;
    }
    if (!exists)
      await vscode.workspace.fs.writeFile(
        uri,
        Buffer.from(D.serializeDocument(wrapper)),
      );
    await vscode.commands.executeCommand("vscode.openWith", uri, VIEW);
  }
  async runCli(args, connection = { url: "" }, signal) {
    if (!vscode.workspace.isTrusted)
      throw Error("Workspace trust is required.");
    signal?.throwIfAborted();
    const binary = cliPath(
      this.context.extensionPath,
      vscode.workspace.getConfiguration("rustOrmDesigner").get("cliPath", ""),
    );
    try {
      const result = await exec(
        binary,
        [...args, ...(connection.ca ? ["--ssl-root-cert", connection.ca] : [])],
        {
          cwd:
            vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
            this.context.extensionPath,
          env: { ...process.env, DATABASE_URL: connection.url },
          timeout: args[0] === "apply" ? 180000 : 60000,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          signal,
        },
      );
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (signal?.aborted) signal.throwIfAborted();
      const text =
        error.code === "ENOENT"
          ? "Bundled CLI not found. Reinstall the matching platform package."
          : String(error.stderr || error.message)
              .split(connection.url || "\0")
              .join("[connection redacted]")
              .replace(
                /postgres(?:ql)?:\/\/[^\s"']+/g,
                "[connection redacted]",
              );
      throw Error(text);
    }
  }
  async generateRust(
    args,
    active,
    wrapper,
    names,
    output,
    crud = false,
    signal,
  ) {
    if ((wrapper.provider || "postgres") === "postgres")
      return this.runCli(args, active, signal);
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "orm-model-request-"));
    try {
      const request = path.join(temp, "request.json");
      await fs.writeFile(
        request,
        JSON.stringify({
          formatVersion: 1,
          provider: wrapper.provider,
          crud,
          schema: wrapper.design.schema,
          tables: wrapper.baseline.tables
            .filter((table) => names.includes(table.name))
            .map((table) => ({
              ...table,
              primaryKey:
                wrapper.baseline.catalog.keys.find(
                  (key) =>
                    key.primary &&
                    key.table === table.name &&
                    key.schema === wrapper.design.schema,
                )?.columns || [],
            })),
        }),
        { mode: 0o600 },
      );
      return await this.runCli(
        [
          "models",
          "--request",
          request,
          "--output",
          output,
          ...args.filter((arg) => ["--check", "--force"].includes(arg)),
        ],
        { url: "" },
        signal,
      );
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  async promptConnection(wrapper) {
    let stored = {};
    try {
      stored = JSON.parse(
        (await this.context.secrets.get(
          "connection:" + wrapper.connectionProfileId,
        )) || "{}",
      );
    } catch {
      /* A malformed saved profile must not block a new connection. */
    }
    const previous = this.sessions.get(wrapper.connectionProfileId) || stored;
    const engine = wrapper.provider || "postgres";
    if (["duckdb", "sqlite"].includes(engine)) {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        title:
          "Open existing " + P.provider(engine).label + " database (read-only)",
        defaultUri: previous.file ? vscode.Uri.file(previous.file) : undefined,
      });
      return picked?.length
        ? { provider: engine, file: picked[0].fsPath }
        : null;
    }
    if (P.provider(engine).kind === "collections") {
      const url = await vscode.window.showInputBox({
        title:
          P.provider(engine).label +
          " server origin (HTTPS, or HTTP on loopback)",
        value: previous.url || P.provider(engine).origin,
        ignoreFocusOut: true,
      });
      if (!url) return null;
      const tenant =
        engine === "chromadb"
          ? await vscode.window.showInputBox({
              title: "Chroma tenant",
              value: previous.tenant || "default_tenant",
              ignoreFocusOut: true,
            })
          : undefined;
      if (engine === "chromadb" && !tenant) return null;
      const token = await vscode.window.showInputBox({
        title:
          engine === "milvus"
            ? "Zilliz API key or Milvus user:password (blank for an unauthenticated local server)"
            : engine === "pinecone"
              ? "Pinecone API key"
              : engine === "qdrant"
                ? "Qdrant API key (blank for an unauthenticated local server)"
                : P.provider(engine).label +
                  " API key / bearer token (blank for an unauthenticated local server)",
        password: true,
        value: previous.token || "",
        ignoreFocusOut: true,
      });
      if (token === undefined) return null;
      return { provider: engine, url, ...(tenant ? { tenant } : {}), token };
    }
    const url = await vscode.window.showInputBox({
      title:
        P.provider(engine).label + " connection for " + wrapper.design.schema,
      prompt:
        "TLS is verified by default. Use sslmode=disable only for trusted local databases.",
      password: true,
      value: previous.url || "",
      ignoreFocusOut: true,
    });
    if (!url) return null;
    const choices = [
      ...(previous.ca ? ["Use saved private CA"] : []),
      "System certificate authorities",
      "Choose a private CA PEM",
    ];
    const trust = await vscode.window.showQuickPick(choices, {
      title: "TLS certificate trust",
    });
    if (!trust) return null;
    let ca = trust === "Use saved private CA" ? previous.ca : undefined;
    if (trust.startsWith("Choose")) {
      const selected = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { "PEM certificate": ["pem", "crt"] },
      });
      if (!selected) return null;
      ca = selected[0].fsPath;
    }
    return { url, ca, ...(engine !== "postgres" ? { provider: engine } : {}) };
  }
  migrationUri(document, wrapper) {
    const pending = wrapper.pendingMigration;
    const prefix = ".orm-migrations/" + wrapper.projectId + "/";
    if (
      !pending ||
      !pending.path.startsWith(prefix) ||
      !/^[a-zA-Z0-9_-]+\.json$/.test(pending.path.slice(prefix.length))
    )
      throw Error("Invalid saved migration path.");
    return vscode.Uri.joinPath(document.uri, "..", ...pending.path.split("/"));
  }
  async readPlan(document, wrapper) {
    const uri = this.migrationUri(document, wrapper);
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.length > 5 * 1024 * 1024)
      throw Error("Migration file exceeds 5 MiB.");
    const plan = JSON.parse(Buffer.from(bytes).toString("utf8"));
    if (
      plan.projectId !== wrapper.projectId ||
      plan.schema !== wrapper.design.schema ||
      plan.id !== wrapper.pendingMigration.id ||
      plan.checksum !== wrapper.pendingMigration.checksum ||
      !Array.isArray(plan.tables) ||
      !Array.isArray(plan.operations)
    )
      throw Error(
        "Saved migration identity changed. Review a new migration before applying.",
      );
    return { uri, plan };
  }
  async showPreview(text, id, language = "sql") {
    const uri = vscode.Uri.parse("rust-orm-preview:/" + id + "." + language);
    this.previews.set(uri.toString(), text);
    await vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(uri),
      vscode.ViewColumn.Beside,
    );
  }
  async resolveCustomTextEditor(document, panel) {
    if (!vscode.workspace.isTrusted)
      throw Error("Workspace trust is required.");
    let disposed = false;
    const send = (type, data = {}) =>
      disposed
        ? Promise.resolve(false)
        : panel.webview.postMessage({ type, ...data });
    const read = () => D.parseDocument(document.getText());
    let operation = null;
    const checkCancelled = () => operation?.controller.signal.throwIfAborted();
    const runCli = (args, active) =>
      this.runCli(
        args,
        active,
        operation?.cancellable ? operation.controller.signal : undefined,
      );
    const phase = async (label, cancellable = operation?.cancellable) => {
      checkCancelled();
      if (operation) {
        operation.label = label;
        operation.cancellable = !!cancellable;
      }
      await send("busy", { label, cancellable: !!cancellable });
    };
    const update = async (wrapper, version = document.version) => {
      checkCancelled();
      if (document.version !== version)
        throw Error(
          "The design changed during this operation. Your edits were preserved; retry against the current file.",
        );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        document.uri,
        new vscode.Range(0, 0, document.lineCount, 0),
        D.serializeDocument(wrapper),
      );
      if (!(await vscode.workspace.applyEdit(edit)))
        throw Error(
          "VS Code could not update the design file. Your existing edits were preserved.",
        );
    };
    if (JSON.parse(document.getText()).formatVersion === 1)
      await update(read());
    let busy = false;
    let sourceFiles = new Map();
    let queryResult = null;
    let generatedSetup = null;
    let cargoManifest = null;
    let comparisonReport = null;
    const connection = (wrapper) => {
      const result = this.sessions.get(wrapper.connectionProfileId);
      if (!result)
        throw Error("Connect this saved design to its database first.");
      if ((result.provider || "postgres") !== (wrapper.provider || "postgres"))
        throw Error(
          "The connected profile belongs to a different database provider. Reconnect this design.",
        );
      return result;
    };
    const publish = async () => {
      const wrapper = read();
      const active = this.sessions.get(wrapper.connectionProfileId);
      let target = "Offline design";
      if (active?.file)
        target =
          P.provider(wrapper.provider).label +
          " · " +
          path.basename(active.file) +
          " · " +
          wrapper.design.schema;
      else if (active) {
        try {
          const u = new URL(active.url);
          target =
            u.hostname +
            (u.port ? ":" + u.port : "") +
            u.pathname +
            " · " +
            wrapper.design.schema;
        } catch {
          target = "Connected profile · " + wrapper.design.schema;
        }
      }
      await send("document", {
        doc: wrapper.design,
        version: document.version,
        live: !!active,
        generation: wrapper.generation,
        pending: wrapper.pendingMigration,
        target,
        catalogAt: active?.catalogAt || null,
        provider: wrapper.provider || "postgres",
        capabilities: P.provider(wrapper.provider),
        diagrams: wrapper.diagrams,
        activeDiagram: wrapper.activeDiagram,
      });
    };
    const inspect = async (wrapper, active) => {
      if (!vscode.workspace.isTrusted)
        throw Error("Workspace trust is required.");
      if ((wrapper.provider || "postgres") === "postgres")
        return JSON.parse(
          (
            await runCli(
              ["inspect", "--schema", wrapper.design.schema, "--allow-missing"],
              active,
            )
          ).stdout,
        );
      const config = vscode.workspace.getConfiguration("rustOrmDesigner");
      return P.inspect(
        active,
        wrapper.design.schema,
        {
          duckdb: config.get("duckdbPath", "") || "duckdb",
          mariadb: config.get("mariadbPath", "") || "mariadb",
          sqlite: config.get("sqlitePath", "") || "sqlite3",
        },
        { signal: operation?.controller.signal },
      );
    };
    const refresh = async (
      wrapper,
      active,
      version,
      selectImported = false,
    ) => {
      const snapshot = await inspect(wrapper, active);
      let committed = false;
      if (wrapper.pendingMigration) {
        const { uri } = await this.readPlan(document, wrapper);
        const history = JSON.parse(
          (
            await runCli(
              [
                "history",
                "--plan",
                uri.fsPath,
                "--expected-checksum",
                wrapper.pendingMigration.checksum,
              ],
              active,
            )
          ).stdout,
        );
        const entry = history.find(
          (item) => item.id === wrapper.pendingMigration.id,
        );
        if (entry && entry.checksum !== wrapper.pendingMigration.checksum)
          throw Error(
            "Applied migration checksum differs from the saved file. Reconcile migration history before refreshing.",
          );
        if (wrapper.pendingMigration.status === "committed" && !entry)
          throw Error(
            "The connected database has no matching record for the committed migration. Its recovery plan was preserved.",
          );
        committed = !!entry;
      }
      let next;
      if (committed) {
        if (!snapshot)
          throw Error(
            "Migration committed, but its schema is missing. Check migration history before proceeding.",
          );
        const { plan } = await this.readPlan(document, wrapper);
        next = D.afterApply(wrapper, snapshot, plan.tables);
      } else {
        next = D.rebase(wrapper, snapshot);
        if (next.pendingMigration?.status === "attempted")
          next.pendingMigration.status = "planned";
      }
      if (
        selectImported &&
        !wrapper.baseline &&
        !wrapper.generation.tables.length &&
        P.provider(wrapper.provider).generation
      )
        next.generation.tables = next.design.tables
          .filter((t) => !t.draft)
          .map((t) => t.name);
      await update(next, version);
      active.catalogAt = new Date().toISOString();
      return next;
    };
    const changeListener = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() === document.uri.toString()) {
        sourceFiles.clear();
        publish().catch((error) => send("error", { text: error.message }));
      }
    });
    let sampling = 0,
      sampleRunning = false,
      queuedSample = null;
    let sampleController = null;
    const listener = panel.webview.onDidReceiveMessage(async (message) => {
      if (!message || typeof message.type !== "string") return;
      if (message.type === "cancel") {
        if (operation?.cancellable) {
          operation.controller.abort();
          queryResult = null;
          sourceFiles.clear();
          await send("status", {
            text: "Cancelling… waiting for the operation to stop.",
          });
        }
        sampleController?.abort();
        return;
      }
      if (message.type === "cancel-sample") {
        queuedSample = null;
        sampleController?.abort();
        return;
      }
      if (message.type === "sample") {
        sampleController?.abort();
        queuedSample = { message, ticket: ++sampling };
        if (sampleRunning) return;
        sampleRunning = true;
        try {
          while (queuedSample) {
            const { message, ticket } = queuedSample;
            queuedSample = null;
            const controller = (sampleController = new AbortController());
            const selectedVersion = document.version;
            await send("sampling", { running: true });
            const result = {
              table: message.table,
              requestId: message.requestId,
              version: selectedVersion,
            };
            try {
              if (!vscode.workspace.isTrusted)
                throw Error("Workspace trust is required.");
              const wrapper = read();
              if (
                message.version !== selectedVersion ||
                typeof message.table !== "string" ||
                !wrapper.baseline?.tables.some((t) => t.name === message.table)
              )
                throw Error(
                  "Select an imported live table; draft tables contain no database rows.",
                );
              const active = connection(wrapper);
              const config =
                vscode.workspace.getConfiguration("rustOrmDesigner");
              const data =
                (wrapper.provider || "postgres") === "postgres"
                  ? JSON.parse(
                      (
                        await this.runCli(
                          [
                            "sample",
                            "--schema",
                            wrapper.design.schema,
                            "--table",
                            message.table,
                          ],
                          active,
                          controller.signal,
                        )
                      ).stdout,
                    )
                  : await P.sample(
                      { ...active, namespace: message.namespace },
                      wrapper.design.schema,
                      message.table,
                      {
                        duckdb: config.get("duckdbPath", "") || "duckdb",
                        mariadb: config.get("mariadbPath", "") || "mariadb",
                        sqlite: config.get("sqlitePath", "") || "sqlite3",
                      },
                      { signal: controller.signal },
                    );
              if (
                !controller.signal.aborted &&
                ticket === sampling &&
                selectedVersion === document.version
              )
                await send("data", { ...result, data });
            } catch {
              if (ticket === sampling)
                await send("data", {
                  ...result,
                  error: controller.signal.aborted
                    ? "Row preview cancelled. Use Refresh rows to retry."
                    : "Could not load rows. Check the selected live table, SELECT/read permissions, connection and response size. Retry after Refresh.",
                });
            }
          }
        } finally {
          sampleController = null;
          sampleRunning = false;
          await send("sampling", { running: false });
        }
        return;
      }
      if (message.type === "ready") {
        try {
          await publish();
        } catch (error) {
          await send("error", { text: error.message });
        }
        await send(
          busy ? "busy" : "idle",
          busy
            ? { label: operation?.label, cancellable: operation?.cancellable }
            : {},
        );
        return;
      }
      if (busy) {
        await send("error", {
          text: "Another operation is still running. Wait for it to finish, then retry.",
        });
        return;
      }
      busy = true;
      const cancellable = [
        "connect",
        "refresh",
        "compare",
        "query",
        "preview",
        "history",
        "review",
        "generate",
        "check-project",
      ].includes(message.type);
      operation = {
        controller: new AbortController(),
        cancellable,
        label: "Working…",
      };
      const labels = {
        connect: "Connecting and inspecting metadata…",
        refresh: "Refreshing catalog…",
        compare: "Comparing schemas…",
        query: "Running read-only query…",
        preview: "Preparing Rust preview…",
        history: "Loading migration history…",
        review: "Reviewing migration…",
        generate: "Preparing Rust generation…",
        "check-project": "Preparing Cargo check…",
        apply: "Applying migration; wait for the verified outcome.",
        export: "Writing documentation…",
      };
      let applyStarted = false;
      let committedResult = false;
      try {
        await phase(labels[message.type] || "Updating designer…", cancellable);
        let wrapper = read();
        let version = document.version;
        if (
          !P.provider(wrapper.provider).editable &&
          ["review", "apply", "history"].includes(message.type)
        )
          throw Error(
            P.provider(wrapper.provider).label +
              " supports read-only catalog exploration and Rust generation. Migrations remain PostgreSQL-only.",
          );
        if (message.type === "edit" && message.version !== version)
          throw Error(
            "The design file changed. Your current file is preserved; retry this edit after it refreshes.",
          );
        switch (message.type) {
          case "edit": {
            const next = D.updateDesign(wrapper, message.doc);
            if (message.diagrams !== undefined)
              next.diagrams = message.diagrams;
            if (message.activeDiagram !== undefined)
              next.activeDiagram = message.activeDiagram;
            if (message.selection) next.generation.tables = message.selection;
            if (
              normalizedTables(wrapper.design.tables) !==
                normalizedTables(next.design.tables) &&
              next.pendingMigration?.status === "planned"
            )
              next.pendingMigration = null;
            await update(next, version);
            break;
          }
          case "compare": {
            let target;
            let label;
            if (message.source === "file") {
              const files = await vscode.window.showOpenDialog({
                canSelectMany: false,
                filters: { "ORM design": ["json"] },
              });
              if (!files?.length) break;
              target = D.parseDocument(
                Buffer.from(
                  await vscode.workspace.fs.readFile(files[0]),
                ).toString("utf8"),
              ).design;
              label = path.basename(files[0].fsPath);
            } else if (message.source === "live") {
              target =
                (await inspect(wrapper, connection(wrapper))) ||
                D.createDesign(
                  wrapper.design.schema,
                  false,
                  wrapper.provider || "postgres",
                ).design;
              label = "Connected database · " + target.schema;
            } else
              throw Error("Choose a live database or saved design to compare.");
            checkCancelled();
            const report = S.compare(wrapper.design, target);
            comparisonReport = report;
            await send("comparison", { report, label, version });
            break;
          }
          case "exportComparison": {
            if (!comparisonReport)
              throw Error("Run a schema comparison first.");
            const uri = await vscode.window.showSaveDialog({
              filters: { "Schema comparison": ["md"] },
            });
            if (!uri) break;
            if (!uri.fsPath.toLowerCase().endsWith(".md"))
              throw Error("Choose a Markdown file.");
            await writeExport(uri.fsPath, S.reportMarkdown(comparisonReport));
            await send("status", {
              text: "Last schema comparison exported; no database changes applied.",
            });
            break;
          }
          case "export": {
            const format = message.format;
            if (!["html", "md"].includes(format))
              throw Error("Choose HTML or Markdown.");
            const contents = S.documentation(wrapper, format);
            const uri = await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.joinPath(
                document.uri,
                "..",
                "schema." + format,
              ),
              filters: { "Schema documentation": [format] },
            });
            if (!uri) break;
            if (
              !uri.fsPath.toLowerCase().endsWith("." + format) ||
              uri.fsPath === document.uri.fsPath
            )
              throw Error("Export to a separate documentation file.");
            await writeExport(uri.fsPath, contents);
            await send("status", {
              text: "Schema documentation exported (metadata only).",
            });
            break;
          }
          case "query": {
            queryResult = null;
            if (!vscode.workspace.isTrusted)
              throw Error("Workspace trust is required.");
            if (P.provider(wrapper.provider).kind !== "relational")
              throw Error("SQL queries require a relational database.");
            const request = Q.validate(wrapper.design, message.request);
            const active = connection(wrapper);
            let data;
            if ((wrapper.provider || "postgres") === "postgres") {
              const temp = await fs.mkdtemp(
                path.join(os.tmpdir(), "orm-query-"),
              );
              try {
                const file = path.join(temp, "request.json");
                await fs.writeFile(file, JSON.stringify(request), {
                  mode: 0o600,
                });
                data = JSON.parse(
                  (await runCli(["query", "--request", file], active)).stdout,
                );
              } finally {
                await fs.rm(temp, { recursive: true, force: true });
              }
            } else {
              const config =
                vscode.workspace.getConfiguration("rustOrmDesigner");
              data = await P.query(
                active,
                request,
                {
                  duckdb: config.get("duckdbPath", "") || "duckdb",
                  sqlite: config.get("sqlitePath", "") || "sqlite3",
                  mariadb: config.get("mariadbPath", "") || "mariadb",
                },
                { signal: operation.controller.signal },
              );
            }
            checkCancelled();
            if (document.version !== version)
              throw Error(
                "Design changed during the query; results were discarded.",
              );
            queryResult = { data, version };
            await send("query", { data, version });
            break;
          }
          case "queryCsv": {
            if (!queryResult || queryResult.version !== version)
              throw Error(
                "Run a query against the current design before exporting its results.",
              );
            const uri = await vscode.window.showSaveDialog({
              filters: { "Query results": ["csv"] },
            });
            if (uri) {
              if (
                document.version !== version ||
                queryResult?.version !== version
              )
                throw Error(
                  "The design changed while exporting. Run a query against the current design again.",
                );
              if (
                !uri.fsPath.toLowerCase().endsWith(".csv") ||
                uri.fsPath === document.uri.fsPath
              )
                throw Error("Export to a separate CSV file.");
              await writeExport(uri.fsPath, S.csv(queryResult.data));
              await send("status", {
                text: "Query results exported. CSV contains application data.",
              });
            }
            break;
          }
          case "undo":
            await vscode.commands.executeCommand("undo");
            break;
          case "redo":
            await vscode.commands.executeCommand("redo");
            break;
          case "save":
            if (!(await document.save()))
              await send("status", { text: "Design save cancelled." });
            else await send("status", { text: "Design saved." });
            break;
          case "new":
            await this.open();
            break;
          case "example":
            await this.open(true);
            break;
          case "open": {
            const selected = await vscode.window.showOpenDialog({
              canSelectMany: false,
              filters: { "ORM design": ["json"] },
            });
            if (selected)
              await vscode.commands.executeCommand(
                "vscode.openWith",
                selected[0],
                VIEW,
              );
            break;
          }
          case "connect": {
            const active = await this.promptConnection(wrapper);
            if (!active) break;
            await refresh(wrapper, active, version, true);
            checkCancelled();
            this.sessions.set(wrapper.connectionProfileId, active);
            const remember = await vscode.window.showQuickPick(
              [
                "Use for this session only",
                "Remember in VS Code secret storage",
              ],
              { title: "Remember connection?" },
            );
            checkCancelled();
            if (remember?.startsWith("Remember"))
              await this.context.secrets.store(
                "connection:" + wrapper.connectionProfileId,
                JSON.stringify(active),
              );
            await send("status", {
              text: "Connected. Saved drafts and layout were preserved.",
            });
            break;
          }
          case "refresh":
            await refresh(wrapper, connection(wrapper), version);
            await send("status", {
              text: "Catalog refreshed. Compatible draft additions were retained.",
            });
            break;
          case "review": {
            const active = connection(wrapper);
            if (wrapper.pendingMigration?.status === "attempted")
              throw Error(
                "A previous Apply outcome is unresolved. Refresh to verify its bound migration history before reviewing another migration.",
              );
            if (wrapper.pendingMigration?.status === "planned") {
              const saved = await this.readPlan(document, wrapper);
              if (
                normalizedTables(saved.plan.tables) ===
                normalizedTables(wrapper.design.tables)
              ) {
                await this.showPreview(
                  "-- Saved migration. Apply revalidates target, checksum and baseline.\n" +
                    saved.plan.sql,
                  saved.plan.id,
                );
                await send("plan", { plan: saved.plan });
                await send("status", {
                  text: "Saved migration reviewed. Apply revalidates its target and baseline.",
                });
                break;
              }
            }
            if (wrapper.pendingMigration?.status === "committed")
              throw Error(
                "The previous migration committed. Refresh the database before planning another one.",
              );
            const description = await vscode.window.showInputBox({
              title: "Migration description",
              value: "Schema additions",
              validateInput: (v) =>
                v.trim() && v.length <= 200 && !/[\r\n]/.test(v)
                  ? null
                  : "Enter a description of up to 200 characters.",
            });
            if (!description) break;
            const temp = await fs.mkdtemp(path.join(os.tmpdir(), "orm-plan-"));
            let plan;
            try {
              const request = path.join(temp, "request.json");
              await fs.writeFile(
                request,
                JSON.stringify({
                  formatVersion: 1,
                  id: Date.now() + "_" + randomBytes(4).toString("hex"),
                  projectId: wrapper.projectId,
                  schema: wrapper.design.schema,
                  description,
                  baseline: wrapper.baseline,
                  tables: wrapper.design.tables,
                }),
                { mode: 0o600 },
              );
              plan = JSON.parse(
                (await runCli(["plan", "--request", request], active)).stdout,
              );
            } finally {
              await fs.rm(temp, { recursive: true, force: true });
            }
            if (!plan.operations.length) {
              await send("status", { text: "No pending schema additions." });
              break;
            }
            await this.showPreview(
              "-- Generated, read-only preview. Apply uses a validated saved plan.\n-- Database: " +
                plan.target.database +
                " · schema: " +
                plan.schema +
                "\n" +
                plan.sql,
              plan.id,
            );
            await send("plan", { plan });
            const save = await vscode.window.showInformationMessage(
              "Review " +
                plan.operations.length +
                " additive operations, then save this immutable migration to enable Apply.",
              "Save migration",
            );
            if (save !== "Save migration") break;
            if (document.version !== version)
              throw Error(
                "Design changed during review. Review the current file again; no migration was saved.",
              );
            if (!/^[a-zA-Z0-9_-]+$/.test(plan.id))
              throw Error("Invalid migration ID.");
            const relative =
              ".orm-migrations/" + wrapper.projectId + "/" + plan.id + ".json";
            const uri = vscode.Uri.joinPath(
              document.uri,
              "..",
              ...relative.split("/"),
            );
            await phase(
              "Saving immutable migration and recovery record…",
              false,
            );
            await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
            await fs.writeFile(
              uri.fsPath,
              JSON.stringify(plan, null, 2) + "\n",
              { flag: "wx", mode: 0o600 },
            );
            wrapper.pendingMigration = {
              path: relative,
              id: plan.id,
              checksum: plan.checksum,
              status: "planned",
            };
            wrapper.baseline = plan.baseline;
            await update(wrapper, version);
            if (!(await document.save()))
              throw Error(
                "Migration file was created, but the design recovery record was not saved. Save the design before Apply.",
              );
            await send("status", {
              text: "Migration saved. Review its SQL and target before Apply.",
            });
            break;
          }
          case "apply": {
            const active = connection(wrapper);
            const { uri, plan } = await this.readPlan(document, wrapper);
            if (
              wrapper.pendingMigration.status !== "committed" &&
              normalizedTables(plan.tables) !==
                normalizedTables(wrapper.design.tables)
            )
              throw Error(
                "The design changed after this migration was saved. Review the current additions again before Apply.",
              );
            const confirm = await vscode.window.showWarningMessage(
              "Apply " +
                plan.operations.length +
                " additive operations to database " +
                plan.target.database +
                ", schema " +
                plan.schema +
                " (server " +
                (plan.target.serverAddress || "local") +
                ":" +
                (plan.target.serverPort || "local") +
                ")? Table locks may briefly block other work.",
              { modal: true },
              "Apply migration",
            );
            if (confirm !== "Apply migration") break;
            if (document.version !== version)
              throw Error(
                "Design changed while confirmation was open. Review it again before applying.",
              );
            wrapper.pendingMigration.status = "attempted";
            await update(wrapper, version);
            if (!(await document.save()))
              throw Error(
                "Apply cancelled because its recovery record could not be saved.",
              );
            if (D.serializeDocument(read()) !== D.serializeDocument(wrapper))
              throw Error(
                "The design changed while its recovery record was saving. No migration was applied; review the current file again.",
              );
            version = document.version;
            wrapper = read();
            applyStarted = true;
            const result = JSON.parse(
              (
                await runCli(
                  [
                    "apply",
                    "--plan",
                    uri.fsPath,
                    "--expected-checksum",
                    wrapper.pendingMigration.checksum,
                  ],
                  active,
                )
              ).stdout,
            );
            if (!["applied", "alreadyApplied"].includes(result.status))
              throw Error(
                "Unexpected migration application result. Check history before retrying.",
              );
            committedResult = true;
            if (document.version !== version)
              throw Error(
                "Migration committed, but the design file changed. Current edits were retained; use History and reconcile before refreshing.",
              );
            if (result.snapshot) {
              const next = D.afterApply(wrapper, result.snapshot, plan.tables);
              if (!next.generation.tables.length)
                next.generation.tables = next.design.tables.map((t) => t.name);
              await update(next, version);
              active.catalogAt = new Date().toISOString();
              if (!(await document.save()))
                throw Error(
                  "The refreshed design could not be saved. Save the current document before closing; its on-disk recovery record was retained.",
                );
              await send("status", {
                text:
                  (result.status === "applied"
                    ? "Migration committed"
                    : "Migration was already applied and verified") +
                  ". Catalog refreshed; Generate Rust is ready.",
              });
            } else {
              wrapper.pendingMigration.status = "committed";
              await update(wrapper, version);
              if (!(await document.save()))
                throw Error(
                  "The committed recovery marker could not be saved. The on-disk attempted record was retained for recovery after reopening.",
                );
              await send("error", {
                text:
                  "Migration committed; refresh failed. Your plan is retained. Refresh to recover: " +
                  result.refreshError,
              });
            }
            break;
          }
          case "history": {
            const history = JSON.parse(
              (
                await runCli(
                  [
                    "history",
                    "--project-id",
                    wrapper.projectId,
                    "--schema",
                    wrapper.design.schema,
                  ],
                  connection(wrapper),
                )
              ).stdout,
            );
            checkCancelled();
            await send("history", { history });
            await send("status", { text: "Migration history loaded." });
            break;
          }
          case "setup-code": {
            if (!generatedSetup)
              throw Error(
                "Generate Rust successfully before opening the setup guide.",
              );
            if (!cargoManifest) {
              const files = await vscode.window.showOpenDialog({
                title:
                  "Choose Cargo.toml for exact module setup (Cancel for general guidance)",
                canSelectMany: false,
                canSelectFiles: true,
                canSelectFolders: false,
                filters: { "Cargo manifest": ["toml"] },
              });
              if (files?.length) {
                if (
                  path.basename(files[0].fsPath) !== "Cargo.toml" ||
                  !(await fs.stat(files[0].fsPath)).isFile()
                )
                  throw Error("Select a Cargo.toml file.");
                cargoManifest = files[0].fsPath;
              }
            }
            await this.showPreview(
              RustSetup.guide(generatedSetup, cargoManifest),
              "rust-setup-" + randomBytes(8).toString("hex"),
              "md",
            );
            break;
          }
          case "check-project": {
            if (!vscode.workspace.isTrusted)
              throw Error("Workspace trust is required.");
            const files = await vscode.window.showOpenDialog({
              title: "Choose the application's Cargo.toml",
              canSelectMany: false,
              canSelectFiles: true,
              canSelectFolders: false,
              filters: { "Cargo manifest": ["toml"] },
            });
            if (!files?.length) break;
            const manifest = files[0].fsPath;
            if (path.basename(manifest) !== "Cargo.toml")
              throw Error("Select a Cargo.toml file.");
            if (!(await fs.stat(manifest)).isFile())
              throw Error("Cargo.toml must be a file.");
            const consent = await vscode.window.showWarningMessage(
              "Run cargo check --all-targets for " +
                manifest +
                "? Cargo may download dependencies and execute build scripts. Only continue for a project you trust.",
              { modal: true },
              "Run Cargo check",
            );
            if (consent !== "Run Cargo check") break;
            checkCancelled();
            if (!vscode.workspace.isTrusted)
              throw Error("Workspace trust is required.");
            cargoManifest = manifest;
            await phase("Checking Cargo project…", true);
            const env = {
              DATABASE_URL: "",
              PINECONE_TOKEN: "",
              ZILLIZ_TOKEN: "",
              ORM_TEST_TOKEN: "",
            };
            const code = await CargoCheck.check(
              vscode,
              manifest,
              env,
              operation.controller.signal,
            );
            checkCancelled();
            if (code !== 0)
              throw Error(
                "Cargo check failed or was terminated. See the Cargo check terminal, fix dependencies and module paths, then retry. Ensure Cargo is installed on the extension host.",
              );
            await send("status", {
              text: "Cargo check passed for the selected project's included targets. Use the setup guide to ensure the generated module is included.",
            });
            break;
          }
          case "open-code": {
            if (message.version !== version || !sourceFiles.has(message.name))
              throw Error(
                "This Rust preview is stale. Preview the selected live tables again.",
              );
            await this.showPreview(
              sourceFiles.get(message.name),
              "rust-" + randomBytes(8).toString("hex"),
              "rs",
            );
            break;
          }
          case "preview":
          case "generate": {
            const active = connection(wrapper);
            if (
              wrapper.pendingMigration &&
              wrapper.pendingMigration.status !== "planned"
            )
              throw Error(
                "Refresh to reconcile the previous Apply before generating Rust.",
              );
            const modelsOnly =
              P.provider(wrapper.provider).generation === "models";
            if (modelsOnly) {
              wrapper = await refresh(wrapper, active, version);
              version = document.version;
            }
            const names = wrapper.generation.tables;
            if (
              !names.length ||
              names.some(
                (name) =>
                  !wrapper.baseline?.tables.some((t) => t.name === name),
              )
            )
              throw Error("Select at least one live table in the explorer.");
            if (message.type === "preview") {
              const temp = await fs.mkdtemp(
                path.join(os.tmpdir(), "orm-rust-preview-"),
              );
              sourceFiles.clear();
              try {
                const args = [
                  "generate",
                  "--schema",
                  wrapper.design.schema,
                  "--output",
                  temp,
                ];
                for (const name of new Set(names)) args.push("--table", name);
                await this.generateRust(
                  args,
                  active,
                  wrapper,
                  names,
                  temp,
                  message.crud === true,
                  operation.controller.signal,
                );
                const files = [];
                let size = 0;
                for (const entry of (
                  await fs.readdir(temp, { withFileTypes: true })
                ).sort((a, b) => (a.name < b.name ? -1 : 1))) {
                  if (!entry.isFile() || !entry.name.endsWith(".rs")) continue;
                  const contents = await fs.readFile(
                    path.join(temp, entry.name),
                    "utf8",
                  );
                  size += Buffer.byteLength(contents);
                  if (size > 8 * 1024 * 1024 || files.length >= 1000)
                    throw Error(
                      "Rust preview is too large. Select fewer live tables.",
                    );
                  files.push({ name: entry.name, contents });
                }
                if (!files.length)
                  throw Error("The CLI returned no Rust files.");
                if (document.version !== version)
                  throw Error(
                    "The design changed during Rust preview. Current edits were preserved; preview again.",
                  );
                checkCancelled();
                sourceFiles = new Map(
                  files.map((file) => [file.name, file.contents]),
                );
                await send("code", { files, version });
                await send("status", {
                  text: modelsOnly
                    ? message.crud === true
                      ? "Models and provider CRUD previewed from refreshed metadata. Running generated write operations changes database records; the designer preview is read-only."
                      : "Typed models previewed from refreshed metadata. No CRUD emitted. Your output directory was not changed."
                    : "Exact CLI output previewed from live tables. Draft additions are excluded until applied; your output directory was not changed.",
                });
              } finally {
                await fs.rm(temp, { recursive: true, force: true });
              }
              break;
            }
            const folder = await vscode.window.showOpenDialog({
              canSelectFolders: true,
              canSelectFiles: false,
              canSelectMany: false,
              openLabel: "Choose dedicated generated-code directory",
              defaultUri: wrapper.generation.output
                ? vscode.Uri.file(
                    path.resolve(
                      path.dirname(document.uri.fsPath),
                      wrapper.generation.output,
                    ),
                  )
                : undefined,
            });
            if (!folder) break;
            const mode = await vscode.window.showQuickPick(
              [
                "Generate safely (preserve changed files)",
                "Check output without writing",
                "Force regeneration (replace changed managed files)",
              ],
              { title: "Generation mode" },
            );
            if (!mode) break;
            const args = [
              "generate",
              "--schema",
              wrapper.design.schema,
              "--output",
              folder[0].fsPath,
            ];
            for (const name of new Set(names)) args.push("--table", name);
            if (mode.startsWith("Check")) args.push("--check");
            if (mode.startsWith("Force")) {
              if (
                (await vscode.window.showWarningMessage(
                  "Replace changed generated files and remove stale managed files in this directory?",
                  { modal: true },
                  "Regenerate",
                )) !== "Regenerate"
              )
                break;
              args.push("--force");
            }
            checkCancelled();
            wrapper.generation.output = path.relative(
              path.dirname(document.uri.fsPath),
              folder[0].fsPath,
            );
            await update(wrapper, version);
            await phase(
              mode.startsWith("Check")
                ? "Checking generated output…"
                : "Writing managed Rust files; wait for completion.",
              mode.startsWith("Check"),
            );
            const result = await this.generateRust(
              args,
              active,
              wrapper,
              names,
              folder[0].fsPath,
              message.crud === true,
              operation.cancellable ? operation.controller.signal : undefined,
            );
            if (!mode.startsWith("Check")) {
              generatedSetup = {
                provider: wrapper.provider || "postgres",
                crud:
                  (wrapper.provider || "postgres") === "postgres" ||
                  message.crud === true,
                output: folder[0].fsPath,
              };
              await send("generated", { output: folder[0].fsPath });
            }
            await send("status", { text: result.stdout.trim() });
            break;
          }
          default:
            throw Error("Unknown designer action.");
        }
        await publish();
      } catch (error) {
        if (operation.controller.signal.aborted) {
          await send("status", {
            text: "Operation cancelled. Completed catalog updates are retained; no new results were accepted.",
          });
        } else
          await send("error", {
            text:
              (committedResult
                ? "Migration committed, but the design could not finish updating. Save the current design or reopen it and Refresh to reconcile its on-disk recovery plan. "
                : applyStarted
                  ? "Apply did not finish cleanly. Refresh to verify history before retrying the saved migration. "
                  : "") + error.message,
          });
        await publish().catch(() => {});
      } finally {
        busy = false;
        operation = null;
        await send("idle");
      }
    });
    panel.onDidDispose(() => {
      disposed = true;
      if (operation?.cancellable) operation.controller.abort();
      sampleController?.abort();
      queuedSample = null;
      sampling++;
      changeListener.dispose();
      listener.dispose();
    });
    const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [media],
    };
    const nonce = randomBytes(24).toString("hex");
    let html = await fs.readFile(
      path.join(this.context.extensionPath, "media/designer.html"),
      "utf8",
    );
    html = html
      .replaceAll("{{csp}}", panel.webview.cspSource)
      .replaceAll("{{nonce}}", nonce);
    for (const file of ["designer.css", "model.js", "designer.js"])
      html = html.replaceAll(
        "{{" + file + "}}",
        panel.webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString(),
      );
    panel.webview.html = html;
  }
}
function activate(context) {
  const editor = new DesignerEditor(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW, editor, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
  );
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("rust-orm-preview", {
      provideTextDocumentContent: (uri) =>
        editor.previews.get(uri.toString()) ||
        "Preview is no longer available. Review the migration again.",
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("rustOrmDesigner.open", () =>
      editor.open(),
    ),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("rustOrmDesigner.help", () =>
      vscode.commands.executeCommand(
        "markdown.showPreview",
        vscode.Uri.joinPath(context.extensionUri, "guides", "index.md"),
      ),
    ),
  );
}
module.exports = { activate, DesignerEditor, VIEW };
