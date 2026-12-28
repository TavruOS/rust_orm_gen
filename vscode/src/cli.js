"use strict";
const fs = require("node:fs");
const path = require("node:path");
function cliPath(extensionPath, override, platform = process.platform) {
  if (override) return override;
  const bundled = path.join(
    extensionPath,
    "bin",
    platform === "win32" ? "rust_orm_gen.exe" : "rust_orm_gen",
  );
  return fs.existsSync(bundled) ? bundled : "rust_orm_gen";
}
module.exports = { cliPath };
