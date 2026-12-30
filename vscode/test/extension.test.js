"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const D = require("../src/design-document");
const M = require("../media/model");
const { harness, live, tick, defer } = require("./vscode-harness");
const errorMatches = (panel, pattern) =>
  assert.ok(
    panel.errors().some((text) => pattern.test(text)),
    panel.errors().join("\n"),
  );
const applied = () => {
  const snapshot = live();
  snapshot.tables[0].columns.push({
    name: "extra",
    dataType: "bigint",
    nullable: true,
  });
  return snapshot;
};
async function planned(t) {
  const h = await harness(t);
  await h.connect();
  await h.addDraft();
  await h.review();
  assert.equal(
    h.panel.read().pendingMigration?.status,
    "planned",
    h.panel.errors().join("\n"),
  );
  return h;
}

test("native editor registers restricted resources and publishes saved document versions", async (t) => {
  const h = await harness(t);
  assert.equal(h.view, "rustOrmDesigner.design");
  assert.equal(h.providerOptions.supportsMultipleEditorsPerDocument, false);
  assert.equal(h.panel.webview.options.localResourceRoots.length, 1);
  assert.ok(
    h.panel.webview.options.localResourceRoots[0].fsPath.endsWith("media"),
  );
  assert.match(h.panel.webview.html, /Content-Security-Policy/);
  assert.ok(!h.panel.webview.html.includes("{{"));
  await h.panel.handle({ type: "ready" });
  const message = h.panel.messages.find(
    (message) => message.type === "document",
  );
  assert.equal(message.version, h.panel.document.version);
  assert.equal(h.panel.messages.at(-1).type, "idle");
});
test("native WorkspaceEdit is dirty, supports undo/redo, saves and reopens drafts", async (t) => {
  const h = await harness(t);
  const doc = structuredClone(h.panel.read().design);
  doc.tables.push({
    name: "draft_table",
    draft: true,
    columns: [{ name: "id", dataType: "bigint", nullable: true }],
  });
  await h.panel.handle({
    type: "edit",
    doc,
    version: h.panel.document.version,
  });
  assert.equal(h.panel.document.isDirty, true);
  assert.equal(
    D.parseDocument(await fs.readFile(h.panel.document.uri.fsPath, "utf8"))
      .design.tables.length,
    0,
  );
  await h.panel.handle({ type: "undo" });
  assert.equal(h.panel.read().design.tables.length, 0);
  await h.panel.handle({ type: "redo" });
  assert.equal(h.panel.read().design.tables[0].name, "draft_table");
  const identity = h.panel.read().projectId;
  await h.panel.handle({ type: "save" });
  assert.equal(h.panel.document.isDirty, false);
  await h.reopen();
  assert.equal(h.panel.read().projectId, identity);
  assert.equal(h.panel.read().design.tables[0].name, "draft_table");
});
test("legacy files upgrade through a dirty native edit without replacing disk before Save", async (t) => {
  const legacy = JSON.stringify(M.example());
  const h = await harness(t, legacy);
  assert.equal(h.panel.read().formatVersion, 2);
  assert.equal(h.panel.document.isDirty, true);
  assert.equal(await fs.readFile(h.panel.document.uri.fsPath, "utf8"), legacy);
  await h.panel.handle({ type: "save" });
  assert.equal(
    JSON.parse(await fs.readFile(h.panel.document.uri.fsPath, "utf8"))
      .formatVersion,
    2,
  );
});
test("stale webview edits and failed WorkspaceEdit preserve the current native document", async (t) => {
  const h = await harness(t);
  const initial = h.panel.document.getText();
  await h.panel.handle({
    type: "edit",
    doc: M.example(),
    version: h.panel.document.version - 1,
  });
  assert.equal(h.panel.document.getText(), initial);
  errorMatches(h.panel, /design file changed/);
  h.allowEdit = false;
  await h.panel.handle({
    type: "edit",
    doc: h.panel.read().design,
    version: h.panel.document.version,
  });
  assert.equal(h.panel.document.getText(), initial);
  errorMatches(h.panel, /could not update/);
  assert.equal(h.panel.messages.at(-1).type, "idle");
});
test("untrusted workspaces reject command and custom-editor resolution", async (t) => {
  const h = await harness(t);
  h.vscode.workspace.isTrusted = false;
  await assert.rejects(h.command(), /Trust this workspace/);
  await assert.rejects(h.openFile(h.panel.document.uri), /Workspace trust/);
  assert.equal(h.calls.length, 0);
});
test("busy connection rejects overlapping Save, ready preserves lock and cancellation unlocks", async (t) => {
  const h = await harness(t);
  const input = defer();
  h.inputs.push(input.promise);
  const operation = h.panel.handle({ type: "connect" });
  await tick();
  assert.equal(h.panel.messages.at(-1).type, "busy");
  await h.panel.handle({ type: "save" });
  assert.equal(h.panel.document.saveCount, 0);
  errorMatches(h.panel, /operation is still running/);
  await h.panel.handle({ type: "ready" });
  assert.equal(h.panel.messages.at(-1).type, "busy");
  input.resolve(undefined);
  await operation;
  assert.equal(h.panel.messages.at(-1).type, "idle");
  await h.panel.handle({ type: "save" });
  assert.equal(h.panel.document.saveCount, 1);
});
test("external native edits during inspect prevent overwriting the file", async (t) => {
  const h = await harness(t);
  const query = defer();
  const started = defer();
  h.cli.inspect = () => {
    started.resolve();
    return query.promise;
  };
  const operation = h.connect();
  await started.promise;
  const external = D.createDesign("public", true);
  h.panel.document.replace(D.serializeDocument(external));
  query.resolve({ stdout: JSON.stringify(live()), stderr: "" });
  await operation;
  assert.equal(h.panel.read().projectId, external.projectId);
  assert.equal(h.panel.read().design.tables.length, 2);
  errorMatches(h.panel, /design changed during this operation/);
  assert.equal(h.panel.messages.at(-1).type, "idle");
});
test("connection profiles use SecretStorage and safe subprocess arguments without leaking credentials", async (t) => {
  const h = await harness(t);
  await h.connect(true);
  assert.equal(h.savedSecrets.length, 1);
  assert.equal(
    h.savedSecrets[0].key,
    "connection:" + h.panel.read().connectionProfileId,
  );
  assert.equal(
    JSON.parse(h.savedSecrets[0].value).url,
    "postgres://user:private@localhost/fixture",
  );
  assert.ok(!h.panel.document.getText().includes("private"));
  assert.ok(!JSON.stringify(h.panel.messages).includes("private"));
  assert.equal(
    h.calls[0].options.env.DATABASE_URL,
    "postgres://user:private@localhost/fixture",
  );
  assert.ok(!h.calls[0].args.some((arg) => arg.includes("private")));
  h.folders.push([h.uri(path.join(h.root, "generated code"))]);
  h.picks.push("Generate safely (preserve changed files)");
  await h.panel.handle({ type: "generate" });
  const call = h.calls.at(-1);
  assert.equal(call.args[0], "generate");
  assert.ok(call.args.includes(path.join(h.root, "generated code")));
  assert.ok(!call.args.includes("--force"));
  assert.equal(call.options.shell, undefined);
  assert.equal(h.panel.read().generation.output, "generated code");
  h.cli.inspect = async () => {
    throw {
      stderr: "failed postgres://user:private@localhost/fixture",
      message: "failed",
    };
  };
  await h.panel.handle({ type: "refresh" });
  assert.ok(!JSON.stringify(h.panel.messages).includes("private"));
  errorMatches(h.panel, /connection redacted/);
});
test("command creates new durable files but opens an existing path without overwriting it", async (t) => {
  const h = await harness(t);
  const target = h.uri(path.join(h.root, "new.orm.json"));
  h.picks.push("New design", "PostgreSQL");
  h.inputs.push("public");
  h.saveUris.push(target);
  await h.command();
  const disk = await fs.readFile(target.fsPath, "utf8");
  assert.equal(D.parseDocument(disk).design.schema, "public");
  h.picks.push("Example design");
  h.inputs.push("other");
  h.saveUris.push(target);
  await h.command();
  assert.equal(await fs.readFile(target.fsPath, "utf8"), disk);
});
test("review saves an immutable bound plan and only planned status is invalidated by schema edits", async (t) => {
  const h = await planned(t);
  const pending = h.panel.read().pendingMigration;
  const planPath = path.join(h.root, pending.path);
  const plan = JSON.parse(await fs.readFile(planPath, "utf8"));
  assert.equal(plan.projectId, h.panel.read().projectId);
  assert.equal(plan.checksum, pending.checksum);
  assert.equal(h.panel.document.isDirty, false);
  assert.match(h.preview, /read-only preview/);
  await h.panel.handle({ type: "review" });
  assert.equal(
    h.calls.filter((call) => call.args[0] === "plan").length,
    1,
    "unchanged saved plan is reused",
  );
  const doc = structuredClone(h.panel.read().design);
  doc.tables[0].position = { x: 20, y: 30 };
  await h.panel.handle({
    type: "edit",
    doc,
    version: h.panel.document.version,
  });
  assert.equal(
    h.panel.read().pendingMigration.id,
    pending.id,
    "layout edits retain the plan",
  );
  doc.tables[0].columns.push({
    name: "later",
    dataType: "text",
    nullable: true,
    draft: true,
  });
  await h.panel.handle({
    type: "edit",
    doc,
    version: h.panel.document.version,
  });
  assert.equal(h.panel.read().pendingMigration, null);
  assert.equal(
    await fs.readFile(planPath, "utf8"),
    JSON.stringify(plan, null, 2) + "\n",
  );
});
test("Apply cancellation and failed recovery-record Save never execute database changes", async (t) => {
  const h = await planned(t);
  await h.panel.handle({ type: "apply" });
  assert.equal(h.panel.read().pendingMigration.status, "planned");
  assert.equal(h.calls.filter((call) => call.args[0] === "apply").length, 0);
  h.warnings.push("Apply migration");
  h.allowSave = false;
  await h.panel.handle({ type: "apply" });
  assert.equal(h.panel.read().pendingMigration.status, "attempted");
  assert.equal(h.calls.filter((call) => call.args[0] === "apply").length, 0);
  errorMatches(h.panel, /recovery record could not be saved/);
});
test("Apply persists attempted before subprocess, then records committed refresh failure", async (t) => {
  const h = await planned(t);
  h.warnings.push("Apply migration");
  h.cli.apply = async () => {
    const saved = D.parseDocument(
      await fs.readFile(h.panel.document.uri.fsPath, "utf8"),
    );
    assert.equal(saved.pendingMigration.status, "attempted");
    return {
      stdout: JSON.stringify({
        status: "applied",
        snapshot: null,
        refreshError: "temporary outage",
      }),
      stderr: "",
    };
  };
  await h.panel.handle({ type: "apply" });
  assert.equal(h.panel.read().pendingMigration.status, "committed");
  assert.equal(
    D.parseDocument(await fs.readFile(h.panel.document.uri.fsPath, "utf8"))
      .pendingMigration.status,
    "committed",
  );
  errorMatches(h.panel, /Migration committed; refresh failed/);
  await h.panel.handle({ type: "generate" });
  errorMatches(h.panel, /reconcile the previous Apply/);
  await h.panel.handle({ type: "review" });
  errorMatches(h.panel, /previous migration committed/);
});
test("uncertain Apply preserves attempted across save/reopen and refresh reconciles bound history", async (t) => {
  const h = await planned(t);
  const pending = h.panel.read().pendingMigration;
  h.cli.apply = async () => {
    throw Error("connection interrupted");
  };
  h.warnings.push("Apply migration");
  await h.panel.handle({ type: "apply" });
  assert.equal(h.panel.read().pendingMigration.status, "attempted");
  errorMatches(h.panel, /Apply did not finish cleanly/);
  await h.panel.handle({ type: "review" });
  errorMatches(h.panel, /previous Apply outcome is unresolved/);
  await h.reopen();
  assert.equal(h.panel.read().pendingMigration.status, "attempted");
  h.snapshot = applied();
  h.history = [{ id: pending.id, checksum: pending.checksum }];
  await h.panel.handle({ type: "refresh" });
  assert.equal(
    h.panel.read().pendingMigration,
    null,
    h.panel.errors().join("\n"),
  );
  assert.equal(
    h.panel.read().design.tables[0].columns.find((col) => col.name === "extra")
      .draft,
    undefined,
  );
  const historyCall = h.calls.findLast((call) => call.args[0] === "history");
  assert.ok(historyCall.args.includes("--plan"));
  assert.ok(historyCall.args.includes(pending.checksum));
});
test("negative bound history restores attempted to planned without discarding drafts", async (t) => {
  const h = await planned(t);
  const wrapper = h.panel.read();
  wrapper.pendingMigration.status = "attempted";
  h.panel.document.replace(D.serializeDocument(wrapper));
  await h.panel.handle({ type: "refresh" });
  assert.equal(h.panel.read().pendingMigration.status, "planned");
  assert.equal(h.panel.read().design.tables[0].columns.at(-1).draft, true);
});
test("committed recovery retains additions made afterward and rejects mismatched history", async (t) => {
  const h = await planned(t);
  const wrapper = h.panel.read();
  wrapper.pendingMigration.status = "committed";
  wrapper.design.tables[0].columns.push({
    name: "later",
    dataType: "text",
    nullable: true,
    draft: true,
  });
  h.panel.document.replace(D.serializeDocument(wrapper));
  h.snapshot = applied();
  await h.panel.handle({ type: "refresh" });
  assert.equal(h.panel.read().pendingMigration.status, "committed");
  errorMatches(h.panel, /no matching record/);
  h.history = [{ id: wrapper.pendingMigration.id, checksum: "wrong" }];
  await h.panel.handle({ type: "refresh" });
  errorMatches(h.panel, /checksum differs/);
  h.history[0].checksum = wrapper.pendingMigration.checksum;
  await h.panel.handle({ type: "refresh" });
  assert.equal(
    h.panel.read().pendingMigration,
    null,
    h.panel.errors().join("\n"),
  );
  assert.equal(
    h.panel.read().design.tables[0].columns.find((col) => col.name === "later")
      .draft,
    true,
  );
});
test("successful Apply refreshes baseline, clears plan and validates plan binding before subprocess", async (t) => {
  const h = await planned(t);
  const wrapper = h.panel.read();
  const planPath = path.join(h.root, wrapper.pendingMigration.path);
  const saved = JSON.parse(await fs.readFile(planPath, "utf8"));
  await fs.writeFile(
    planPath,
    JSON.stringify({ ...saved, checksum: "tampered" }),
  );
  h.warnings.push("Apply migration");
  await h.panel.handle({ type: "apply" });
  errorMatches(h.panel, /migration identity changed/);
  assert.equal(h.calls.filter((call) => call.args[0] === "apply").length, 0);
  await fs.writeFile(planPath, JSON.stringify(saved));
  h.appliedSnapshot = applied();
  await h.panel.handle({ type: "apply" });
  assert.equal(
    h.panel.read().pendingMigration,
    null,
    h.panel.errors().join("\n"),
  );
  assert.equal(h.panel.read().baseline.tables[0].columns.length, 2);
  assert.equal(h.panel.document.isDirty, false);
  assert.match(
    h.panel.messages.findLast((message) => message.type === "status").text,
    /Generate Rust is ready/,
  );
});
test("native edits during recovery-record Save abort Apply and preserve the attempted pointer", async (t) => {
  const h = await planned(t);
  const document = h.panel.document;
  const save = document.save.bind(document);
  document.save = async () => {
    const wrapper = h.panel.read();
    wrapper.design.tables[0].columns.push({
      name: "save_time_edit",
      dataType: "text",
      nullable: true,
      draft: true,
    });
    document.replace(D.serializeDocument(wrapper));
    return save();
  };
  h.warnings.push("Apply migration");
  await h.panel.handle({ type: "apply" });
  assert.equal(h.calls.filter((call) => call.args[0] === "apply").length, 0);
  assert.equal(h.panel.read().pendingMigration.status, "attempted");
  assert.equal(
    h.panel.read().design.tables[0].columns.at(-1).name,
    "save_time_edit",
  );
  errorMatches(h.panel, /changed while its recovery record was saving/);
});
test("native edits while Apply runs retain attempted recovery state and recover later additions", async (t) => {
  const h = await planned(t);
  const pending = h.panel.read().pendingMigration;
  const query = defer();
  const started = defer();
  h.cli.apply = () => {
    started.resolve();
    return query.promise;
  };
  h.warnings.push("Apply migration");
  const operation = h.panel.handle({ type: "apply" });
  await started.promise;
  const wrapper = h.panel.read();
  wrapper.design.tables[0].columns.push({
    name: "while_applying",
    dataType: "text",
    nullable: true,
    draft: true,
  });
  h.panel.document.replace(D.serializeDocument(wrapper));
  query.resolve({
    stdout: JSON.stringify({ status: "applied", snapshot: applied() }),
    stderr: "",
  });
  await operation;
  assert.equal(h.panel.read().pendingMigration.status, "attempted");
  errorMatches(h.panel, /Migration committed.*design file changed/);
  h.snapshot = applied();
  h.history = [{ id: pending.id, checksum: pending.checksum }];
  await h.panel.handle({ type: "refresh" });
  assert.equal(
    h.panel.read().pendingMigration,
    null,
    h.panel.errors().join("\n"),
  );
  assert.equal(
    h.panel.read().design.tables[0].columns.at(-1).name,
    "while_applying",
  );
  assert.equal(h.panel.read().design.tables[0].columns.at(-1).draft, true);
});
test("review reports a failed native Save instead of claiming its recovery pointer was saved", async (t) => {
  const h = await harness(t);
  await h.connect();
  await h.addDraft();
  h.allowSave = false;
  await h.review();
  errorMatches(h.panel, /recovery record was not saved/);
  assert.equal(h.panel.read().pendingMigration.status, "planned");
  assert.equal(h.panel.document.isDirty, true);
  const disk = D.parseDocument(
    await fs.readFile(h.panel.document.uri.fsPath, "utf8"),
  );
  assert.equal(disk.pendingMigration, null);
  assert.ok(
    !h.panel.messages.some(
      (message) =>
        message.type === "status" &&
        message.text.startsWith("Migration saved."),
    ),
  );
});
test("saved connection profiles restore private CA trust without storing session-only changes", async (t) => {
  const h = await harness(t);
  const profile = h.panel.read().connectionProfileId;
  h.secrets.set(
    "connection:" + profile,
    JSON.stringify({
      url: "postgres://saved:secret@localhost/fixture",
      ca: "/private/ca.pem",
    }),
  );
  h.inputs.push("postgres://saved:secret@localhost/fixture");
  h.picks.push("Use saved private CA", "Use for this session only");
  await h.panel.handle({ type: "connect" });
  assert.equal(
    h.prompts.find((prompt) => prompt.password)?.value,
    "postgres://saved:secret@localhost/fixture",
  );
  assert.ok(h.calls[0].args.includes("--ssl-root-cert"));
  assert.ok(h.calls[0].args.includes("/private/ca.pem"));
  assert.equal(h.savedSecrets.length, 0);
  assert.ok(!h.panel.document.getText().includes("secret"));
});
test("invalid live selection and cancelled force generation never invoke the CLI", async (t) => {
  const h = await harness(t);
  await h.connect();
  const count = h.calls.length;
  h.folders.push([h.uri(path.join(h.root, "generated"))]);
  h.picks.push("Force regeneration (replace changed managed files)");
  await h.panel.handle({ type: "generate" });
  assert.equal(h.calls.length, count);
  const wrapper = h.panel.read();
  wrapper.generation.tables = ["not_a_live_table"];
  h.panel.document.replace(D.serializeDocument(wrapper));
  await h.panel.handle({ type: "generate" });
  assert.equal(h.calls.length, count);
  errorMatches(h.panel, /Select at least one live table/);
});
test("native edits while Apply confirmation is open abort before the recovery update or subprocess", async (t) => {
  const h = await planned(t);
  const confirmation = defer();
  h.warnings.push(confirmation.promise);
  const prompted = defer();
  h.onWarning = () => prompted.resolve();
  const operation = h.panel.handle({ type: "apply" });
  await prompted.promise;
  const wrapper = h.panel.read();
  wrapper.design.tables[0].position = { x: 300, y: 100 };
  h.panel.document.replace(D.serializeDocument(wrapper));
  confirmation.resolve("Apply migration");
  await operation;
  assert.equal(h.panel.read().pendingMigration.status, "planned");
  assert.equal(h.calls.filter((call) => call.args[0] === "apply").length, 0);
  errorMatches(h.panel, /changed while confirmation was open/);
});

