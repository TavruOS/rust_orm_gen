"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
test("hosted qualification fails closed for missing access or plaintext endpoints", () => {
  const script = path.join(__dirname, "hosted-qualification.js");
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(PINECONE|ZILLIZ)_/.test(key)) delete env[key];
  const missing = spawnSync(process.execPath, [script, "pinecone"], {
    env,
    encoding: "utf8",
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing PINECONE_URL/);
  const insecure = spawnSync(process.execPath, [script, "zilliz"], {
    env: {
      ...env,
      ZILLIZ_URL: "http://127.0.0.1",
      ZILLIZ_TOKEN: "fixture-secret",
      ZILLIZ_SCHEMA: "default",
      ZILLIZ_OBJECT: "items",
    },
    encoding: "utf8",
  });
  assert.equal(insecure.status, 1);
  assert.match(insecure.stderr, /verified HTTPS/);
  assert.ok(!insecure.stderr.includes("fixture-secret"));
});
