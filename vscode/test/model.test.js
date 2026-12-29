"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../media/model");
test("new-table SQL quotes identifiers and creates foreign keys after tables", () => {
  const doc = M.example();
  doc.schema = 'a"b';
  const sql = M.migration(doc);
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS "a""b"/);
  assert.match(sql, /GENERATED ALWAYS AS IDENTITY NOT NULL/);
  assert.ok(sql.indexOf("ADD FOREIGN KEY") > sql.lastIndexOf("CREATE TABLE"));
  assert.match(sql, /REFERENCES "a""b"\."customers" \("customer_id"\)/);
});
test("existing schema produces additive migrations without recreating existing objects", () => {
  const doc = M.example();
  for (const table of doc.tables) {
    table.draft = false;
    for (const col of table.columns) delete col.reference;
  }
  assert.equal(M.migration(doc), "-- No pending schema additions.\n");
  doc.tables[0].columns.push({
    name: "phone",
    dataType: "text",
    nullable: true,
    draft: true,
  });
  const sql = M.migration(doc);
  assert.match(sql, /ALTER TABLE "app"\."customers" ADD COLUMN "phone" text;/);
  assert.doesNotMatch(sql, /CREATE TABLE|DROP /);
});
test("invalid default/type, duplicate identifiers, oversized names and nullable PK fail closed", () => {
  for (const edit of [
    (d) => (d.tables[0].columns[1].default = "0; DROP TABLE x"),
    (d) => (d.tables[0].columns[1].dataType = "text; SELECT 1"),
    (d) => d.tables.push(structuredClone(d.tables[0])),
    (d) => (d.schema = "é".repeat(32)),
    (d) => (d.tables[0].columns[0].nullable = true),
    (d) => (d.tables[0].columns[0].dataType = "numeric(29,2)"),
  ]) {
    const doc = M.example();
    edit(doc);
    assert.throws(() => M.migration(doc));
  }
});
test("references require compatible, single-column unique targets", () => {
  const doc = M.example();
  doc.tables[1].columns[1].reference.column = "email";
  assert.throws(() => M.migration(doc));
  doc.tables[1].columns[1].reference.column = "customer_id";
  doc.tables[1].columns[1].dataType = "text";
  assert.throws(() => M.migration(doc));
});
test("literal defaults cannot escape the transaction or change string settings", () => {
  const doc = M.example();
  doc.tables[0].columns[1].default = "'O''Brien\\folder'";
  assert.match(M.migration(doc), /SET LOCAL standard_conforming_strings = on/);
  assert.match(M.migration(doc), /DEFAULT 'O''Brien\\folder'/);
});
test("unrecognized catalog payloads and unsupported formats fail", () => {
  assert.throws(() => M.validate({ formatVersion: 2 }));
  const doc = M.example();
  doc.catalog.relationships = [{ columns: [null] }];
  assert.throws(() => M.validate(doc));
});
test("imported FK targets require immediate unique keys while legacy drafts remain readable", () => {
  const doc = M.empty("public");
  const parent = {
    name: "parent",
    columns: [{ name: "id", dataType: "bigint", nullable: false }],
  };
  const child = {
    name: "child",
    draft: true,
    columns: [{
      name: "parent_id", dataType: "bigint", nullable: true,
      reference: { table: "parent", column: "id" },
    }],
  };
  doc.tables = [parent, child];
  const key = { schema: "public", table: "parent", columns: ["id"] };
  doc.catalog.keys = [key];
  const original = structuredClone(doc);
  assert.equal(M.validate(doc), doc);
  assert.deepEqual(doc, original, "opening a legacy document preserves its draft reference");
  assert.equal(M.canReference(doc, parent, parent.columns[0]), false);
  assert.throws(() => M.migration(doc), /eligibility is unknown.*reload the database/);
  for (const primary of [false, true]) {
    key.primary = primary;
    key.referenceable = false;
    assert.equal(M.canReference(doc, parent, parent.columns[0]), false);
    assert.throws(() => M.migration(doc), /non-deferrable/);
    key.referenceable = true;
    assert.equal(M.canReference(doc, parent, parent.columns[0]), true);
    assert.match(M.migration(doc), /REFERENCES "public"\."parent" \("id"\)/);
  }
  key.referenceable = "true";
  assert.throws(() => M.validate(doc), /non-deferrable|Invalid catalog key/);
});
