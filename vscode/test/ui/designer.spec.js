const { test, expect } = require("@playwright/test");
test("large schemas search columns, focus relationships and select generation matches without changing tables", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.OrmModel.example();
    for (let i = 0; i < 180; i++)
      doc.tables.push({
        name: `archive_${i}`,
        columns: [{ name: `reference_${i}`, dataType: "text", nullable: true }],
      });
    window.deliverDocument(doc, true);
  });
  await expect(page.locator(".table-card")).toHaveCount(182);
  await page.locator("#filter").fill("reference_117");
  await expect(page.locator(".table-card")).toHaveCount(1);
  await expect(page.locator("#navigation-count")).toContainText(
    "1 matches · 1 on diagram",
  );
  await page
    .getByRole("button", { name: "Clear selection", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Select matches", exact: true })
    .click();
  expect(
    await page.evaluate(
      () =>
        window.sent.filter((message) => message.type === "edit").at(-1)
          .selection,
    ),
  ).toEqual(["archive_117"]);
  await page.getByRole("button", { name: "archive_117", exact: true }).click();
  await page.getByRole("button", { name: "Fit diagram", exact: true }).click();
  const card = await page.locator('[data-table="archive_117"]').boundingBox();
  const viewport = await page.locator("#viewport").boundingBox();
  expect(card.y).toBeGreaterThanOrEqual(viewport.y);
  expect(card.y + card.height).toBeLessThanOrEqual(
    viewport.y + viewport.height,
  );
  await page.locator("#filter").press("Escape");
  await page.getByRole("button", { name: "customers", exact: true }).click();
  await page.locator("#diagram-scope").selectOption("related");
  await expect(page.locator(".table-card")).toHaveCount(2);
  await expect(page.locator("path.relation")).toHaveCount(1);
  const hiddenPosition = await page.evaluate(() =>
    structuredClone(
      window.design.tables.find((table) => table.name === "archive_117")
        .position,
    ),
  );
  await page.getByRole("button", { name: "Auto layout", exact: true }).click();
  await page.getByRole("button", { name: "Fit diagram", exact: true }).click();
  const focused = await page.locator('[data-table="customers"]').boundingBox();
  expect(focused.y).toBeLessThan(viewport.y + 30);
  expect(
    await page.evaluate(
      () =>
        window.design.tables.find((table) => table.name === "archive_117")
          .position,
    ),
  ).toEqual(hiddenPosition);
  expect(await page.evaluate(() => window.design.tables.length)).toBe(182);
});

