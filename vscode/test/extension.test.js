"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const model = require("../media/model");
function harness() {
  let command, handler;
  const messages = [],
    calls = [],
    saved = [];
  const inputs = [],
    picks = [],
    folders = [];
  const live = model.empty("app");
  live.tables = [
    {
      name: "accounts",
      columns: [{ name: "id", dataType: "bigint", nullable: false }],
    },
  ];
  live.catalog.keys = [
    { schema: "app", table: "accounts", columns: ["id"], primary: true },
  ];
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (binary, args, options) => {
    calls.push({ binary, args, options });
    return {
      stdout:
        args[0] === "inspect"
          ? JSON.stringify(live)
          : "Generated output: 4 files changed",
      stderr: "",
    };
  };
  const panel = {
    webview: {
      cspSource: "vscode-resource:",
      asWebviewUri: (uri) => "resource:" + uri.fsPath,
      postMessage: async (msg) => messages.push(msg),
      onDidReceiveMessage: (fn) => {
        handler = fn;
      },
    },
    dispose() {},
  };
  const vscode = {
    workspace: {
      isTrusted: true,
      workspaceFolders: [
        { uri: { fsPath: "/tmp/project", toString: () => "/tmp/project" } },
      ],
      getConfiguration: () => ({ get: () => "/opt/orm CLI/rust_orm_gen" }),
    },
    commands: {
      registerCommand: (_, fn) => {
        command = fn;
        return { dispose() {} };
      },
    },
    Uri: {
      joinPath: (base, ...parts) => ({
        fsPath: path.join(base.fsPath, ...parts),
      }),
    },
    ViewColumn: { One: 1, Beside: 2 },
    window: {
      createWebviewPanel: (_, __, ___, options) => {
        panel.options = options;
        return panel;
      },
      showInputBox: async () => inputs.shift(),
      showQuickPick: async () => picks.shift(),
      showOpenDialog: async () => folders.shift(),
      showWarningMessage: async () => undefined,
    },
  };
  const context = {
    extensionPath: path.resolve(__dirname, ".."),
    extensionUri: { fsPath: path.resolve(__dirname, "..") },
    subscriptions: [],
    secrets: {
      get: async () => undefined,
      store: async (...args) => saved.push(args),
    },
  };
  const sandbox = {
    process,
    module: { exports: {} },
    structuredClone,
    Buffer,
    require: (name) =>
      name === "vscode"
        ? vscode
        : name === "node:child_process"
          ? { execFile: fakeExec }
          : name === "../media/model"
            ? model
            : name === "./cli"
              ? require("../src/cli")
              : require(name),
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "../src/extension.js"), "utf8"),
    sandbox,
  );
  sandbox.module.exports.activate(context);
  return {
    open: () => command(),
    handle: (msg) => handler(msg),
    messages,
    calls,
    saved,
    inputs,
    picks,
    folders,
    vscode,
    panel,
  };
}
test("host protects credentials, validates live table selection and uses safe subprocess arguments", async () => {
  const h = harness();
  await h.open();
  h.inputs.push("postgres://user:private@localhost/db", "app");
  h.picks.push(
    "System certificate authorities",
    "Remember in VS Code secret storage",
  );
  await h.handle({ type: "connect" });
  assert.equal(h.saved.length, 1, JSON.stringify(h.messages));
  assert.equal(
    h.calls[0].options.env.DATABASE_URL,
    "postgres://user:private@localhost/db",
  );
  assert.ok(!h.calls[0].args.some((arg) => arg.includes("private")));
  assert.ok(!JSON.stringify(h.messages).includes("private"));
  h.folders.push([{ fsPath: "/tmp/generated code" }]);
  h.picks.push("Generate safely (preserve changed files)");
  await h.handle({ type: "generate", tables: ["accounts"] });
  assert.ok(h.calls[1].args.includes("/tmp/generated code"));
  assert.ok(!h.calls[1].args.includes("--force"));
  assert.equal(h.calls[1].options.shell, undefined);
  await h.handle({ type: "generate", tables: ["injected"] });
  assert.equal(h.calls.length, 2);
  assert.equal(h.messages.at(-2).type, "error");
  h.folders.push([{ fsPath: "/tmp/generated code" }]);
  h.picks.push("Force regeneration (replace changed managed files)");
  await h.handle({ type: "generate", tables: ["accounts"] });
  assert.equal(h.calls.length, 2, "force cancelled without confirmation");
});
test("untrusted workspaces cannot open the command", async () => {
  const h = harness();
  h.vscode.workspace.isTrusted = false;
  await assert.rejects(h.open(), /Trust this workspace/);
  assert.equal(h.calls.length, 0);
});
