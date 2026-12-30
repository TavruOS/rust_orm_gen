"use strict";
function validate(doc, request) {
  if (
    !request ||
    typeof request.table !== "string" ||
    request.schema !== doc.schema ||
    !Number.isInteger(request.limit) ||
    request.limit < 1 ||
    request.limit > 100 ||
    !Array.isArray(request.columns) ||
    !request.columns.length ||
    request.columns.length > 20 ||
    new Set(request.columns).size !== request.columns.length ||
    typeof request.descending !== "boolean"
  )
    throw Error("Choose 1–20 columns and 1–100 rows.");
  const table = doc.tables.find(
    (item) => item.name === request.table && !item.draft,
  );
  const exists = (name) =>
    typeof name === "string" &&
    table?.columns.some((column) => column.name === name && !column.draft);
  if (
    !table ||
    request.columns.some((name) => !exists(name)) ||
    (request.orderBy != null && !exists(request.orderBy))
  )
    throw Error("Select columns from an accessible live table.");
  if (
    request.filter &&
    (!exists(request.filter.column) ||
      !["equals", "notEquals", "contains", "null", "notNull"].includes(
        request.filter.operator,
      ) ||
      typeof request.filter.value !== "string" ||
      Buffer.byteLength(request.filter.value) > 1000 ||
      request.filter.value.includes("\0"))
  )
    throw Error("Invalid text filter.");
  return request;
}
function parts(doc, request) {
  validate(doc, request);
  const quote = (name) =>
    doc.dialect === "mariadb"
      ? "`" + name.replaceAll("`", "``") + "`"
      : '"' + name.replaceAll('"', '""') + '"';
  const literal = (value) =>
    doc.dialect === "mariadb"
      ? "CONVERT(X'" + Buffer.from(value).toString("hex") + "' USING utf8mb4)"
      : "'" + value.replaceAll("'", "''") + "'";
  let where = "";
  if (request.filter) {
    const filter = request.filter,
      column = quote(filter.column),
      cast = `CAST(${column} AS ${doc.dialect === "mariadb" ? "CHAR" : "VARCHAR"})`,
      value = literal(filter.value);
    where =
      " WHERE " +
      (filter.operator === "null"
        ? `${column} IS NULL`
        : filter.operator === "notNull"
          ? `${column} IS NOT NULL`
          : filter.operator === "contains"
            ? `${doc.dialect === "mariadb" ? "LOCATE" : "instr"}(${doc.dialect === "mariadb" ? value + "," + cast : cast + "," + value})>0`
            : `${cast}${filter.operator === "equals" ? "=" : "<>"}${value}`);
  }
  const order = request.orderBy
    ? ` ORDER BY ${quote(request.orderBy)} ${request.descending ? "DESC" : "ASC"}`
    : "";
  return { where, order, limit: request.limit };
}
module.exports = { validate, parts };
