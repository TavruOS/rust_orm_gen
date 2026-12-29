# Generate typed Rust models for other providers

[Guide index](index.md) · [Relational connections](relational-explorers.md) · [Vector connections](vector-explorers.md)

DuckDB, MariaDB, SQLite, ChromaDB, Pinecone, Qdrant, Weaviate and Zilliz/Milvus can produce **typed models only** from imported metadata when **Include CRUD** is unchecked. Leave it checked for [provider CRUD](crud-and-data-preview.md). PostgreSQL retains its separate model-and-CRUD workflow.

Models-only output contains ordinary Serde/domain structs. It does not include database clients, connection handling, driver codecs, CRUD methods, vector search, schema changes or runtime validation. Choosing Generate writes Rust source to your selected directory; it does not write to the database.

## Preview, generate and check

1. Open the provider's saved design and **Connect**. If the file predates typed record metadata, click **Refresh** to load the current definitions.
2. Select the imported tables, collections or indexes you want in the explorer. Models-only preview/generation refreshes the catalog first and uses the selected imported objects, not arbitrary diagram property labels or record samples. Review and save any updated baseline afterward.
3. Open **Rust preview**, uncheck **Include CRUD**, then click **Preview selected tables**. The button label is shared across providers; for a vector connection it previews the selected collections/indexes.
4. Choose a generated file in **Generated file**. Use **Open file in editor** to inspect read-only Rust source with native syntax highlighting.
5. Click **Generate Rust**, choose a dedicated output directory, and choose **Generate safely (preserve changed files)**.
6. Inspect the output in VS Code. Each selected object produces a model module; `mod.rs` declares the modules. A shared `__orm_model_types.rs` module is included when the models need sparse-vector, point-ID or reference types. No `_crud.rs` modules are emitted.
7. Generate again to the same directory using **Check output without writing**. Check compares expected files without replacing them.

Safe generation refuses differing output. Review changes before choosing **Force regeneration (replace changed managed files)** and its **Regenerate** confirmation. Force can replace modified managed files and remove stale managed output. Keep handwritten code outside the directory and retain the generation manifest. Use a dedicated output directory for each provider/generation set, including a separate directory from PostgreSQL CRUD output. Independent runs replace `mod.rs` and track only their own selected set; sharing a directory can make another run's managed files stale during Force. Combine providers through separate application modules instead.