test("migration review shows bound identity, before/after, locks and filtered exact SQL, and discards stale review", async ({
  page,
}) => {
  await page.evaluate(() => {
    const plan = {
      id: "review_1",
      description: "Add customer preference",
      schema: "app",
      checksum: "a".repeat(64),
      target: {
        database: "demo",
        serverAddress: "127.0.0.1",
        serverPort: 5432,
      },
      baseline: { tables: [{ name: "customers", columns: [] }] },
      tables: [
        {
          name: "customers",
          columns: [{ name: "preference", dataType: "text", nullable: true }],
        },
      ],
      operations: [
        {
          kind: "addColumn",
          table: "customers",
          column: "preference",
          sql: 'ALTER TABLE "app"."customers" ADD COLUMN "preference" text;',
        },
        {
          kind: "createTable",
          table: "events",
          sql: 'CREATE TABLE "app"."events" (id bigint);',
        },
      ],
    };
    window.postMessage({ type: "plan", plan }, "*");
  });
  await expect(page.locator("#migration-summary")).toContainText(
    "127.0.0.1:5432",
  );
  await expect(page.locator("#migration-summary")).toContainText(
    "a".repeat(64),
  );
  await expect(page.locator("#migration-summary")).toContainText(
    "Preview only",
  );
  await expect(page.locator("#operation-count")).toContainText(
    "2 of 2 operations · 2 affected tables",
  );
  await page.locator("#operation-filter").fill("preference");
  await expect(page.locator("#changes-list .operation-row")).toHaveCount(1);
  await expect(page.locator("#changes-list")).toContainText(
    "Before: absent → After: text · nullable",
  );
  await expect(page.locator("#changes-list")).toContainText(
    "may block concurrent work",
  );
  await expect(page.locator("#changes-list code")).toHaveText(
    'ALTER TABLE "app"."customers" ADD COLUMN "preference" text;',
  );
  await page.evaluate(() => {
    const doc = structuredClone(window.design);
    doc.tables[0].columns.push({
      name: "new_draft",
      dataType: "text",
      nullable: true,
      draft: true,
    });
    window.deliverDocument(doc, true);
  });
  await expect(page.locator("#migration-summary")).toBeEmpty();
  await expect(page.locator("#operation-filter")).toBeHidden();
  await expect(page.locator("#changes-list code")).toHaveCount(0);
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let state;
    let version = 0;
    let hostDoc;
    let live = true;
    let selection;
    window.sent = [];
    window.deliverDocument = (doc, connected = live, tables) => {
      hostDoc = structuredClone(doc);
      live = connected;
      selection =
        tables ||
        doc.tables.filter((table) => !table.draft).map((table) => table.name);
      window.postMessage(
        {
          type: "document",
          doc: hostDoc,
          live,
          version: ++version,
          generation: { tables: selection },
        },
        "*",
      );
    };
    window.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (s) => {
        state = s;
        window.design = s.doc;
      },
      postMessage: (m) => {
        window.sent.push(structuredClone(m));
        if (m.type === "ready") {
          if (window.holdReady) return;
          window.deliverDocument(hostDoc || window.OrmModel.example());
        } else if (m.type === "edit") {
          if (window.holdEdit) return;
          if (m.version !== version)
            throw Error("UI sent a stale document version");
          window.deliverDocument(m.doc, live, m.selection);
        } else if (["connect", "open"].includes(m.type)) return;
        else if (m.type === "review") {
          window.sql = window.OrmModel.migration(hostDoc);
          window.postMessage(
            {
              type: "plan",
              plan: { operations: [{ kind: "preview", sql: window.sql }] },
            },
            "*",
          );
        }
        window.postMessage({ type: "idle" }, "*");
      },
    });
  });
  await page.goto("/");
});
test("draws tables and relationships, adds a table and FK, previews SQL and drags cards", async ({
  page,
}) => {
  await expect(page.locator(".table-card")).toHaveCount(2);
  await expect(page.locator("path.relation")).toHaveCount(1);
  await page.getByRole("button", { name: "Add table", exact: false }).click();
  await page.locator("#prompt-value").fill("payments");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator("#selected-name")).toHaveText("payments");
  await page.locator("#column-name").fill("order_id");
  await page.locator("#column-type").selectOption("bigint");
  await page
    .locator("#reference")
    .selectOption(JSON.stringify({ table: "orders", column: "order_id" }));
  await page.getByRole("button", { name: "Add column", exact: true }).click();
  await expect(page.locator(".table-card")).toHaveCount(3);
  await expect(page.locator("path.relation")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Review migration", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.sql))
    .toContain('CREATE TABLE "app"."payments"');
  await expect
    .poll(() => page.evaluate(() => window.sql))
    .toContain('REFERENCES "app"."orders" ("order_id")');
  await expect(page.locator("#changes-list")).toContainText(
    'CREATE TABLE "app"."payments"',
  );
  await page.getByRole("button", { name: "Design", exact: true }).click();
  const card = page.locator('[data-table="payments"]');
  await card.locator(".card-title").scrollIntoViewIfNeeded();
  const before = await card.boundingBox();
  const title = await card.locator(".card-title").boundingBox();
  await page.mouse.move(title.x + 50, title.y + 15);
  await page.mouse.down();
  await page.mouse.move(title.x + 100, title.y + 70);
  await page.mouse.up();
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "false");
  await expect(card).toBeVisible();
  const after = await card.boundingBox();
  expect(after.x).toBeGreaterThan(before.x + 40);
  expect(after.y).toBeGreaterThan(before.y + 40);
  await page.screenshot({ path: "test-results/designer.png", fullPage: true });
});
test("rejects unsafe defaults and renders imported identifiers as text", async ({
  page,
}) => {
  await page.locator("#column-name").fill("bad");
  await page.locator("#column-default").fill("0; DROP TABLE x");
  await page.getByRole("button", { name: "Add column", exact: true }).click();
  await expect(page.locator("#status")).toContainText("Defaults must");
  await page.evaluate(() => {
    const doc = window.OrmModel.empty("public");
    doc.tables = [{ name: "<img src=x onerror=alert(1)>", columns: [] }];
    window.deliverDocument(doc, true);
  });
  await expect(page.locator(".table-card")).toHaveCount(1);
  await expect(page.locator(".table-card img")).toHaveCount(0);
  await expect(page.locator("#selected-name")).toContainText("<img");
  await expect(
    page.getByRole("button", { name: "Generate Rust" }),
  ).toBeEnabled();
});

