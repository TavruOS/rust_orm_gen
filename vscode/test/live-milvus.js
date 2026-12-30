"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const run = promisify(execFile);
const P = require("../src/providers");
const image =
  "milvusdb/milvus@sha256:39abb1ad0b8672e97c2ed9befad7cae08bbc02e78c5e78bbd20f2d192dbad470";
const docker = async (args) =>
  (
    await run("docker", args, { timeout: 600000, maxBuffer: 4 * 1024 * 1024 })
  ).stdout.trim();

async function main({ onSnapshot = async () => {} } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "orm-live-milvus-"));
  let container;
  try {
    await fs.writeFile(
      path.join(dir, "etcd.yaml"),
      "listen-client-urls: http://0.0.0.0:2379\nadvertise-client-urls: http://127.0.0.1:2379\nquota-backend-bytes: 1073741824\nauto-compaction-mode: revision\nauto-compaction-retention: '1000'\n",
    );
    await fs.writeFile(
      path.join(dir, "user.yaml"),
      "common:\n  security:\n    authorizationEnabled: true\n    defaultRootPassword: fixture-only-password\n",
    );
    container = await docker([
      "run",
      "-d",
      "--rm",
      "--memory=4g",
      "--cpus=2",
      "-e",
      "ETCD_USE_EMBED=true",
      "-e",
      "ETCD_DATA_DIR=/var/lib/milvus/etcd",
      "-e",
      "ETCD_CONFIG_PATH=/milvus/configs/embedEtcd.yaml",
      "-e",
      "COMMON_STORAGETYPE=local",
      "-e",
      "DEPLOY_MODE=STANDALONE",
      "-v",
      `${dir}/etcd.yaml:/milvus/configs/embedEtcd.yaml:ro`,
      "-v",
      `${dir}/user.yaml:/milvus/configs/user.yaml:ro`,
      "-p",
      "127.0.0.1::19530",
      image,
      "milvus",
      "run",
      "standalone",
    ]);
    const port = (await docker(["port", container, "19530/tcp"]))
      .split(":")
      .at(-1);
    const profile = {
      provider: "milvus",
      url: `http://127.0.0.1:${port}`,
      token: "root:fixture-only-password",
    };
    async function post(route, body) {
      const response = await fetch(profile.url + "/v2/vectordb/" + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + profile.token,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      assert.ok(response.ok, "Milvus fixture HTTP " + response.status);
      const value = await response.json();
      assert.equal(value.code, 0, JSON.stringify(value));
      return value;
    }
    let ready = false;
    for (let i = 0; i < 180; i++) {
      try {
        await post("collections/list", { dbName: "default" });
        ready = true;
        break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.ok(ready, "Milvus failed to start");
    await post("collections/create", {
      collectionName: "items",
      dbName: "default",
      consistencyLevel: "Strong",
      schema: {
        autoId: false,
        enableDynamicField: true,
        fields: [
          { fieldName: "id", dataType: "Int64", isPrimary: true },
          {
            fieldName: "embedding",
            dataType: "FloatVector",
            elementTypeParams: { dim: "3" },
          },
          {
            fieldName: "title",
            dataType: "VarChar",
            nullable: true,
            elementTypeParams: { max_length: "200" },
          },
        ],
      },
      indexParams: [
        {
          fieldName: "embedding",
          indexName: "embedding_index",
          metricType: "COSINE",
          params: { index_type: "AUTOINDEX" },
        },
      ],
    });
    await post("collections/load", {
      collectionName: "items",
      dbName: "default",
    });
    await post("entities/insert", {
      collectionName: "items",
      dbName: "default",
      data: [{ id: 9007199254740992, embedding: [1, 0, 0], title: "seed" }],
    });
    await assert.rejects(
      P.inspect({ ...profile, token: "wrong-token" }, "default"),
      /HTTP|Milvus/,
    );
    const doc = await require("./qualify-vector")(
      profile,
      "default",
      "items",
      `
mod db;
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use db::items_crud::*;
    let c = client(&std::env::var("ORM_TEST_URL")?, &std::env::var("ORM_TEST_TOKEN")?)?;
    let key = 9223372036854775806_i64;
    let mut item: db::items::Items = serde_json::from_value(serde_json::json!({"id":key,"embedding":[1.0,0.0,0.0],"title":"created","extra":"dynamic"}))?;
    create(&c, &item).await?;
    assert_eq!(get(&c, &key).await?.unwrap().title.as_deref(), Some("created"));
    item.title = Some("updated".into());
    upsert(&c, &item).await?;
    assert_eq!(get(&c, &key).await?.unwrap().title.as_deref(), Some("updated"));
    assert_eq!(get(&c, &key).await?.unwrap().additional_fields["extra"], "dynamic");
    item.title = None;
    upsert(&c, &item).await?;
    assert!(get(&c, &key).await?.unwrap().title.is_none());
    assert!(list(&c, 10, 0).await?.iter().any(|row| row.id == key));
    delete(&c, &key).await?;
    assert!(get(&c, &key).await?.is_none());
    Ok(())
}
`,
    );
    assert.equal(
      doc.tables[0].recordSchema.fields.find(
        (field) => field.name === "embedding",
      ).dimension,
      3,
    );
    const preview = await P.sample(profile, "default", "items");
    assert.ok(
      preview.rows.some((row) => row.includes("9007199254740992")),
      "Int64 previews must preserve exact IDs",
    );
    assert.ok(!preview.columns.includes("embedding"));
    await onSnapshot("milvus", doc, profile);
    console.log(
      "PASS: Milvus 3.0.8 pinned container, authentication rejection, dense-vector schema and generated CRUD",
    );
  } catch (error) {
    if (container)
      console.error(
        (
          await docker(["logs", "--tail", "25", container]).catch(() => "")
        ).slice(-8000),
      );
    throw error;
  } finally {
    if (container) await docker(["rm", "-f", "-v", container]);
    await fs.rm(dir, { recursive: true, force: true });
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { main };
