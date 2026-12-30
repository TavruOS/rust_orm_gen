"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const D = require("../src/design-document");
const docker = (args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 60000 });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "orm-design-flow-"));
let container;
(async () => {
  try {
    container = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "POSTGRES_USER=orm_fixture",
      "-e",
      "POSTGRES_PASSWORD=orm_fixture_only",
      "-e",
      "POSTGRES_DB=orm_fixture",
      "-p",
      "127.0.0.1::5432",
      "postgres:17-bookworm",
    ]).trim();
    let ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        docker([
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "orm_fixture",
          "-d",
          "orm_fixture",
        ]);
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    assert.ok(ready, "database ready");
    const port = docker(["port", container, "5432/tcp"])
      .trim()
      .split(":")
      .at(-1);
    const cli =
      process.env.ORM_CLI_PATH ||
      path.resolve(__dirname, "../../target/debug/rust_orm_gen");
    const run = (args) =>
      execFileSync(cli, args, {
        encoding: "utf8",
        env: {
          ...process.env,
          DATABASE_URL: `postgres://orm_fixture:orm_fixture_only@localhost:${port}/orm_fixture?sslmode=disable`,
        },
        timeout: 60000,
      });
    const inspect = () =>
      JSON.parse(run(["inspect", "--schema", "app", "--allow-missing"]));
    const document = path.join(temp, "app.orm.json");
    const save = (wrapper) =>
      fs.writeFileSync(document, D.serializeDocument(wrapper));
    const reopen = () => D.parseDocument(fs.readFileSync(document, "utf8"));
    let wrapper = D.createDesign("app", true);
    wrapper.design.tables[0].position = { x: 173, y: 91 };
    save(wrapper);
    wrapper = D.rebase(reopen(), inspect());
    assert.equal(wrapper.baseline, null);
    let sequence = 0;
    const review = () => {
      const request = path.join(temp, "request.json");
      fs.writeFileSync(
        request,
        JSON.stringify({
          formatVersion: 1,
          id: "test_" + ++sequence,
          projectId: wrapper.projectId,
          schema: "app",
          baseline: wrapper.baseline,
          tables: wrapper.design.tables,
          description: "Disposable designer test",
        }),
      );
      const plan = JSON.parse(run(["plan", "--request", request]));
      const relative = `.orm-migrations/${wrapper.projectId}/${plan.id}.json`;
      const file = path.join(temp, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(plan), { flag: "wx" });
      wrapper.pendingMigration = {
        path: relative,
        id: plan.id,
        checksum: plan.checksum,
        status: "attempted",
      };
      save(wrapper);
      return { plan, file };
    };
    const apply = ({ plan, file }) =>
      JSON.parse(
        run(["apply", "--plan", file, "--expected-checksum", plan.checksum]),
      );
    const first = review();
    assert.equal(inspect(), null, "review does not create the schema");
    assert.equal(apply(first).status, "applied");
    assert.deepEqual(
      require("../src/schema-tools").compare(reopen().design, inspect())
        .differences,
      [],
      "applied draft keys/references must match the actual PostgreSQL catalog",
    );
    wrapper = D.afterApply(reopen(), inspect(), first.plan.tables);
    assert.equal(wrapper.pendingMigration, null);
    assert.deepEqual(wrapper.design.tables[0].position, { x: 173, y: 91 });
    assert.equal(wrapper.design.tables.length, 2);
    assert.equal(wrapper.design.catalog.relationships.length, 1);
    wrapper.design.tables
      .find((t) => t.name === "customers")
      .columns.push({
        name: "phone",
        dataType: "text",
        nullable: true,
        draft: true,
      });
    wrapper.design.tables.push({
      name: "notes",
      draft: true,
      columns: [
        {
          name: "id",
          dataType: "bigint",
          nullable: false,
          identity: true,
          primaryKey: true,
        },
        {
          name: "customer_id",
          dataType: "bigint",
          nullable: false,
          reference: { table: "customers", column: "customer_id" },
        },
      ],
    });
    save(wrapper);
    wrapper = D.rebase(reopen(), inspect());
    const second = review();
    assert.equal(apply(second).status, "applied");
    assert.equal(
      apply(second).status,
      "alreadyApplied",
      "retry cannot duplicate DDL",
    );
    // Simulate a lost post-commit response and later recovery with a subsequent draft edit.
    wrapper = reopen();
    wrapper.design.tables
      .find((t) => t.name === "notes")
      .columns.push({
        name: "body",
        dataType: "text",
        nullable: true,
        draft: true,
      });
    save(wrapper);
    const history = JSON.parse(
      run([
        "history",
        "--plan",
        second.file,
        "--expected-checksum",
        second.plan.checksum,
      ]),
    );
    assert.ok(
      history.some(
        (entry) =>
          entry.id === second.plan.id &&
          entry.checksum === second.plan.checksum,
      ),
    );
    wrapper = D.afterApply(reopen(), inspect(), second.plan.tables);
    assert.equal(wrapper.design.tables.length, 3);
    assert.equal(wrapper.design.catalog.relationships.length, 2);
    assert.ok(
      wrapper.design.tables
        .find((t) => t.name === "notes")
        .columns.find((c) => c.name === "body").draft,
    );
    assert.equal(wrapper.pendingMigration, null);
    save(wrapper);
    assert.deepEqual(reopen(), wrapper, "durable save/reopen is lossless");
    const output = path.join(temp, "generated");
    run(["generate", "--schema", "app", "--output", output]);
    run(["generate", "--schema", "app", "--output", output, "--check"]);
    assert.ok(fs.existsSync(path.join(output, "notes.rs")));
    assert.ok(
      !fs
        .readFileSync(path.join(output, "notes.rs"), "utf8")
        .includes("pub body:"),
      "generation only includes applied columns",
    );
    const { harness } = require("./vscode-harness");
    const cleanups = [];
    wrapper.generation.tables = wrapper.baseline.tables.map(
      (table) => table.name,
    );
    const h = await harness({ after: (fn) => cleanups.push(fn) }, wrapper);
    try {
      h.snapshot = inspect();
      h.cli.generate = async ({ args }) => ({ stdout: run(args), stderr: "" });
      await h.connect();
      const before = h.panel.document.getText();
      await h.panel.handle({ type: "preview" });
      const code = h.panel.messages.findLast(
        (message) => message.type === "code",
      );
      assert.ok(code, h.panel.errors().join("\n"));
      for (const file of code.files)
        assert.equal(
          file.contents,
          fs.readFileSync(path.join(output, file.name), "utf8"),
          "preview matches generated " + file.name,
        );
      assert.equal(
        h.panel.document.getText(),
        before,
        "preview does not edit the design",
      );
    } finally {
      for (const cleanup of cleanups) await cleanup();
    }
    console.log(
      "PASS: durable design → read-only plan → apply → idempotent retry → bound history recovery → rebase → exact Rust preview → Rust generation.",
    );
  } finally {
    if (container) docker(["rm", "-f", container]);
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
