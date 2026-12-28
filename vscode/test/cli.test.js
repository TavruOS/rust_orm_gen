"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cliPath } = require("../src/cli");
test("bundled CLI is preferred, with explicit overrides and source-checkout fallback", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orm-cli-path-"));
  try {
    assert.equal(cliPath(dir, "", "linux"), "rust_orm_gen");
    fs.mkdirSync(path.join(dir, "bin"));
    fs.writeFileSync(path.join(dir, "bin/rust_orm_gen"), "test");
    fs.writeFileSync(path.join(dir, "bin/rust_orm_gen.exe"), "test");
    assert.equal(cliPath(dir, "", "linux"), path.join(dir, "bin/rust_orm_gen"));
    assert.equal(
      cliPath(dir, "", "win32"),
      path.join(dir, "bin/rust_orm_gen.exe"),
    );
    assert.equal(cliPath(dir, "/custom/binary", "linux"), "/custom/binary");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
