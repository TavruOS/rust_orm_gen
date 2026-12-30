"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const run = promisify(execFile);
const P = require("../src/providers");
const D = require("../src/design-document");

// Hosted qualification is read-only; write tests are supplied only by disposable fixtures.
module.exports = async function qualify(profile, schema, table, main) {
  const doc = await P.inspect(profile, schema);
  assert.ok(
    doc.tables.some((item) => item.name === table),
    "Qualification object must exist",
  );
  const saved = D.rebase(D.createDesign(schema, false, profile.provider), doc);
  assert.deepEqual(D.parseDocument(D.serializeDocument(saved)).baseline, doc);
  const before = await P.sample(profile, schema, table);
  assert.ok(before.rows.length <= 10 && before.columns.length <= 100);
  assert.ok(
    before.rows.length > 0,
    "Seed the dedicated qualification object before checking record previews",
  );
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "orm-vector-qualification-"),
  );
  try {
    const request = path.join(dir, "request.json");
    await fs.writeFile(
      request,
      JSON.stringify({
        formatVersion: 1,
        provider: profile.provider,
        schema,
        tables: doc.tables.filter((item) => item.name === table),
      }),
    );
    const cli =
      process.env.ORM_CLI_PATH ||
      path.resolve(__dirname, "../../target/debug/rust_orm_gen");
    const env = { ...process.env, DATABASE_URL: "" };
    for (const key of [
      "PINECONE_TOKEN",
      "ZILLIZ_TOKEN",
      "ORM_TEST_TOKEN",
      "CARGO_REGISTRY_TOKEN",
      "CARGO_REGISTRIES_CRATES_IO_TOKEN",
    ])
      delete env[key];
    for (const crud of [false, true]) {
      const generated = JSON.parse(
        (
          await run(
            cli,
            [
              "models",
              "--request",
              request,
              "--preview",
              ...(crud ? ["--crud"] : []),
            ],
            { env, maxBuffer: 8 * 1024 * 1024 },
          )
        ).stdout,
      );
      assert.ok(Object.hasOwn(generated, "mod.rs"));
      await fs.mkdir(path.join(dir, "src/db"), { recursive: true });
      for (const [name, source] of Object.entries(generated))
        await fs.writeFile(path.join(dir, "src/db", name), source);
      await fs.writeFile(
        path.join(dir, "src/main.rs"),
        crud && main ? main : "mod db; fn main() {}\n",
      );
      await fs.writeFile(
        path.join(dir, "Cargo.toml"),
        '[package]\nname="orm_vector_qualification"\nversion="0.0.0"\nedition="2024"\n[dependencies]\nserde={version="1",features=["derive"]}\nserde_json="1"\nchrono={version="0.4",features=["serde"]}\nuuid={version="1",features=["serde"]}\nrust_decimal={version="1",features=["serde"]}\nreqwest={version="=0.12.28",features=["json"]}\ntokio={version="1",features=["full"]}\n',
      );
      await run(
        "cargo",
        [
          crud && main ? "build" : "check",
          "--quiet",
          "--manifest-path",
          path.join(dir, "Cargo.toml"),
          "--target-dir",
          path.resolve(__dirname, "../../target/vector-qualification"),
        ],
        {
          env,
          timeout: 600000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      if (crud && main)
        await run(
          path.resolve(
            __dirname,
            "../../target/vector-qualification/debug/orm_vector_qualification" +
              (process.platform === "win32" ? ".exe" : ""),
          ),
          [],
          {
            env: {
              ...env,
              ORM_TEST_URL: profile.url,
              ORM_TEST_TOKEN: profile.token || "",
            },
            timeout: 60000,
            maxBuffer: 4 * 1024 * 1024,
          },
        );
    }
    const schemas = (snapshot) =>
      snapshot.tables.map(({ name, recordSchema }) => ({ name, recordSchema }));
    assert.deepEqual(
      schemas(await P.inspect(profile, schema)),
      schemas(doc),
      "Qualification must not change collection metadata",
    );
    const after = await P.sample(profile, schema, table);
    if (!main)
      assert.deepEqual(
        after,
        before,
        "Read-only qualification must leave the sampled records unchanged; use a quiet test resource",
      );
    console.log(
      `PASS: ${profile.provider} live metadata, saved design, bounded data preview, generated models and CRUD compilation${main ? ", generated CRUD round trip" : " (no writes)"}`,
    );
    return doc;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};