test("postcommit Save failure reports committed state and retains the on-disk recovery pointer", async (t) => {
  const h = await planned(t);
  h.warnings.push("Apply migration");
  h.cli.apply = async () => {
    h.allowSave = false;
    return {
      stdout: JSON.stringify({ status: "applied", snapshot: applied() }),
      stderr: "",
    };
  };
  await h.panel.handle({ type: "apply" });
  errorMatches(
    h.panel,
    /Migration committed.*refreshed design could not be saved/,
  );
  assert.equal(h.panel.document.isDirty, true);
  const disk = D.parseDocument(
    await fs.readFile(h.panel.document.uri.fsPath, "utf8"),
  );
  assert.equal(disk.pendingMigration.status, "attempted");
  assert.ok(
    !h.panel.messages.some(
      (m) => m.type === "status" && m.text.includes("Generate Rust is ready"),
    ),
  );
});

test("Rust preview uses the CLI in a disposable directory and opens immutable source", async (t) => {
  const h = await harness(t);
  await h.connect();
  const before = h.panel.document.getText();
  let temp;
  h.cli.generate = async ({ args }) => {
    temp = args[args.indexOf("--output") + 1];
    await fs.writeFile(
      path.join(temp, "accounts.rs"),
      "pub struct Accounts { pub id: i64 }\n",
    );
    await fs.writeFile(path.join(temp, "accounts_crud.rs"), "// exact CRUD\n");
    return { stdout: "generated", stderr: "" };
  };
  await h.panel.handle({ type: "preview" });
  const code = h.panel.messages.findLast((m) => m.type === "code");
  assert.equal(code.files.length, 2, h.panel.errors().join("\n"));
  assert.equal(code.files[0].contents, "pub struct Accounts { pub id: i64 }\n");
  assert.ok(h.calls.at(-1).args.includes("--table"));
  assert.equal(h.panel.document.getText(), before);
  await assert.rejects(fs.stat(temp), { code: "ENOENT" });
  await h.panel.handle({
    type: "open-code",
    name: "accounts.rs",
    version: h.panel.document.version,
  });
  assert.equal(h.preview, code.files[0].contents);
  await h.panel.handle({
    type: "open-code",
    name: "../../secret",
    version: h.panel.document.version,
  });
  errorMatches(h.panel, /preview is stale/);
  h.panel.document.replace(h.panel.document.getText());
  await h.panel.handle({
    type: "open-code",
    name: "accounts.rs",
    version: h.panel.document.version,
  });
  errorMatches(h.panel, /preview is stale/);
});

