"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../media/model");
const D = require("../src/design-document");
const column = (name, extra = {}) => ({
  name,
  dataType: "bigint",
  nullable: true,
  ...extra,
});
function live() {
  const doc = M.empty("public");
  doc.tables = [
    { name: "parent", columns: [column("id", { nullable: false })] },
  ];
  doc.catalog.keys = [
    {
      schema: "public",
      table: "parent",
      name: "parent_pkey",
      columns: ["id"],
      primary: true,
      referenceable: true,
    },
  ];
  return doc;
}
function connected() {
  return D.rebase(D.createDesign("public"), live());
}
function pending() {
  const wrapper = connected();
  const design = structuredClone(wrapper.design);
  design.tables[0].position = { x: 20, y: 40 };
  design.tables[0].columns.push(column("extra", { draft: true }));
  design.tables.push({
    name: "child",
    draft: true,
    position: { x: 50, y: 60 },
    columns: [
      column("parent_id", { reference: { table: "parent", column: "id" } }),
    ],
  });
  wrapper.generation = { tables: ["parent"], output: "/tmp/generated" };
  return D.updateDesign(wrapper, design);
}
test("durable design save/reopen retains identity, baseline, drafts and preferences without mutating inputs", () => {
  const wrapper = pending();
  wrapper.pendingMigration = {
    path: "/tmp/plan.json",
    id: "plan-1",
    checksum: "checksum",
    status: "planned",
  };
  const original = structuredClone(wrapper);
  assert.deepEqual(D.parseDocument(D.serializeDocument(wrapper)), wrapper);
  assert.deepEqual(wrapper, original);
  assert.equal(wrapper.baseline.tables[0].columns.length, 1);
  assert.equal(wrapper.design.tables[0].columns.length, 2);
});
test("attempted migration pointers survive saving, reopening and later draft edits", () => {
  const wrapper = pending();
  wrapper.pendingMigration = {
    path: "/tmp/attempted-plan.json",
    id: "attempt-1",
    checksum: "bound-checksum",
    status: "attempted",
  };
  const reopened = D.parseDocument(D.serializeDocument(wrapper));
  const design = structuredClone(reopened.design);
  design.tables[0].columns.push(column("after_attempt", { draft: true }));
  const updated = D.updateDesign(reopened, design);
  const saved = D.parseDocument(D.serializeDocument(updated));
  assert.deepEqual(saved.pendingMigration, wrapper.pendingMigration);
  assert.ok(
    saved.design.tables[0].columns.some(
      (col) => col.name === "after_attempt" && col.draft,
    ),
  );
  assert.ok(
    !wrapper.design.tables[0].columns.some(
      (col) => col.name === "after_attempt",
    ),
  );
  assert.deepEqual(saved.baseline, wrapper.baseline);
});
test("legacy flat documents upgrade losslessly, including unverified draft references", () => {
  const flat = pending().design;
  delete flat.catalog.keys[0].referenceable;
  const original = structuredClone(flat);
  const upgraded = D.parseDocument(JSON.stringify(flat));
  assert.deepEqual(upgraded.design, original);
  assert.equal(upgraded.baseline.tables.length, 1);
  assert.equal(upgraded.baseline.tables[0].columns.length, 1);
  assert.equal(upgraded.baseline.catalog.keys[0].referenceable, undefined);
  assert.equal(upgraded.design.tables[1].columns[0].reference.table, "parent");
  assert.throws(() => M.migration(upgraded.design), /eligibility is unknown/);
  assert.deepEqual(D.parseDocument(D.serializeDocument(upgraded)), upgraded);
  assert.equal(D.parseDocument(JSON.stringify(M.example())).baseline, null);
});
test("updates reject modifications, drops and forged imported objects while allowing draft edits and layout", () => {
  const wrapper = pending();
  for (const edit of [
    (doc) => doc.tables.shift(),
    (doc) => {
      doc.tables[0].columns[0].nullable = true;
    },
    (doc) => {
      doc.catalog.keys = [];
    },
    (doc) => {
      doc.tables[1].draft = false;
    },
    (doc) => {
      doc.schema = "other";
    },
  ]) {
    const design = structuredClone(wrapper.design);
    edit(design);
    assert.throws(
      () => D.updateDesign(wrapper, design),
      /conflict|Foreign keys|relationships/,
    );
  }
  const design = structuredClone(wrapper.design);
  design.tables[0].position.x = 99;
  design.tables[0].columns.push(column("later", { draft: true }));
  const result = D.updateDesign(wrapper, design);
  assert.equal(result.design.tables[0].position.x, 99);
  assert.equal(wrapper.design.tables[0].position.x, 20);
  assert.deepEqual(result.baseline, wrapper.baseline);
});
test("refresh preserves drafts and layout, adopts unrelated changes and enriches legacy key metadata", () => {
  const wrapper = pending();
  delete wrapper.baseline.catalog.keys[0].referenceable;
  delete wrapper.design.catalog.keys[0].referenceable;
  const next = live();
  next.tables.push({ name: "unrelated", columns: [column("value")] });
  const result = D.rebase(wrapper, next);
  assert.deepEqual(result.design.tables[0].position, { x: 20, y: 40 });
  assert.ok(
    result.design.tables[0].columns.some(
      (col) => col.name === "extra" && col.draft,
    ),
  );
  assert.ok(
    result.design.tables.some((table) => table.name === "child" && table.draft),
  );
  assert.ok(result.design.tables.some((table) => table.name === "unrelated"));
  assert.deepEqual(result.generation, wrapper.generation);
  assert.equal(result.connectionProfileId, wrapper.connectionProfileId);
  assert.equal(wrapper.baseline.catalog.keys[0].referenceable, undefined);
});
test("refresh rejects draft collisions, changed dependencies and schema mismatches", () => {
  const wrapper = pending();
  for (const edit of [
    (doc) => doc.tables.push({ name: "child", columns: [] }),
    (doc) => doc.tables[0].columns.push(column("extra")),
    (doc) => doc.tables[0].columns.push(column("unrelated_column")),
    (doc) => {
      doc.tables[0].columns[0].dataType = "integer";
    },
    (doc) => {
      doc.catalog.keys[0].referenceable = false;
    },
    (doc) => {
      doc.schema = "other";
    },
  ]) {
    const next = live();
    edit(next);
    assert.throws(() => D.rebase(wrapper, next), /conflict/);
  }
  const original = structuredClone(wrapper);
  assert.throws(() => D.rebase(wrapper, M.empty("public")), /conflict/);
  assert.deepEqual(wrapper, original);
  assert.equal(
    D.rebase(D.createDesign("public"), live()).baseline.tables.length,
    1,
  );
});
function appliedFixture() {
  const wrapper = pending();
  const plan = structuredClone(wrapper.design.tables);
  const next = live();
  next.tables[0].columns.push(column("extra"));
  next.tables.push({ name: "child", columns: [column("parent_id")] });
  next.catalog.relationships.push({
    name: "child_parent_id_fkey",
    from_schema: "public",
    from_table: "child",
    to_schema: "public",
    to_table: "parent",
    columns: [{ from: "parent_id", to: "id" }],
  });
  wrapper.pendingMigration = {
    path: "/tmp/plan.json",
    id: "plan-1",
    checksum: "checksum",
    status: "committed",
  };
  return { wrapper, plan, next };
}
test("post-apply refresh clears only committed additions and retains later additions and layout", () => {
  const { wrapper, plan, next } = appliedFixture();
  wrapper.design.tables[0].columns.push(
    column("later_parent", { draft: true }),
  );
  wrapper.design.tables[1].columns.push(column("later_child", { draft: true }));
  wrapper.design.tables.push({
    name: "later_table",
    draft: true,
    columns: [column("id")],
  });
  const original = structuredClone(wrapper);
  const result = D.afterApply(wrapper, next, plan);
  assert.equal(result.pendingMigration, null);
  assert.equal(
    result.design.tables[0].columns.find((col) => col.name === "extra").draft,
    undefined,
  );
  assert.equal(result.design.tables[1].draft, undefined);
  assert.equal(
    result.design.tables[1].columns.find((col) => col.name === "later_child")
      .draft,
    true,
  );
  assert.equal(
    result.design.tables[0].columns.find((col) => col.name === "later_parent")
      .draft,
    true,
  );
  assert.equal(result.design.tables[2].draft, true);
  assert.deepEqual(result.design.tables[1].position, { x: 50, y: 60 });
  assert.deepEqual(result.baseline, next);
  assert.deepEqual(result.generation, wrapper.generation);
  assert.deepEqual(wrapper, original);
});
test("post-apply refresh fails safely when committed pending fields were edited, removed or not observed", () => {
  for (const edit of [
    ({ wrapper }) => {
      wrapper.design.tables[0].columns[1].nullable = false;
    },
    ({ wrapper }) => {
      wrapper.design.tables[0].columns.pop();
    },
    ({ next }) => {
      next.tables[0].columns.pop();
    },
    ({ next }) => {
      next.schema = "other";
    },
    ({ next }) => {
      next.tables[0].columns[0].nullable = true;
    },
    ({ next }) => {
      next.catalog.relationships = [];
    },
  ]) {
    const fixture = appliedFixture();
    edit(fixture);
    const original = structuredClone(fixture.wrapper);
    assert.throws(
      () => D.afterApply(fixture.wrapper, fixture.next, fixture.plan),
      /conflict/,
    );
    assert.deepEqual(fixture.wrapper, original);
  }
});
test("post-apply recovery accepts normalized optional plan fields and verifies committed primary keys", () => {
  const wrapper = D.createDesign("public");
  wrapper.design.tables.push({
    name: "new_table",
    draft: true,
    columns: [column("id", { nullable: false, primaryKey: true })],
  });
  const plan = structuredClone(wrapper.design.tables);
  Object.assign(plan[0].columns[0], {
    identity: false,
    generated: false,
    default: null,
    reference: null,
  });
  const next = M.empty("public");
  next.tables = [
    { name: "new_table", columns: [column("id", { nullable: false })] },
  ];
  assert.throws(
    () => D.afterApply(wrapper, next, plan),
    /primary key.*missing/,
  );
  next.catalog.keys = [
    {
      schema: "public",
      table: "new_table",
      name: "new_table_pkey",
      columns: ["id"],
      primary: true,
      referenceable: true,
    },
  ];
  const result = D.afterApply(wrapper, next, plan);
  assert.equal(result.design.tables[0].draft, undefined);
  assert.deepEqual(result.baseline, next);
});
test("wrapper validation rejects invalid identity, generation, pending state and inconsistent baselines", () => {
  for (const edit of [
    (doc) => {
      doc.projectId = "invalid";
    },
    (doc) => {
      doc.generation.output = null;
    },
    (doc) => {
      doc.pendingMigration = { status: "unknown" };
    },
    (doc) => {
      doc.baseline.tables = [];
    },
  ]) {
    const wrapper = connected();
    edit(wrapper);
    assert.throws(() => D.parseDocument(JSON.stringify(wrapper)));
  }
  const oversized = D.createDesign("public");
  oversized.generation.output = "x".repeat(5 * 1024 * 1024);
  assert.throws(() => D.serializeDocument(oversized), /5 MiB/);
});
test("missing live schemas preserve offline drafts and reject disappearance of imported objects", () => {
  const wrapper = D.createDesign("new_schema", true);
  const original = structuredClone(wrapper);
  const result = D.rebase(wrapper, null);
  assert.equal(result.baseline, null);
  assert.deepEqual(result.design, wrapper.design);
  assert.deepEqual(wrapper, original);
  assert.equal(D.rebase(D.createDesign("new_schema"), null).baseline, null);
  assert.throws(() => D.rebase(connected(), null), /schema is missing/);
  assert.throws(() => D.rebase(pending(), null), /schema is missing/);
});
