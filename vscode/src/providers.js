"use strict";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const tls = require("node:tls");
const M = require("../media/model");
const { vectorProviders, inspectVector } = require("./vector-providers");
const run = promisify(execFile);
const providers = {
  postgres: {
    label: "PostgreSQL",
    schema: "public",
    kind: "relational",
    editable: true,
  },
  duckdb: {
    label: "DuckDB",
    schema: "main",
    kind: "relational",
    editable: false,
  },
  mariadb: {
    label: "MariaDB",
    schema: "",
    kind: "relational",
    editable: false,
    note: "Catalog visibility depends on privileges. Use SELECT and REFERENCES privileges for key and foreign-key metadata.",
  },
  sqlite: {
    label: "SQLite",
    schema: "main",
    kind: "relational",
    editable: false,
  },
  ...vectorProviders,
};
function provider(id = "postgres") {
  if (!Object.hasOwn(providers, id))
    throw Error("Unsupported database provider.");
  return {
    ...providers[id],
    generation: id === "postgres" ? "crud" : "models",
  };
}
const literal = (text) => "'" + text.replaceAll("'", "''") + "'";
const hex = (text) =>
  "CONVERT(0x" + Buffer.from(text).toString("hex") + " USING utf8mb4)";
const limits = {
  timeout: 30000,
  maxBuffer: 8 * 1024 * 1024,
  windowsHide: true,
};
function documentFor(id, schema, rows) {
  const doc = M.empty(schema, id);
  const tables = new Map();
  for (const row of rows.filter((r) => r.kind === "table")) {
    if (tables.has(row.name)) throw Error("Duplicate catalog object.");
    const table = { name: row.name, columns: [] };
    tables.set(row.name, table);
    doc.tables.push(table);
  }
  for (const row of rows.filter((r) => r.kind === "column")) {
    const table = tables.get(row.table);
    if (!table) throw Error("Incomplete table metadata.");
    table.columns.push({
      name: row.name,
      dataType: row.type || "untyped",
      nullable: !!row.nullable,
      default: row.default ?? null,
      identity: !!row.identity,
      generated: !!row.generated,
    });
  }
  const keys = new Map(),
    fks = new Map();
  for (const row of rows.filter((r) => r.kind === "key")) {
    const id = JSON.stringify([row.table, row.name]);
    if (!keys.has(id))
      keys.set(id, {
        schema,
        table: row.table,
        name: row.name,
        primary: !!row.primary,
        columns: [],
      });
    keys.get(id).columns.push(row.column);
  }
  doc.catalog.keys = [...keys.values()];
  for (const row of rows.filter((r) => r.kind === "fk")) {
    const keyId = JSON.stringify([row.table, row.name]);
    if (!fks.has(keyId))
      fks.set(keyId, {
        name: row.name,
        from_schema: schema,
        from_table: row.table,
        to_schema: row.toSchema || schema,
        to_table: row.toTable,
        columns: [],
        cardinality: "many-to-one",
        validated: null,
        enforced: null,
        deferrable: id === "mariadb" ? false : null,
        initially_deferred: null,
        on_update: row.onUpdate || "no action",
        on_delete: row.onDelete || "no action",
      });
    let target = row.toColumn;
    if (target === null)
      target = doc.catalog.keys.find(
        (k) => k.primary && k.table === row.toTable,
      )?.columns[row.order];
    if (typeof target !== "string")
      throw Error("Foreign key target metadata is incomplete.");
    fks.get(keyId).columns.push({
      from: row.column,
      to: target,
      nullable:
        tables.get(row.table)?.columns.find((c) => c.name === row.column)
          ?.nullable ?? true,
    });
  }
  doc.catalog.relationships = [...fks.values()];
  return M.validate(doc);
}
function duckQuery(schema) {
  const s = literal(schema);
  return `SELECT 'schema' AS kind, schema_name AS name FROM information_schema.schemata WHERE schema_name=${s} AND catalog_name=current_database()
UNION ALL SELECT 'table', table_name FROM information_schema.tables WHERE table_schema=${s} AND table_catalog=current_database() AND table_type='BASE TABLE' ORDER BY kind,name;`;
}
async function duckdb(profile, schema, client, exec, sampleTable) {
  try {
    await fs.access(profile.file);
  } catch {
    throw Error("Selected database file is missing or inaccessible.");
  }
  const args = ["-no-init", "-readonly", "-safe", "-json", profile.file];
  const query = async (sql) =>
    JSON.parse((await exec(client, [...args, sql], limits)).stdout || "[]");
  const objects = await query(duckQuery(schema));
  if (!objects.some((r) => r.kind === "schema"))
    throw Error("Schema does not exist in this DuckDB file.");
  const s = literal(schema);
  const columns = await query(
    `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default, c.is_identity, c.is_generated FROM information_schema.columns c JOIN information_schema.tables t ON t.table_catalog=c.table_catalog AND t.table_schema=c.table_schema AND t.table_name=c.table_name WHERE c.table_schema=${s} AND c.table_catalog=current_database() AND t.table_type='BASE TABLE' ORDER BY c.table_name,c.ordinal_position LIMIT 10001`,
  );
  const constraints = await query(
    `SELECT table_name, constraint_name, constraint_type, constraint_column_names, referenced_table, referenced_column_names FROM duckdb_constraints() WHERE schema_name=${s} AND database_name=current_database() ORDER BY table_name,constraint_index LIMIT 10001`,
  );
  const rows = objects.filter((r) => r.kind === "table");
  rows.push(
    ...columns.map((c) => ({
      kind: "column",
      table: c.table_name,
      name: c.column_name,
      type: c.data_type,
      nullable: c.is_nullable === "YES",
      default: c.column_default,
      identity: c.is_identity === "YES",
      generated: c.is_generated === "ALWAYS",
    })),
  );
  for (const c of constraints)
    for (const [order, column] of c.constraint_column_names.entries()) {
      if (["PRIMARY KEY", "UNIQUE"].includes(c.constraint_type))
        rows.push({
          kind: "key",
          table: c.table_name,
          name: c.constraint_name,
          column,
          primary: c.constraint_type === "PRIMARY KEY",
        });
      if (c.constraint_type === "FOREIGN KEY")
        rows.push({
          kind: "fk",
          table: c.table_name,
          name: c.constraint_name,
          column,
          toTable: c.referenced_table,
          toColumn: c.referenced_column_names[order],
          order,
        });
    }
  if (columns.length > 10000 || constraints.length > 10000)
    throw Error("Catalog exceeds inspection limits.");
  const doc = documentFor("duckdb", schema, rows);
  return sampleTable ? sampleSql(doc, sampleTable, query) : doc;
}
async function sqlite(profile, schema, client, exec, sampleTable) {
  if (schema !== "main")
    throw Error("SQLite exploration supports the main database only.");
  try {
    await fs.access(profile.file);
  } catch {
    throw Error("Selected database file is missing or inaccessible.");
  }
  const args = ["-init", os.devNull, "-readonly", "-json", profile.file];
  const query = async (sql) =>
    JSON.parse((await exec(client, [...args, sql], limits)).stdout || "[]");
  const tables = await query(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 201",
  );
  if (tables.length > 200) throw Error("Catalog exceeds 200 tables.");
  const columns = await query(
    `SELECT m.name AS table_name,p.name,p.type,p."notnull" AS required,p.dflt_value,p.pk,p.hidden FROM sqlite_schema m JOIN pragma_table_xinfo(m.name) p WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name,p.cid LIMIT 10001`,
  );
  if (columns.length > 10000) throw Error("Catalog exceeds 10000 columns.");
  const rows = tables.map((t) => ({ kind: "table", name: t.name }));
  rows.push(
    ...columns.map((c) => ({
      kind: "column",
      table: c.table_name,
      name: c.name,
      type: c.type,
      nullable: !c.required,
      default: c.dflt_value,
      generated: c.hidden === 2 || c.hidden === 3,
    })),
  );
  const indexes = await query(
    `SELECT m.name AS table_name,i.name,x.name AS column_name,x.seqno FROM sqlite_schema m JOIN pragma_index_list(m.name) i JOIN pragma_index_info(i.name) x WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND i."unique"=1 AND i.partial=0 ORDER BY m.name,i.name,x.seqno LIMIT 10001`,
  );
  for (const table of tables)
    for (const c of columns
      .filter((c) => c.table_name === table.name && c.pk)
      .sort((a, b) => a.pk - b.pk))
      rows.push({
        kind: "key",
        table: table.name,
        name: "PRIMARY",
        column: c.name,
        primary: true,
      });
  const expressionIndexes = new Set(
    indexes
      .filter((i) => i.column_name === null)
      .map((i) => JSON.stringify([i.table_name, i.name])),
  );
  for (const i of indexes)
    if (!expressionIndexes.has(JSON.stringify([i.table_name, i.name])))
      rows.push({
        kind: "key",
        table: i.table_name,
        name: i.name,
        column: i.column_name,
        primary: false,
      });
  const fks = await query(
    `SELECT m.name AS table_name,f.* FROM sqlite_schema m JOIN pragma_foreign_key_list(m.name) f WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name,f.id,f.seq LIMIT 10001`,
  );
  for (const f of fks)
    rows.push({
      kind: "fk",
      table: f.table_name,
      name: "foreign_key_" + f.id,
      column: f.from,
      toTable: f.table,
      toColumn: f.to,
      order: f.seq,
      onDelete: f.on_delete,
      onUpdate: f.on_update,
    });
  if (indexes.length > 10000 || fks.length > 10000)
    throw Error("Catalog exceeds constraint limits.");
  const doc = documentFor("sqlite", schema, rows);
  return sampleTable ? sampleSql(doc, sampleTable, query) : doc;
}
function mariaQuery(schema) {
  const s = hex(schema);
  return `SET SESSION max_statement_time=15; START TRANSACTION READ ONLY;
SELECT JSON_OBJECT('kind','schema','name',SCHEMA_NAME) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=${s};
SELECT JSON_OBJECT('kind','table','name',TABLE_NAME) FROM information_schema.TABLES WHERE TABLE_SCHEMA=${s} AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME LIMIT 201;
SELECT JSON_OBJECT('kind','column','table',c.TABLE_NAME,'name',c.COLUMN_NAME,'type',c.COLUMN_TYPE,'nullable',IF(c.IS_NULLABLE='YES',true,false),'default',c.COLUMN_DEFAULT,'identity',IF(c.EXTRA LIKE '%auto_increment%',true,false),'generated',IF(c.IS_GENERATED='ALWAYS',true,false),'keyHint',c.COLUMN_KEY) FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME WHERE c.TABLE_SCHEMA=${s} AND t.TABLE_TYPE='BASE TABLE' ORDER BY c.TABLE_NAME,c.ORDINAL_POSITION LIMIT 10001;
SELECT JSON_OBJECT('kind','key','table',k.TABLE_NAME,'name',k.CONSTRAINT_NAME,'column',k.COLUMN_NAME,'primary',IF(t.CONSTRAINT_TYPE='PRIMARY KEY',true,false)) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.TABLE_CONSTRAINTS t ON t.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND t.TABLE_NAME=k.TABLE_NAME AND t.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA=${s} AND t.CONSTRAINT_TYPE IN ('PRIMARY KEY','UNIQUE') ORDER BY k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION LIMIT 10001;
SELECT JSON_OBJECT('kind','fk','table',k.TABLE_NAME,'name',k.CONSTRAINT_NAME,'column',k.COLUMN_NAME,'toSchema',k.REFERENCED_TABLE_SCHEMA,'toTable',k.REFERENCED_TABLE_NAME,'toColumn',k.REFERENCED_COLUMN_NAME,'onDelete',r.DELETE_RULE,'onUpdate',r.UPDATE_RULE) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA=${s} AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION LIMIT 10001;
COMMIT;`;
}
async function mariadb(profile, schema, client, exec, sampleTable) {
  const u = new URL(profile.url);
  if (!["mysql:", "mariadb:"].includes(u.protocol) || !u.hostname || u.hash)
    throw Error("Use a mariadb://user:password@host:port/database URL.");
  for (const key of u.searchParams.keys())
    if (key !== "sslmode")
      throw Error("Unsupported MariaDB connection option.");
  const tlsMode = u.searchParams.get("sslmode") || "verify-full";
  if (!["verify-full", "disable"].includes(tlsMode))
    throw Error("MariaDB sslmode must be verify-full or explicitly disable.");
  if (decodeURIComponent(u.pathname.slice(1)) !== schema)
    throw Error("MariaDB URL database must match this design's database name.");
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "orm-mariadb-"));
  try {
    const config = path.join(temp, "client.cnf");
    const quote = (v) =>
      '"' +
      v
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("\n", "\\n")
        .replaceAll("\r", "\\r") +
      '"';
    const password = decodeURIComponent(u.password);
    if (password.includes("\0")) throw Error("Invalid connection password.");
    await fs.writeFile(config, "[client]\npassword=" + quote(password) + "\n", {
      mode: 0o600,
    });
    let ca = profile.ca;
    if (tlsMode !== "disable" && !ca) {
      ca = path.join(temp, "trusted-ca.pem");
      const roots = [
        ...new Set([
          ...tls.rootCertificates,
          ...(tls.getCACertificates?.("system") || []),
        ]),
      ];
      if (!roots.length)
        throw Error(
          "No trusted certificate authorities are available; choose a private CA.",
        );
      // An explicit CA bundle keeps newer clients in CA/hostname verification mode.
      await fs.writeFile(ca, roots.join("\n") + "\n", { mode: 0o600 });
    }
    const args = [
      "--defaults-file=" + config,
      "--batch",
      "--raw",
      "--default-character-set=utf8mb4",
      "--skip-column-names",
      "--skip-reconnect",
      "--connect-timeout=10",
      "--protocol=tcp",
      "--host=" + u.hostname,
      "--port=" + (u.port || 3306),
      "--user=" + decodeURIComponent(u.username),
    ];
    args.push(
      ...(tlsMode === "disable"
        ? ["--skip-ssl"]
        : [
            "--ssl",
            "--ssl-verify-server-cert",
            ...(ca ? ["--ssl-ca=" + ca] : []),
          ]),
    );
    args.push("--execute", mariaQuery(schema));
    const rows = (await exec(client, args, limits)).stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    if (!rows.some((r) => r.kind === "schema"))
      throw Error("Database does not exist or is inaccessible.");
    for (const kind of ["column", "key", "fk"])
      if (rows.filter((r) => r.kind === kind).length > 10000)
        throw Error("Catalog exceeds inspection limits.");
    if (
      rows.some(
        (column) =>
          column.kind === "column" &&
          ["PRI", "UNI"].includes(column.keyHint) &&
          !rows.some(
            (key) =>
              key.kind === "key" &&
              key.table === column.table &&
              key.column === column.name,
          ),
      )
    )
      throw Error(
        "MariaDB is hiding key metadata for this account. Ask your database administrator for SELECT and REFERENCES privileges on this database.",
      );
    const doc = documentFor("mariadb", schema, rows);
    if (!sampleTable) return doc;
    return await sampleSql(doc, sampleTable, async (sql) => {
      const result = await exec(
        client,
        [
          ...args.slice(0, -1),
          "SET SESSION max_statement_time=5; START TRANSACTION READ ONLY; " +
            sql +
            "; COMMIT;",
        ],
        limits,
      );
      return result.stdout
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    });
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
async function inspect(
  profile,
  schema,
  clients = {},
  services = {},
  sampleTable,
) {
  const id = profile.provider;
  provider(id);
  try {
    if (provider(id).kind === "collections")
      return await inspectVector(
        profile,
        schema,
        services.fetch || globalThis.fetch,
        documentFor,
        services.signal,
      );
    services.signal?.throwIfAborted();
    const execute = async (binary, args, options) => {
      services.signal?.throwIfAborted();
      const result = await (services.exec || run)(binary, args, {
        ...options,
        signal: services.signal,
      });
      services.signal?.throwIfAborted();
      return result;
    };
    const client = clients[id] || (id === "sqlite" ? "sqlite3" : id);
    if (id === "duckdb")
      return await duckdb(profile, schema, client, execute, sampleTable);
    if (id === "sqlite")
      return await sqlite(profile, schema, client, execute, sampleTable);
    if (id === "mariadb")
      return await mariadb(profile, schema, client, execute, sampleTable);
    throw Error("PostgreSQL inspection uses the bundled Rust CLI.");
  } catch (error) {
    if (services.signal?.aborted) services.signal.throwIfAborted();
    if (error.code === "ENOENT")
      throw Error(
        "Install the official " +
          provider(id).label +
          " client and configure its executable path in Rust ORM Designer settings.",
      );
    // Never forward external-client stderr: it can contain credentials or connection options.
    const message =
      error.stderr !== undefined
        ? "Database inspection failed. Verify the server, TLS trust, credentials and client version."
        : error.message;
    throw Error(
      String(message)
        .split(profile.url || "\0")
        .join("[connection redacted]")
        .split(profile.token || "\0")
        .join("[token redacted]"),
    );
  }
}
async function sampleSql(doc, selection, query) {
  const request = typeof selection === "string" ? null : selection;
  const table = request ? request.table : selection;
  const built = request ? require("./query-builder").parts(doc, request) : null;
  const selected = doc.tables.find((t) => t.name === table);
  if (!selected) throw Error("Selected table is missing or inaccessible.");
  const quote = (name) =>
    doc.dialect === "mariadb"
      ? "`" + name.replaceAll("`", "``") + "`"
      : '"' + name.replaceAll('"', '""') + '"';
  const columns = request
    ? request.columns
    : selected.columns.slice(0, 100).map((c) => c.name);
  if (!columns.length)
    return { columns, rows: [], note: "No visible columns." };
  const key = doc.catalog.keys.find((k) => k.primary && k.table === table);
  const order = built
    ? built.order
    : key
      ? " ORDER BY " + key.columns.map(quote).join(",")
      : "";
  const where = built?.where || "";
  const count = built?.limit || 10;
  const fields = columns.map((name, i) => {
    const col = quote(name);
    const binary =
      /^(?:binary|varbinary|tinyblob|blob|mediumblob|longblob|bit)(?:\b|\()/i.test(
        selected.columns.find((column) => column.name === name).dataType,
      );
    const value =
      doc.dialect === "sqlite"
        ? `CASE WHEN typeof(${col})='blob' THEN hex(${col}) ELSE CAST(${col} AS TEXT) END`
        : binary
          ? `hex(${col})`
          : `CAST(${col} AS ${doc.dialect === "mariadb" ? "CHAR" : "VARCHAR"})`;
    return `substr(${value},1,1000)`;
  });
  const from = quote(doc.schema) + "." + quote(table);
  const sql =
    doc.dialect === "mariadb"
      ? `SELECT JSON_ARRAY(${fields.join(",")}) FROM ${from}${where}${order} LIMIT ${count}`
      : `SELECT ${fields.map((field, i) => field + " AS " + quote("c" + i)).join(",")} FROM ${from}${where}${order} LIMIT ${count}`;
  const result = await query(sql);
  const rows =
    doc.dialect === "mariadb"
      ? result
      : result.map((row) => columns.map((_, i) => row["c" + i]));
  if (
    request &&
    Buffer.byteLength(JSON.stringify({ columns, rows })) > 1024 * 1024
  )
    throw Error("Query results exceed 1 MiB; reduce columns or row limit.");
  return {
    columns,
    rows,
    ...(request
      ? {
          sql,
          parameters: [],
        }
      : {}),
    note: request
      ? `Read-only SELECT; up to ${count} rows, 20 columns and 1,000 characters per cell. ${request.orderBy ? "Selected column order." : "Order is unspecified."}`
      : `Up to ${count} rows; ${key ? "primary-key order" : "order is unspecified"}. At most 100 columns; cells capped at 1,000 characters.`,
  };
}
async function sample(profile, schema, table, clients = {}, services = {}) {
  if (provider(profile.provider).kind === "collections")
    return require("./data-preview").sampleVector(
      profile,
      schema,
      table,
      services.fetch || globalThis.fetch,
      services.signal,
    );
  return inspect(profile, schema, clients, services, table);
}
module.exports = {
  providers,
  provider,
  inspect,
  sample,
  query: (profile, request, clients = {}, services = {}) => {
    if (!["duckdb", "sqlite", "mariadb"].includes(profile.provider))
      throw Error("SQL queries require a relational provider.");
    return inspect(profile, request.schema, clients, services, request);
  },
  documentFor,
  mariaQuery,
};