test("failed or stale Rust previews clean temporary output and never publish source", async (t) => {
  const h = await harness(t);
  await h.connect();
  let temp;
  h.cli.generate = async ({ args }) => {
    temp = args[args.indexOf("--output") + 1];
    throw Error("unsupported numeric precision");
  };
  await h.panel.handle({ type: "preview" });
  errorMatches(h.panel, /unsupported numeric precision/);
  await assert.rejects(fs.stat(temp), { code: "ENOENT" });
  h.cli.generate = async ({ args }) => {
    temp = args[args.indexOf("--output") + 1];
    await fs.writeFile(
      path.join(temp, "accounts.rs"),
      "pub struct Accounts;\n",
    );
    h.panel.document.replace(h.panel.document.getText());
    return { stdout: "generated", stderr: "" };
  };
  await h.panel.handle({ type: "preview" });
  errorMatches(h.panel, /changed during Rust preview/);
  assert.ok(!h.panel.messages.some((m) => m.type === "code"));
  await assert.rejects(fs.stat(temp), { code: "ENOENT" });
});

test("non-PostgreSQL designs connect through their provider and reject all PostgreSQL execution paths", async (t) => {
  const P = require("../src/providers");
  const original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  const h = await harness(t, D.createDesign("main", false, "sqlite"));
  const snapshot = P.documentFor("sqlite", "main", [
    { kind: "table", name: "items" },
    {
      kind: "column",
      table: "items",
      name: "id",
      type: "INTEGER",
      nullable: false,
    },
  ]);
  P.inspect = async (profile, schema) => {
    assert.equal(profile.provider, "sqlite");
    assert.equal(schema, "main");
    return snapshot;
  };
  h.folders.push([h.uri(path.join(h.root, "demo.sqlite"))]);
  h.picks.push("Use for this session only");
  await h.panel.handle({ type: "connect" });
  assert.equal(h.panel.read().provider, "sqlite");
  assert.equal(h.panel.read().baseline.tables[0].name, "items");
  assert.equal(h.calls.length, 0);
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "document").capabilities
      .editable,
    false,
  );
  for (const type of ["review", "apply", "history"])
    await h.panel.handle({ type });
  errorMatches(h.panel, /read-only catalog exploration/);
  assert.equal(h.calls.length, 0);
  const changed = structuredClone(h.panel.read().design);
  changed.tables[0].position = { x: 50, y: 80 };
  await h.panel.handle({
    type: "edit",
    doc: changed,
    version: h.panel.document.version,
  });
  await h.panel.handle({ type: "save" });
  await h.reopen();
  assert.equal(h.panel.read().design.tables[0].position.x, 50);
});

