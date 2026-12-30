"use strict";
const { randomUUID } = require("node:crypto");
const M = require("../media/model");
const clone = (value) => structuredClone(value);
const conflict = (text) => {
  throw Error("Design conflict: " + text);
};
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
const same = (a, b) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function imported(doc) {
  const result = clone(doc);
  result.tables = result.tables
    .filter((table) => !table.draft)
    .map((table) => {
      delete table.position;
      delete table.draft;
      table.columns = table.columns.filter((column) => !column.draft);
      for (const column of table.columns) delete column.draft;
      return table;
    });
  return result;
}
function columnDefinition(column) {
  const result = clone(column);
  delete result.draft;
  for (const key of ["identity", "primaryKey", "generated", "nullable"])
    result[key] = !!result[key];
  result.default = result.default || null;
  result.reference = result.reference || null;
  return result;
}
function snapshot(doc) {
  M.validate(doc);
  if (
    doc.tables.some(
      (table) => table.draft || table.columns.some((column) => column.draft),
    )
  )
    conflict("a live snapshot cannot contain draft additions.");
  return imported(doc);
}
function unchangedImports(baseline, design) {
  const actual = imported(design);
  const expected = baseline || M.empty(design.schema, design.dialect);
  if (!same(actual, expected))
    conflict(
      "existing tables, columns, and catalog metadata are read-only; refresh to accept live changes.",
    );
}
function validate(wrapper) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (
    !wrapper ||
    wrapper.formatVersion !== 2 ||
    !uuid.test(wrapper.projectId) ||
    !uuid.test(wrapper.connectionProfileId)
  )
    throw Error("Unsupported design document or invalid project identity.");
  M.validate(wrapper.design);
  wrapper.diagrams ??= [
    { id: "all", name: "All objects", tables: [], positions: {} },
  ];
  wrapper.activeDiagram ??= "all";
  if (
    !Array.isArray(wrapper.diagrams) ||
    !wrapper.diagrams.length ||
    wrapper.diagrams.length > 30 ||
    wrapper.diagrams[0]?.id !== "all"
  )
    throw Error("Invalid diagram collection.");
  const ids = new Set();
  for (const diagram of wrapper.diagrams) {
    if (
      !diagram ||
      typeof diagram.id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(diagram.id) ||
      ids.has(diagram.id) ||
      typeof diagram.name !== "string" ||
      !diagram.name.trim() ||
      diagram.name.length > 80 ||
      !Array.isArray(diagram.tables) ||
      diagram.tables.length > 200 ||
      diagram.tables.some((name) => typeof name !== "string") ||
      new Set(diagram.tables).size !== diagram.tables.length ||
      !diagram.positions ||
      typeof diagram.positions !== "object" ||
      Array.isArray(diagram.positions) ||
      Object.keys(diagram.positions).length > 200
    )
      throw Error("Invalid diagram definition.");
    for (const point of Object.values(diagram.positions))
      if (
        !point ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        point.x < 0 ||
        point.y < 0 ||
        point.x > 1000000 ||
        point.y > 1000000
      )
        throw Error("Invalid diagram position.");
    ids.add(diagram.id);
  }
  if (!ids.has(wrapper.activeDiagram))
    throw Error("Active diagram does not exist.");
  const engine = wrapper.provider || "postgres";
  if (engine !== (wrapper.design.dialect || "postgres"))
    throw Error("Design provider and catalog dialect differ.");
  if (
    engine !== "postgres" &&
    (wrapper.pendingMigration !== null ||
      wrapper.design.tables.some(
        (t) => t.draft || t.columns.some((c) => c.draft),
      ))
  )
    throw Error(
      "This database provider supports read-only exploration, not draft schema changes or migration application.",
    );
  if (wrapper.baseline !== null) {
    snapshot(wrapper.baseline);
    if (
      wrapper.baseline.schema !== wrapper.design.schema ||
      (wrapper.baseline.dialect || "postgres") !== engine
    )
      conflict("baseline and design schemas differ.");
  }
  unchangedImports(wrapper.baseline, wrapper.design);
  const generation = wrapper.generation;
  if (
    !generation ||
    !Array.isArray(generation.tables) ||
    generation.tables.some((name) => typeof name !== "string") ||
    typeof generation.output !== "string" ||
    generation.output.includes("\0")
  )
    throw Error("Invalid generation settings.");
  const pending = wrapper.pendingMigration;
  if (
    pending !== null &&
    (!pending ||
      !["planned", "attempted", "committed"].includes(pending.status) ||
      ["path", "id", "checksum"].some(
        (key) =>
          typeof pending[key] !== "string" ||
          !pending[key] ||
          pending[key].includes("\0"),
      ))
  )
    throw Error("Invalid pending migration record.");
  return wrapper;
}
function createDesign(schema, example = false, provider = "postgres") {
  if (provider === "postgres") M.identifier(schema);
  if (example && provider !== "postgres")
    throw Error("Example designs currently use PostgreSQL.");
  const design = example ? M.example() : M.empty(schema, provider);
  design.schema = schema;
  return validate({
    formatVersion: 2,
    ...(provider !== "postgres" ? { provider } : {}),
    projectId: randomUUID(),
    connectionProfileId: randomUUID(),
    baseline: null,
    design,
    generation: { tables: [], output: "" },
    pendingMigration: null,
  });
}
function parseDocument(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 5 * 1024 * 1024)
    throw Error("Design exceeds the 5 MiB size limit.");
  const doc = JSON.parse(text);
  if (doc?.formatVersion === 1) {
    M.validate(doc);
    const wrapper = createDesign(doc.schema, false, doc.dialect || "postgres");
    wrapper.design = doc;
    const baseline = imported(doc);
    wrapper.baseline = baseline.tables.length ? baseline : null;
    return validate(wrapper);
  }
  return validate(doc);
}
function serializeDocument(wrapper) {
  const text = JSON.stringify(validate(wrapper), null, 2) + "\n";
  if (Buffer.byteLength(text) > 5 * 1024 * 1024)
    throw Error("Design exceeds the 5 MiB size limit.");
  return text;
}
function updateDesign(wrapper, newDesign) {
  validate(wrapper);
  M.validate(newDesign);
  if (
    newDesign.schema !== wrapper.design.schema ||
    newDesign.dialect !== wrapper.design.dialect
  )
    conflict("the design schema cannot change; create a separate design.");
  unchangedImports(wrapper.baseline, newDesign);
  const result = clone(wrapper);
  result.design = clone(newDesign);
  return validate(result);
}
function dependencies(doc) {
  const names = new Set();
  for (const table of doc.tables) {
    const additions = table.columns.filter(
      (column) => table.draft || column.draft,
    );
    if (!table.draft && additions.length) names.add(table.name);
    for (const column of additions)
      if (
        column.reference &&
        !doc.tables.find((target) => target.name === column.reference.table)
          ?.draft
      )
        names.add(column.reference.table);
  }
  return names;
}
function catalogFor(doc, name, field) {
  return doc.catalog[field].filter((entry) =>
    field === "keys"
      ? entry.schema === doc.schema && entry.table === name
      : entry.from_schema === doc.schema && entry.from_table === name,
  );
}
function checkDependencies(baseline, next, names) {
  if (!baseline) return;
  for (const name of names) {
    const before = baseline.tables.find((table) => table.name === name);
    const after = next.tables.find((table) => table.name === name);
    if (!before || !after || !same(before, after))
      conflict(
        `live table "${name}" changed while draft additions depend on it.`,
      );
    for (const field of ["keys", "relationships"]) {
      const oldEntries = clone(catalogFor(baseline, name, field));
      const newEntries = catalogFor(next, name, field);
      // Older documents lack eligibility metadata; a refresh can supply it.
      if (field === "keys")
        for (const key of oldEntries)
          if (key.referenceable === undefined) {
            const fresh = newEntries.find(
              (entry) =>
                entry.name === key.name && same(entry.columns, key.columns),
            );
            if (fresh?.referenceable !== undefined)
              key.referenceable = fresh.referenceable;
          }
      const ordered = (entries) =>
        entries
          .map(canonical)
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      if (!same(ordered(oldEntries), ordered(newEntries)))
        conflict(
          `live ${field} for "${name}" changed while draft additions depend on them.`,
        );
    }
  }
}
function mergeDesign(design, next) {
  const result = clone(next);
  for (const table of design.tables) {
    const live = result.tables.find((entry) => entry.name === table.name);
    if (table.draft) {
      if (live)
        conflict(`draft table "${table.name}" now exists in the database.`);
      result.tables.push(clone(table));
    } else {
      const columns = table.columns.filter((column) => column.draft);
      if (columns.length && !live)
        conflict(`table "${table.name}" with pending columns is missing.`);
      if (!live) continue;
      if (table.position) live.position = clone(table.position);
      for (const column of columns) {
        if (live.columns.some((entry) => entry.name === column.name))
          conflict(
            `draft column "${table.name}.${column.name}" now exists in the database.`,
          );
        live.columns.push(clone(column));
      }
    }
  }
  M.validate(result);
  return result;
}
function rebase(wrapper, newSnapshot) {
  validate(wrapper);
  if (newSnapshot === null) {
    if (wrapper.baseline?.tables.length)
      conflict(
        "the saved database schema is missing; its imported objects cannot be discarded.",
      );
    const result = clone(wrapper);
    result.baseline = null;
    return validate(result);
  }
  const next = snapshot(newSnapshot);
  if (
    next.schema !== wrapper.design.schema ||
    next.dialect !== wrapper.design.dialect
  )
    conflict("the connected schema differs from the saved design.");
  checkDependencies(wrapper.baseline, next, dependencies(wrapper.design));
  const result = clone(wrapper);
  result.design = mergeDesign(wrapper.design, next);
  result.baseline = next;
  return validate(result);
}
function afterApply(wrapper, newSnapshot, appliedPlanTables) {
  validate(wrapper);
  const next = snapshot(newSnapshot);
  if (next.schema !== wrapper.design.schema)
    conflict("the applied snapshot schema differs from the saved design.");
  if (!Array.isArray(appliedPlanTables))
    throw Error("Invalid committed migration additions.");
  const additions = appliedPlanTables
    .map((table) => {
      if (!table || !Array.isArray(table.columns))
        throw Error("Invalid committed migration additions.");
      return {
        ...table,
        columns: table.columns.filter((column) => table.draft || column.draft),
      };
    })
    .filter((table) => table.draft || table.columns.length);
  if (!additions.length)
    throw Error("The committed migration has no recorded additions.");
  const result = clone(wrapper);
  const beforeApply = clone(next);
  const protectedTables = dependencies(wrapper.design);
  const seen = new Set();
  for (const planned of additions) {
    if (
      !planned ||
      typeof planned.name !== "string" ||
      seen.has(planned.name) ||
      !Array.isArray(planned.columns) ||
      !planned.columns.length
    )
      throw Error("Invalid committed migration additions.");
    seen.add(planned.name);
    const current = result.design.tables.find(
      (table) => table.name === planned.name,
    );
    const live = next.tables.find((table) => table.name === planned.name);
    if (!current || !live || !!current.draft !== !!planned.draft)
      conflict(
        `committed table "${planned.name}" is missing or its pending definition changed.`,
      );
    const columnNames = new Set();
    for (const column of planned.columns) {
      const pending = current.columns.find(
        (entry) => entry.name === column.name,
      );
      const actual = live.columns.find((entry) => entry.name === column.name);
      if (
        columnNames.has(column.name) ||
        !pending ||
        !(current.draft || pending.draft) ||
        !same(columnDefinition(pending), columnDefinition(column))
      )
        conflict(
          `committed pending column "${planned.name}.${column.name}" was edited or removed; reconcile it before refreshing.`,
        );
      if (
        !actual ||
        actual.dataType !== column.dataType ||
        !!actual.nullable !== !!column.nullable ||
        !!actual.identity !== !!column.identity
      )
        conflict(
          `committed column "${planned.name}.${column.name}" does not match the refreshed database.`,
        );
      if (
        column.reference &&
        !next.catalog.relationships.some(
          (fk) =>
            fk.from_schema === next.schema &&
            fk.from_table === planned.name &&
            fk.to_schema === next.schema &&
            fk.to_table === column.reference.table &&
            fk.columns.length === 1 &&
            fk.columns[0].from === column.name &&
            fk.columns[0].to === column.reference.column,
        )
      )
        conflict(
          `committed foreign key "${planned.name}.${column.name}" is missing from the refreshed database.`,
        );
      columnNames.add(column.name);
    }
    const primary = planned.columns
      .filter((column) => column.primaryKey)
      .map((column) => column.name);
    if (
      planned.draft &&
      primary.length &&
      !next.catalog.keys.some(
        (key) =>
          key.schema === next.schema &&
          key.table === planned.name &&
          key.primary &&
          same(key.columns, primary),
      )
    )
      conflict(
        `committed primary key for "${planned.name}" is missing from the refreshed database.`,
      );
    const later = current.columns.filter(
      (column) =>
        !columnNames.has(column.name) && (current.draft || column.draft),
    );
    if (!planned.draft) protectedTables.add(planned.name);
    const updated = clone(live);
    updated.columns.push(
      ...later.map((column) => ({ ...clone(column), draft: true })),
    );
    if (current.position) updated.position = clone(current.position);
    result.design.tables[result.design.tables.indexOf(current)] = updated;
    if (planned.draft)
      beforeApply.tables = beforeApply.tables.filter(
        (table) => table.name !== planned.name,
      );
    else
      beforeApply.tables.find((table) => table.name === planned.name).columns =
        live.columns.filter((column) => !columnNames.has(column.name));
    beforeApply.catalog.keys = beforeApply.catalog.keys.filter(
      (key) =>
        !(
          key.schema === next.schema &&
          key.table === planned.name &&
          (planned.draft || key.columns.some((name) => columnNames.has(name)))
        ),
    );
    beforeApply.catalog.relationships =
      beforeApply.catalog.relationships.filter(
        (fk) =>
          !(
            fk.from_schema === next.schema &&
            fk.from_table === planned.name &&
            (planned.draft ||
              fk.columns.some((column) => columnNames.has(column.from)))
          ),
      );
  }
  checkDependencies(wrapper.baseline, beforeApply, protectedTables);
  result.design = mergeDesign(result.design, next);
  result.baseline = next;
  result.pendingMigration = null;
  return validate(result);
}
module.exports = {
  createDesign,
  parseDocument,
  serializeDocument,
  updateDesign,
  rebase,
  afterApply,
};