test("pending Connect prevents editing and Save until its document reply completes", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.deliverDocument(window.OrmModel.empty("public"), false),
  );
  await expect(page.locator("#table-count")).toHaveText("0");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#save")).toBeDisabled();
  await expect(page.locator("#add-table")).toBeDisabled();
  await expect(page.locator("#new")).toBeDisabled();
  // Queued events must not bypass the disabled controls.
  await page.evaluate(() => {
    document
      .getElementById("add-table")
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document
      .getElementById("save")
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(await page.evaluate(() => window.design.tables.length)).toBe(0);
  expect(
    await page.evaluate(
      () => window.sent.filter((m) => m.type === "save").length,
    ),
  ).toBe(0);
  await page.evaluate(() => {
    const doc = window.OrmModel.empty("loaded");
    doc.tables = [{ name: "accounts", columns: [] }];
    window.deliverDocument(doc, true);
    window.postMessage({ type: "idle" }, "*");
  });
  await expect(page.locator("#schema-name")).toHaveText("loaded");
  await expect(page.locator("#save")).toBeEnabled();
  await expect(page.locator("#add-table")).toBeEnabled();
  expect(await page.evaluate(() => window.design.tables[0].name)).toBe(
    "accounts",
  );
});
test("cancelled and failed Open preserve drafts and re-enable editing and Save", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.deliverDocument(window.OrmModel.example(), false),
  );
  await expect
    .poll(() => page.evaluate(() => window.design?.tables.length))
    .toBe(2);
  for (const fail of [false, true]) {
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.locator("#save")).toBeDisabled();
    await page.evaluate((failed) => {
      if (failed)
        window.postMessage({ type: "error", text: "Invalid document" }, "*");
      window.postMessage({ type: "idle" }, "*");
    }, fail);
    await expect(page.locator("#save")).toBeEnabled();
    await expect(page.locator(".table-card")).toHaveCount(2);
    expect(await page.evaluate(() => window.design.tables.length)).toBe(2);
    if (fail)
      await expect(page.locator("#status")).toHaveText("Invalid document");
  }
  await page.getByRole("button", { name: "Save design", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.sent.filter((m) => m.type === "save").length),
    )
    .toBe(1);
});
test("reference picker excludes deferrable and unverified catalog keys", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.OrmModel.empty("public");
    doc.tables = [
      {
        name: "parent",
        columns: [{ name: "id", dataType: "bigint", nullable: false }],
      },
      {
        name: "deferred",
        columns: [{ name: "id", dataType: "bigint", nullable: false }],
      },
      {
        name: "legacy",
        columns: [{ name: "id", dataType: "bigint", nullable: false }],
      },
    ];
    doc.catalog.keys = [
      {
        schema: "public",
        table: "parent",
        columns: ["id"],
        primary: true,
        referenceable: true,
      },
      {
        schema: "public",
        table: "deferred",
        columns: ["id"],
        primary: true,
        referenceable: false,
      },
      { schema: "public", table: "legacy", columns: ["id"], primary: true },
    ];
    window.deliverDocument(doc, true);
  });
  await expect(page.locator("#reference option")).toHaveText([
    "No relationship",
    "parent.id",
  ]);
});

test("startup waits for the host handshake before enabling Connect, editing, or Save", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.holdReady = true;
  });
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => window.sent.filter((m) => m.type === "ready").length),
    )
    .toBe(1);
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "true");
  for (const id of ["connect", "save", "add-table"])
    await expect(page.locator("#" + id)).toBeDisabled();
  await page.evaluate(() =>
    window.deliverDocument(window.OrmModel.empty("restored"), false),
  );
  await expect(page.locator("#schema-name")).toHaveText("restored");
  await expect(page.locator("#save")).toBeDisabled();
  await page.evaluate(() => window.postMessage({ type: "idle" }, "*"));
  for (const id of ["connect", "save", "add-table"])
    await expect(page.locator("#" + id)).toBeEnabled();
});

