"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../media/model");
const D = require("../src/design-document");
const S = require("../src/schema-tools");
const Q = require("../src/query-builder");
test("diagram documents upgrade, preserve independent layouts and reject corrupt views", () => {
  const wrapper = D.createDesign("app", true);
  delete wrapper.diagrams;
  delete wrapper.activeDiagram;
  const upgraded = D.parseDocument(JSON.stringify(wrapper));
  assert.equal(upgraded.activeDiagram, "all");
  upgraded.diagrams.push({
    id: "billing",
    name: "Billing",
    tables: ["customers"],
    positions: { customers: { x: 500, y: 50 } },
  });
  upgraded.activeDiagram = "billing";
  assert.deepEqual(D.parseDocument(D.serializeDocument(upgraded)), upgraded);
  const changed = D.updateDesign(upgraded, structuredClone(upgraded.design));
  assert.deepEqual(changed.diagrams, upgraded.diagrams);
  changed.diagrams[1].positions.customers.x = Infinity;
  assert.throws(() => D.serializeDocument(changed), /diagram position/);
});
test("schema comparison ignores layout and local schema labels but reports column, key and relationship changes", () => {
  const source = M.example(),
    target = structuredClone(source);
  target.tables[0].position = { x: 900, y: 300 };
  assert.equal(S.compare(source, target).differences.length, 0);
  target.tables[0].columns[1].nullable = !target.tables[0].columns[1].nullable;
  target.tables.pop();
  const result = S.compare(source, target);
  assert.ok(
    result.differences.some(
      (d) => d.kind === "Column" && d.status === "Changed in target",
    ),
  );
  assert.ok(
    result.differences.some(
      (d) => d.kind === "Table" && d.status === "Missing in target",
    ),
  );
  assert.match(S.reportMarkdown(result), /No changes|no changes applied/i);
  const vector = M.empty("v", "milvus");
  vector.tables = [
    {
      name: "items",
      columns: [{ name: "Load state", dataType: "Loading", nullable: false }],
      recordSchema: { kind: "milvus", fields: [] },
    },
  ];
  const live = structuredClone(vector);
  live.tables[0].columns[0].dataType = "Loaded";
  assert.equal(S.compare(vector, live).differences.length, 0);
});
test("exports contain diagrams and definitions, escape hostile names and omit connection/recovery data", () => {
  const wrapper = D.createDesign("app", true);
  wrapper.diagrams.push({
    id: "one",
    name: '<script>alert("diagram")</script>',
    tables: ["customers"],
    positions: {},
  });
  wrapper.connection = {
    token: "private-credential",
    url: "postgres://user:password@host/db",
  };
  wrapper.generation.output = "private-output-path";
  const html = S.documentation(wrapper, "html"),
    md = S.documentation(wrapper, "md");
  assert.ok(html.includes("<svg"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>"));
  for (const contents of [html, md]) {
    assert.ok(contents.includes("customers"));
    assert.ok(!contents.includes("private-credential"));
    assert.ok(!contents.includes("private-output-path"));
    assert.ok(!contents.includes("user:password"));
  }
  assert.ok(
    S.csv({
      columns: ["note"],
      rows: [['=HYPERLINK("bad")'], ['a,"b"'], [null]],
    }).includes('"\'=HYPERLINK(""bad"")"'),
  );
});
test("query builder validates live identifiers, bounds and literal escaping across relational dialects", () => {
  for (const dialect of ["duckdb", "sqlite", "mariadb"]) {
    const doc = M.empty("main", dialect);
    doc.tables = [
      {
        name: "items",
        columns: [{ name: "note", dataType: "TEXT", nullable: true }],
      },
    ];
    const request = {
      schema: "main",
      table: "items",
      columns: ["note"],
      limit: 5,
      descending: false,
      orderBy: "note",
      filter: { column: "note", operator: "equals", value: "' OR 1=1; --\\" },
    };
    const built = Q.parts(doc, request);
    assert.equal(built.limit, 5);
    assert.ok(
      dialect === "mariadb"
        ? built.where.includes("CONVERT(X'")
        : built.where.includes("'' OR"),
    );
    assert.throws(
      () => Q.parts(doc, { ...request, columns: ["note; DROP TABLE items"] }),
      /accessible/,
    );
    assert.throws(() => Q.parts(doc, { ...request, limit: 101 }), /1–100/);
    assert.throws(
      () =>
        Q.parts(doc, {
          ...request,
          filter: { ...request.filter, operator: "DROP" },
        }),
      /Invalid/,
    );
  }
});

test("declared draft keys and references compare equal to the equivalent imported catalog", () => {
  const source = M.example(),
    target = structuredClone(source);
  target.catalog.keys = [];
  target.catalog.relationships = [];
  for (const table of target.tables) {
    delete table.draft;
    const primary = table.columns
      .filter((column) => column.primaryKey)
      .map((column) => column.name);
    if (primary.length)
      target.catalog.keys.push({
        schema: target.schema,
        table: table.name,
        name: table.name + "_pkey",
        columns: primary,
        primary: true,
      });
    for (const column of table.columns) {
      if (column.reference)
        target.catalog.relationships.push({
          name: table.name + "_fkey",
          from_schema: target.schema,
          from_table: table.name,
          to_schema: target.schema,
          to_table: column.reference.table,
          columns: [
            {
              from: column.name,
              to: column.reference.column,
              nullable: !!column.nullable,
            },
          ],
          cardinality: "many-to-one",
          validated: true,
          enforced: true,
          deferrable: false,
          initially_deferred: false,
          on_update: "no action",
          on_delete: "no action",
        });
      delete column.draft;
      delete column.primaryKey;
      delete column.reference;
    }
  }
  assert.deepEqual(S.compare(source, target).differences, []);
  target.catalog.relationships[0].on_delete = "cascade";
  assert.ok(
    S.compare(source, target).differences.some(
      (entry) => entry.kind === "Relationship",
    ),
  );
});
