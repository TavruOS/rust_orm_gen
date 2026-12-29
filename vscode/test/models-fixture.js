"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
module.exports = async function verifyModels(doc) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "orm-model-fixture-"));
  try {
    const request = path.join(temp, "request.json");
    await fs.writeFile(
      request,
      JSON.stringify({
        formatVersion: 1,
        provider: doc.dialect,
        schema: doc.schema,
        tables: doc.tables,
      }),
    );
    const cli =
      process.env.ORM_CLI_PATH ||
      path.resolve(__dirname, "../../target/debug/rust_orm_gen");
    const files = JSON.parse(
      execFileSync(cli, ["models", "--request", request, "--preview"], {
        encoding: "utf8",
        timeout: 60000,
        env: { ...process.env, DATABASE_URL: "" },
      }),
    );
    assert.ok(Object.hasOwn(files, "mod.rs"));
    assert.ok(
      Object.values(files).some((source) => source.includes("pub struct")),
    );
    assert.ok(
      !Object.values(files).some((source) => source.includes("pub async fn")),
      "models never emit CRUD",
    );
    for (const table of doc.tables)
      if (table.recordSchema) {
        assert.ok(
          !Object.values(files).some((source) =>
            source.includes('#[serde(rename = "Status")]'),
          ),
          "display metadata is not a record field",
        );
      }
    console.log(
      "PASS: actual " +
        doc.dialect +
        " metadata generates typed models with the offline CLI",
    );
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
};
