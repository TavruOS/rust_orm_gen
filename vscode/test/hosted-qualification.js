"use strict";
const qualify = require("./qualify-vector");
const assert = require("node:assert/strict");
const P = require("../src/providers");
async function main() {
  const requested = process.argv[2];
  if (!["pinecone", "zilliz"].includes(requested))
    throw Error(
      "Choose pinecone or zilliz; hosted qualification never silently skips missing credentials.",
    );
  const prefix = requested.toUpperCase();
  const required = ["URL", "TOKEN", "SCHEMA", "OBJECT"];
  for (const name of required)
    if (!process.env[`${prefix}_${name}`])
      throw Error(
        `Missing ${prefix}_${name}. Configure dedicated hosted test resources; do not put secrets in command arguments.`,
      );
  const url = new URL(process.env[`${prefix}_URL`]);
  if (url.protocol !== "https:")
    throw Error("Hosted qualification requires verified HTTPS.");
  const profile = {
    provider: requested === "zilliz" ? "milvus" : requested,
    url: url.toString(),
    token: process.env[`${prefix}_TOKEN`],
    namespace: process.env.PINECONE_NAMESPACE,
  };
  const schema = process.env[`${prefix}_SCHEMA`];
  await assert.rejects(
    P.inspect({ ...profile, token: "qualification-invalid-token" }, schema),
    /HTTP (401|403)|Milvus metadata request failed/,
    "Hosted server must reject an invalid credential",
  );
  await qualify(profile, schema, process.env[`${prefix}_OBJECT`]);
  console.log(
    `PASS: ${requested} hosted read-only qualification; write operations were compiled but not executed`,
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