test("vector providers prompt for masked API credentials and retain them only in SecretStorage", async (t) => {
  const P = require("../src/providers");
  const original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  for (const id of ["pinecone", "qdrant", "weaviate", "milvus"]) {
    const h = await harness(t, D.createDesign("scope", false, id));
    P.inspect = async (profile, schema) => {
      assert.equal(profile.provider, id);
      assert.equal(profile.token, "private-vector-token");
      return P.documentFor(id, schema, [
        { kind: "table", name: "articles" },
        {
          kind: "column",
          table: "articles",
          name: "Dimensions",
          type: "8",
          nullable: false,
        },
      ]);
    };
    h.inputs.push("https://vectors.example", "private-vector-token");
    h.picks.push("Remember in VS Code secret storage");
    await h.panel.handle({ type: "connect" });
    assert.equal(
      h.panel.read().baseline.tables[0].name,
      "articles",
      h.panel.errors().join("\n"),
    );
    assert.ok(h.prompts.some((prompt) => prompt.password));
    assert.equal(
      JSON.parse(h.savedSecrets[0].value).token,
      "private-vector-token",
    );
    assert.ok(!h.panel.document.getText().includes("private-vector-token"));
    assert.ok(
      !JSON.stringify(h.panel.messages).includes("private-vector-token"),
    );
    assert.equal(
      h.calls.length,
      0,
      "vector metadata never goes through the PostgreSQL CLI",
    );
    await h.panel.handle({ type: "apply" });
    errorMatches(h.panel, /read-only/);
  }
});

