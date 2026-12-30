# Explore vector indexes and collections

[Guide index](index.md) · [Getting started](getting-started.md)

The vector explorers inspect index/collection definitions. They support object selection, filtering, layout editing, Save/reopen and Refresh. They can preview/generate typed Serde/domain models and optional provider CRUD from declared record-schema metadata. Selecting a connected collection/index reads up to ten records into the bottom inspector. The designer does not edit records, perform similarity searches or change schemas; generated CRUD can write records when run in your application.

No external command-line client is needed for these providers. Use a credential permitted to list/describe the relevant definitions and read records for the inspector. Enter credentials only in the masked connection prompt; choose session-only use or **Remember in VS Code secret storage** after connecting.

## Connection scope and transport

| Provider | Scope entered when creating the design | Default server origin | Credential |
| --- | --- | --- | --- |
| ChromaDB | Actual database; default `default_database` | `http://localhost:8000` | Optional bearer token; tenant defaults to `default_tenant` |
| Pinecone | Connection label; API key selects the project | `https://api.pinecone.io` | Project API key |
| Qdrant | Connection label | `http://localhost:6333` | Optional API key |
| Weaviate | Connection label | `http://localhost:8080` | Optional API key/bearer token |
| Zilliz / Milvus | Actual database; default `default` | `http://localhost:19530` for local Milvus | Zilliz API key or Milvus `username:password` token |

An origin contains only scheme, host and optional port. Do not append an API path, query string or embedded credentials. Use the cluster's HTTPS origin for hosted services. Plain HTTP is accepted only on loopback hosts, and redirects are rejected. Private CA settings, OIDC token refresh and alternate auth-header configuration are unavailable in this preview.

## ChromaDB

1. Choose **New design → ChromaDB**.
2. Enter the database name, usually `default_database`, and save the design.
3. Click **Connect**. Enter the server origin, tenant name and optional bearer token. Leave the token blank only for a server configured for unauthenticated access.
4. Choose session-only use or SecretStorage.
5. Select a collection to inspect its ID, declared dimension and metadata **key names**. Arrange the collection cards and Save.

![Chroma collection metadata explorer](images/workflows/chromadb.png)

*Rendered metadata from a disposable Chroma v2 API fixture. Metadata values and embedding-function configuration are excluded.*

![Typed ChromaDB record model in Rust preview](images/workflows/models-chromadb.png)

*Typed models use the declared record schema and keep schemaless properties as JSON; no record values are sampled. See [models-only generation](typed-models.md) for steps and encoding/validation responsibilities.*

A dimension shown as **not set** means the API did not declare one; the explorer does not inspect embeddings to infer it. Refresh rereads collection metadata without retrieving documents.