test("host document replies replace optimistic edits and advance the next edit version", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.holdEdit = true;
  });
  await page.getByRole("button", { name: "Add table", exact: false }).click();
  await page.locator("#prompt-value").fill("unaccepted");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#save")).toBeDisabled();
  const firstEdit = await page.evaluate(() =>
    window.sent.find((message) => message.type === "edit"),
  );
  expect(firstEdit.version).toBe(1);
  expect(firstEdit.doc.tables.at(-1).name).toBe("unaccepted");
  await page.evaluate(() => {
    window.deliverDocument(window.OrmModel.empty("authoritative"), false);
  });
  await expect(page.locator("#table-count")).toHaveText("0");
  await expect(page.locator("#save")).toBeDisabled();
  await page.evaluate(() => {
    window.holdEdit = false;
    window.postMessage({ type: "idle" }, "*");
  });
  await page.getByRole("button", { name: "Add table", exact: false }).click();
  await page.locator("#prompt-value").fill("accepted");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator("#save")).toBeEnabled();
  await expect(page.locator("#selected-name")).toHaveText("accepted");
  const edits = await page.evaluate(() =>
    window.sent.filter((message) => message.type === "edit"),
  );
  expect(edits).toHaveLength(2);
  expect(edits[1].version).toBe(2);
  expect(edits[1].doc.schema).toBe("authoritative");
  await page.getByRole("button", { name: "Save design", exact: true }).click();
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({
    type: "save",
  });
});

test("draft renames retain references and history renders identifiers safely", async ({
  page,
}) => {
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "false");
  await page
    .getByRole("button", { name: "Rename draft table", exact: true })
    .click();
  await page.locator("#prompt-value").fill("clients");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator("#selected-name")).toHaveText("clients");
  expect(
    await page.evaluate(
      () =>
        window.design.tables
          .find((t) => t.name === "orders")
          .columns.find((c) => c.name === "customer_id").reference.table,
    ),
  ).toBe("clients");
  await page
    .locator(".field-row")
    .filter({ has: page.locator("strong", { hasText: /^customer_id$/ }) })
    .getByRole("button", { name: /^Edit column / })
    .click();
  await page.locator("#column-name").fill("client_id");
  await page.getByRole("button", { name: "Save column", exact: true }).click();
  await expect(page.locator("#column-list")).toContainText("client_id");
  expect(
    await page.evaluate(
      () =>
        window.design.tables
          .find((t) => t.name === "orders")
          .columns.find((c) => c.name === "customer_id").reference,
    ),
  ).toEqual({ table: "clients", column: "client_id" });
  await page
    .getByRole("button", { name: "Migration history", exact: true })
    .click();
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "history",
        history: [
          {
            id: "m1",
            description: "<img src=x onerror=alert(1)>",
            appliedAt: "2026-12-28",
            checksum: "verified-checksum",
          },
        ],
      },
      "*",
    ),
  );
  await expect(page.locator("#history-list")).toContainText(
    "verified-checksum",
  );
  await expect(page.locator("#history-list img")).toHaveCount(0);
});

test("Rust source preview is selectable, read-only, safely rendered and invalidated by edits", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Rust preview", exact: true }).click();
  await expect(page.locator("#code-view")).toBeVisible();
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "code",
        version: 1,
        files: [
          {
            name: "customers.rs",
            contents:
              "pub struct Customers { pub name: String }\n// <img src=x onerror=alert(1)>",
          },
          {
            name: "customers_crud.rs",
            contents: "pub async fn create_customers() {}",
          },
        ],
      },
      "*",
    ),
  );
  await expect(page.locator("#code-output")).toContainText(
    "pub struct Customers",
  );
  await expect(page.locator("#code-output img")).toHaveCount(0);
  await page.locator("#code-file").selectOption("customers_crud.rs");
  await expect(page.locator("#code-output")).toContainText("create_customers");
  await page
    .getByRole("button", { name: "Open file in editor", exact: true })
    .click();
  expect(
    await page.evaluate(() =>
      window.sent.findLast((m) => m.type === "open-code"),
    ),
  ).toEqual({ type: "open-code", name: "customers_crud.rs", version: 1 });
  await page.evaluate(() => window.deliverDocument(window.design));
  await expect(page.locator("#open-code")).toBeDisabled();
  await expect(page.locator("#code-output")).toContainText(
    "Preview selected live tables again",
  );
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "code",
        version: 1,
        files: [{ name: "stale.rs", contents: "obsolete source" }],
      },
      "*",
    ),
  );
  await expect(page.locator("#code-output")).not.toContainText(
    "obsolete source",
  );
});