A design edit invalidates a source preview; preview again before relying on it. Unsupported declared types, missing record schemas and normalized-name collisions are errors rather than silent `String` conversions. No record data is fetched to guess a missing schema. Separately, selecting a connected imported object triggers the [read-only data inspector](crud-and-data-preview.md#inspect-the-first-ten-records).

![Qdrant typed model and nested vector types in Rust preview](images/workflows/models-qdrant.png)

*The generated source is a Serde/domain model, not a query client or a complete provider wire payload.*

## Relational type mapping

The generated model has a field for each selected imported column. Declared nullable columns wrap their mapped type in `Option<T>`. Identity/default/computed columns are still part of the row model; models-only generation does not create a separate insert-input struct.

| Provider | Representative mappings and limits |
| --- | --- |
| DuckDB | Signed/unsigned integers map to their corresponding Rust widths, including `HUGEINT`/`UHUGEINT` as `i128`/`u128`; floats to `f32`/`f64`; text to `String`; blobs to `Vec<u8>`; UUID/JSON/date/time to their corresponding UUID, JSON and Chrono types. Supported list/fixed-array declarations produce `Vec<Option<T>>`, including nested lists within the depth limit. STRUCT/MAP/UNION, custom and otherwise unsupported types are rejected. |
| MariaDB | Signedness is retained for integer types; `TINYINT(1)` remains `i8` unless unsigned, rather than being inferred as boolean. Text maps to `String`, binary/blob/bit to `Vec<u8>`, JSON to `serde_json::Value`, `DATE` to `chrono::NaiveDate`, and `DATETIME`/`TIMESTAMP` to `chrono::NaiveDateTime`. MariaDB `TIME` maps to `String` because it can represent a signed duration beyond 24 hours; `YEAR` maps to `u16`. Unsupported enum/set/custom declarations are rejected. |
| SQLite | Supported declared integer types map to `i64`, real types to `f64`, text types to `String`, blobs to `Vec<u8>`, and declared boolean/date/time/JSON types to their supported Rust types. Untyped or unsupported declarations are rejected instead of inferred from runtime storage classes. SQLite values can differ from declared affinity; your application's decoder must handle that policy. |

Explicit `DECIMAL(p,s)`/`NUMERIC(p,s)` declarations require precision `1..=28` and scale `0..=precision` for `rust_decimal::Decimal`. A missing scale in an explicit precision declaration is treated as zero. Unbounded or wider numeric types are not silently converted. The type parser limits nested types to eight levels and type text to 512 characters. Fixed-array cardinality is not enforced by the generated `Vec` type; validate it in application code.

With Include CRUD unchecked, these mappings define domain fields, not a driver decoder. Your application must select a compatible database driver and convert its values into the generated types.

## Vector record models

Vector models use typed record-schema metadata, not the inspector's display rows. Schemaless metadata/payload properties remain `BTreeMap<String, serde_json::Value>`; inspecting an indexed payload type does not prove that all records have that field or type.

| Provider | Generated shape |
| --- | --- |
| ChromaDB | `id: String`, optional `embedding: Vec<f32>`, optional document text, and optional JSON metadata map. A declared embedding dimension is recorded in documentation; missing dimensions are not guessed from embeddings. |
| Pinecone | Declared document fields support strings, dense vectors and sparse vectors. `_id` is the required document ID; other declared fields are optional, with additional fields preserved as JSON. Compatible legacy dense/sparse record schemas use `id`, typed values/sparse values and optional JSON metadata. Missing required schema/dimension metadata blocks generation; unsupported declared field types are rejected. |
| Qdrant | A point ID is a generated enum accepting `u64` or UUID. An unnamed dense vector uses `Vec<f32>`; named dense/sparse vectors use a nested vectors struct with optional fields. Declared multivectors use `Vec<Vec<f32>>`. Payload remains an optional JSON map. |
| Weaviate | Declared top-level properties become optional fields. Supported primitives and arrays map to Rust/Chrono/UUID types; object, geographic-coordinate and phone-number structures remain JSON. Class-reference properties use a generated reference type containing a beacon, optional href and additional JSON fields. Other undeclared properties remain JSON; unsupported primitive unions/types fail. |
| Zilliz / Milvus | Declared scalar, JSON and supported array fields retain their types and nullability. Float vectors use `Vec<f32>`, binary vectors `Vec<u8>`, half/bfloat vectors `Vec<u16>` bit patterns, int8 vectors `Vec<i8>` and sparse float vectors `BTreeMap<u32, f32>`. Dynamic fields, when enabled, are preserved as additional JSON fields. Unsupported field/array element types are rejected. |

The shared sparse-vector type contains `indices: Vec<u32>` and `values: Vec<f32>`. Declared dimensions must be positive and at most 1,000,000; Milvus binary-vector dimensions must be divisible by eight. In models-only output, dimensions are documentation metadata, not fixed-size Rust arrays or runtime length checks. The optional generated CRUD layer validates supported vector encodings before writes.

Optional generated fields deserialize missing values and explicit JSON `null` as `None`; serializing `None` omits the field. They do not preserve the distinction between a missing field and an explicitly null one. Choose an application-specific representation if that distinction matters.

Your application must validate vector dimensions, sparse index/value length agreement, numeric ranges, field requirements and provider-specific encodings. Binary/half vectors are raw bytes or bit patterns, not automatically encoded provider REST values. These structs are not API request/response clients: wrap records in the correct provider envelopes and use its SDK/transport rules where required.

## Use the generated modules

For a conventional crate layout, generate to `src/models` and add `mod models;` to `src/main.rs` or `src/lib.rs`. Keep the generated `mod.rs` and any shared support module with the model files.

Add the dependencies actually used by the output. Models-only generation does not require `tokio-postgres` or any database driver unless your application separately chooses one:

```toml
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
chrono = { version = "0.4", features = ["serde"] }
uuid = { version = "1", features = ["serde"] }
rust_decimal = { version = "1", features = ["serde"] }
```

No `rust_orm_gen` runtime dependency is required. Your application owns database clients, authentication, TLS, pooling, decoding, serialization and validation. Run `cargo check` in the consuming crate to verify module paths and enabled dependencies before adding application behavior.

## CLI use

The bundled CLI defaults to models-only generation from a bounded, credential-free request file. Add `--crud` for provider operations, or set `"crud": true` in the request:

```sh
rust_orm_gen models --request catalog-models.json --preview
rust_orm_gen models --request catalog-models.json --output src/models
rust_orm_gen models --request catalog-models.json --output src/models --check
rust_orm_gen models --request catalog-models.json --output src/models --force
```

`--preview` prints a JSON object mapping generated filenames to source text and writes no output directory. For example, this minimal `catalog-models.json` request generates a SQLite row model without opening a database:

```json
{
  "formatVersion": 1,
  "provider": "sqlite",
  "schema": "main",
  "tables": [
    {
      "name": "customers",
      "columns": [
        { "name": "id", "dataType": "INTEGER", "nullable": false },
        { "name": "name", "dataType": "TEXT", "nullable": true }
      ]
    }
  ]
}
```

The request is not an entire `.orm.json` design document. It has `formatVersion: 1`, `provider`, `schema` and the selected `tables`. Relational tables contain imported `columns`; vector objects include a `columns` array (which may be empty) and additionally require the provider's typed `recordSchema`. Display-only metadata cannot replace that record schema. The request contains no connection credentials, and this command does not connect to a server. Use the visual designer to obtain and preview current imported definitions.

Request files are limited to 5 MiB, 200 selected objects and 10,000 fields. Draft/unapplied objects and columns are rejected. `--check` and `--force` cannot be combined. Model and field names retain their external names through Serde renames; collisions after Rust-name normalization are rejected rather than silently overwriting output.

[Connection troubleshooting](troubleshooting.md) · [PostgreSQL models and CRUD](postgres-workflow.md)