test("existing vector editors recheck workspace trust before contacting a server", async (t) => {
  const P = require("../src/providers");
  const original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  const h = await harness(t, D.createDesign("scope", false, "pinecone"));
  let inspected = false;
  P.inspect = async () => {
    inspected = true;
    throw Error("unexpected server request");
  };
  h.inputs.push("https://api.pinecone.io", "fixture-token");
  h.vscode.workspace.isTrusted = false;
  await h.panel.handle({ type: "connect" });
  errorMatches(h.panel, /Workspace trust/);
  assert.equal(inspected, false);
});

test("the bundled user guide opens through the native Markdown preview command", async (t) => {
  const h = await harness(t);
  await h.vscode.commands.executeCommand("rustOrmDesigner.help");
  assert.ok(h.helpUri.fsPath.endsWith(path.join("guides", "index.md")));
  assert.ok(h.helpUri.fsPath.startsWith(path.resolve(__dirname, "..")));
});

test("typed models refresh live metadata and use credential-free offline requests with safe/check/force", async (t) => {
  const P = require("../src/providers");
  const original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  const h = await harness(t, D.createDesign("main", false, "sqlite"));
  let revision = 0;
  P.inspect = async () => {
    revision++;
    return P.documentFor("sqlite", "main", [
      { kind: "table", name: "items" },
      {
        kind: "column",
        table: "items",
        name: revision === 1 ? "old" : "fresh",
        type: "INTEGER",
        nullable: false,
      },
    ]);
  };
  h.folders.push([h.uri(path.join(h.root, "demo.sqlite"))]);
  h.picks.push("Use for this session only");
  await h.panel.handle({ type: "connect" });
  assert.deepEqual(h.panel.read().generation.tables, ["items"]);
  const requests = [];
  h.cli.models = async ({ args, options }) => {
    assert.equal(options.env.DATABASE_URL, "");
    assert.ok(!args.includes("--ssl-root-cert"));
    const requestPath = args[args.indexOf("--request") + 1];
    const request = JSON.parse(await fs.readFile(requestPath, "utf8"));
    assert.equal(request.provider, "sqlite");
    assert.equal(request.tables[0].columns[0].name, "fresh");
    assert.ok(!JSON.stringify(request).includes("demo.sqlite"));
    requests.push(requestPath);
    const out = args[args.indexOf("--output") + 1];
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(
      path.join(out, "items.rs"),
      "pub struct Items { pub fresh: i64 }\n",
    );
    return { stdout: "Generated models." };
  };
  await h.panel.handle({ type: "preview" });
  assert.equal(h.panel.errors().length, 0, h.panel.errors().join("\n"));
  const code = h.panel.messages.findLast((message) => message.type === "code");
  assert.match(code.files[0].contents, /fresh/);
  await h.panel.handle({
    type: "open-code",
    name: "items.rs",
    version: h.panel.document.version,
  });
  assert.match(h.preview, /fresh/);
  for (const mode of [
    "Generate safely (preserve changed files)",
    "Check output without writing",
    "Force regeneration (replace changed managed files)",
  ]) {
    h.folders.push([h.uri(path.join(h.root, "out"))]);
    h.picks.push(mode);
    if (mode.startsWith("Force")) h.warnings.push("Regenerate");
    await h.panel.handle({ type: "generate" });
  }
  assert.ok(h.calls.some((call) => call.args.includes("--check")));
  assert.ok(h.calls.some((call) => call.args.includes("--force")));
  for (const file of requests)
    await assert.rejects(fs.stat(file), { code: "ENOENT" });
  assert.ok(!h.calls.some((call) => call.args[0] === "generate"));
  assert.equal(h.panel.errors().length, 0, h.panel.errors().join("\n"));
});

test("typed model metadata refresh preserves concurrent native edits and never starts generation", async (t) => {
  const P = require("../src/providers"),
    original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  const h = await harness(t, D.createDesign("main", false, "sqlite"));
  const snapshot = P.documentFor("sqlite", "main", [
    { kind: "table", name: "items" },
    {
      kind: "column",
      table: "items",
      name: "id",
      type: "INTEGER",
      nullable: false,
    },
  ]);
  P.inspect = async () => snapshot;
  h.folders.push([h.uri(path.join(h.root, "demo.sqlite"))]);
  h.picks.push("Use for this session only");
  await h.panel.handle({ type: "connect" });
  P.inspect = async () => {
    const next = h.panel.read();
    next.design.tables[0].position = { x: 777, y: 88 };
    h.panel.document.replace(D.serializeDocument(next));
    return snapshot;
  };
  await h.panel.handle({ type: "preview" });
  errorMatches(h.panel, /changed during this operation/);
  assert.equal(h.panel.read().design.tables[0].position.x, 777);
  assert.equal(h.calls.length, 0);
});

