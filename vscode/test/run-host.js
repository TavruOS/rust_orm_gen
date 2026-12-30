"use strict";
const { runTests } = require("@vscode/test-electron");
const path = require("node:path");
const fs = require("node:fs");
const workspace = path.join(__dirname, "../.vscode-test/workspace");
fs.mkdirSync(workspace, { recursive: true });
runTests({
  extensionDevelopmentPath: path.resolve(__dirname, ".."),
  extensionTestsPath: path.join(__dirname, "host-index.js"),
  ...(process.env.VSCODE_EXECUTABLE_PATH
    ? { vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH }
    : {}),
  launchArgs: [
    workspace,
    "--disable-gpu",
    "--no-sandbox",
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-extensions",
    "--user-data-dir",
    path.join(__dirname, "../.vscode-test/profile"),
  ],
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
