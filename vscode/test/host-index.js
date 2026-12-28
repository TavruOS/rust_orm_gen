"use strict";
const assert = require("node:assert/strict");
const vscode = require("vscode");
exports.run = async () => {
  const extension = vscode.extensions.getExtension("TavruOS.rust-orm-designer");
  assert.ok(extension, "extension registered");
  await extension.activate();
  const commands = await vscode.commands.getCommands();
  assert.ok(commands.includes("rustOrmDesigner.open"));
  const panel = await vscode.commands.executeCommand("rustOrmDesigner.open");
  assert.ok(panel.webview.html.includes("Content-Security-Policy"));
  assert.ok(!panel.webview.html.includes("{{"));
  assert.equal(panel.webview.options.localResourceRoots.length, 1);
  assert.ok(
    panel.webview.options.localResourceRoots[0].path.endsWith("/media"),
  );
  panel.dispose();
};