test("row previews are ephemeral, use bound schema/table arguments, and hide server details", async (t) => {
  const h = await harness(t);
  await h.connect();
  const version = h.panel.document.version,
    text = h.panel.document.getText();
  h.cli.sample = async ({ args }) => {
    assert.deepEqual(
      [...args],
      ["sample", "--schema", "public", "--table", "accounts"],
    );
    return {
      stdout: JSON.stringify({
        columns: ["id", "note"],
        rows: [["1", "<script>private row</script>"]],
        note: "10 maximum",
      }),
    };
  };
  await h.panel.handle({
    type: "sample",
    table: "accounts",
    version,
    requestId: 7,
  });
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "data").data.rows[0][1],
    "<script>private row</script>",
  );
  assert.equal(h.panel.document.getText(), text);
  assert.equal(h.panel.document.version, version);
  h.cli.sample = async () => {
    throw Error("password=secret; private row");
  };
  await h.panel.handle({
    type: "sample",
    table: "accounts",
    version,
    requestId: 8,
  });
  const error = h.panel.messages.findLast((m) => m.type === "data").error;
  assert.match(error, /SELECT/);
  assert.ok(!error.includes("secret"));
  assert.ok(!error.includes("private row"));
  const before = h.calls.length;
  await h.panel.handle({
    type: "sample",
    table: "missing",
    version,
    requestId: 9,
  });
  assert.equal(h.calls.length, before);
});

test("rapid selections coalesce row reads and suppress stale results", async (t) => {
  const h = await harness(t);
  await h.connect();
  const version = h.panel.document.version;
  const pending = defer();
  let calls = 0;
  h.cli.sample = async () => {
    calls++;
    if (calls === 1) await pending.promise;
    return { stdout: JSON.stringify({ columns: ["id"], rows: [["1"]] }) };
  };
  const first = h.panel.handle({
    type: "sample",
    table: "accounts",
    version,
    requestId: 1,
  });
  await tick();
  await h.panel.handle({
    type: "sample",
    table: "accounts",
    version,
    requestId: 2,
  });
  await h.panel.handle({
    type: "sample",
    table: "accounts",
    version,
    requestId: 3,
  });
  pending.resolve();
  await first;
  assert.equal(calls, 2);
  assert.deepEqual(
    h.panel.messages.filter((m) => m.type === "data").map((m) => m.requestId),
    [3],
  );
});

test("non-PostgreSQL CRUD preview requests contain verified primary-key order and no connection credentials", async (t) => {
  const P = require("../src/providers"),
    original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  const h = await harness(t, D.createDesign("main", false, "sqlite"));
  const snapshot = P.documentFor("sqlite", "main", [
    { kind: "table", name: "items" },
    {
      kind: "column",
      table: "items",
      name: "id",
      type: "INTEGER",
      nullable: false,
    },
    {
      kind: "key",
      table: "items",
      name: "PRIMARY",
      column: "id",
      primary: true,
    },
  ]);
  P.inspect = async () => snapshot;
  h.folders.push([h.uri(path.join(h.root, "demo.sqlite"))]);
  h.picks.push("Use for this session only");
  await h.panel.handle({ type: "connect" });
  h.cli.models = async ({ args, options }) => {
    const request = JSON.parse(
      await fs.readFile(args[args.indexOf("--request") + 1], "utf8"),
    );
    assert.equal(request.crud, true);
    assert.deepEqual(request.tables[0].primaryKey, ["id"]);
    assert.equal(options.env.DATABASE_URL, "");
    const out = args[args.indexOf("--output") + 1];
    await fs.writeFile(path.join(out, "items_crud.rs"), "pub fn create() {}\n");
    return { stdout: "generated" };
  };
  await h.panel.handle({ type: "preview", crud: true });
  assert.equal(h.panel.errors().length, 0, h.panel.errors().join("\n"));
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "code").files[0].name,
    "items_crud.rs",
  );
});

test("diagram save, reopen and undo retain a saved migration", async (t) => {
  const h = await planned(t),
    before = h.panel.read();
  const diagrams = [
    ...structuredClone(before.diagrams),
    {
      id: "billing",
      name: "Billing",
      tables: ["accounts"],
      positions: { accounts: { x: 700, y: 30 } },
    },
  ];
  await h.panel.handle({
    type: "edit",
    doc: before.design,
    diagrams,
    activeDiagram: "billing",
    version: h.panel.document.version,
  });
  assert.deepEqual(h.panel.read().pendingMigration, before.pendingMigration);
  await h.panel.handle({ type: "save" });
  await h.reopen();
  assert.deepEqual(h.panel.read().diagrams, diagrams);
  await h.panel.handle({
    type: "edit",
    doc: h.panel.read().design,
    diagrams: before.diagrams,
    activeDiagram: "all",
    version: h.panel.document.version,
  });
  await h.panel.handle({ type: "undo" });
  assert.equal(h.panel.read().activeDiagram, "billing");
});
test("comparison and metadata exports preserve the design and migration", async (t) => {
  const h = await planned(t),
    before = D.serializeDocument(h.panel.read());
  await h.panel.handle({ type: "compare", source: "live" });
  assert.ok(
    h.panel.messages
      .findLast((m) => m.type === "comparison")
      .report.differences.some((d) => d.status === "Missing in target"),
  );
  const html = h.uri(path.join(h.root, "schema.html"));
  h.saveUris.push(html);
  await h.panel.handle({ type: "export", format: "html" });
  assert.ok((await fs.readFile(html.fsPath, "utf8")).includes("<svg"));
  const report = h.uri(path.join(h.root, "comparison.md"));
  h.saveUris.push(report);
  await h.panel.handle({ type: "exportComparison" });
  assert.ok(
    (await fs.readFile(report.fsPath, "utf8")).includes("Missing in target"),
  );
  assert.equal(D.serializeDocument(h.panel.read()), before);
  h.saveUris.push(h.panel.document.uri);
  await h.panel.handle({ type: "export", format: "html" });
  assert.equal(await fs.readFile(h.panel.document.uri.fsPath, "utf8"), before);
});
test("query requests are temporary and CSV becomes stale after edits", async (t) => {
  const h = await harness(t);
  await h.connect();
  h.cli.query = async ({ args }) => {
    assert.equal(
      JSON.parse(await fs.readFile(args[2], "utf8")).table,
      "accounts",
    );
    return {
      stdout: JSON.stringify({
        columns: ["id"],
        rows: [["17"]],
        sql: "SELECT id FROM accounts LIMIT 2",
        note: "read-only",
      }),
    };
  };
  await h.panel.handle({
    type: "query",
    request: {
      schema: "public",
      table: "accounts",
      columns: ["id"],
      orderBy: null,
      descending: false,
      limit: 2,
      filter: null,
    },
  });
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "query").data.rows[0][0],
    "17",
  );
  assert.ok(!D.serializeDocument(h.panel.read()).includes('"rows"'));
  const uri = h.uri(path.join(h.root, "rows.csv"));
  h.saveUris.push(uri);
  await h.panel.handle({ type: "queryCsv" });
  assert.ok((await fs.readFile(uri.fsPath, "utf8")).includes('"17"'));
  await h.addDraft();
  await h.panel.handle({ type: "queryCsv" });
  errorMatches(h.panel, /Run a query against the current design/);
});

