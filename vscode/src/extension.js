"use strict";
const vscode = require("vscode");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const model = require("../media/model");
const { cliPath } = require("./cli");
const exec = promisify(execFile);

function activate(context) {
  const command = vscode.commands.registerCommand(
    "rustOrmDesigner.open",
    async () => {
      if (!vscode.workspace.isTrusted)
        throw Error("Trust this workspace before running the ORM designer.");
      const media = vscode.Uri.joinPath(context.extensionUri, "media");
      const panel = vscode.window.createWebviewPanel(
        "rustOrmDesigner",
        "Rust ORM Designer",
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [media],
        },
      );
      const nonce = randomBytes(24).toString("hex");
      let html = await fs.readFile(
        path.join(context.extensionPath, "media/designer.html"),
        "utf8",
      );
      html = html
        .replaceAll("{{csp}}", panel.webview.cspSource)
        .replaceAll("{{nonce}}", nonce);
      for (const file of ["designer.css", "model.js", "designer.js"])
        html = html.replaceAll(
          "{{" + file + "}}",
          panel.webview
            .asWebviewUri(vscode.Uri.joinPath(media, file))
            .toString(),
        );
      panel.webview.html = html;
      let live = null;
      let connection = null;
      let busy = false;
      const send = (type, data) => panel.webview.postMessage({ type, ...data });
      const secretKey =
        "database:" +
        (vscode.workspace.workspaceFolders?.[0]?.uri.toString() || "default");
      async function runCli(args, url, ca) {
        if (!vscode.workspace.isTrusted)
          throw Error("Workspace trust is required.");
        const binary = cliPath(
          context.extensionPath,
          vscode.workspace
            .getConfiguration("rustOrmDesigner")
            .get("cliPath", ""),
        );
        const cwd =
          vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
          context.extensionPath;
        try {
          return await exec(
            binary,
            [...args, ...(ca ? ["--ssl-root-cert", ca] : [])],
            {
              cwd,
              env: { ...process.env, DATABASE_URL: url },
              timeout: 60000,
              maxBuffer: 16 * 1024 * 1024,
              windowsHide: true,
            },
          );
        } catch (error) {
          const message =
            error.code === "ENOENT" ||
            (args[0] === "inspect" &&
              String(error.stderr).includes("unknown command"))
              ? "CLI missing or too old. Install the matching platform package, or install rust_orm_gen 0.5.0 or newer and set Rust ORM Designer: Cli Path to its binary."
              : String(error.stderr || error.message)
                  .split(url)
                  .join("[connection redacted]")
                  .replace(
                    /postgres(?:ql)?:\/\/[^\s"']+/g,
                    "[connection redacted]",
                  );
          throw Error(message);
        }
      }
      panel.webview.onDidReceiveMessage(
        async (message) => {
          if (!message || typeof message.type !== "string" || busy) return;
          busy = true;
          try {
            switch (message.type) {
              case "connect": {
                const saved = await context.secrets.get(secretKey);
                const url = await vscode.window.showInputBox({
                  title: "PostgreSQL connection",
                  prompt:
                    "TLS is verified by default. Use sslmode=disable only for trusted local databases.",
                  password: true,
                  value: saved || "",
                  ignoreFocusOut: true,
                });
                if (!url) break;
                const schema = await vscode.window.showInputBox({
                  title: "PostgreSQL schema",
                  value: "public",
                  validateInput: (value) =>
                    value &&
                    Buffer.byteLength(value) <= 63 &&
                    !value.includes("\0")
                      ? null
                      : "Enter a PostgreSQL schema name (up to 63 bytes).",
                });
                if (!schema) break;
                const trust = await vscode.window.showQuickPick(
                  ["System certificate authorities", "Choose a private CA PEM"],
                  { title: "TLS certificate trust" },
                );
                if (!trust) break;
                let ca;
                if (trust.startsWith("Choose")) {
                  const picked = await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    filters: { "PEM certificate": ["pem", "crt"] },
                  });
                  if (!picked) break;
                  ca = picked[0].fsPath;
                }
                const result = await runCli(
                  ["inspect", "--schema", schema],
                  url,
                  ca,
                );
                const doc = model.validate(JSON.parse(result.stdout));
                live = structuredClone(doc);
                connection = { url, ca };
                const remember = await vscode.window.showQuickPick(
                  [
                    "Use for this session only",
                    "Remember in VS Code secret storage",
                  ],
                  { title: "Remember connection?" },
                );
                if (remember?.startsWith("Remember"))
                  await context.secrets.store(secretKey, url);
                await send("document", { doc, live: true });
                break;
              }
              case "save": {
                const doc = model.validate(message.doc);
                const uri = await vscode.window.showSaveDialog({
                  filters: { "ORM design": ["orm.json"] },
                  saveLabel: "Save design",
                });
                if (uri) {
                  await vscode.workspace.fs.writeFile(
                    uri,
                    Buffer.from(JSON.stringify(doc, null, 2) + "\n"),
                  );
                  await send("status", {
                    text: "Design saved. Connection credentials are not included.",
                  });
                }
                break;
              }
              case "open": {
                const picked = await vscode.window.showOpenDialog({
                  canSelectMany: false,
                  filters: { "ORM design": ["json"] },
                });
                if (!picked) break;
                const bytes = await vscode.workspace.fs.readFile(picked[0]);
                if (bytes.length > 5 * 1024 * 1024)
                  throw Error("Design exceeds the 5 MiB size limit.");
                const doc = model.validate(
                  JSON.parse(Buffer.from(bytes).toString("utf8")),
                );
                live = null;
                connection = null;
                await send("document", { doc, live: false });
                break;
              }
              case "sql": {
                const sql = model.migration(message.doc);
                await vscode.window.showTextDocument(
                  await vscode.workspace.openTextDocument({
                    language: "sql",
                    content: sql,
                  }),
                  vscode.ViewColumn.Beside,
                );
                break;
              }
              case "generate": {
                if (!live || !connection)
                  throw Error(
                    "Load a live database before generating Rust. Apply reviewed migrations externally, then reload to include draft additions.",
                  );
                if (
                  !Array.isArray(message.tables) ||
                  !message.tables.length ||
                  message.tables.some(
                    (name) =>
                      typeof name !== "string" ||
                      !live.tables.some((table) => table.name === name),
                  )
                )
                  throw Error("Select at least one live table.");
                const folder = await vscode.window.showOpenDialog({
                  canSelectFolders: true,
                  canSelectFiles: false,
                  canSelectMany: false,
                  openLabel: "Choose dedicated generated-code directory",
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
                  live.schema,
                  "--output",
                  folder[0].fsPath,
                ];
                for (const table of new Set(message.tables))
                  args.push("--table", table);
                if (mode.startsWith("Check")) args.push("--check");
                if (mode.startsWith("Force")) {
                  const confirm = await vscode.window.showWarningMessage(
                    "Replace changed generated files and remove stale managed files in this directory?",
                    { modal: true },
                    "Regenerate",
                  );
                  if (confirm !== "Regenerate") break;
                  args.push("--force");
                }
                const result = await runCli(
                  args,
                  connection.url,
                  connection.ca,
                );
                await send("status", { text: result.stdout.trim() });
                break;
              }
              case "ready":
                break;
              default:
                throw Error("Unknown designer action.");
            }
          } catch (error) {
            await send("error", { text: error.message });
          } finally {
            busy = false;
            await send("idle", {});
          }
        },
        null,
        context.subscriptions,
      );
      return panel;
    },
  );
  context.subscriptions.push(command);
}
module.exports = { activate };