Reference: [Chroma API](https://api.trychroma.com/docs/).

## Pinecone

1. Choose **New design → Pinecone** and give the connection a recognizable label. This label does not select a project.
2. Save the design, click **Connect**, and keep `https://api.pinecone.io` unless using an explicitly configured compatible endpoint.
3. Enter a project API key permitted to list indexes. The key selects the Pinecone project.
4. Choose session-only use or SecretStorage.
5. Select an index to inspect status, declared fields, vector types, dimensions and metrics. Arrange indexes, Save and Refresh as needed.

![Pinecone index definitions and declared vector fields](images/workflows/pinecone.png)

*API-contract example rendered in the current index explorer. This screenshot is not a live hosted Pinecone account connection.*

![Typed Pinecone record model in Rust preview](images/workflows/models-pinecone.png)

*Typed models use the declared record schema and keep schemaless properties as JSON; no record values are sampled. This preview uses actual Milvus 3.0.8 metadata, not hosted-account validation. See [models-only generation](typed-models.md) for steps and encoding/validation responsibilities.*

Catalog Refresh pins API `2026-10` and reads control-plane index metadata. The bottom inspector separately follows a validated Pinecone data-plane host, lists up to ten IDs in the chosen namespace, and fetches their records. Namespace defaults to `__default__`; it does not enumerate all namespaces. If the API reports incompatible indexes, the explorer stops with an explicit error rather than showing a silently partial project catalog. Missing dimensions or metrics remain undeclared; they are not guessed.

Reference: [Pinecone index listing](https://docs.pinecone.io/reference/api/2026-10/control-plane/list_indexes).

## Qdrant

1. Choose **New design → Qdrant**, enter a connection label and save.
2. Click **Connect**. Enter the instance origin and its API key, or leave the key blank for an unauthenticated local instance.
3. Choose session-only use or SecretStorage.
4. Select a collection. Inspect named or unnamed dense vectors, sparse vector names, dimensions, distance metrics and declared indexed payload types.
5. Arrange the diagram and Save. Refresh rereads collection definitions.

![Qdrant collection vector and payload-schema metadata](images/workflows/qdrant.png)

*Rendered schema from a disposable Qdrant fixture. Catalog inspection reads definitions; selecting a collection also requests a read-only point preview.*

![Typed Qdrant record model in Rust preview](images/workflows/models-qdrant.png)

*Typed models use the declared record schema and keep schemaless properties as JSON; no record values are sampled. See [models-only generation](typed-models.md) for steps and encoding/validation responsibilities.*

Qdrant payloads may contain unindexed fields. Those fields are not inferred from record previews. A displayed payload field is an indexed schema definition, not a sample record value.

Reference: [Qdrant collection details](https://api.qdrant.tech/api-reference/collections/get-collection).

## Weaviate

1. Choose **New design → Weaviate**, enter a connection label and save.
2. Click **Connect**. Enter the instance origin and an API key/bearer token, or leave it blank for a permitted anonymous local instance.
3. Choose session-only use or SecretStorage.
4. Select a collection to inspect top-level property types and named-vector/index settings.
5. Arrange the collection cards, Save and Refresh after external schema changes.

![Weaviate top-level property and named-vector definitions](images/workflows/weaviate.png)

*Rendered schema from a disposable Weaviate fixture. Selecting a collection also requests a read-only object preview; no embedding-provider API is directly called by the designer.*

![Typed Weaviate record model in Rust preview](images/workflows/models-weaviate.png)

*Typed models use the declared record schema and keep schemaless properties as JSON; no record values are sampled. See [models-only generation](typed-models.md) for steps and encoding/validation responsibilities.*

The reader uses `/v1/schema`. It discards module configuration and third-party provider credentials. A property whose type names another class is shown as a declared type. Models-only output represents supported references as reference values; it does not implement relationship loading or PostgreSQL foreign keys. Nested property editing and schema modification are unavailable.

Reference: [Weaviate collection definitions](https://docs.weaviate.io/weaviate/config-refs/collections).

## Zilliz / Milvus

1. Choose **New design → Zilliz / Milvus**.
2. Enter the actual database name, usually `default`, and save.
3. Click **Connect**. Enter the Zilliz cluster HTTPS origin or local Milvus origin.
4. Enter the Zilliz API key or Milvus `username:password` token. Leave it blank only for an unauthenticated local server.
5. Choose session-only use or SecretStorage.
6. Select a collection to inspect declared fields/types, primary-key flags, vector dimensions, index metrics and available collection settings. Arrange cards, Save and Refresh.

![Zilliz and Milvus collection field and index definitions](images/workflows/milvus.png)

*Actual field/index metadata and record preview from an authenticated disposable Milvus 3.0.8 container. This does not establish hosted Zilliz acceptance.*

![Typed Zilliz/Milvus record model in Rust preview](images/workflows/models-milvus.png)

*Typed models use the declared record schema and keep schemaless properties as JSON; no record values are sampled. This preview uses actual Milvus 3.0.8 metadata, not hosted-account validation. See [models-only generation](typed-models.md) for steps and encoding/validation responsibilities.*

Collection-list and collection-describe operations use POST, but only inspect metadata. The inspector separately queries up to ten scalar records. The designer does not create collections/indexes, perform vector searches, insert or delete records. The chosen database is sent as `dbName`; a connection label alone cannot substitute for an existing database.

Reference: [Zilliz collection inspection](https://docs.zilliz.com/reference/restful/describe-collection-v2).

## Generate models and optional CRUD

After connecting or refreshing, select imported collections/indexes, open **Rust preview → Preview selected tables**, and inspect the generated model files. The shared preview button retains its table-oriented label. **Include CRUD** is checked by default; uncheck it for models only. **Generate Rust** writes source to your chosen directory; Check and explicit Force are available for managed output. Generation refreshes metadata first; it does not execute generated operations or change records.

Use [provider CRUD and the data inspector](crud-and-data-preview.md) for operation semantics, dependencies and CRUD limits, or [typed-models generation](typed-models.md) for per-provider shapes. Schemaless metadata/payload stays JSON. Models-only output documents vector dimensions; the optional CRUD layer validates supported vector shapes before writes. Applications still own authorization and data policy. Older saved explorer snapshots may lack typed record metadata: Refresh before generation rather than treating displayed property labels as a record schema. Unsupported declared types fail explicitly.

## Limits and verification

Vector inspection is bounded to 200 objects and 10,000 displayed properties, a shared 30-second deadline, up to four simultaneous describes, 4 MiB per response and 8 MiB total response data. Oversized or unsupported responses fail instead of silently producing a partial document. Individual long displayed property values are visibly shortened.

Local tests cover a Chroma v2 fixture reporting version 1.0.0, Qdrant 1.21.0 and Weaviate 1.41.3. Authenticated Milvus 3.0.8 checks cover inspection, durable documents, exact Int64 previews and generated model/CRUD compilation and execution, including nullable/dynamic fields. Pinecone API `2026-10` and Zilliz REST v2 have local HTTP-contract tests; hosted accounts remain unverified. Credential permissions determine the visible catalog.

[Troubleshooting connections and limits](troubleshooting.md)
