const { test, expect } = require("@playwright/test");
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let state;
    window.sent = [];
    window.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (s) => {
        state = s;
        window.design = s.doc;
      },
      postMessage: (m) => {
        window.sent.push(m);
        if (m.type === "sql") window.sql = window.OrmModel.migration(m.doc);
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
  await page.getByRole("button", { name: "Preview SQL" }).click();
  await expect
    .poll(() => page.evaluate(() => window.sql))
    .toContain('CREATE TABLE "app"."payments"');
  await expect
    .poll(() => page.evaluate(() => window.sql))
    .toContain('REFERENCES "app"."orders" ("order_id")');
  const card = page.locator('[data-table="payments"]');
  const before = await card.boundingBox();
  const title = await card.locator(".card-title").boundingBox();
  await page.mouse.move(title.x + 50, title.y + 15);
  await page.mouse.down();
  await page.mouse.move(title.x + 100, title.y + 70);
  await page.mouse.up();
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
    window.postMessage({ type: "document", doc, live: true }, "*");
  });
  await expect(page.locator(".table-card")).toHaveCount(1);
  await expect(page.locator(".table-card img")).toHaveCount(0);
  await expect(page.locator("#selected-name")).toContainText("<img");
  await expect(
    page.getByRole("button", { name: "Generate Rust" }),
  ).toBeEnabled();
});
