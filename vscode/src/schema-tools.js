"use strict";
const M = require("../media/model");
const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const markdown = (value) =>
  escapeHtml(value)
    .replace(/[\\`|\[\]]/g, "\\$&")
    .replace(/[\r\n]+/g, " ");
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
const equal = (a, b) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function column(value) {
  return {
    dataType: value.dataType,
    nullable: !!value.nullable,
    default: value.default || null,
    identity: !!value.identity,
    generated: !!value.generated,
  };
}
function catalog(doc, other) {
  const keys = [...doc.catalog.keys],
    relationships = [...doc.catalog.relationships];
  for (const table of doc.tables) {
    const primary = table.columns
      .filter((column) => column.primaryKey)
      .map((column) => column.name);
    if (
      primary.length &&
      !keys.some(
        (key) =>
          key.schema === doc.schema && key.table === table.name && key.primary,
      )
    ) {
      const counterpart = other.catalog.keys.find(
        (key) =>
          key.schema === other.schema &&
          key.table === table.name &&
          key.primary,
      );
      keys.push({
        schema: doc.schema,
        table: table.name,
        name: counterpart?.name || "Declared primary key",
        columns: primary,
        primary: true,
        referenceable: true,
      });
    }
    for (const column of table.columns) {
      if (
        !column.reference ||
        relationships.some(
          (relation) =>
            relation.from_schema === doc.schema &&
            relation.from_table === table.name &&
            relation.to_schema === doc.schema &&
            relation.to_table === column.reference.table &&
            relation.columns.length === 1 &&
            relation.columns[0].from === column.name &&
            relation.columns[0].to === column.reference.column,
        )
      )
        continue;
      const counterpart = other.catalog.relationships.find(
        (relation) =>
          relation.from_schema === other.schema &&
          relation.from_table === table.name &&
          relation.columns.length === 1 &&
          relation.columns[0].from === column.name,
      );
      const unique = keys.some(
        (key) =>
          key.schema === doc.schema &&
          key.table === table.name &&
          key.columns.length === 1 &&
          key.columns[0] === column.name,
      );
      relationships.push({
        name: counterpart?.name || "Declared foreign key: " + column.name,
        from_schema: doc.schema,
        from_table: table.name,
        to_schema: doc.schema,
        to_table: column.reference.table,
        columns: [
          {
            from: column.name,
            to: column.reference.column,
            nullable: !!column.nullable,
          },
        ],
        cardinality: unique ? "one-to-one" : "many-to-one",
        validated: true,
        enforced: true,
        deferrable: false,
        initially_deferred: false,
        on_update: "no action",
        on_delete: "no action",
      });
    }
  }
  return { keys, relationships };
}
function compare(source, target) {
  M.validate(source);
  M.validate(target);
  if ((source.dialect || "postgres") !== (target.dialect || "postgres"))
    throw Error("Compare designs for the same database provider.");
  const differences = [];
  const sourceCatalog = catalog(source, target),
    targetCatalog = catalog(target, source);
  const entries = (
    before,
    after,
    kind,
    table,
    key = (item) => item.name,
    normalize = (item) => item,
  ) => {
    const expected = new Map(
      before.map((item) => [key(item), normalize(item)]),
    );
    const actual = new Map(after.map((item) => [key(item), normalize(item)]));
    for (const name of [
      ...new Set([...expected.keys(), ...actual.keys()]),
    ].sort()) {
      const a = expected.get(name),
        b = actual.get(name);
      if (!equal(a, b))
        differences.push({
          kind,
          table,
          name,
          status:
            a === undefined
              ? "Extra in target"
              : b === undefined
                ? "Missing in target"
                : "Changed in target",
          expected: a ?? null,
          actual: b ?? null,
        });
    }
  };
  const from = new Map(source.tables.map((table) => [table.name, table]));
  const to = new Map(target.tables.map((table) => [table.name, table]));
  for (const name of [...new Set([...from.keys(), ...to.keys()])].sort()) {
    const a = from.get(name),
      b = to.get(name);
    if (!a || !b) {
      differences.push({
        kind: "Table",
        table: name,
        name,
        status: a ? "Missing in target" : "Extra in target",
        expected: a
          ? a.columns.map((c) => ({ name: c.name, ...column(c) }))
          : null,
        actual: b
          ? b.columns.map((c) => ({ name: c.name, ...column(c) }))
          : null,
      });
      continue;
    }
    if (!a.recordSchema && !b.recordSchema)
      entries(a.columns, b.columns, "Column", name, (c) => c.name, column);
    if (!equal(a.recordSchema, b.recordSchema))
      differences.push({
        kind: "Record schema",
        table: name,
        name,
        status: "Changed in target",
        expected: a.recordSchema ?? null,
        actual: b.recordSchema ?? null,
      });
  }
  for (const field of ["keys", "relationships"]) {
    const normalize = (entry, schema, counterparts) =>
      Object.fromEntries(
        Object.entries(entry)
          .filter(
            ([key]) =>
              key !== "referenceable" ||
              (typeof entry.referenceable === "boolean" &&
                typeof counterparts.find(
                  (other) =>
                    other.table === entry.table && other.name === entry.name,
                )?.referenceable === "boolean"),
          )
          .map(([key, value]) => [
            key,
            ["schema", "from_schema", "to_schema"].includes(key) &&
            value === schema
              ? "$schema"
              : value,
          ]),
      );
    entries(
      sourceCatalog[field].map((v) =>
        normalize(v, source.schema, targetCatalog[field]),
      ),
      targetCatalog[field].map((v) =>
        normalize(v, target.schema, sourceCatalog[field]),
      ),
      field === "keys" ? "Key" : "Relationship",
      "",
      (v) => JSON.stringify([v.table || v.from_table, v.name]),
    );
  }
  return {
    source: source.schema,
    target: target.schema,
    provider: source.dialect || "postgres",
    differences,
  };
}
function reportMarkdown(report) {
  return (
    `# Schema comparison\n\nSource (expected): ${markdown(report.source)} → Target (actual): ${markdown(report.target)}\n\n${report.differences.length} differences. Informational only; no changes applied.\n\n` +
    report.differences
      .map(
        (item) =>
          `## ${markdown(item.status)} · ${markdown(item.kind)} · ${markdown(item.table)} ${markdown(item.name)}\n\nExpected:\n\n\`\`\`json\n${JSON.stringify(item.expected, null, 2)}\n\`\`\`\n\nActual:\n\n\`\`\`json\n${JSON.stringify(item.actual, null, 2)}\n\`\`\`\n`,
      )
      .join("\n")
  );
}
function diagramSvg(doc, diagram) {
  const tables = doc.tables.filter(
    (table) => diagram.id === "all" || diagram.tables.includes(table.name),
  );
  const points = new Map(
    tables.map((table, i) => [
      table.name,
      { x: 30 + (i % 3) * 300, y: 30 + Math.floor(i / 3) * 170 },
    ]),
  );
  const width = Math.min(3, Math.max(1, tables.length)) * 300,
    height = Math.max(1, Math.ceil(tables.length / 3)) * 170;
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeHtml(diagram.name)}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;
  const edges = doc.catalog.relationships
    .filter(
      (edge) =>
        edge.from_schema === doc.schema && edge.to_schema === doc.schema,
    )
    .map((edge) => [edge.from_table, edge.to_table]);
  for (const table of tables)
    for (const col of table.columns)
      if (col.reference) edges.push([table.name, col.reference.table]);
  for (const [from, to] of edges) {
    const a = points.get(from),
      b = points.get(to);
    if (a && b)
      svg += `<path d="M ${a.x + 120} ${a.y + 55} L ${b.x + 120} ${b.y + 55}" stroke="#6fa9ff" fill="none"/>`;
  }
  for (const table of tables) {
    const p = points.get(table.name);
    svg += `<g><rect x="${p.x}" y="${p.y}" width="240" height="125" rx="8" fill="#192535" stroke="#6fa9ff"/><text x="${p.x + 12}" y="${p.y + 25}" fill="white">${escapeHtml(table.name)}</text>`;
    for (const [i, col] of table.columns.slice(0, 3).entries())
      svg += `<text x="${p.x + 12}" y="${p.y + 48 + i * 18}" fill="#c5d8ef">${escapeHtml(col.name)} · ${escapeHtml(col.dataType)}</text>`;
    svg += `<text x="${p.x + 12}" y="${p.y + 112}" fill="#9fb2c9">${table.columns.length} columns · full definitions below</text></g>`;
  }
  return svg + "</svg>";
}
function documentation(wrapper, format) {
  const doc = M.validate(wrapper.design);
  const definitions = catalog(doc, doc);
  const diagrams = wrapper.diagrams || [
    { id: "all", name: "All objects", tables: [] },
  ];
  if (!["html", "md"].includes(format))
    throw Error("Choose HTML or Markdown documentation.");
  if (format === "md")
    return (
      `# ${markdown(doc.schema)} schema\n\nProvider: ${markdown(doc.dialect || "postgres")}. Metadata only; draft objects are marked.\n\n` +
      diagrams
        .map(
          (diagram) =>
            `## Diagram: ${markdown(diagram.name)}\n\n${doc.tables
              .filter(
                (table) =>
                  diagram.id === "all" || diagram.tables.includes(table.name),
              )
              .map((table) => "- " + markdown(table.name))
              .join("\n")}\n`,
        )
        .join("\n") +
      doc.tables
        .map(
          (table) =>
            `## ${markdown(table.name)}${table.draft ? " (draft)" : ""}\n\n| Column | Type | Nullable | Default | Identity/generated |\n| --- | --- | --- | --- | --- |\n${table.columns.map((c) => `| ${markdown(c.name)}${c.draft ? " (draft)" : ""} | ${markdown(c.dataType)} | ${!!c.nullable} | ${markdown(c.default)} | ${!!c.identity}/${!!c.generated} |`).join("\n")}\n\nKeys and relationships:\n\n\`\`\`json\n${JSON.stringify({ keys: definitions.keys.filter((k) => k.table === table.name), relationships: definitions.relationships.filter((r) => r.from_table === table.name), draftReferences: table.columns.filter((c) => c.reference).map((c) => ({ column: c.name, ...c.reference })), ...(table.recordSchema ? { recordSchema: table.recordSchema } : {}) }, null, 2)}\n\`\`\`\n`,
        )
        .join("\n")
    );
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>' +
    escapeHtml(doc.schema) +
    " schema</title><style>body{font:14px system-ui;max-width:1100px;margin:40px auto;padding:0 24px;color:#172538}table{border-collapse:collapse;width:100%;margin:20px 0}th,td{border:1px solid #b9c7d6;padding:8px;text-align:left;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef3f8;padding:16px}svg{max-width:100%;height:auto}section{break-inside:avoid}@media print{body{margin:0}h2{break-after:avoid}}</style><h1>" +
    escapeHtml(doc.schema) +
    " schema</h1><p>Provider: " +
    escapeHtml(doc.dialect || "postgres") +
    ". Metadata only. Draft additions have not been applied.</p>" +
    diagrams
      .map(
        (diagram) =>
          `<section><h2>Diagram: ${escapeHtml(diagram.name)}</h2>${diagramSvg(doc, diagram)}</section>`,
      )
      .join("") +
    doc.tables
      .map(
        (table) =>
          `<section><h2>${escapeHtml(table.name)}${table.draft ? " (draft)" : ""}</h2><table><tr><th>Column</th><th>Type</th><th>Nullable</th><th>Default</th><th>Identity/generated</th></tr>${table.columns.map((c) => `<tr><td>${escapeHtml(c.name)}${c.draft ? " (draft)" : ""}</td><td>${escapeHtml(c.dataType)}</td><td>${!!c.nullable}</td><td>${escapeHtml(c.default)}</td><td>${!!c.identity}/${!!c.generated}</td></tr>`).join("")}</table><h3>Keys and relationships</h3><pre>${escapeHtml(JSON.stringify({ keys: definitions.keys.filter((k) => k.table === table.name), relationships: definitions.relationships.filter((r) => r.from_table === table.name), draftReferences: table.columns.filter((c) => c.reference).map((c) => ({ column: c.name, ...c.reference })), ...(table.recordSchema ? { recordSchema: table.recordSchema } : {}) }, null, 2))}</pre></section>`,
      )
      .join("") +
    "</html>"
  );
}
function csv(data) {
  return (
    [data.columns, ...data.rows]
      .map((row) =>
        row
          .map((value) => {
            let cell = value == null ? "" : String(value);
            if (/^(?:\s*[=+@\-]|[\t\r\n])/.test(cell)) cell = "'" + cell;
            return '"' + cell.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}
module.exports = { compare, reportMarkdown, documentation, csv };