test("fit includes the diagram without changing layout, and relationships navigate to related tables", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.design;
    doc.tables[0].position = { x: 40, y: 40 };
    doc.tables[1].position = { x: 1400, y: 900 };
    window.deliverDocument(doc);
  });
  await page.getByRole("button", { name: "Fit diagram", exact: true }).click();
  const viewport = await page.locator("#viewport").boundingBox();
  for (const card of await page.locator(".table-card").all()) {
    const box = await card.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(viewport.x);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.x + viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(
      viewport.y + viewport.height,
    );
  }
  expect(
    await page.evaluate(
      () => window.sent.filter((m) => m.type === "edit").length,
    ),
  ).toBe(0);
  await page.locator("#relationships summary").click();
  await page.getByRole("button", { name: "Go to orders", exact: true }).click();
  await expect(page.locator("#selected-name")).toHaveText("orders");
});

test("failed field edits retain the edit form and Cancel never changes the schema", async ({
  page,
}) => {
  await page
    .locator(".field-row")
    .first()
    .getByRole("button", { name: /^Edit column / })
    .click();
  await page.locator("#column-name").fill("name");
  await page.getByRole("button", { name: "Save column", exact: true }).click();
  await expect(page.locator("#status")).toContainText(/duplicate/i);
  await expect(
    page.getByRole("button", { name: "Save column", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel edit", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add column", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.design.tables[0].columns[0].name),
  ).toBe("customer_id");
  expect(
    await page.evaluate(
      () => window.sent.filter((m) => m.type === "edit").length,
    ),
  ).toBe(0);
});

test("Changes shows drafts before review, retains reviewed SQL on layout edits and clears it after schema edits", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(page.locator("#changes-list")).toContainText(
    "Create table customers",
  );
  await page
    .getByRole("button", { name: "Review migration", exact: true })
    .click();
  await expect(page.locator("#changes-list")).toContainText("CREATE TABLE");
  await page.evaluate(() => {
    const doc = window.design;
    doc.tables[0].position = { x: 120, y: 80 };
    window.deliverDocument(doc);
  });
  await expect(page.locator("#changes-list")).toContainText("CREATE TABLE");
  await page.evaluate(() => {
    const doc = window.design;
    doc.tables[0].columns.push({
      name: "phone",
      dataType: "text",
      nullable: true,
      draft: true,
    });
    window.deliverDocument(doc);
  });
  await expect(page.locator("#changes-list")).not.toContainText("CREATE TABLE");
  await expect(page.locator("#changes-list")).toContainText(
    "Create table customers",
  );
});

test("collection connections render collection metadata and enable typed models and disable database writes", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.OrmModel.empty("default_database", "chromadb");
    doc.tables = [
      {
        name: "knowledge",
        columns: [
          {
            name: "Collection ID",
            dataType: "collection-123",
            nullable: false,
          },
        ],
      },
    ];
    window.postMessage(
      {
        type: "document",
        doc,
        version: 2,
        live: true,
        provider: "chromadb",
        capabilities: {
          label: "ChromaDB",
          kind: "collections",
          editable: false,
        },
        generation: { tables: ["knowledge"] },
      },
      "*",
    );
  });
  await expect(page.locator("#designer-title")).toHaveText(
    "ChromaDB collection explorer",
  );
  await expect(page.locator("#summary")).toContainText("1 collections");
  await expect(page.locator(".table-card .tag")).toHaveText("COLLECTION");
  await expect(page.locator("#provider-capabilities")).toContainText(
    "Embeddings",
  );
  for (const id of ["sql", "apply", "add-table", "view-history"])
    await expect(page.locator("#" + id)).toBeDisabled();
  await expect(page.locator("#view-code")).toBeEnabled();
  await expect(page.locator("#tables input[type=checkbox]")).toBeEnabled();
  await expect(page.locator("#generate")).toBeEnabled();
  await expect(page.locator("#column-form")).toBeHidden();
  await expect(page.locator("#column-list")).toContainText("collection-123");
  await expect(page.locator("#column-list")).not.toContainText("inserts");
  await expect(page.locator("#fit")).toBeEnabled();
});

