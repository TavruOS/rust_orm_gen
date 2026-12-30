"use strict";
const vectorProviders = {
  chromadb: {
    label: "ChromaDB",
    schema: "default_database",
    scopeTitle: "Chroma database name",
    origin: "http://localhost:8000",
    kind: "collections",
    editable: false,
  },
  pinecone: {
    label: "Pinecone",
    schema: "pinecone",
    scopeTitle: "Connection label (the API key selects the project)",
    origin: "https://api.pinecone.io",
    objectNoun: "index",
    kind: "collections",
    editable: false,
  },
  qdrant: {
    label: "Qdrant",
    schema: "qdrant",
    scopeTitle: "Connection label",
    origin: "http://localhost:6333",
    kind: "collections",
    editable: false,
  },
  weaviate: {
    label: "Weaviate",
    schema: "weaviate",
    scopeTitle: "Connection label",
    origin: "http://localhost:8080",
    kind: "collections",
    editable: false,
  },
  milvus: {
    label: "Zilliz / Milvus",
    schema: "default",
    scopeTitle: "Milvus database name",
    origin: "http://localhost:19530",
    kind: "collections",
    editable: false,
  },
};
const record = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
function array(value, label, max = 200) {
  if (!Array.isArray(value) || value.length > max)
    throw Error(label + " limit exceeded or unsupported metadata response.");
  return value;
}
function segment(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    [".", ".."].includes(value) ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    Buffer.byteLength(value) > 1024
  )
    throw Error("Invalid database, tenant or collection name.");
  return encodeURIComponent(value);
}
function origin(profile) {
  const base = new URL(profile.url);
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/" ||
    !["https:", "http:"].includes(base.protocol)
  )
    throw Error(
      "Use a server origin without credentials, path or query parameters.",
    );
  if (
    base.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
  )
    throw Error(
      "Vector database connections require HTTPS except on loopback hosts.",
    );
  return base;
}
async function json(http, base, route, headers, budget, body) {
  const response = await http(new URL(route, base), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...headers,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
    signal: budget.signal,
  });
  budget.signal.throwIfAborted();
  if (!response.ok)
    throw Error("Metadata inspection returned HTTP " + response.status + ".");
  if (!response.body) throw Error("Empty metadata response.");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      budget.signal.throwIfAborted();
      size += value.byteLength;
      budget.bytes += value.byteLength;
      if (
        size > (budget.maxResponse || 4 * 1024 * 1024) ||
        budget.bytes > 8 * 1024 * 1024
      )
        throw Error("Vector metadata exceeds inspection size limits.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
  }
  try {
    return JSON.parse(
      Buffer.concat(chunks).toString("utf8"),
      budget.lossless
        ? (key, value, context) => {
            if (
              typeof value === "number" &&
              (!Number.isFinite(value) ||
                (Number.isInteger(value) && !Number.isSafeInteger(value)))
            ) {
              if (typeof context?.source !== "string")
                throw Error(
                  "Exact integer previews require a newer VS Code runtime.",
                );
              return context.source;
            }
            return value;
          }
        : undefined,
    );
  } catch {
    throw Error("Server returned malformed metadata JSON.");
  }
}
function property(name, value) {
  if (value == null) value = "not declared";
  if (
    !["string", "number", "boolean"].includes(typeof value) ||
    (typeof value === "number" && !Number.isFinite(value))
  )
    throw Error("Unsupported metadata property.");
  const text = String(value);
  return [name, text.length > 500 ? text.slice(0, 499) + "…" : text];
}
function vector(value) {
  if (!record(value)) throw Error("Unsupported vector configuration.");
  if (value.size != null && (!Number.isInteger(value.size) || value.size < 1))
    throw Error("Invalid vector dimensions.");
  return (
    "dimensions " +
    (value.size ?? "not declared") +
    " · " +
    (value.distance || "metric not declared")
  );
}
async function details(items, describe) {
  const result = [];
  for (let start = 0; start < items.length; start += 4)
    result.push(
      ...(await Promise.all(items.slice(start, start + 4).map(describe))),
    );
  return result;
}
function milvusData(value) {
  if (!record(value) || value.code !== 0 || value.data == null)
    throw Error(
      "Milvus metadata request failed (API code " +
        (Number.isInteger(value?.code) ? value.code : "unknown") +
        ").",
    );
  return value.data;
}
async function inspectVector(profile, schema, http, buildDocument, signal) {
  const id = profile.provider;
  const base = origin(profile);
  const timeout = AbortSignal.timeout(30000);
  const budget = {
    bytes: 0,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
  budget.signal.throwIfAborted();
  const bearer = profile.token
    ? { Authorization: "Bearer " + profile.token }
    : {};
  const get = (route, headers = bearer) =>
    json(http, base, route, headers, budget);
  let objects;
  if (id === "chromadb") {
    const response = await get(
      `/api/v2/tenants/${segment(profile.tenant || "default_tenant")}/databases/${segment(schema)}/collections?limit=201&offset=0`,
    );
    objects = array(response, "Collection").map((collection) => {
      if (
        typeof collection?.id !== "string" ||
        (collection.dimension != null &&
          (!Number.isInteger(collection.dimension) || collection.dimension < 0))
      )
        throw Error("Invalid Chroma collection metadata.");
      return {
        name: collection.name,
        recordSchema: {
          kind: "chroma",
          dimension: collection.dimension || undefined,
        },
        properties: [
          property("Collection ID", collection.id),
          property("Dimensions", collection.dimension ?? "not set"),
          property(
            "Metadata keys",
            Object.keys(collection.metadata || {}).join(", ") || "none",
          ),
        ],
      };
    });
  } else if (id === "pinecone") {
    if (!profile.token) throw Error("A Pinecone API key is required.");
    const response = await get("/indexes", {
      "Api-Key": profile.token,
      "X-Pinecone-Api-Version": "2026-10",
    });
    if (
      !record(response) ||
      (response.incompatible_indexes != null &&
        array(response.incompatible_indexes, "Incompatible index").length)
    )
      throw Error(
        "Some Pinecone indexes are incompatible with API 2026-10. The catalog cannot be presented as complete.",
      );
    objects = array(response.indexes, "Index").map((index) => {
      const properties = [
        property("Status", index.status?.state),
        property("Dimensions", index.dimension),
        property("Metric", index.metric),
        property("Vector type", index.vector_type),
      ];
      if (index.schema?.fields != null) {
        if (!record(index.schema.fields))
          throw Error("Unsupported Pinecone field schema.");
        for (const [name, field] of Object.entries(index.schema.fields)) {
          if (!record(field) || typeof field.type !== "string")
            throw Error("Unsupported Pinecone field schema.");
          properties.push(
            property(
              "Field " + name,
              field.type +
                (field.dimension != null
                  ? " · dimensions " + field.dimension
                  : "") +
                (field.metric ? " · " + field.metric : ""),
            ),
          );
        }
      }
      return {
        name: index.name,
        properties,
        recordSchema: {
          kind: "pinecone",
          ...(index.schema?.fields != null
            ? {
                fields: Object.fromEntries(
                  Object.entries(index.schema.fields).map(([name, field]) => [
                    name,
                    {
                      dataType: field.type,
                      ...(field.dimension != null
                        ? { dimension: field.dimension }
                        : {}),
                    },
                  ]),
                ),
              }
            : {}),
          ...(index.dimension != null ? { dimension: index.dimension } : {}),
          ...(index.vector_type != null
            ? { vectorType: index.vector_type }
            : {}),
        },
      };
    });
  } else if (id === "qdrant") {
    const headers = profile.token ? { "api-key": profile.token } : {};
    const response = await get("/collections", headers);
    if (response.status !== "ok")
      throw Error("Qdrant metadata request failed.");
    const names = array(response.result?.collections, "Collection").map(
      (collection) => {
        segment(collection?.name);
        if (/[\/\\]/.test(collection.name))
          throw Error("Invalid collection path segment.");
        return collection.name;
      },
    );
    objects = await details(names, async (name) => {
      const response = await get("/collections/" + segment(name), headers);
      if (response.status !== "ok" || !record(response.result))
        throw Error("Qdrant collection metadata request failed.");
      const data = response.result;
      const params = data.config?.params;
      if (!record(params)) throw Error("Missing Qdrant vector configuration.");
      const properties = [property("Status", data.status)];
      if (params.vectors != null) {
        if (!record(params.vectors))
          throw Error("Unsupported Qdrant vector configuration.");
        if (typeof params.vectors.size === "number")
          properties.push(property("Vector default", vector(params.vectors)));
        else
          for (const [key, value] of Object.entries(params.vectors))
            properties.push(property("Vector " + key, vector(value)));
      }
      if (params.sparse_vectors != null) {
        if (!record(params.sparse_vectors))
          throw Error("Unsupported Qdrant sparse vector configuration.");
        for (const key of Object.keys(params.sparse_vectors))
          properties.push(property("Sparse vector " + key, "sparse"));
      }
      if (data.payload_schema != null) {
        if (!record(data.payload_schema))
          throw Error("Unsupported Qdrant payload schema.");
        for (const [key, value] of Object.entries(data.payload_schema))
          properties.push(property("Payload field " + key, value?.data_type));
      }
      return {
        name,
        properties,
        recordSchema: {
          kind: "qdrant",
          single:
            typeof params.vectors?.size === "number" &&
            !Object.keys(params.sparse_vectors || {}).length,
          vectors: Object.fromEntries(
            (typeof params.vectors?.size === "number"
              ? [["", params.vectors]]
              : Object.entries(params.vectors || {})
            ).map(([key, value]) => [
              key,
              { dimension: value.size, multi: !!value.multivector_config },
            ]),
          ),
          sparse: Object.keys(params.sparse_vectors || {}),
        },
      };
    });
  } else if (id === "weaviate") {
    const response = await get("/v1/schema");
    objects = array(response?.classes, "Collection").map((collection) => {
      const properties = [
        property("Vectorizer", collection.vectorizer),
        property("Index type", collection.vectorIndexType),
      ];
      for (const field of array(collection.properties ?? [], "Field", 10000)) {
        if (
          typeof field?.name !== "string" ||
          !Array.isArray(field.dataType) ||
          !field.dataType.every((type) => typeof type === "string")
        )
          throw Error("Unsupported Weaviate property schema.");
        properties.push(
          property("Field " + field.name, field.dataType.join(" | ")),
        );
      }
      if (collection.vectorConfig != null) {
        if (!record(collection.vectorConfig))
          throw Error("Unsupported Weaviate vector configuration.");
        for (const [name, config] of Object.entries(collection.vectorConfig)) {
          if (!record(config))
            throw Error("Unsupported Weaviate vector configuration.");
          properties.push(
            property(
              "Vector " + name,
              (config.vectorIndexType || "index type not declared") +
                " · " +
                (config.vectorIndexConfig?.distance || "metric not declared"),
            ),
          );
        }
      }
      return {
        name: collection.class,
        properties,
        recordSchema: {
          kind: "weaviate",
          fields: (collection.properties || []).map((field) => ({
            name: field.name,
            dataTypes: field.dataType,
          })),
        },
      };
    });
  } else if (id === "milvus") {
    segment(schema);
    const post = (route, body) => json(http, base, route, bearer, budget, body);
    const names = array(
      milvusData(
        await post("/v2/vectordb/collections/list", { dbName: schema }),
      ),
      "Collection",
    );
    for (const name of names) segment(name);
    objects = await details(names, async (name) => {
      const data = milvusData(
        await post("/v2/vectordb/collections/describe", {
          dbName: schema,
          collectionName: name,
        }),
      );
      if (!record(data) || data.collectionName !== name)
        throw Error(
          "Milvus collection identity differs from the requested collection.",
        );
      const properties = [
        property("Auto ID", data.autoId),
        property("Dynamic fields", data.enableDynamicField),
        property("Consistency", data.consistencyLevel),
        property("Load state", data.load),
      ];
      for (const field of array(data.fields, "Field", 10000)) {
        if (typeof field?.name !== "string" || typeof field.type !== "string")
          throw Error("Unsupported Milvus field schema.");
        const dimension = Array.isArray(field.params)
          ? field.params.find((param) => param.key === "dim")?.value
          : field.params?.dim;
        properties.push(
          property(
            "Field " + field.name,
            field.type +
              (field.primaryKey ? " · primary key" : "") +
              (dimension != null ? " · dimensions " + dimension : ""),
          ),
        );
      }
      for (const index of array(data.indexes ?? [], "Index", 10000)) {
        if (
          !record(index) ||
          typeof index.indexName !== "string" ||
          typeof index.fieldName !== "string"
        )
          throw Error("Unsupported Milvus index schema.");
        properties.push(
          property(
            "Index " + index.indexName,
            "field " +
              index.fieldName +
              " · " +
              (index.metricType || "metric not declared"),
          ),
        );
      }
      return {
        name,
        properties,
        recordSchema: {
          kind: "milvus",
          autoId: data.autoId === true,
          dynamic: data.enableDynamicField === true,
          fields: data.fields.map((field) => {
            const dimension = Array.isArray(field.params)
              ? field.params.find((param) => param.key === "dim")?.value
              : field.params?.dim;
            if (
              dimension != null &&
              (!Number.isInteger(Number(dimension)) ||
                Number(dimension) < 1 ||
                Number(dimension) > 1000000)
            )
              throw Error("Unsupported Milvus vector dimensions.");
            return {
              name: field.name,
              dataType: field.type,
              primaryKey: field.primaryKey === true,
              nullable: field.nullable === true,
              ...(dimension != null ? { dimension: Number(dimension) } : {}),
              ...(field.elementType != null || field.elementDataType != null
                ? { elementType: field.elementType ?? field.elementDataType }
                : {}),
            };
          }),
        },
      };
    });
  } else throw Error("Unsupported vector database provider.");
  const rows = [];
  for (const object of objects) {
    segment(object.name);
    rows.push({ kind: "table", name: object.name });
    for (const [name, value] of object.properties)
      rows.push({
        kind: "column",
        table: object.name,
        name,
        type: value,
        nullable: false,
      });
  }
  const doc = buildDocument(id, schema, rows);
  for (const table of doc.tables)
    table.recordSchema = objects.find(
      (object) => object.name === table.name,
    ).recordSchema;
  return doc;
}
module.exports = { vectorProviders, inspectVector, origin, json, segment };
