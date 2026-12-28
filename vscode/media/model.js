/* Shared by the extension host and webview; no runtime dependencies. */
(function (root) {
  "use strict";
  const identifier = (value) => {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      BufferLength(value) > 63 ||
      value.includes("\0")
    )
      throw Error("Names must contain 1–63 UTF-8 bytes and no NUL.");
    return '"' + value.replace(/"/g, '""') + '"';
  };
  function BufferLength(value) {
    return new TextEncoder().encode(value).length;
  }
  const types = [
    "bigint",
    "integer",
    "smallint",
    "text",
    "boolean",
    "uuid",
    "date",
    "timestamp with time zone",
    "timestamp without time zone",
    "time without time zone",
    "numeric(12,2)",
    "jsonb",
    "bytea",
    "double precision",
    "real",
    "text[]",
    "integer[]",
    "uuid[]",
  ];
  function validType(type) {
    const match = /^numeric\((\d+),(\d+)\)(\[\])?$/.exec(type);
    return (
      types.includes(type) ||
      !!(match && +match[1] >= 1 && +match[1] <= 28 && +match[2] <= +match[1])
    );
  }
  function defaultSql(value) {
    if (value == null || value === "") return "";
    if (
      typeof value !== "string" ||
      value.length > 2048 ||
      !/^(?:-?\d+(?:\.\d+)?|true|false|NULL|now\(\)|gen_random_uuid\(\)|'(?:[^'\u0000]|'')*')$/i.test(
        value,
      )
    )
      throw Error(
        "Defaults must be SQL literals, now(), or gen_random_uuid().",
      );
    // Standard SQL string literals; explicitly set standard_conforming_strings in the preview.
    return " DEFAULT " + value;
  }
  function empty(schema = "public") {
    return {
      formatVersion: 1,
      schema,
      tables: [],
      catalog: { keys: [], relationships: [] },
    };
  }
  function validate(doc) {
    if (
      !doc ||
      doc.formatVersion !== 1 ||
      !Array.isArray(doc.tables) ||
      doc.tables.length > 200 ||
      !doc.catalog ||
      !Array.isArray(doc.catalog.keys) ||
      !Array.isArray(doc.catalog.relationships)
    )
      throw Error("Unsupported or oversized design document.");
    identifier(doc.schema);
    const names = new Set();
    let columns = 0;
    for (const table of doc.tables) {
      identifier(table.name);
      if (
        table.position &&
        (!Number.isFinite(table.position.x) ||
          !Number.isFinite(table.position.y) ||
          table.position.x < 0 ||
          table.position.x > 1000000 ||
          table.position.y < 0 ||
          table.position.y > 1000000)
      )
        throw Error("Invalid canvas position.");
      if (names.has(table.name) || !Array.isArray(table.columns))
        throw Error("Table names must be unique.");
      names.add(table.name);
      const fields = new Set();
      for (const col of table.columns) {
        identifier(col.name);
        if (
          ++columns > 10000 ||
          fields.has(col.name) ||
          typeof col.dataType !== "string" ||
          col.dataType.length > 512
        )
          throw Error("Invalid or duplicate column.");
        fields.add(col.name);
        if (table.draft || col.draft) {
          if (!validType(col.dataType))
            throw Error("Choose a supported PostgreSQL type.");
          defaultSql(col.default);
          if (col.primaryKey && col.nullable)
            throw Error("Primary key columns cannot be nullable.");
          if (
            col.identity &&
            (!["smallint", "integer", "bigint"].includes(col.dataType) ||
              col.nullable ||
              col.default)
          )
            throw Error(
              "Identity requires a non-null integer without a default.",
            );
          if (!table.draft && col.primaryKey)
            throw Error(
              "Changing an existing primary key requires a manually reviewed migration.",
            );
        }
      }
      if (table.draft && !table.columns.length)
        throw Error("Add at least one column to each new table.");
    }
    for (const table of doc.tables)
      for (const col of table.columns) {
        if (!col.reference || !(table.draft || col.draft)) continue;
        const target = doc.tables.find((t) => t.name === col.reference.table);
        const field = target?.columns.find(
          (c) => c.name === col.reference.column,
        );
        if (!field || field.dataType !== col.dataType)
          throw Error("Foreign keys must reference a compatible column.");
        const keys = target.draft
          ? [target.columns.filter((c) => c.primaryKey).map((c) => c.name)]
          : doc.catalog.keys
              .filter((k) => k.schema === doc.schema && k.table === target.name)
              .map((k) => k.columns);
        if (!keys.some((k) => k.length === 1 && k[0] === field.name))
          throw Error(
            "New relationships require a single-column primary or unique key.",
          );
      }
    for (const key of doc.catalog.keys) {
      if (
        !key ||
        typeof key.schema !== "string" ||
        typeof key.table !== "string" ||
        !Array.isArray(key.columns) ||
        key.columns.some((c) => typeof c !== "string")
      )
        throw Error("Invalid catalog key.");
    }
    for (const fk of doc.catalog.relationships) {
      if (
        !fk ||
        ["name", "from_schema", "from_table", "to_schema", "to_table"].some(
          (k) => typeof fk[k] !== "string",
        ) ||
        !Array.isArray(fk.columns) ||
        fk.columns.some(
          (c) => !c || typeof c.from !== "string" || typeof c.to !== "string",
        )
      )
        throw Error("Invalid catalog relationship.");
    }
    return doc;
  }
  function columnSql(col) {
    return (
      identifier(col.name) +
      " " +
      col.dataType +
      (col.identity
        ? " GENERATED ALWAYS AS IDENTITY"
        : defaultSql(col.default)) +
      (col.nullable ? "" : " NOT NULL")
    );
  }
  function migration(doc) {
    validate(doc);
    const qtable = (name) => identifier(doc.schema) + "." + identifier(name);
    const statements = [];
    for (const table of doc.tables.filter((t) => t.draft)) {
      const cols = table.columns.map((c) => "  " + columnSql(c));
      const pk = table.columns
        .filter((c) => c.primaryKey)
        .map((c) => identifier(c.name));
      if (pk.length) cols.push("  PRIMARY KEY (" + pk.join(", ") + ")");
      statements.push(
        "CREATE TABLE " +
          qtable(table.name) +
          " (\n" +
          cols.join(",\n") +
          "\n);",
      );
    }
    for (const table of doc.tables.filter((t) => !t.draft))
      for (const col of table.columns.filter((c) => c.draft)) {
        statements.push(
          "ALTER TABLE " +
            qtable(table.name) +
            " ADD COLUMN " +
            columnSql(col) +
            ";",
        );
      }
    for (const table of doc.tables)
      for (const col of table.columns)
        if ((table.draft || col.draft) && col.reference) {
          statements.push(
            "ALTER TABLE " +
              qtable(table.name) +
              " ADD FOREIGN KEY (" +
              identifier(col.name) +
              ") REFERENCES " +
              qtable(col.reference.table) +
              " (" +
              identifier(col.reference.column) +
              ");",
          );
        }
    return statements.length
      ? "-- Preview only. Review defaults, locks, and existing-row backfills before applying.\nBEGIN;\nSET LOCAL standard_conforming_strings = on;\nCREATE SCHEMA IF NOT EXISTS " +
          identifier(doc.schema) +
          ";\n\n" +
          statements.join("\n\n") +
          "\n\nCOMMIT;\n"
      : "-- No pending schema additions.\n";
  }
  function example() {
    const doc = empty("app");
    doc.tables = [
      {
        name: "customers",
        draft: true,
        columns: [
          {
            name: "customer_id",
            dataType: "bigint",
            nullable: false,
            identity: true,
            primaryKey: true,
          },
          { name: "name", dataType: "text", nullable: false },
          { name: "email", dataType: "text", nullable: true },
        ],
      },
      {
        name: "orders",
        draft: true,
        columns: [
          {
            name: "order_id",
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
          {
            name: "total",
            dataType: "numeric(12,2)",
            nullable: false,
            default: "0",
          },
          {
            name: "created_at",
            dataType: "timestamp with time zone",
            nullable: false,
            default: "now()",
          },
        ],
      },
    ];
    return doc;
  }
  const api = {
    identifier,
    types,
    validType,
    validate,
    migration,
    empty,
    example,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OrmModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