test("existing SQL editors reject queries and discard cached results after workspace trust is revoked", async (t) => {
  const P = require("../src/providers");
  const { inspect, query } = P;
  t.after(() => Object.assign(P, { inspect, query }));
  const h = await harness(t, D.createDesign("main", false, "sqlite"));
  P.inspect = async () =>
    P.documentFor("sqlite", "main", [
      { kind: "table", name: "items" },
      {
        kind: "column",
        table: "items",
        name: "id",
        type: "INTEGER",
        nullable: false,
      },
    ]);
  h.folders.push([h.uri(path.join(h.root, "demo.sqlite"))]);
  h.picks.push("Use for this session only");
  await h.panel.handle({ type: "connect" });
  let queries = 0;
  P.query = async () => {
    queries++;
    return { columns: ["id"], rows: [["17"]] };
  };
  const message = {
    type: "query",
    request: {
      schema: "main",
      table: "items",
      columns: ["id"],
      limit: 1,
      descending: false,
    },
  };
  await h.panel.handle(message);
  assert.equal(queries, 1);
  assert.equal(h.panel.messages.filter((m) => m.type === "query").length, 1);
  h.vscode.workspace.isTrusted = false;
  await h.panel.handle(message);
  errorMatches(h.panel, /Workspace trust is required/);
  assert.equal(queries, 1, "revoked trust must prevent database access");
  assert.equal(h.panel.messages.filter((m) => m.type === "query").length, 1);
  await h.panel.handle({ type: "queryCsv" });
  errorMatches(h.panel, /Run a query against the current design/);
});

test("documentation export replaces a linked destination without overwriting its original file", async (t) => {
  const h = await planned(t);
  const original = await fs.readFile(h.panel.document.uri.fsPath, "utf8");
  const alias = h.uri(path.join(h.root, "alias.html"));
  await fs.link(h.panel.document.uri.fsPath, alias.fsPath);
  h.saveUris.push(alias);
  await h.panel.handle({ type: "export", format: "html" });
  assert.equal(
    await fs.readFile(h.panel.document.uri.fsPath, "utf8"),
    original,
  );
  assert.match(await fs.readFile(alias.fsPath, "utf8"), /<!doctype html>/);
});
test("CSV export rejects a design changed while its save dialog was open", async (t) => {
  const h = await harness(t);
  await h.connect();
  h.cli.query = async () => ({
    stdout: JSON.stringify({ columns: ["id"], rows: [["17"]] }),
  });
  await h.panel.handle({
    type: "query",
    request: {
      schema: "public",
      table: "accounts",
      columns: ["id"],
      limit: 1,
      descending: false,
    },
  });
  const target = h.uri(path.join(h.root, "stale.csv"));
  h.vscode.window.showSaveDialog = async () => {
    const next = h.panel.read();
    next.generation.output = "changed-during-save";
    h.panel.document.replace(D.serializeDocument(next));
    return target;
  };
  await h.panel.handle({ type: "queryCsv" });
  await assert.rejects(fs.access(target.fsPath));
  errorMatches(h.panel, /changed|Run a query/);
});
test("comparison with a missing live schema reports missing tables", async (t) => {
  const h = await harness(t);
  await h.connect();
  h.cli.inspect = async () => ({ stdout: "null" });
  await h.panel.handle({ type: "compare", source: "live" });
  const report = h.panel.messages.findLast(
    (message) => message.type === "comparison",
  )?.report;
  assert.ok(
    report?.differences.some(
      (entry) => entry.kind === "Table" && entry.status === "Missing in target",
    ),
  );
});

test("cancelling a query waits for cleanup, discards late results and permits retry", async (t) => {
  const h = await harness(t);
  await h.connect();
  const started = defer(),
    finished = defer();
  let requestFile;
  h.cli.query = async ({ args, options }) => {
    requestFile = args[2];
    started.resolve(options.signal);
    await finished.promise;
    return { stdout: JSON.stringify({ columns: ["id"], rows: [["late"]] }) };
  };
  const message = {
    type: "query",
    request: {
      schema: "public",
      table: "accounts",
      columns: ["id"],
      limit: 1,
      descending: false,
    },
  };
  const running = h.panel.handle(message);
  const signal = await started.promise;
  await h.panel.handle({ type: "cancel" });
  assert.equal(signal.aborted, true);
  await h.panel.handle({ type: "save" });
  errorMatches(h.panel, /Another operation/);
  finished.resolve();
  await running;
  await assert.rejects(fs.access(requestFile));
  assert.equal(
    h.panel.messages.some((m) => m.type === "query"),
    false,
  );
  assert.match(
    h.panel.messages.findLast((m) => m.type === "status").text,
    /cancelled/,
  );
  assert.equal(h.panel.messages.at(-1).type, "idle");
  h.cli.query = async () => ({
    stdout: JSON.stringify({ columns: ["id"], rows: [["fresh"]] }),
  });
  await h.panel.handle(message);
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "query").data.rows[0][0],
    "fresh",
  );
});

test("cancelled provider refresh preserves the document even when an adapter returns late", async (t) => {
  const P = require("../src/providers"),
    original = P.inspect;
  t.after(() => {
    P.inspect = original;
  });
  const h = await harness(t, D.createDesign("main", false, "sqlite"));
  const started = defer(),
    finished = defer();
  P.inspect = async (_profile, _schema, _clients, services) => {
    started.resolve(services.signal);
    await finished.promise;
    return P.documentFor("sqlite", "main", [{ kind: "table", name: "late" }]);
  };
  const before = h.panel.document.getText();
  h.folders.push([h.uri(path.join(h.root, "demo.sqlite"))]);
  const running = h.panel.handle({ type: "connect" });
  const signal = await started.promise;
  await h.panel.handle({ type: "cancel" });
  finished.resolve();
  await running;
  assert.equal(signal.aborted, true);
  assert.equal(h.panel.document.getText(), before);
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "document").live,
    false,
  );
});

test("editor disposal aborts its active read", async (t) => {
  const h = await harness(t);
  await h.connect();
  const started = defer();
  h.cli.history = async ({ options }) => {
    started.resolve(options.signal);
    await new Promise((resolve) =>
      options.signal.addEventListener("abort", resolve, { once: true }),
    );
    options.signal.throwIfAborted();
  };
  const running = h.panel.handle({ type: "history" });
  const signal = await started.promise;
  h.panel.dispose();
  const count = h.panel.messages.length;
  await running;
  assert.equal(signal.aborted, true);
  assert.equal(
    h.panel.messages.length,
    count,
    "disposed editors receive no late messages",
  );
});

