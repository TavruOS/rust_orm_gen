"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");
const { chromium } = require("@playwright/test");
const { harness } = require("./vscode-harness");
const P = require("../src/providers");
const D = require("../src/design-document");
const M = require("../media/model");
const root = path.resolve(__dirname, "../..");
const output = path.join(root, "vscode/guides/images/workflows");
const cli =
  process.env.ORM_CLI_PATH || path.join(root, "target/release/rust_orm_gen");
const execute = promisify(execFile);
const docker = (args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 60000,
    stdio: ["ignore", "pipe", "pipe"],
  });
const assets = {
  "/": "designer.html",
  "/designer.css": "designer.css",
  "/model.js": "model.js",
  "/designer.js": "designer.js",
};
const shots = [];
let browser, origin;
async function snapshot(page, name, evidence, busy = false) {
  if (!busy && (await page.locator("#controls").count()))
    await page
      .locator('#controls[aria-busy="false"]')
      .waitFor({ timeout: 180000 });
  const visible = await page.locator("body").innerText();
  for (const secret of [
    "orm_fixture_only",
    "fixture_read_only",
    "fixture-vector-token",
    "fixture-cloud-token",
    "fixture-only-password",
  ])
    assert.ok(
      !visible.includes(secret),
      "credential must not appear in capture",
    );
  const file = path.join(output, name + ".png");
  await page.screenshot({ path: file, fullPage: true });
  shots.push({
    file: name + ".png",
    evidence,
    sha256: createHash("sha256")
      .update(await fs.readFile(file))
      .digest("hex"),
  });
  console.log("Captured", name);
}
async function editor(initial) {
  const cleanups = [];
  const h = await harness(
    { after: (callback) => cleanups.push(callback) },
    initial,
  );
  h.vscode.workspace.getConfiguration = () => ({
    get: (key, fallback) =>
      ({
        cliPath: cli,
        duckdbPath: process.env.DUCKDB_CLI || "duckdb",
        mariadbPath: process.env.MARIADB_CLI || "mariadb",
        sqlitePath: process.env.SQLITE_CLI || "sqlite3",
      })[key] || fallback,
  });
  h.cli.models = ({ binary, args, options }) => execute(binary, args, options);
  const page = await browser.newPage({
    viewport: { width: 1660, height: 1080 },
    deviceScaleFactor: 1,
  });
  const post = h.panel.webview.postMessage;
  h.panel.webview.postMessage = async (message) => {
    await post(message);
    if (!page.isClosed())
      await page.evaluate(
        (message) => window.postMessage(message, "*"),
        message,
      );
    return true;
  };
  await page.exposeFunction("designerHost", (message) =>
    h.panel.handle(message),
  );
  await page.addInitScript(() => {
    let state;
    window.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (value) => {
        state = structuredClone(value);
      },
      postMessage: (message) => {
        window.designerHost(message).catch((error) => {
          window.captureError = error.message;
        });
      },
    });
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await page.goto(origin);
      break;
    } catch (error) {
      if (
        attempt === 4 ||
        !/ERR_NETWORK_CHANGED|chrome-error:\/\/chromewebdata/.test(
          String(error.message),
        )
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
      await page.goto("about:blank");
    }
  }
  await page.locator('#controls[aria-busy="false"]').waitFor();
  const click = async (id) => {
    await page.locator("#" + id).click();
    await page
      .locator('#controls[aria-busy="false"]')
      .waitFor({ timeout: 180000 });
    assert.equal(await page.evaluate(() => window.captureError), undefined);
  };
  const close = async () => {
    h.panel.dispose();
    await page.close();
    for (const cleanup of cleanups) await cleanup();
  };
  return { h, page, click, close };
}
async function connect(view, profile) {
  const { h, click } = view;
  if (profile.file) h.folders.push([h.uri(profile.file)]);
  else {
    h.inputs.push(profile.url);
    if (P.provider(profile.provider).kind === "collections") {
      if (profile.provider === "chromadb")
        h.inputs.push(profile.tenant || "default_tenant");
      h.inputs.push(profile.token || "");
    } else {
      if (profile.ca) {
        h.picks.push("Choose a private CA PEM");
        h.folders.push([h.uri(profile.ca)]);
      } else h.picks.push("System certificate authorities");
    }
  }
  h.picks.push("Use for this session only");
  await click("connect");
  assert.ok(
    h.editor.sessions.has(h.panel.read().connectionProfileId),
    h.panel.errors().join("\n"),
  );
}
async function providerCapture(id, doc, profile, evidence) {
  const view = await editor(D.createDesign(doc.schema, false, id));
  try {
    await connect(view, profile);
    assert.equal(view.h.panel.read().baseline.tables.length, doc.tables.length);
    await view.click("fit");
    if (id === "duckdb" || id === "mariadb" || id === "sqlite") {
      await view.page
        .getByRole("button", { name: "child", exact: true })
        .click();
      await view.page
        .locator("#relationships details")
        .first()
        .evaluate((node) => (node.open = true));
    }
    await snapshot(
      view.page,
      id,
      evidence ||
        (["pinecone", "milvus"].includes(id)
          ? "Documented API contract example through real local HTTP; no hosted account or live Milvus server"
          : "Live disposable " +
            P.provider(id).label +
            " fixture through the actual provider and extension-host logic"),
    );
    await view.click("view-code");
    await view.page.locator("#include-crud").uncheck();
    await view.click("preview-code");
    assert.equal(
      view.h.panel.errors().length,
      0,
      view.h.panel.errors().join("\n"),
    );
    const files = view.h.panel.messages.findLast(
      (message) => message.type === "code",
    )?.files;
    assert.ok(files?.length);
    const model = files.find(
      (file) => !["mod.rs", "__orm_model_types.rs"].includes(file.name),
    );
    assert.ok(model);
    await view.page.locator("#code-file").selectOption(model.name);
    await snapshot(
      view.page,
      "models-" + id,
      "Actual CLI models-only output from refreshed " +
        P.provider(id).label +
        " fixture metadata; no clients or CRUD",
    );
    if (id === "sqlite") {
      await view.page.locator("#include-crud").check();
      await view.click("preview-code");
      assert.equal(
        view.h.panel.errors().length,
        0,
        view.h.panel.errors().join("\n"),
      );
      await view.page.locator("#code-file").selectOption("parent_crud.rs");
      await snapshot(
        view.page,
        "crud-sqlite",
        "Actual generated SQLite SQLx CRUD from live composite-key metadata; no data writes executed by the designer",
      );
    }
  } finally {
    await view.close();
  }
}
async function postgres() {
  let container;
  let view;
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
    for (let n = 0; n < 60; n++) {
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
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    assert.ok(ready, "PostgreSQL fixture ready");
    const port = docker(["port", container, "5432/tcp"])
      .trim()
      .split(":")
      .at(-1);
    const url = `postgres://orm_fixture:orm_fixture_only@localhost:${port}/orm_fixture?sslmode=disable`;
    const schema = "codegen_demo";
    const sql = (text) =>
      execFileSync(
        "docker",
        [
          "exec",
          "-i",
          container,
          "psql",
          "-v",
          "ON_ERROR_STOP=1",
          "-U",
          "orm_fixture",
          "-d",
          "orm_fixture",
        ],
        {
          input: text,
          encoding: "utf8",
          timeout: 30000,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    const seed = M.example();
    seed.schema = schema;
    sql(M.migration(seed));
    sql(
      "INSERT INTO codegen_demo.customers(name,email) SELECT 'Demo customer '||n,'demo'||n||'@example.com' FROM generate_series(1,15) n;",
    );
    view = await editor(D.createDesign(schema));
    const { h, page, click } = view;
    const real = ({ args, options }) =>
      execute(cli, args, {
        ...options,
        env: { ...process.env, DATABASE_URL: url },
      });
    for (const command of [
      "inspect",
      "plan",
      "apply",
      "history",
      "generate",
      "sample",
      "query",
    ])
      h.cli[command] = real;
    const evidence =
      "Actual bundled Rust CLI and extension-host logic against a disposable PostgreSQL 17 fixture";
    await snapshot(
      page,
      "start",
      "Empty durable design in rendered webview; native VS Code API bridge simulated",
    );
    await connect(view, { provider: "postgres", url });
    await page.getByRole("button", { name: "customers", exact: true }).click();
    const add = async (name) => {
      await page.locator("#column-name").fill(name);
      await page.locator("#column-type").selectOption("text");
      await page.locator("#nullable").check();
      await page
        .getByRole("button", { name: "Add column", exact: true })
        .click();
      await page.locator('#controls[aria-busy="false"]').waitFor();
      assert.ok(
        h.panel
          .read()
          .design.tables.find((t) => t.name === "customers")
          .columns.some((c) => c.name === name && c.draft),
      );
    };
    const review = async (description) => {
      h.inputs.push(description);
      h.information.push("Save migration");
      await click("sql");
      assert.equal(
        h.panel.read().pendingMigration?.status,
        "planned",
        h.panel.errors().join("\n"),
      );
    };
    await page
      .locator("#data-grid tbody tr")
      .first()
      .waitFor()
      .catch(async (error) => {
        throw Error(
          error.message +
            " Data panel: " +
            (await page.locator("#data-note").innerText()) +
            " Host data states: " +
            JSON.stringify(
              h.panel.messages
                .filter((m) => m.type === "data")
                .map((m) => ({
                  error: m.error,
                  columns: m.data?.columns,
                  rows: m.data?.rows?.length,
                  requestId: m.requestId,
                  version: m.version,
                })),
            ),
        );
      });
    await snapshot(
      page,
      "data-postgres",
      "Actual read-only CLI sample of 10 fictional customer rows from the disposable PostgreSQL fixture",
    );
    await add("phone");
    await click("fit");
    await page
      .locator("#relationships details")
      .first()
      .evaluate((node) => (node.open = true));
    await snapshot(page, "postgres-design", evidence);
    for (const [name, theme, background, foreground, panel] of [
      ["theme-light", "vscode-light", "#ffffff", "#202020", "#f3f3f3"],
      [
        "theme-high-contrast",
        "vscode-high-contrast",
        "#000000",
        "#ffffff",
        "#000000",
      ],
    ]) {
      await page.evaluate(
        ({ theme, background, foreground, panel }) => {
          document.body.className = theme;
          const tokens = {
            "editor-background": background,
            "editor-foreground": foreground,
            "sideBar-background": panel,
            "editorWidget-background": panel,
            "sideBarSectionHeader-background": panel,
            "button-secondaryBackground": panel,
            "button-secondaryForeground": foreground,
            "button-secondaryHoverBackground":
              theme === "vscode-light" ? "#e2e2e2" : panel,
            "editorWarning-foreground":
              theme === "vscode-light" ? "#795e26" : foreground,
            "input-placeholderForeground":
              theme === "vscode-light" ? "#666666" : foreground,
            "textPreformat-foreground": foreground,
            "widget-border": theme === "vscode-light" ? "#b0b0b0" : foreground,
            "charts-blue": theme === "vscode-light" ? "#0066aa" : "#75beff",
            "input-background": background,
            "input-foreground": foreground,
            descriptionForeground: foreground,
            contrastBorder: foreground,
            focusBorder: "#007acc",
            "textLink-foreground":
              theme === "vscode-light" ? "#0066aa" : "#75beff",
            "button-background": "#0066aa",
            "button-foreground": "#ffffff",
            "list-activeSelectionBackground": "#0066aa",
            "list-activeSelectionForeground": "#ffffff",
          };
          for (const [key, value] of Object.entries(tokens))
            document.documentElement.style.setProperty(
              "--vscode-" + key,
              value,
            );
        },
        { theme, background, foreground, panel },
      );
      await page.waitForTimeout(160);
      await snapshot(
        page,
        name,
        evidence +
          "; host theme tokens supplied to the actual webview; native theme settings UI is not pictured",
      );
    }
    await page.evaluate(() => {
      document.body.className = "";
      document.documentElement.removeAttribute("style");
    });
    let release, notify;
    const paused = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise((resolve) => {
      notify = resolve;
    });
    h.cli.inspect = async (call) => {
      notify();
      await paused;
      call.options.signal.throwIfAborted();
      return real(call);
    };
    const refreshing = h.panel.handle({ type: "refresh" });
    await started;
    await page.locator("#operation-cancel").waitFor();
    await snapshot(
      page,
      "operation-cancel",
      evidence +
        "; a controlled paused catalog read demonstrates the actual cancellation UI",
      true,
    );
    await h.panel.handle({ type: "cancel" });
    release();
    await refreshing;
    h.cli.inspect = real;

    await review("Add optional customer phone");
    await snapshot(page, "postgres-changes", evidence);
    h.warnings.push("Apply migration");
    await click("apply");
    assert.equal(
      h.panel.read().pendingMigration,
      null,
      h.panel.errors().join("\n"),
    );
    assert.ok(
      h.panel
        .read()
        .baseline.tables.find((t) => t.name === "customers")
        .columns.some((c) => c.name === "phone"),
    );
    await click("view-design");
    await snapshot(page, "postgres-applied", evidence);
    await click("view-history");
    await page
      .locator("#history-list")
      .getByText("Add optional customer phone", { exact: false })
      .waitFor();
    await snapshot(page, "postgres-history", evidence);
    await click("view-design");
    await page.locator("#filter").fill("customers");
    await page.locator("#diagram-add").click();
    await page.locator("#prompt-value").fill("Customer module");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page
      .locator("#diagram option")
      .filter({ hasText: "Customer module" })
      .waitFor({ state: "attached" });
    await page.locator('#controls[aria-busy="false"]').waitFor();
    await page.locator("#filter").fill("");
    await click("fit");
    assert.equal(
      await page.locator(".table-card").count(),
      1,
      JSON.stringify({
        diagrams: h.panel.read().diagrams,
        active: h.panel.read().activeDiagram,
        errors: h.panel.errors(),
      }),
    );
    await snapshot(
      page,
      "multiple-diagrams",
      evidence + "; saved named diagram with independent membership/layout",
    );
    await page.locator("#diagram").selectOption("all");
    await page.locator('#controls[aria-busy="false"]').waitFor();
    await click("view-query");
    await page
      .locator("#query-columns")
      .selectOption(["customer_id", "name", "email"]);
    await page.locator("#query-filter-column").selectOption("name");
    await page.locator("#query-operator").selectOption("contains");
    await page.locator("#query-value").fill("Demo");
    await page.locator("#query-order").selectOption("customer_id");
    await page.locator("#query-direction").selectOption("desc");
    await page.locator("#query-limit").fill("5");
    await click("query-run");
    assert.equal(await page.locator("#query-grid tbody tr").count(), 5);
    await snapshot(
      page,
      "query-builder",
      evidence + "; actual parameterized SELECT, sorted/filtered real rows",
    );
    h.saveUris.push(h.uri(path.join(h.root, "query-results.csv")));
    await click("query-csv");
    assert.ok(
      (
        await fs.readFile(path.join(h.root, "query-results.csv"), "utf8")
      ).includes("Demo customer 15"),
    );
    await click("view-design");
    await add("review_example");
    await click("view-compare");
    await click("compare-live");
    assert.ok(
      (await page.locator("#compare-results").innerText()).includes(
        "review_example",
      ),
    );
    await page
      .locator("#compare-results details")
      .first()
      .evaluate((node) => {
        node.open = true;
      });
    await snapshot(
      page,
      "schema-comparison",
      evidence +
        "; desired draft compared with fresh live catalog, no DDL applied",
    );
    h.saveUris.push(h.uri(path.join(h.root, "comparison.md")));
    await click("compare-export");
    await click("undo");
    assert.ok(
      !h.panel
        .read()
        .design.tables[0].columns.some(
          (column) => column.name === "review_example",
        ),
    );
    const documentation = path.join(h.root, "schema.html");
    h.saveUris.push(h.uri(documentation));
    await click("export-html");
    const exported = await fs.readFile(documentation, "utf8");
    assert.ok(!exported.includes("demo15@example.com"));
    const htmlPage = await browser.newPage({
      viewport: { width: 1660, height: 1080 },
    });
    try {
      await htmlPage.goto(
        require("node:url").pathToFileURL(documentation).href,
      );
      await snapshot(
        htmlPage,
        "schema-documentation",
        "Actual offline HTML export with compact SVG diagrams and metadata definitions; no row values exported",
      );
    } finally {
      await htmlPage.close();
    }

    await click("view-code");
    await click("preview-code");
    await page.locator("#code-file").selectOption("customers.rs");
    assert.ok(
      (await page.locator("#code-output").innerText()).includes(
        "pub phone: Option<String>",
      ),
    );
    await snapshot(page, "postgres-rust", evidence);
    await page.locator("#code-file").selectOption("mod.rs");
    assert.ok(
      (await page.locator("#code-output").innerText()).includes(
        "table_customers",
      ),
    );
    await snapshot(
      page,
      "application-context",
      evidence +
        "; self-contained application context exports and typed repositories",
    );
    const generated = path.join(h.root, "generated");
    const generate = async (mode, force = false) => {
      h.folders.push([h.uri(generated)]);
      h.picks.push(mode);
      if (force) h.warnings.push("Regenerate");
      await click("generate");
    };
    await generate("Generate safely (preserve changed files)");
    await snapshot(
      page,
      "rust-workflow",
      evidence +
        "; actual successful Rust generation with setup and Cargo-check actions enabled",
    );
    await click("view-design");
    assert.ok(
      (
        await fs.readFile(path.join(generated, "customers.rs"), "utf8")
      ).includes("pub phone: Option<String>"),
    );
    await snapshot(page, "postgres-generated", evidence);
    await generate("Check output without writing");
    assert.match(await page.locator("#status").innerText(), /up to date/);
    await snapshot(page, "postgres-check", evidence);
    await fs.appendFile(
      path.join(generated, "customers.rs"),
      "\n// Example local edit.\n",
    );
    await generate("Generate safely (preserve changed files)");
    assert.match(await page.locator("#status").innerText(), /differs/);
    await snapshot(page, "postgres-protected", evidence);
    await generate("Force regeneration (replace changed managed files)", true);
    assert.ok(
      !(
        await fs.readFile(path.join(generated, "customers.rs"), "utf8")
      ).includes("Example local edit"),
    );
    await snapshot(page, "postgres-force", evidence);
    await add("support_note");
    await review("Add optional customer support note");
    h.cli.apply = async (call) => {
      await real(call);
      throw Error(
        "Simulated connection interruption after server commit. Refresh to verify migration history.",
      );
    };
    h.warnings.push("Apply migration");
    await click("apply");
    assert.equal(h.panel.read().pendingMigration.status, "attempted");
    await snapshot(
      page,
      "postgres-recovery",
      evidence +
        "; post-commit connection interruption intentionally simulated",
    );
    h.cli.apply = real;
    await click("refresh");
    assert.equal(
      h.panel.read().pendingMigration,
      null,
      h.panel.errors().join("\n"),
    );
    const history = JSON.parse(
      (
        await real({
          args: [
            "history",
            "--project-id",
            h.panel.read().projectId,
            "--schema",
            schema,
          ],
          options: { cwd: h.root },
        })
      ).stdout,
    );
    assert.equal(history.length, 2, "recovery must not duplicate DDL");
    await click("view-design");
    await add("region");
    sql('ALTER TABLE "codegen_demo"."customers" ADD COLUMN "admin_note" text;');
    h.inputs.push("Add customer region");
    h.information.push("Save migration");
    await click("sql");
    assert.match(await page.locator("#status").innerText(), /drift/i);
    assert.equal(h.panel.read().pendingMigration, null);
    await snapshot(
      page,
      "postgres-drift",
      evidence +
        "; external additive DDL deliberately demonstrates stale-baseline rejection",
    );
    sql(
      "CREATE SCHEMA navigation_demo; CREATE TABLE navigation_demo.accounts(id bigint PRIMARY KEY);" +
        Array.from(
          { length: 180 },
          (_, i) =>
            `CREATE TABLE navigation_demo.event_${i}(id bigint PRIMARY KEY, account_id bigint REFERENCES navigation_demo.accounts(id), note text);`,
        ).join("") +
        "INSERT INTO navigation_demo.accounts VALUES (1); INSERT INTO navigation_demo.event_117 VALUES (117,1,'Navigation example');",
    );
    const navigation = await editor(D.createDesign("navigation_demo", false));
    try {
      navigation.h.cli.inspect = real;
      navigation.h.cli.sample = real;
      await connect(navigation, { provider: "postgres", url });
      await navigation.page.locator("#filter").fill("event_117");
      await navigation.page
        .getByRole("button", { name: "event_117", exact: true })
        .click();
      await navigation.page.locator("#diagram-scope").selectOption("related");
      await navigation.click("reset");
      await navigation.click("fit");
      await navigation.page.locator("#data-grid tbody tr").waitFor();
      assert.equal(await navigation.page.locator(".table-card").count(), 2);
      await snapshot(
        navigation.page,
        "schema-navigation",
        "Actual 181-table disposable PostgreSQL schema, filtered explorer and focused relationship neighborhood; hidden layout unchanged",
      );
    } finally {
      await navigation.close();
    }
  } finally {
    if (view) await view.close();
    if (container) docker(["rm", "-f", container]);
  }
}
async function main() {
  await fs.mkdir(output, { recursive: true });
  const server = http.createServer(async (req, res) => {
    if (!Object.hasOwn(assets, req.url)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const name = assets[req.url];
    let text = await fs.readFile(path.join(root, "vscode/media", name), "utf8");
    if (name.endsWith(".html"))
      text = text
        .replaceAll("{{csp}}", "'self'")
        .replaceAll("{{nonce}}", "docs-capture")
        .replace(/\{\{(designer\.css|model\.js|designer\.js)\}\}/g, "/$1");
    res.setHeader(
      "Content-Type",
      name.endsWith(".html")
        ? "text/html"
        : name.endsWith(".css")
          ? "text/css"
          : "text/javascript",
    );
    res.end(text);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ headless: true });
  try {
    await postgres();
    await require("./providers-integration").main({
      onSnapshot: providerCapture,
    });
    await require("./vector-integration").main({
      onSnapshot: (id, doc, profile) =>
        id === "milvus" ? undefined : providerCapture(id, doc, profile),
    });
    await require("./live-milvus").main({
      onSnapshot: (id, doc, profile) =>
        providerCapture(
          id,
          doc,
          profile,
          "Live disposable authenticated Milvus 3.0.8 container; actual metadata, record preview and generated Rust",
        ),
    });
    assert.equal(shots.length, 40);
    const sourceHashes = {};
    for (const file of [
      "vscode/media/designer.html",
      "vscode/media/designer.css",
      "vscode/media/designer.js",
      "vscode/media/model.js",
      "vscode/src/extension.js",
      "vscode/src/design-document.js",
      "vscode/src/schema-tools.js",
      "vscode/src/query-builder.js",
      "vscode/src/rust-setup.js",
      "vscode/src/cargo-check.js",
      "src/main.rs",
      "src/context.rs",
      "src/crud.rs",
      "src/generator.rs",
      "src/application.rs",
      "src/application/error.rs",
      "src/application/async_options.rs",
      "src/application/postgres.rs",
      "src/application/tracked.rs",
      "src/application/generation.rs",
      "src/application/sqlx.rs.txt",
      "src/application/duckdb.rs.txt",
      "vscode/src/providers.js",
      "vscode/src/vector-providers.js",
      "src/models.rs",
      "src/models/crud.rs",
      "src/models/http.rs.txt",
      "src/designer.rs",
      "vscode/src/data-preview.js",
    ])
      sourceHashes[file] = createHash("sha256")
        .update(await fs.readFile(path.join(root, file)))
        .digest("hex");
    await fs.writeFile(
      path.join(output, "manifest.json"),
      JSON.stringify(
        {
          formatVersion: 1,
          capturedAt: new Date().toISOString(),
          rendering:
            "Actual current webview with real extension-host logic; native VS Code UI APIs simulated. No native auth/file/confirmation dialogs pictured.",
          cliVersion: execFileSync(cli, ["--version"], {
            encoding: "utf8",
          }).trim(),
          sourceHashes,
          shots,
        },
        null,
        2,
      ) + "\n",
    );
    console.log(
      "Verified",
      shots.length,
      "workflow captures and source provenance.",
    );
  } finally {
    await browser.close();
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