test("Pinecone is labeled as an index explorer and keeps relational operations disabled", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.OrmModel.empty("project", "pinecone");
    doc.tables = [
      {
        name: "articles",
        columns: [
          {
            name: "Field embedding",
            dataType: "dense_vector · dimensions 1536",
            nullable: false,
          },
        ],
      },
    ];
    window.postMessage(
      {
        type: "document",
        doc,
        version: 2,
        live: true,
        provider: "pinecone",
        capabilities: {
          label: "Pinecone",
          kind: "collections",
          objectNoun: "index",
          editable: false,
        },
        generation: { tables: [] },
      },
      "*",
    );
  });
  await expect(page.locator("#designer-title")).toHaveText(
    "Pinecone index explorer",
  );
  await expect(page.locator("#explorer-kind")).toHaveText("INDEXES");
  await expect(page.locator(".table-card .tag")).toHaveText("INDEX");
  await expect(page.locator("#inspector-kind")).toHaveText("INDEX DETAILS");
  await expect(page.locator("#workflow-tagline")).toContainText(
    "metadata explorer",
  );
  await expect(page.locator("#inspector-hint")).toContainText(
    "unavailable for this provider",
  );
  await expect(page.locator("#column-list")).toContainText("dimensions 1536");
  for (const id of ["generate", "sql", "apply", "add-table"])
    await expect(page.locator("#" + id)).toBeDisabled();
  await expect(page.locator("#fit")).toBeEnabled();
});

test("bottom data grid renders bounded rows as text, distinguishes NULL and ignores stale selection results", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.OrmModel.example();
    for (const table of doc.tables) {
      delete table.draft;
      for (const col of table.columns) delete col.draft;
    }
    window.deliverDocument(doc, true);
  });
  await page.getByRole("button", { name: "customers", exact: true }).click();
  const sample = await page.evaluate(() =>
    window.sent.findLast((m) => m.type === "sample"),
  );
  expect(sample.table).toBe("customers");
  await page.evaluate(
    (sample) =>
      window.postMessage(
        {
          ...sample,
          type: "data",
          data: {
            columns: ["id", "note", "absent"],
            rows: Array.from({ length: 14 }, (_, id) => [
              id,
              '<img src=x onerror="window.rowXss=true">',
              null,
            ]),
            note: "Read-only; 10 maximum",
          },
        },
        "*",
      ),
    sample,
  );
  await expect(page.locator("#data-grid tbody tr")).toHaveCount(10);
  await expect(page.locator("#data-grid tbody tr").first()).toContainText(
    "NULL",
  );
  await expect(page.locator("#data-grid img")).toHaveCount(0);
  expect(await page.evaluate(() => window.rowXss)).toBeUndefined();
  await page.getByRole("button", { name: "orders", exact: true }).click();
  await expect(page.locator("#data-grid tbody tr")).toHaveCount(0);
  await page.evaluate(
    (sample) =>
      window.postMessage(
        {
          ...sample,
          type: "data",
          data: { columns: ["secret"], rows: [["stale record"]] },
        },
        "*",
      ),
    sample,
  );
  await expect(page.locator("#data-grid")).not.toContainText("stale record");
  const next = await page.evaluate(() =>
    window.sent.findLast((m) => m.type === "sample"),
  );
  await page.evaluate(
    (next) =>
      window.postMessage(
        { ...next, type: "data", error: "Read permission denied" },
        "*",
      ),
    next,
  );
  await expect(page.locator("#data-note")).toHaveText("Read permission denied");
});

