//! Typed models and optional CRUD generation from bounded, credential-free catalog snapshots.
use crate::{
    context,
    error::OrmError,
    generator::{field_name, module_name, type_name},
};
mod crud;
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub format_version: u8,
    pub provider: String,
    pub schema: String,
    pub tables: Vec<Table>,
    #[serde(default)]
    pub crud: bool,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub name: String,
    pub columns: Vec<Column>,
    #[serde(default)]
    pub draft: bool,
    pub record_schema: Option<RecordSchema>,
    #[serde(default)]
    pub primary_key: Vec<String>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    #[serde(default)]
    pub draft: bool,
    pub default: Option<String>,
    #[serde(default)]
    pub identity: bool,
    #[serde(default)]
    pub generated: bool,
}
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RecordSchema {
    Chroma {
        dimension: Option<u32>,
    },
    Pinecone {
        fields: Option<BTreeMap<String, PineconeField>>,
        dimension: Option<u32>,
        #[serde(rename = "vectorType")]
        vector_type: Option<String>,
    },
    Qdrant {
        single: bool,
        vectors: BTreeMap<String, Vector>,
        sparse: Vec<String>,
    },
    Weaviate {
        fields: Vec<WeaviateField>,
    },
    Milvus {
        fields: Vec<MilvusField>,
        dynamic: bool,
        #[serde(default, rename = "autoId")]
        auto_id: bool,
    },
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PineconeField {
    pub data_type: String,
    pub dimension: Option<u32>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vector {
    pub dimension: u32,
    pub multi: bool,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WeaviateField {
    pub name: String,
    pub data_types: Vec<String>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MilvusField {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub dimension: Option<u32>,
    pub element_type: Option<String>,
    #[serde(default)]
    pub primary_key: bool,
}
struct Field {
    name: String,
    ty: String,
    optional: bool,
    dimension: Option<u32>,
}
const JSON_MAP: &str = "std::collections::BTreeMap<String, serde_json::Value>";
const SUPPORT: &str = r#"#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SparseVector {
    pub indices: Vec<u32>,
    pub values: Vec<f32>,
}
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
pub enum PointId { Number(u64), Uuid(uuid::Uuid) }
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Reference {
    pub beacon: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    #[serde(default, flatten)]
    pub additional_fields: std::collections::BTreeMap<String, serde_json::Value>,
}
"#;
fn invalid(text: impl Into<String>) -> OrmError {
    OrmError::ParseError(text.into())
}
fn name(value: &str) -> Result<(), OrmError> {
    if value.trim().is_empty() || value.len() > 1024 || value.contains('\0') {
        return Err(invalid("Invalid model/table/field name"));
    }
    Ok(())
}
fn dim(value: Option<u32>) -> Result<(), OrmError> {
    if value.is_some_and(|n| n == 0 || n > 1_000_000) {
        return Err(invalid("Unsupported vector dimensions"));
    }
    Ok(())
}
fn field(name: &str, ty: &str, optional: bool) -> Field {
    Field {
        name: name.into(),
        ty: ty.into(),
        optional,
        dimension: None,
    }
}
fn decimal(raw: &str) -> Result<Option<String>, OrmError> {
    let Some(inner) = raw
        .strip_prefix("decimal(")
        .or_else(|| raw.strip_prefix("numeric("))
        .and_then(|v| v.strip_suffix(')'))
    else {
        return Ok(None);
    };
    let parts = inner.split(',').map(str::trim).collect::<Vec<_>>();
    let precision = parts.first().and_then(|n| n.parse::<u32>().ok());
    let scale = if parts.len() == 1 {
        Some(0)
    } else {
        parts.get(1).and_then(|n| n.parse::<u32>().ok())
    };
    if parts.len() > 2
        || !matches!((precision,scale),(Some(p),Some(s)) if (1..=28).contains(&p)&&s<=p)
    {
        return Err(invalid("Decimal requires explicit precision 1..=28 and scale 0..=precision for lossless rust_decimal models"));
    }
    Ok(Some("rust_decimal::Decimal".into()))
}
fn sql_type(provider: &str, raw: &str, depth: usize) -> Result<String, OrmError> {
    if depth > 8 || raw.len() > 512 {
        return Err(invalid("Unsupported nested or oversized column type"));
    }
    let raw = raw.trim().to_ascii_lowercase();
    if provider == "duckdb" || provider == "postgres" {
        if let Some(base) = raw
            .strip_suffix(']')
            .and_then(|value| value.rsplit_once('['))
        {
            if base.1.is_empty() || base.1.bytes().all(|c| c.is_ascii_digit()) {
                return Ok(format!(
                    "Vec<Option<{}>>",
                    sql_type(provider, base.0, depth + 1)?
                ));
            }
        }
    }
    if let Some(ty) = decimal(&raw)? {
        return Ok(ty);
    }
    let unsigned = provider == "mariadb" && raw.split_whitespace().any(|s| s == "unsigned");
    let base = raw.split(['(', ' ']).next().unwrap_or("");
    let ty=match provider {
        "mariadb"=>match base {
            "tinyint"=>if unsigned{"u8"}else{"i8"},"smallint"=>if unsigned{"u16"}else{"i16"},
            "mediumint"|"int"|"integer"=>if unsigned{"u32"}else{"i32"},"bigint"=>if unsigned{"u64"}else{"i64"},
            "bool"|"boolean"=>"bool","float"=>"f32","double"|"real"=>"f64",
            "char"|"varchar"|"tinytext"|"text"|"mediumtext"|"longtext"=>"String",
            "binary"|"varbinary"|"tinyblob"|"blob"|"mediumblob"|"longblob"|"bit"=>"Vec<u8>",
            "date"=>"chrono::NaiveDate","datetime"|"timestamp"=>"chrono::NaiveDateTime",
            "year"=>"u16","json"=>"serde_json::Value",
            // MariaDB TIME is a signed duration and can exceed 24 hours.
            "time"=>"String",
            _=>return Err(invalid(format!("Unsupported MariaDB type {raw}; no String fallback is inferred"))),
        },
        "duckdb"=>match raw.as_str(){
            "tinyint"=>"i8","smallint"=>"i16","integer"=>"i32","bigint"=>"i64","hugeint"=>"i128",
            "utinyint"=>"u8","usmallint"=>"u16","uinteger"=>"u32","ubigint"=>"u64","uhugeint"=>"u128",
            "boolean"=>"bool","float"|"real"=>"f32","double"=>"f64","varchar"|"text"=>"String","blob"=>"Vec<u8>",
            "uuid"=>"uuid::Uuid","json"=>"serde_json::Value","date"=>"chrono::NaiveDate",
            "time"|"time without time zone"=>"chrono::NaiveTime",
            "timestamp"|"timestamp_s"|"timestamp_ms"|"timestamp_ns"|"timestamp without time zone"=>"chrono::NaiveDateTime",
            "timestamp with time zone"|"timestamptz"=>"chrono::DateTime<chrono::Utc>",
            _=>return Err(invalid(format!("Unsupported DuckDB type {raw}; nested/custom codecs need explicit support"))),
        },
        "sqlite"=>match base {
            "integer"|"int"|"tinyint"|"smallint"|"mediumint"|"bigint"|"int2"|"int8"=>"i64",
            "real"|"double"|"float"=>"f64","text"|"char"|"character"|"varchar"|"nchar"|"nvarchar"|"clob"=>"String",
            "blob"=>"Vec<u8>","boolean"|"bool"=>"bool","date"=>"chrono::NaiveDate","datetime"|"timestamp"=>"chrono::NaiveDateTime",
            "json"=>"serde_json::Value",
            _=>return Err(invalid(format!("Unsupported or untyped SQLite column {raw}; declare a supported type rather than inferring runtime storage classes"))),
        },
        "postgres"=>return crate::generator::rust_type(&raw),
        _=>return Err(invalid("Unsupported relational provider")),
    };
    Ok(ty.into())
}
fn weave_type(raw: &str) -> Result<String, OrmError> {
    if raw.len() > 128 {
        return Err(invalid("Weaviate type nesting limit exceeded"));
    }
    if let Some(base) = raw.strip_suffix("[]") {
        return Ok(format!("Vec<Option<{}>>", weave_type(base)?));
    }
    Ok(match raw {
        "text" | "string" | "blob" => "String",
        "int" => "i64",
        "number" => "f64",
        "boolean" => "bool",
        "uuid" => "uuid::Uuid",
        "date" => "chrono::DateTime<chrono::Utc>",
        "object" | "geoCoordinates" | "phoneNumber" => "serde_json::Value",
        _ => return Err(invalid(format!("Unsupported Weaviate property type {raw}"))),
    }
    .into())
}
fn milvus_type(raw: &str, element: Option<&str>) -> Result<String, OrmError> {
    Ok(match raw {
        "Bool" => "bool",
        "Int8" => "i8",
        "Int16" => "i16",
        "Int32" => "i32",
        "Int64" => "i64",
        "Float" => "f32",
        "Double" => "f64",
        "VarChar" | "String" | "Text" => "String",
        "JSON" => "serde_json::Value",
        "FloatVector" => "Vec<f32>",
        "BinaryVector" => "Vec<u8>",
        "Float16Vector" | "BFloat16Vector" => "Vec<u16>",
        "Int8Vector" => "Vec<i8>",
        "SparseFloatVector" => "std::collections::BTreeMap<u32, f32>",
        "Array" => {
            let element = element.ok_or_else(|| {
                invalid("Milvus array element type is absent; refresh the catalog")
            })?;
            if [
                "Array",
                "FloatVector",
                "BinaryVector",
                "Float16Vector",
                "BFloat16Vector",
                "SparseFloatVector",
                "Int8Vector",
            ]
            .contains(&element)
            {
                return Err(invalid("Unsupported nested Milvus array element"));
            }
            return Ok(format!("Vec<Option<{}>>", milvus_type(element, None)?));
        }
        _ => return Err(invalid(format!("Unsupported Milvus field type {raw}"))),
    }
    .into())
}
fn emit_struct(rust_name: &str, fields: &[Field], open: bool) -> Result<String, OrmError> {
    if fields.len() > 10000 {
        return Err(invalid("Model field limit exceeded"));
    }
    let mut seen = BTreeSet::new();
    let mut original = BTreeSet::new();
    let mut text=format!("#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]\npub struct {rust_name} {{\n");
    for f in fields {
        if !f.name.is_empty() {
            name(&f.name)?;
        }
        let rust_name = if f.name.is_empty() {
            "default_vector".into()
        } else {
            field_name(&f.name)
        };
        if !seen.insert(rust_name.clone()) || !original.insert(f.name.clone()) {
            return Err(invalid(format!(
                "Field names collide after Rust normalization: {}",
                f.name
            )));
        }
        dim(f.dimension)?;
        text += &format!("    #[serde(rename = {:?})]\n", f.name);
        if let Some(size) = f.dimension {
            text+=&format!("    #[doc = {:?}]\n",format!("Declared vector dimensions: {size}. Length/encoding validation belongs to the application."));
        }
        if f.optional {
            text += "    #[serde(default, skip_serializing_if = \"Option::is_none\")]\n";
        }
        let ty = if f.optional {
            format!("Option<{}>", f.ty)
        } else {
            f.ty.clone()
        };
        text += &format!("    pub {rust_name}: {ty},\n");
    }
    if open {
        let mut extra = "additional_fields".to_string();
        while seen.contains(&extra) {
            extra.insert(0, '_');
        }
        text += &format!("    #[serde(default, flatten)]\n    pub {extra}: {JSON_MAP},\n");
    }
    text += "}\n";
    Ok(text)
}
fn record_model(provider: &str, table: &Table, schema: &RecordSchema) -> Result<String, OrmError> {
    let mut fields = Vec::new();
    let mut extra = String::new();
    let mut open = false;
    let name = type_name(&table.name);
    match (provider, schema) {
        ("chromadb", RecordSchema::Chroma { dimension }) => {
            dim(*dimension)?;
            fields.extend([
                field("id", "String", false),
                Field {
                    name: "embedding".into(),
                    ty: "Vec<f32>".into(),
                    optional: true,
                    dimension: *dimension,
                },
                field("document", "String", true),
                field("metadata", JSON_MAP, true),
            ]);
        }
        (
            "pinecone",
            RecordSchema::Pinecone {
                fields: Some(schema),
                ..
            },
        ) => {
            if !schema.contains_key("_id") {
                fields.push(field("_id", "String", false));
            }
            for (name, def) in schema {
                if name == "_id" && def.data_type != "string" {
                    return Err(invalid("Pinecone _id must be a string"));
                }
                let ty = match def.data_type.as_str() {
                    "string" => "String",
                    "dense_vector" => "Vec<f32>",
                    "sparse_vector" => "super::__orm_model_types::SparseVector",
                    _ => {
                        return Err(invalid(format!(
                            "Unsupported Pinecone declared field type {}",
                            def.data_type
                        )))
                    }
                };
                fields.push(Field {
                    name: name.clone(),
                    ty: ty.into(),
                    optional: name != "_id",
                    dimension: def.dimension,
                });
            }
            open = true;
        }
        (
            "pinecone",
            RecordSchema::Pinecone {
                fields: None,
                dimension,
                vector_type,
            },
        ) => {
            fields.push(field("id", "String", false));
            match vector_type.as_deref() {
                Some("dense") => {
                    dim(*dimension)?;
                    if dimension.is_none() {
                        return Err(invalid(
                            "Pinecone vector dimensions are absent; refresh with a compatible API",
                        ));
                    }
                    fields.push(Field {
                        name: "values".into(),
                        ty: "Vec<f32>".into(),
                        optional: false,
                        dimension: *dimension,
                    });
                    fields.push(field(
                        "sparse_values",
                        "super::__orm_model_types::SparseVector",
                        true,
                    ));
                }
                Some("sparse") => fields.push(field(
                    "sparse_values",
                    "super::__orm_model_types::SparseVector",
                    false,
                )),
                _ => {
                    return Err(invalid(
                        "Pinecone record schema is absent; refresh the index metadata",
                    ))
                }
            }
            fields.push(field("metadata", JSON_MAP, true));
        }
        (
            "qdrant",
            RecordSchema::Qdrant {
                single,
                vectors,
                sparse,
            },
        ) => {
            if vectors.len() + sparse.len() > 10000 || (vectors.is_empty() && sparse.is_empty()) {
                return Err(invalid("Qdrant vector schema is missing or oversized"));
            }
            fields.push(field("id", "super::__orm_model_types::PointId", false));
            let dense = |name: &str, v: &Vector| -> Result<Field, OrmError> {
                dim(Some(v.dimension))?;
                Ok(Field {
                    name: name.into(),
                    ty: if v.multi { "Vec<Vec<f32>>" } else { "Vec<f32>" }.into(),
                    optional: true,
                    dimension: Some(v.dimension),
                })
            };
            if *single && sparse.is_empty() {
                if vectors.len() != 1 || !vectors.contains_key("") {
                    return Err(invalid("Invalid unnamed Qdrant vector schema"));
                }
                let mut v = dense("vector", &vectors[""])?;
                v.optional = false;
                fields.push(v);
            } else {
                let mut nested = Vec::new();
                for (name, value) in vectors {
                    nested.push(dense(name, value)?);
                }
                for name in sparse {
                    nested.push(field(name, "super::__orm_model_types::SparseVector", true));
                }
                let nested_name = format!("{name}Vectors");
                extra = emit_struct(&nested_name, &nested, true)?;
                fields.push(field("vector", &nested_name, false));
            }
            fields.push(field("payload", JSON_MAP, true));
        }
        ("weaviate", RecordSchema::Weaviate { fields: schema }) => {
            for def in schema {
                if def.data_types.is_empty() {
                    return Err(invalid("Weaviate property type is absent"));
                }
                let ty = if def
                    .data_types
                    .iter()
                    .all(|ty| ty.chars().next().is_some_and(char::is_uppercase))
                {
                    "Vec<super::__orm_model_types::Reference>".into()
                } else {
                    if def.data_types.len() != 1 {
                        return Err(invalid("Unsupported union of Weaviate property types"));
                    }
                    weave_type(&def.data_types[0])?
                };
                fields.push(field(&def.name, &ty, true));
            }
            open = true;
        }
        (
            "milvus",
            RecordSchema::Milvus {
                fields: schema,
                dynamic,
                ..
            },
        ) => {
            for def in schema {
                if def.data_type == "BinaryVector"
                    && def.dimension.is_some_and(|size| size % 8 != 0)
                {
                    return Err(invalid(
                        "Binary vector dimensions must be divisible by eight",
                    ));
                }
                fields.push(Field {
                    name: def.name.clone(),
                    ty: milvus_type(&def.data_type, def.element_type.as_deref())?,
                    optional: def.nullable,
                    dimension: def.dimension,
                });
            }
            open = *dynamic;
        }
        _ => {
            return Err(invalid(
                "Record schema does not belong to the selected provider",
            ))
        }
    }
    Ok(emit_struct(&name, &fields, open)? + &extra)
}
pub fn compile(request: &Request) -> Result<BTreeMap<String, String>, OrmError> {
    if request.format_version != 1 || request.tables.is_empty() || request.tables.len() > 200 {
        return Err(invalid("Unsupported or empty models request"));
    }
    if ![
        "postgres", "duckdb", "mariadb", "sqlite", "chromadb", "pinecone", "qdrant", "weaviate",
        "milvus",
    ]
    .contains(&request.provider.as_str())
    {
        return Err(invalid("Unsupported model provider"));
    }
    name(&request.schema)?;
    let mut files = BTreeMap::new();
    let mut modules = Vec::new();
    let mut seen = BTreeSet::new();
    let mut count = 0;
    for table in &request.tables {
        name(&table.name)?;
        if !seen.insert(table.name.clone()) || table.draft {
            return Err(invalid("Duplicate or unapplied model table/collection"));
        }
        let model = if ["postgres", "duckdb", "mariadb", "sqlite"]
            .contains(&request.provider.as_str())
        {
            let fields = table
                .columns
                .iter()
                .map(|c| {
                    if c.draft {
                        return Err(invalid("Unapplied columns cannot be generated"));
                    }
                    name(&c.name)?;
                    Ok(field(
                        &c.name,
                        &sql_type(&request.provider, &c.data_type, 0)
                            .map_err(|e| invalid(format!("{}.{}: {e}", table.name, c.name)))?,
                        c.nullable,
                    ))
                })
                .collect::<Result<Vec<_>, OrmError>>()?;
            count += fields.len();
            emit_struct(&type_name(&table.name), &fields, false)?
        } else {
            let schema=table.record_schema.as_ref().ok_or_else(||invalid(format!("{} has no typed record schema; Refresh the connection before generating models",table.name)))?;
            count += match schema {
                RecordSchema::Pinecone {
                    fields: Some(fields),
                    ..
                } => fields.len(),
                RecordSchema::Weaviate { fields } => fields.len(),
                RecordSchema::Milvus { fields, .. } => fields.len(),
                RecordSchema::Qdrant {
                    vectors, sparse, ..
                } => vectors.len() + sparse.len(),
                _ => 4,
            };
            record_model(&request.provider, table, schema)?
        };
        if count > 10000 {
            return Err(invalid("Model field limit exceeded"));
        }
        let module = module_name(&table.name);
        let filename = format!("{module}.rs");
        if filename == "mod.rs"
            || filename == "__orm_model_types.rs"
            || files.contains_key(&filename)
        {
            return Err(invalid(
                "Model names collide after Rust module normalization",
            ));
        }
        files.insert(filename,format!("{}#[doc = {:?}]\n{}",context::MARKER,format!("Models-only snapshot for {} {}.{}. Plain serde/domain types; no clients, driver codecs, CRUD or runtime validation are emitted.",request.provider,request.schema,table.name),model));
        modules.push(module);
    }
    let support = files
        .values()
        .any(|source| source.contains("super::__orm_model_types::"));
    if support {
        files.insert(
            "__orm_model_types.rs".into(),
            format!("{}{SUPPORT}", context::MARKER),
        );
    }
    let mut index=format!("{}//! Typed models only. Application code owns connections, codecs and validation.\n//! Dependencies: serde (derive), serde_json, chrono (serde), uuid (serde), rust_decimal (serde), as used.\n//! Binary/half vectors use raw bytes/u16 bit patterns, not provider REST encodings.\n//! Sparse index/value lengths and declared vector dimensions are not runtime-validated.\n",context::MARKER);
    if support {
        index += "pub mod __orm_model_types;\n";
    }
    modules.sort();
    for module in modules {
        index += &format!("pub mod {module};\n");
    }
    files.insert("mod.rs".into(), index);
    if request.crud {
        crud::add(request, &mut files)?;
    }
    Ok(files)
}
pub fn generate(
    request: &Request,
    output: &Path,
    force: bool,
    check: bool,
) -> Result<Vec<PathBuf>, OrmError> {
    if force && check {
        return Err(invalid("--force and --check cannot be combined"));
    }
    let files = compile(request)?;
    context::write_outputs(output, &files, force, check)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn types_are_provider_specific_and_unsupported_precision_fails() {
        assert_eq!(
            sql_type("mariadb", "BIGINT(20) UNSIGNED", 0).unwrap(),
            "u64"
        );
        assert_eq!(sql_type("mariadb", "tinyint(1)", 0).unwrap(), "i8");
        assert_eq!(sql_type("mariadb", "TIME", 0).unwrap(), "String");
        assert_eq!(
            sql_type("duckdb", "INTEGER[][]", 0).unwrap(),
            "Vec<Option<Vec<Option<i32>>>>"
        );
        assert_eq!(sql_type("sqlite", "INTEGER", 0).unwrap(), "i64");
        assert!(sql_type("duckdb", "DECIMAL(38,2)", 0).is_err());
        assert!(sql_type("sqlite", "untyped", 0).is_err());
    }
    #[test]
    fn metadata_cannot_inject_code_or_hide_collisions() {
        let source = emit_struct(
            "Example",
            &[field("name\"\n// malicious", "String", false)],
            false,
        )
        .unwrap();
        assert!(source.contains("#[serde(rename = \"name\\\"\\n// malicious\")]"));
        assert!(emit_struct(
            "Example",
            &[field("a-b", "String", false), field("a_b", "String", false)],
            false
        )
        .is_err());
        let request:Request=serde_json::from_value(serde_json::json!({"formatVersion":1,"provider":"qdrant","schema":"scope","tables":[{"name":"items","columns":[],"recordSchema":{"kind":"qdrant","single":false,"vectors":{"dense":{"dimension":8,"multi":false}},"sparse":["keywords"]}}]})).unwrap();
        let files = compile(&request).unwrap();
        assert!(files["items.rs"].contains("pub struct ItemsVectors"));
        assert!(files.contains_key("__orm_model_types.rs"));
    }
}
