"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");
const D = require("../src/design-document");
const CargoCheck = require("../src/cargo-check");
const RustSetup = require("../src/rust-setup");
const { DesignerEditor, VIEW } = require("../src/extension");
exports.run = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "orm-editor-host-"));
  const uri = vscode.Uri.file(path.join(root, "native.orm.json"));
  const original = DesignerEditor.prototype.resolveCustomTextEditor;
  let finish;
  const resolved = new Promise((resolve) => {
    finish = resolve;
  });
  DesignerEditor.prototype.resolveCustomTextEditor = async function (
    document,
    panel,
  ) {
    await original.call(this, document, panel);
    finish({ document, panel });
  };
  try {
    const extension = vscode.extensions.getExtension(
      "TavruOS.rust-orm-designer",
    );
    assert.ok(extension, "extension registered");
    await extension.activate();
    assert.ok(
      (await vscode.commands.getCommands()).includes("rustOrmDesigner.open"),
    );
    assert.ok(
      extension.packageJSON.contributes.customEditors.some(
        (editor) => editor.viewType === VIEW,
      ),
    );
    await fs.writeFile(
      uri.fsPath,
      D.serializeDocument(D.createDesign("public", true)),
    );
    await vscode.commands.executeCommand("vscode.openWith", uri, VIEW);
    const { document, panel } = await resolved;
    assert.equal(document.uri.toString(), uri.toString());
    assert.ok(panel.webview.html.includes("Content-Security-Policy"));
    assert.ok(!panel.webview.html.includes("{{"));
    assert.equal(panel.webview.options.localResourceRoots.length, 1);
    assert.ok(
      panel.webview.options.localResourceRoots[0].path.endsWith("/media"),
    );
    const wrapper = D.parseDocument(document.getText());
    wrapper.design.tables[0].position = { x: 120, y: 80 };
    wrapper.diagrams.push({
      id: "billing",
      name: "Billing",
      tables: ["customers"],
      positions: { customers: { x: 120, y: 80 } },
    });
    wrapper.activeDiagram = "billing";
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      uri,
      new vscode.Range(0, 0, document.lineCount, 0),
      D.serializeDocument(wrapper),
    );
    assert.equal(await vscode.workspace.applyEdit(edit), true);
    assert.equal(
      document.isDirty,
      true,
      "custom editor uses native dirty tracking",
    );
    assert.equal(await document.save(), true);
    assert.equal(document.isDirty, false);
    assert.deepEqual(
      D.parseDocument(await fs.readFile(uri.fsPath, "utf8")).design.tables[0]
        .position,
      { x: 120, y: 80 },
    );
    assert.equal(
      D.parseDocument(await fs.readFile(uri.fsPath, "utf8")).activeDiagram,
      "billing",
    );
    panel.dispose();
    await vscode.commands.executeCommand("vscode.openWith", uri, VIEW);
    assert.deepEqual(
      D.parseDocument((await vscode.workspace.openTextDocument(uri)).getText())
        .design.tables[0].position,
      { x: 120, y: 80 },
    );
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    assert.ok(
      (await vscode.commands.getCommands()).includes("rustOrmDesigner.help"),
    );
    await vscode.commands.executeCommand("rustOrmDesigner.help");
    const markdownPreview = () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .some((tab) =>
          String(tab.input?.viewType || "")
            .toLowerCase()
            .includes("markdown"),
        );
    for (let attempt = 0; attempt < 50 && !markdownPreview(); attempt++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(
      markdownPreview(),
      "bundled Markdown guide preview opens: " +
        JSON.stringify(
          vscode.window.tabGroups.all
            .flatMap((group) => group.tabs)
            .map((tab) => ({
              label: tab.label,
              viewType: tab.input?.viewType,
            })),
        ),
    );
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    const project = path.join(root, "cargo-fixture");
    await fs.mkdir(path.join(project, "src", "db"), { recursive: true });
    const manifest = path.join(project, "Cargo.toml");
    await fs.writeFile(
      manifest,
      '[package]\nname="orm_native_check"\nversion="0.0.0"\nedition="2021"\n',
    );
    await fs.writeFile(
      path.join(project, "src", "db", "mod.rs"),
      "pub struct Item { pub id: i64 }\n",
    );
    const setup = RustSetup.guide(
      {
        provider: "postgres",
        crud: true,
        output: path.join(project, "src", "db"),
      },
      manifest,
    );
    const declaration = setup.match(/```rust\n([\s\S]*?)\n```/)[1];
    await fs.writeFile(
      path.join(project, "src", "main.rs"),
      declaration + "\nfn main() { let _ = db::Item { id: 1 }.id; }\n",
    );
    assert.equal(
      await CargoCheck.check(
        vscode,
        manifest,
        { DATABASE_URL: "" },
        new AbortController().signal,
      ),
      0,
      "native Cargo task compiles the included module",
    );
    await fs.writeFile(
      path.join(project, "src", "main.rs"),
      "mod db; fn main() { let _ = db::Item { missing: 1 }; }\n",
    );
    assert.notEqual(
      await CargoCheck.check(
        vscode,
        manifest,
        { DATABASE_URL: "" },
        new AbortController().signal,
      ),
      0,
      "native Cargo task reports compiler failure",
    );
    await fs.writeFile(
      path.join(project, "src", "main.rs"),
      "mod db; fn main() { let _ = db::Item { id: 1 }.id; }\n",
    );
    await fs.writeFile(
      path.join(project, "build.rs"),
      'fn main() { std::fs::write("check-started", "yes").unwrap(); std::thread::sleep(std::time::Duration::from_secs(60)); }\n',
    );
    const controller = new AbortController();
    const running = CargoCheck.check(
      vscode,
      manifest,
      { DATABASE_URL: "" },
      controller.signal,
    );
    let started = false;
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          await fs.access(path.join(project, "check-started"));
          started = true;
          break;
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(
        started,
        true,
        "native task starts the disposable build script",
      );
    } finally {
      controller.abort();
    }
    assert.notEqual(
      await running,
      0,
      "native task cancellation does not claim success",
    );
    console.log(
      "PASS: native VS Code Cargo task success, compiler diagnostics and cancellation",
    );
  } finally {
    DesignerEditor.prototype.resolveCustomTextEditor = original;
    await fs.rm(root, { recursive: true, force: true });
  }
};