test("diagrams retain independent layouts and membership without changing generation", async ({
  page,
}) => {
  const before = await page.evaluate(() =>
    structuredClone(window.design.tables[0].position),
  );
  await page.locator("#filter").fill("customers");
  await page.locator("#diagram-add").click();
  await page.locator("#prompt-value").fill("Billing");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator("#diagram option")).toHaveCount(2);
  const id = await page.locator("#diagram").inputValue();
  await page.locator("#filter").fill("");
  await expect(page.locator(".table-card")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Add orders to diagram", exact: true })
    .click();
  await expect(page.locator(".table-card")).toHaveCount(2);
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "false");
  await page
    .locator('[data-table="customers"] .card-title')
    .press("ArrowRight");
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "false");
  const moved = await page.evaluate(() =>
    structuredClone(window.design.tables[0].position),
  );
  expect(moved.x).toBe(before.x + 20);
  await page.locator("#diagram").selectOption("all");
  expect(await page.evaluate(() => window.design.tables[0].position)).toEqual(
    before,
  );
  await page.locator("#diagram").selectOption(id);
  expect(await page.evaluate(() => window.design.tables[0].position)).toEqual(
    moved,
  );
  expect(
    await page.evaluate(
      () => window.sent.filter((m) => m.type === "edit").at(-1).selection,
    ),
  ).toEqual([]);
});
test("query form sends structured input and safely renders transient results", async ({
  page,
}) => {
  await page.evaluate(() => {
    const doc = window.OrmModel.example();
    for (const table of doc.tables) {
      delete table.draft;
      for (const column of table.columns) delete column.draft;
    }
    window.deliverDocument(doc, true);
  });
  await page.locator("#view-query").click();
  await page.locator("#query-columns").selectOption(["customer_id", "email"]);
  await page.locator("#query-filter-column").selectOption("email");
  await page.locator("#query-value").fill("' OR TRUE --");
  await page.locator("#query-limit").fill("3");
  await page.locator("#query-run").click();
  expect(
    await page.evaluate(
      () =>
        window.sent.findLast((m) => m.type === "query").request.filter.value,
    ),
  ).toBe("' OR TRUE --");
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "query",
        version: 2,
        data: {
          columns: ["customer_id", "email"],
          rows: [
            ["1", "<img src=x onerror=alert(1)>"],
            ["2", null],
          ],
          sql: "SELECT … LIMIT 3",
          note: "Bounded SELECT.",
        },
      },
      "*",
    ),
  );
  await expect(page.locator("#query-grid tbody tr")).toHaveCount(2);
  await expect(page.locator("#query-grid img")).toHaveCount(0);
  await expect(page.locator("#query-csv")).toBeEnabled();
  await page.evaluate(() => window.deliverDocument(window.design, true));
  await expect(page.locator("#query-csv")).toBeDisabled();
  await expect(page.locator("#query-grid tbody tr")).toHaveCount(0);
});
test("comparison safely filters differences and invalidates after schema edits", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "comparison",
        version: 1,
        label: "saved target",
        report: {
          source: "app",
          target: "other",
          differences: [
            {
              kind: "Column",
              table: "customers",
              name: "<script>bad</script>",
              status: "Missing in target",
              expected: { dataType: "text" },
              actual: null,
            },
            {
              kind: "Table",
              table: "orders",
              name: "orders",
              status: "Extra in target",
              expected: null,
              actual: [],
            },
          ],
        },
      },
      "*",
    ),
  );
  await expect(page.locator("#compare-results details")).toHaveCount(2);
  await page.locator("#compare-filter").fill("customers");
  await expect(page.locator("#compare-results details")).toHaveCount(1);
  await expect(page.locator("#compare-results script")).toHaveCount(0);
  await expect(page.locator("#compare-export")).toBeEnabled();
  await page.evaluate(() => {
    const doc = structuredClone(window.design);
    doc.tables.pop();
    window.deliverDocument(doc, true);
  });
  await expect(page.locator("#compare-results details")).toHaveCount(0);
  await expect(page.locator("#compare-export")).toBeDisabled();
});

