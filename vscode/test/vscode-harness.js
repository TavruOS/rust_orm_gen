"use strict";
const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { promisify } = require("node:util");
const D = require("../src/design-document");
const M = require("../media/model");
const disposable = () => ({ dispose() {} });
const tick = () => new Promise(setImmediate);
const defer = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
function uri(file, scheme = "file") {
  return {
    scheme,
    fsPath: file,
    path: file,
    toString: () => scheme + ":" + file,
  };
}
function live() {
  const doc = M.empty("public");
  doc.tables = [
    {
      name: "accounts",
      columns: [{ name: "id", dataType: "bigint", nullable: false }],
    },
  ];
  doc.catalog.keys = [
    {
      schema: "public",
      table: "accounts",
      name: "accounts_pkey",
      columns: ["id"],
      primary: true,
      referenceable: true,
    },
  ];
  return doc;
}
async function harness(t, initial = D.createDesign("public")) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "orm-native-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const commands = new Map(),
    documents = new Map(),
    changes = new Set(),
    providers = new Map();
  const h = {
    root,
    calls: [],
    savedSecrets: [],
    secrets: new Map(),
    inputs: [],
    picks: [],
    folders: [],
    saveUris: [],
    warnings: [],
    information: [],
    prompts: [],
    panels: [],
    cli: {},
    history: [],
    snapshot: live(),
    allowEdit: true,
    allowSave: true,
  };
  function changed(document) {
    for (const listener of changes) listener({ document });
  }
  function documentFor(target) {
    if (documents.has(target.toString()))
      return documents.get(target.toString());
    let text = syncFs.readFileSync(target.fsPath, "utf8");
    const undo = [],
      redo = [];
    const document = {
      uri: target,
      version: 1,
      isDirty: false,
      saveCount: 0,
      getText: () => text,
      get lineCount() {
        return text.split("\n").length;
      },
      async save() {
        this.saveCount++;
        if (!h.allowSave) return false;
        await fs.writeFile(target.fsPath, text);
        this.isDirty = false;
        return true;
      },
      replace(value, record = true) {
        if (record) {
          undo.push(text);
          redo.length = 0;
        }
        text = value;
        this.version++;
        this.isDirty = true;
        changed(this);
      },
      undo() {
        if (undo.length) {
          redo.push(text);
          this.replace(undo.pop(), false);
        }
      },
      redo() {
        if (redo.length) {
          undo.push(text);
          this.replace(redo.pop(), false);
        }
      },
    };
    documents.set(target.toString(), document);
    return document;
  }
  async function openFile(target) {
    const document = documentFor(target);
    let handler;
    const disposed = [];
    const panel = {
      document,
      messages: [],
      webview: {
        cspSource: "vscode-resource:",
        options: {},
        asWebviewUri: (target) => "resource:" + target.fsPath,
        postMessage: async (message) => {
          panel.messages.push(structuredClone(message));
          return true;
        },
        onDidReceiveMessage: (listener) => {
          handler = listener;
          return disposable();
        },
      },
      onDidDispose: (listener) => {
        disposed.push(listener);
        return disposable();
      },
      dispose() {
        for (const listener of disposed) listener();
      },
      handle: (message) => handler(message),
      read: () => D.parseDocument(document.getText()),
      errors: () =>
        panel.messages
          .filter((message) => message.type === "error")
          .map((message) => message.text),
    };
    await h.provider.resolveCustomTextEditor(document, panel);
    h.panels.push(panel);
    h.panel = panel;
    return panel;
  }
  const taskProcessListeners = new Set(),
    taskEndListeners = new Set();
  h.tasks = [];
  h.endTaskProcess = (execution, exitCode) => {
    for (const listener of taskProcessListeners)
      listener({ execution, exitCode });
  };
  h.endTask = (execution) => {
    execution.finished = true;
    for (const listener of taskEndListeners) listener({ execution });
  };
  h.finishTask = (execution, exitCode = 0) => {
    h.endTaskProcess(execution, exitCode);
    h.endTask(execution);
  };
  const vscode = {
    Uri: {
      file: (file) => uri(file),
      parse: (text) => {
        const split = text.indexOf(":");
        return uri(text.slice(split + 1), text.slice(0, split));
      },
      joinPath: (base, ...parts) =>
        uri(path.join(base.fsPath, ...parts), base.scheme),
    },
    Range: class {
      constructor(...args) {
        this.args = args;
      }
    },
    WorkspaceEdit: class {
      constructor() {
        this.edits = [];
      }
      replace(target, range, text) {
        this.edits.push({ target, range, text });
      }
    },
    ViewColumn: { One: 1, Beside: 2 },
    TaskScope: { Workspace: 2, Global: 1 },
    TaskRevealKind: { Always: 1 },
    TaskPanelKind: { Dedicated: 2 },
    Task: class {
      constructor(definition, scope, name, source, execution, problemMatchers) {
        Object.assign(this, {
          definition,
          scope,
          name,
          source,
          execution,
          problemMatchers,
        });
      }
    },
    ProcessExecution: class {
      constructor(process, args, options) {
        Object.assign(this, { process, args, options });
      }
    },
    tasks: {
      onDidEndTaskProcess: (listener) => {
        taskProcessListeners.add(listener);
        return { dispose: () => taskProcessListeners.delete(listener) };
      },
      onDidEndTask: (listener) => {
        taskEndListeners.add(listener);
        return { dispose: () => taskEndListeners.delete(listener) };
      },
      executeTask: async (task) => {
        const execution = {
          task,
          terminate: () => {
            execution.terminated = true;
            h.finishTask(execution, undefined);
          },
        };
        h.tasks.push(execution);
        h.onTask?.(execution);
        return execution;
      },
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: uri(root) }],
      getConfiguration: () => ({ get: () => "/opt/orm CLI/rust_orm_gen" }),
      fs: {
        stat: async (target) => {
          try {
            return await fs.stat(target.fsPath);
          } catch (error) {
            if (error.code === "ENOENT") error.code = "FileNotFound";
            throw error;
          }
        },
        readFile: (target) => fs.readFile(target.fsPath),
        writeFile: (target, bytes) => fs.writeFile(target.fsPath, bytes),
      },
      onDidChangeTextDocument: (listener) => {
        changes.add(listener);
        return { dispose: () => changes.delete(listener) };
      },
      registerTextDocumentContentProvider: (scheme, provider) => {
        providers.set(scheme, provider);
        return disposable();
      },
      openTextDocument: async (target) =>
        target.scheme === "file"
          ? documentFor(target)
          : {
              uri: target,
              getText: () =>
                providers.get(target.scheme).provideTextDocumentContent(target),
            },
      applyEdit: async (edit) => {
        if (!h.allowEdit) return false;
        for (const item of edit.edits)
          documentFor(item.target).replace(item.text);
        return true;
      },
    },
    commands: {
      registerCommand: (name, fn) => {
        commands.set(name, fn);
        return disposable();
      },
      executeCommand: async (name, ...args) => {
        if (name === "vscode.openWith") return openFile(args[0]);
        if (name === "markdown.showPreview") {
          h.helpUri = args[0];
          return;
        }
        if (name === "undo" || name === "redo") return h.panel.document[name]();
        return commands.get(name)(...args);
      },
    },
    window: {
      registerCustomEditorProvider: (view, provider, options) => {
        h.view = view;
        h.provider = provider;
        h.providerOptions = options;
        return disposable();
      },
      showInputBox: async (options) => {
        h.prompts.push(options);
        return h.inputs.shift();
      },
      showQuickPick: async (items, options) => {
        h.prompts.push({ items, ...options });
        return h.picks.shift();
      },
      showOpenDialog: async (options) => {
        h.prompts.push(options);
        return h.folders.shift();
      },
      showSaveDialog: async (options) => {
        h.prompts.push(options);
        return h.saveUris.shift();
      },
      showWarningMessage: async (...args) => {
        h.prompts.push(args);
        h.onWarning?.(...args);
        return h.warnings.shift();
      },
      showInformationMessage: async (...args) => {
        h.prompts.push(args);
        return h.information.shift();
      },
      showTextDocument: async (document) => {
        h.preview = document.getText();
      },
    },
  };
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (binary, args, options) => {
    const call = { binary, args, options };
    h.calls.push(call);
    if (h.cli[args[0]]) return h.cli[args[0]](call);
    let result;
    if (args[0] === "inspect") result = h.snapshot;
    else if (args[0] === "history") result = h.history;
    else if (args[0] === "apply")
      result = { status: "applied", snapshot: h.appliedSnapshot };
    else if (args[0] === "plan") {
      const request = JSON.parse(
        await fs.readFile(args[args.indexOf("--request") + 1], "utf8"),
      );
      result = {
        ...request,
        checksum: "a".repeat(64),
        target: {
          database: "fixture",
          serverAddress: "127.0.0.1",
          serverPort: 5432,
        },
        operations: [{ operation: "addColumn" }],
        sql: "ALTER TABLE public.accounts ADD COLUMN extra bigint;",
      };
      h.lastPlan = result;
    } else return { stdout: "Generated output: 4 files changed", stderr: "" };
    return { stdout: JSON.stringify(result), stderr: "" };
  };
  const entry = path.resolve(__dirname, "../src/extension.js"),
    realRequire = createRequire(entry);
  const context = {
    extensionPath: path.resolve(__dirname, ".."),
    extensionUri: uri(path.resolve(__dirname, "..")),
    subscriptions: [],
    secrets: {
      get: async (key) => h.secrets.get(key),
      store: async (key, value) => {
        h.savedSecrets.push({ key, value });
        h.secrets.set(key, value);
      },
    },
  };
  const sandbox = {
    AbortController,
    process,
    module: { exports: {} },
    structuredClone,
    Buffer,
    URL,
    require: (name) =>
      name === "vscode"
        ? vscode
        : name === "node:child_process"
          ? { execFile: fakeExec }
          : realRequire(name),
  };
  vm.runInNewContext(syncFs.readFileSync(entry, "utf8"), sandbox, {
    filename: entry,
  });
  sandbox.module.exports.activate(context);
  h.vscode = vscode;
  h.editor = h.provider;
  h.command = () => commands.get("rustOrmDesigner.open")();
  h.openFile = openFile;
  h.uri = (file) => uri(file);
  h.reopen = async () => {
    const target = h.panel.document.uri;
    h.panel.dispose();
    documents.delete(target.toString());
    return openFile(target);
  };
  h.connect = async (remember = false) => {
    h.inputs.push("postgres://user:private@localhost/fixture");
    h.picks.push(
      "System certificate authorities",
      remember
        ? "Remember in VS Code secret storage"
        : "Use for this session only",
    );
    await h.panel.handle({ type: "connect" });
  };
  h.addDraft = async () => {
    const doc = structuredClone(h.panel.read().design);
    doc.tables
      .find((table) => table.name === "accounts")
      .columns.push({
        name: "extra",
        dataType: "bigint",
        nullable: true,
        draft: true,
      });
    await h.panel.handle({
      type: "edit",
      doc,
      version: h.panel.document.version,
    });
  };
  h.review = async () => {
    h.inputs.push("Add extra column");
    h.information.push("Save migration");
    await h.panel.handle({ type: "review" });
  };
  const target = uri(path.join(root, "design.orm.json"));
  await fs.writeFile(
    target.fsPath,
    typeof initial === "string" ? initial : D.serializeDocument(initial),
  );
  await openFile(target);
  await tick();
  return h;
}
module.exports = { harness, live, tick, defer };
