"use strict";
const { origin, json, segment } = require("./vector-providers");
function grid(records, note) {
  if (!Array.isArray(records)) throw Error("Unsupported record response.");
  const selected = records.slice(0, 10);
  if (
    selected.some(
      (row) => !row || typeof row !== "object" || Array.isArray(row),
    )
  )
    throw Error("Unsupported record response.");
  const columns = [
    ...new Set(selected.flatMap((row) => Object.keys(row))),
  ].slice(0, 100);
  const rows = selected.map((row) =>
    columns.map((key) => {
      const value = Object.hasOwn(row, key) ? row[key] : null;
      return value == null
        ? null
        : (typeof value === "string" ? value : JSON.stringify(value)).slice(
            0,
            1000,
          );
    }),
  );
  return {
    columns,
    rows,
    note:
      note +
      " Up to 10 records; at most 100 columns; cells capped at 1,000 characters. Embedding columns are hidden.",
  };
}
async function sampleVector(profile, schema, table, http, signal) {
  const base = origin(profile),
    id = profile.provider;
  const budget = {
    bytes: 0,
    maxResponse: 1024 * 1024,
    lossless: true,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  };
  budget.signal.throwIfAborted();
  let headers = profile.token
    ? { Authorization: "Bearer " + profile.token }
    : {};
  if (id === "pinecone")
    headers = { "Api-Key": profile.token, "X-Pinecone-Api-Version": "2026-10" };
  if (id === "qdrant")
    headers = profile.token ? { "api-key": profile.token } : {};
  const get = (route) => json(http, base, route, headers, budget);
  const post = (route, body) => json(http, base, route, headers, budget, body);
  segment(table);
  if (id === "qdrant") {
    const data = await post(`/collections/${segment(table)}/points/scroll`, {
      limit: 10,
      with_payload: true,
      with_vector: false,
    });
    if (data.status !== "ok") throw Error("Record request failed.");
    return grid(
      (data.result?.points || []).map((p) => ({
        id: p.id,
        payload: p.payload,
      })),
      "Point-ID order.",
    );
  }
  if (id === "weaviate") {
    const data = await get(`/v1/objects?class=${segment(table)}&limit=10`);
    return grid(
      (data.objects || []).map((p) => ({ id: p.id, properties: p.properties })),
      "Server order is unspecified.",
    );
  }
  if (id === "milvus") {
    const meta = await post("/v2/vectordb/collections/describe", {
      dbName: schema,
      collectionName: table,
    });
    if (
      meta.code !== 0 ||
      meta.data?.collectionName !== table ||
      !Array.isArray(meta.data.fields)
    )
      throw Error("Collection identity changed.");
    const fields = meta.data.fields
      .filter((field) => !String(field.type).includes("Vector"))
      .map((field) => field.name);
    if (!fields.length) return grid([], "No scalar fields are available.");
    const data = await post("/v2/vectordb/entities/query", {
      dbName: schema,
      collectionName: table,
      filter: "",
      limit: 10,
      outputFields: fields,
    });
    if (data.code !== 0) throw Error("Record request failed.");
    return grid(
      data.data.map((row) =>
        Object.fromEntries(
          fields
            .filter((name) => Object.hasOwn(row, name))
            .map((name) => [name, row[name]]),
        ),
      ),
      "Server order is unspecified. Declared scalar fields only.",
    );
  }
  if (id === "chromadb") {
    const prefix = `/api/v2/tenants/${segment(profile.tenant || "default_tenant")}/databases/${segment(schema)}/collections`;
    const collection = await get(prefix + "/" + segment(table));
    if (collection.name !== table || typeof collection.id !== "string")
      throw Error("Collection identity changed.");
    const data = await post(prefix + "/" + segment(collection.id) + "/get", {
      limit: 10,
      offset: 0,
      include: ["documents", "metadatas"],
    });
    if (!Array.isArray(data.ids)) throw Error("Unsupported record response.");
    return grid(
      data.ids.map((id, i) => ({
        id,
        document: data.documents?.[i],
        metadata: data.metadatas?.[i],
      })),
      "Server order is unspecified.",
    );
  }
  if (id === "pinecone") {
    const index = await get("/indexes/" + segment(table));
    if (index.name !== table || typeof index.host !== "string")
      throw Error("Index identity changed.");
    const target = origin({
      url:
        (/^(localhost|127\.0\.0\.1)(:|$)/.test(index.host)
          ? "http://"
          : "https://") + index.host,
    });
    if (
      !target.hostname.endsWith(".pinecone.io") &&
      !(
        base.protocol === "http:" &&
        target.hostname === base.hostname &&
        target.port === base.port
      )
    )
      throw Error("Untrusted Pinecone data host.");
    const ns = profile.namespace ?? "__default__";
    if (typeof ns !== "string" || ns.length > 512)
      throw Error("Invalid namespace.");
    const call = (route, body) =>
      json(http, target, route, headers, budget, body);
    if (index.schema?.fields) {
      const route = `/namespaces/${segment(ns)}/documents/`;
      const listing = await call(route + "list", { limit: 10 });
      const ids = (listing.documents || [])
        .map((doc) => doc.id || doc._id)
        .slice(0, 10);
      if (!ids.length) return grid([], "Namespace " + ns + ".");
      const fields = Object.entries(index.schema.fields)
        .filter(([, field]) => !field.type.includes("vector"))
        .map(([name]) => name);
      const data = await call(route + "fetch", {
        ids,
        include_fields: fields.length ? fields : ["_id"],
      });
      return grid(
        Object.values(data.documents || {}),
        "Namespace " + ns + "; ID order.",
      );
    }
    const listing = await call(
      `/vectors/list?namespace=${encodeURIComponent(ns === "__default__" ? "" : ns)}&limit=10`,
    );
    const ids = (listing.vectors || []).map((doc) => doc.id).slice(0, 10);
    if (!ids.length) return grid([], "Namespace " + ns + ".");
    const data = await call(
      "/vectors/fetch?" +
        new URLSearchParams([
          ["namespace", ns === "__default__" ? "" : ns],
          ...ids.map((id) => ["ids", id]),
        ]).toString(),
    );
    return grid(
      Object.values(data.vectors || {}).map((p) => ({
        id: p.id,
        metadata: p.metadata,
      })),
      "Namespace " +
        ns +
        "; ID order. Legacy fetch also transfers vector values.",
    );
  }
  throw Error("Unsupported data provider.");
}
module.exports = { sampleVector, grid };