for (const theme of [
  {
    name: "vscode-light",
    background: "#ffffff",
    foreground: "#202020",
    panel: "#f3f3f3",
  },
  {
    name: "vscode-dark",
    background: "#181818",
    foreground: "#eeeeee",
    panel: "#252525",
  },
  {
    name: "vscode-high-contrast",
    background: "#000000",
    foreground: "#ffffff",
    panel: "#000000",
  },
  {
    name: "vscode-high-contrast-light",
    background: "#ffffff",
    foreground: "#000000",
    panel: "#ffffff",
  },
]) {
  test(`${theme.name} follows host tokens and keeps diagram controls readable`, async ({
    page,
  }) => {
    await page.evaluate((theme) => {
      document.body.className = theme.name;
      const tokens = {
        "editor-background": theme.background,
        "editor-foreground": theme.foreground,
        "editorWidget-background": theme.panel,
        "sideBar-background": theme.panel,
        "sideBarSectionHeader-background": theme.panel,
        "button-secondaryBackground": theme.panel,
        "button-secondaryForeground": theme.foreground,
        "input-background": theme.background,
        "input-foreground": theme.foreground,
        descriptionForeground: theme.foreground,
        focusBorder: "#007acc",
        contrastBorder: theme.foreground,
      };
      for (const [name, value] of Object.entries(tokens))
        document.documentElement.style.setProperty("--vscode-" + name, value);
    }, theme);
    const expected = await page.evaluate(({ foreground, panel }) => {
      const el = document.createElement("span");
      document.body.append(el);
      el.style.color = foreground;
      el.style.backgroundColor = panel;
      const result = {
        color: getComputedStyle(el).color,
        background: getComputedStyle(el).backgroundColor,
      };
      el.remove();
      return result;
    }, theme);
    await expect(page.locator(".card-title").first()).toHaveCSS(
      "color",
      expected.color,
    );
    await expect(page.locator(".card-title").first()).toHaveCSS(
      "background-color",
      expected.background,
    );
    await expect(page.locator("#filter")).toHaveCSS("color", expected.color);
    if (theme.name.includes("high-contrast"))
      await expect(page.locator(".table-card").first()).toHaveCSS(
        "border-top-width",
        "2px",
      );
  });
}

test("keyboard users retain card focus after edits and can read relationships without the diagram", async ({
  page,
}) => {
  const title = page.locator('[data-table="customers"] .card-title');
  await title.focus();
  await expect(title).toHaveAttribute("aria-describedby", "diagram-help");
  const before = await page.evaluate(() => window.design.tables[0].position.x);
  await title.press("ArrowRight");
  await expect(title).toBeFocused();
  expect(await page.evaluate(() => window.design.tables[0].position.x)).toBe(
    before + 20,
  );
  await title.press("Enter");
  await expect(title).toHaveAttribute("aria-pressed", "true");
  await page.locator("#relationships summary").first().click();
  await expect(page.locator("#relationships")).toContainText("orders");
  await expect(page.locator("#relations")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  await page.locator(".skip-link").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#designer-title")).toBeFocused();
});

test("Cancel remains available while the designer is busy and protected writes explain their phase", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.postMessage(
      { type: "busy", label: "Running read-only query…", cancellable: true },
      "*",
    ),
  );
  await expect(page.locator("#controls")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#connect")).toBeDisabled();
  await expect(page.locator("#operation-cancel")).toBeEnabled();
  await page.locator("#operation-cancel").click();
  expect(
    await page.evaluate(() => window.sent.some((m) => m.type === "cancel")),
  ).toBe(true);
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "busy",
        label: "Writing managed Rust files; wait for completion.",
        cancellable: false,
      },
      "*",
    ),
  );
  await expect(page.locator("#operation-cancel")).toBeHidden();
  await expect(page.locator("#operation-label")).toContainText(
    "wait for completion",
  );
  await page.evaluate(() => window.postMessage({ type: "idle" }, "*"));
  await expect(page.locator("#operation")).toBeHidden();
});

test("Rust generation guidance exposes setup and Cargo checking after generation", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Rust preview", exact: true }).click();
  await expect(page.locator(".generation-steps")).toContainText(
    "Cargo project",
  );
  await expect(page.locator("#setup-code")).toBeDisabled();
  await page.evaluate(() =>
    window.postMessage({ type: "generated", output: "/project/src/db" }, "*"),
  );
  await expect(page.locator("#generation-result")).toContainText(
    "/project/src/db",
  );
  await page.locator("#setup-code").click();
  await page.locator("#check-project").click();
  expect(
    await page.evaluate(() =>
      window.sent
        .filter((m) => ["setup-code", "check-project"].includes(m.type))
        .map((m) => m.type),
    ),
  ).toEqual(["setup-code", "check-project"]);
});

test("editor font size and narrow panes retain readable controls and reachable inspector", async ({
  page,
}) => {
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--vscode-font-size", "18px"),
  );
  await expect(page.locator("#connect")).toHaveCSS("font-size", "18px");
  await page.setViewportSize({ width: 750, height: 950 });
  const explorer = await page.locator(".explorer").boundingBox();
  const workspace = await page.locator(".workspace").boundingBox();
  expect(workspace.y).toBeGreaterThanOrEqual(explorer.y + explorer.height - 1);
  await page.locator("#column-name").scrollIntoViewIfNeeded();
  await expect(page.locator("#column-name")).toBeInViewport();
});