test("Apply and managed generation writes cannot be interrupted by Cancel", async (t) => {
  const h = await planned(t);
  const started = defer(),
    finished = defer();
  h.warnings.push("Apply migration");
  h.cli.apply = async ({ options }) => {
    assert.equal(options.signal, undefined);
    started.resolve();
    await finished.promise;
    return {
      stdout: JSON.stringify({ status: "applied", snapshot: applied() }),
    };
  };
  const running = h.panel.handle({ type: "apply" });
  await started.promise;
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "busy").cancellable,
    false,
  );
  await h.panel.handle({ type: "cancel" });
  finished.resolve();
  await running;
  assert.equal(h.panel.read().pendingMigration, null);
  const output = path.join(h.root, "src/db");
  h.folders.push([h.uri(output)]);
  h.picks.push("Generate safely (preserve changed files)");
  h.cli.generate = async ({ options }) => {
    assert.equal(options.signal, undefined);
    await h.panel.handle({ type: "cancel" });
    return { stdout: "Generated Rust" };
  };
  await h.panel.handle({ type: "generate" });
  assert.equal(
    h.panel.messages.findLast((m) => m.type === "generated").output,
    output,
  );
  await h.panel.handle({ type: "setup-code" });
  assert.match(h.preview, /tokio-postgres/);
  assert.match(h.preview, /No rust_orm_gen runtime dependency/);
  assert.ok(!h.preview.includes("private@localhost"));
});

test("Cargo checks require consent, use a native task and support cancellation and retry", async (t) => {
  const h = await harness(t);
  const manifest = path.join(h.root, "Cargo.toml");
  await fs.writeFile(manifest, '[package]\nname="fixture"\nversion="0.0.0"\n');
  h.folders.push([h.uri(manifest)]);
  await h.panel.handle({ type: "check-project" });
  assert.equal(h.tasks.length, 0, "declining consent must not execute Cargo");
  const started = defer();
  h.onTask = started.resolve;
  h.folders.push([h.uri(manifest)]);
  h.warnings.push("Run Cargo check");
  const running = h.panel.handle({ type: "check-project" });
  const execution = await started.promise;
  await tick();
  assert.equal(execution.task.execution.process, "cargo");
  assert.deepEqual(Array.from(execution.task.execution.args), [
    "check",
    "--all-targets",
    "--manifest-path",
    manifest,
  ]);
  assert.equal(execution.task.execution.options.env.DATABASE_URL, "");
  await h.panel.handle({ type: "cancel" });
  await running;
  assert.equal(execution.terminated, true);
  assert.match(
    h.panel.messages.findLast((m) => m.type === "status").text,
    /cancelled/,
  );
  h.onTask = (task) => queueMicrotask(() => h.finishTask(task, 1));
  h.folders.push([h.uri(manifest)]);
  h.warnings.push("Run Cargo check");
  await h.panel.handle({ type: "check-project" });
  errorMatches(h.panel, /Cargo check failed/);
  h.onTask = (task) => queueMicrotask(() => h.finishTask(task, 0));
  h.folders.push([h.uri(manifest)]);
  h.warnings.push("Run Cargo check");
  await h.panel.handle({ type: "check-project" });
  assert.match(
    h.panel.messages.findLast((m) => m.type === "status").text,
    /Cargo check passed/,
  );
  h.vscode.workspace.isTrusted = false;
  const count = h.tasks.length;
  await h.panel.handle({ type: "check-project" });
  errorMatches(h.panel, /Workspace trust/);
  assert.equal(h.tasks.length, count);
});

test("Cargo checking waits for task cleanup and preserves the process exit code", async (t) => {
  const h = await harness(t);
  const manifest = path.join(h.root, "Cargo.toml");
  await fs.writeFile(manifest, '[package]\nname="fixture"\nversion="0.0.0"\n');
  const started = defer();
  h.onTask = started.resolve;
  h.folders.push([h.uri(manifest)]);
  h.warnings.push("Run Cargo check");
  const running = h.panel.handle({ type: "check-project" });
  const execution = await started.promise;
  await tick();
  h.endTaskProcess(execution, 0);
  await tick();
  assert.equal(h.panel.messages.at(-1).type, "busy");
  h.endTask(execution);
  await running;
  assert.match(
    h.panel.messages.findLast((m) => m.type === "status").text,
    /Cargo check passed/,
  );
});

test("Cargo checks reject loose-file contexts and preserve an existing task owned by another editor", async (t) => {
  const h = await harness(t);
  const manifest = path.join(h.root, "Cargo.toml");
  await fs.writeFile(manifest, '[package]\nname="fixture"\nversion="0.0.0"\n');
  const folders = h.vscode.workspace.workspaceFolders;
  h.vscode.workspace.workspaceFolders = [];
  h.folders.push([h.uri(manifest)]);
  h.warnings.push("Run Cargo check");
  await h.panel.handle({ type: "check-project" });
  errorMatches(h.panel, /Open your Cargo project folder/);
  assert.equal(h.tasks.length, 0);
  h.vscode.workspace.workspaceFolders = folders;
  let terminated = false;
  h.vscode.tasks.taskExecutions = [
    {
      task: { source: "Rust ORM", execution: { args: [manifest] } },
      terminate: () => {
        terminated = true;
      },
    },
  ];
  h.folders.push([h.uri(manifest)]);
  h.warnings.push("Run Cargo check");
  await h.panel.handle({ type: "check-project" });
  errorMatches(h.panel, /already running/);
  await h.panel.handle({ type: "cancel" });
  assert.equal(h.tasks.length, 0);
  assert.equal(terminated, false);
});

test("a row preview queued during the previous read's cleanup still runs", async (t) => {
  const h = await harness(t);
  await h.connect();
  h.cli.sample = async () => ({
    stdout: JSON.stringify({ columns: ["id"], rows: [["17"]] }),
  });
  const original = h.panel.webview.postMessage;
  let next;
  h.panel.webview.postMessage = async (message) => {
    const result = await original(message);
    if (message.type === "sampling" && !message.running && !next) {
      next = h.panel.handle({
        type: "sample",
        table: "accounts",
        version: h.panel.document.version,
        requestId: 2,
      });
    }
    return result;
  };
  await h.panel.handle({
    type: "sample",
    table: "accounts",
    version: h.panel.document.version,
    requestId: 1,
  });
  await next;
  assert.equal(h.calls.filter((call) => call.args[0] === "sample").length, 2);
  assert.equal(
    h.panel.messages.findLast((message) => message.type === "data").requestId,
    2,
  );
});
