use chrono::NaiveDate;
use convert_case::{Case, Casing};
use std::collections::HashMap;

pub async fn generate_structs(database_url: &str) -> Result<(), crate::error::OrmError> {
    let client = crate::db::PostgresConnectionManager::new(database_url.into())
        .connect()
        .await?;

    let tables = crate::metadata::get_tables(&client).await?;
    for table_name in tables {
        let columns = crate::metadata::get_columns(&client, &table_name)
            .await?
            .into_iter()
            .collect();
        let struct_output = generate_struct(
            &table_name,
            columns,
            "Tom Blanchard",
            "https://github.com/TavruOS/rust_orm_gen",
            chrono::Utc::now().date_naive(),
        );
        println!("{}", struct_output);
    }

    Ok(())
}

pub fn generate_struct(
    table_name: &str,
    columns: HashMap<String, String>,
    author: &str,
    github_link: &str,
    date: NaiveDate,
) -> String {
    let header = crate::crud::generate_header(author, github_link, date);
    let struct_name = type_name(table_name);
    let mut struct_def = format!(
        "{}#[derive(Debug, serde::Serialize, serde::Deserialize)]\npub struct {} {{\n",
        header, struct_name
    );

    let mut sorted_columns: Vec<_> = columns.into_iter().collect();
    sorted_columns.sort_by(|a, b| a.0.cmp(&b.0));

    for (col_name, data_type) in sorted_columns {
        let rust_field_name = field_name(&col_name);
        let rust_type =
            rust_type(&data_type).unwrap_or_else(|_| map_data_type(&data_type).to_string());
        struct_def.push_str(&format!(
            "    #[serde(rename = {:?})] pub {}: {},\n",
            col_name, rust_field_name, rust_type
        ));
    }

    struct_def.push_str("}\n");
    struct_def
}

pub(crate) fn map_data_type(data_type: &str) -> &str {
    match data_type {
        "integer" | "serial" => "i32",
        "bigint" | "bigserial" => "i64",
        "smallint" => "i16",
        "boolean" => "bool",
        "text" | "varchar" | "char" | "character varying" | "character" => "String",
        "date" => "chrono::NaiveDate",
        "timestamp" | "timestamp without time zone" => "chrono::NaiveDateTime",
        "timestamptz" | "timestamp with time zone" => "chrono::DateTime<chrono::Utc>",
        "time" | "time without time zone" => "chrono::NaiveTime",
        "float4" | "real" => "f32",
        "float8" | "double precision" => "f64",
        "numeric" => "rust_decimal::Decimal",
        "uuid" => "uuid::Uuid",
        "json" | "jsonb" => "serde_json::Value",
        "bytea" => "Vec<u8>",
        _ => "String", // Default fallback
    }
}
pub(crate) fn module_name(name: &str) -> String {
    let name = name.to_case(Case::Snake);
    let mut result: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if result.is_empty() || result.starts_with(|c: char| c.is_ascii_digit()) {
        result.insert(0, '_');
    }
    if is_keyword(&result) || result == "_" {
        result.insert(0, '_');
    }
    result
}
pub(crate) fn type_name(name: &str) -> String {
    let mut name = module_name(name).to_case(Case::Pascal);
    if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) || name == "Self" {
        name.insert_str(0, "Generated");
    }
    name
}
pub(crate) fn field_name(name: &str) -> String {
    module_name(name)
}
fn is_keyword(name: &str) -> bool {
    [
        "self", "super", "crate", "Self", "type", "match", "ref", "async", "await", "fn", "pub",
        "use", "mod", "move", "loop", "in", "where", "const", "static", "trait", "impl", "enum",
        "struct", "let", "if", "else", "return", "for", "while", "break", "continue", "as", "dyn",
        "gen", "extern", "unsafe", "true", "false", "abstract", "become", "box", "do", "final",
        "macro", "override", "priv", "typeof", "unsized", "virtual", "yield", "try",
    ]
    .contains(&name)
}

/// Converts PostgreSQL codec descriptors to standalone Rust types.
pub fn rust_type(descriptor: &str) -> Result<String, crate::error::OrmError> {
    if let Some(inner) = descriptor.strip_suffix('?') {
        return Ok(format!("Option<{}>", rust_type(inner)?));
    }
    if let Some(inner) = descriptor.strip_suffix("[]") {
        return Ok(format!("Vec<Option<{}>>", rust_type(inner)?));
    }
    let ty = match descriptor {
        "numeric" | "decimal" => "rust_decimal::Decimal",
        "integer" | "int4" | "serial" => "i32",
        "bigint" | "int8" | "bigserial" => "i64",
        "smallint" | "int2" => "i16",
        "boolean" | "bool" => "bool",
        "text" | "varchar" | "char" | "character varying" | "character" => "String",
        "date" => "chrono::NaiveDate",
        "timestamp" | "timestamp without time zone" => "chrono::NaiveDateTime",
        "timestamptz" | "timestamp with time zone" => "chrono::DateTime<chrono::Utc>",
        "time" | "time without time zone" => "chrono::NaiveTime",
        "float4" | "real" => "f32",
        "float8" | "double precision" => "f64",
        "uuid" => "uuid::Uuid",
        "json" | "jsonb" => "serde_json::Value",
        "bytea" => "Vec<u8>",
        _ => {
            return Err(crate::error::OrmError::ParseError(format!(
                "unsupported PostgreSQL type {descriptor}"
            )))
        }
    };
    Ok(ty.into())
}

/// Generates standalone model and CRUD modules from verified catalog metadata.
pub fn generate_table(
    table: &crate::metadata::TableMetadata,
) -> Result<(String, String), crate::error::OrmError> {
    let mut names = std::collections::HashSet::new();
    for column in &table.columns {
        if !names.insert(field_name(&column.name)) {
            return Err(crate::error::OrmError::ParseError(format!(
                "columns in {} produce colliding Rust fields",
                table.name
            )));
        }
        rust_type(&column.data_type)?;
    }
    let mut keys = std::collections::HashSet::new();
    for key in &table.primary_key {
        if !keys.insert(key) || !table.columns.iter().any(|c| &c.name == key) {
            return Err(crate::error::OrmError::ParseError(
                "invalid primary-key metadata".into(),
            ));
        }
    }
    let row = type_name(&table.name);
    if ["Client", "String", "Vec", "Option", "Result"].contains(&row.as_str()) {
        return Err(crate::error::OrmError::ParseError(format!(
            "table {:?} produces a Rust type name that conflicts with generated codec types",
            table.name
        )));
    }
    let mut model = String::new();
    for (name, insert) in [(row.clone(), false), (format!("New{row}"), true)] {
        model.push_str(&format!(
            "#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]\npub struct {name} {{\n"
        ));
        for c in &table.columns {
            if insert && (c.has_default || c.generated || c.identity) {
                continue;
            }
            model.push_str(&format!(
                "    #[serde(rename = {:?})]\n    pub {}: {},\n",
                c.name,
                field_name(&c.name),
                rust_type(&c.data_type)?
            ));
        }
        model.push_str("}\n\n");
    }
    Ok((model, crate::crud::generate_table_crud(table)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    use std::collections::HashMap;

    #[test]
    fn catalog_generation_separates_insert_fields_and_composite_keys() {
        use crate::metadata::{ColumnMetadata, TableMetadata};
        let column = |name: &str, data_type: &str, has_default| ColumnMetadata {
            name: name.into(),
            data_type: data_type.into(),
            has_default,
            generated: false,
            identity: false,
        };
        let mut table = TableMetadata {
            schema: "odd schema".into(),
            name: "orders".into(),
            columns: vec![
                column("tenant", "uuid", false),
                column("number", "bigint", true),
                column("amount", "numeric?", false),
            ],
            primary_key: vec!["tenant".into(), "number".into()],
        };
        let (model, crud) = generate_table(&table).unwrap();
        assert!(model.contains("Option<rust_decimal::Decimal>"));
        assert!(!model
            .split("pub struct NewOrders")
            .nth(1)
            .unwrap()
            .contains("pub number"));
        assert!(crud.contains("key_0: uuid::Uuid, key_1: i64"));
        assert!(crud.contains("ORDER BY"));
        assert!(crud.contains("odd schema"));
        assert!(!crud.contains("rust_orm_gen"));
        assert_eq!(generate_table(&table).unwrap(), (model, crud));
        table.columns.push(column("Amount", "integer", false));
        assert!(generate_table(&table).is_err());
    }

    #[test]
    fn descriptors_preserve_array_element_nulls_and_numeric_precision() {
        assert_eq!(
            rust_type("bytea[]?").unwrap(),
            "Option<Vec<Option<Vec<u8>>>>"
        );
        assert_eq!(
            rust_type("numeric?").unwrap(),
            "Option<rust_decimal::Decimal>"
        );
        assert!(rust_type("unknown").is_err());
    }

    #[test]
    fn nullable_and_keyword_columns_generate_valid_fields() {
        let code = generate_struct(
            "users",
            HashMap::from([("type".into(), "integer?".into())]),
            "a",
            "url",
            NaiveDate::from_ymd_opt(2024, 1, 1).unwrap(),
        );
        assert!(code.contains("pub _type: Option<i32>"));
        assert!(!module_name("../users").contains('/'));
        assert_eq!(module_name("type"), "_type");
        for input in ["123 table", "!!!", "Self", "9"] {
            let name = type_name(input);
            assert!(!name.is_empty() && name != "_" && name != "Self");
            assert!(!name.starts_with(|c: char| c.is_ascii_digit()));
        }
    }

    #[test]
    fn test_generate_struct() {
        let mut columns = HashMap::new();
        columns.insert("id".to_string(), "integer".to_string());
        columns.insert("name".to_string(), "text".to_string());
        columns.insert("zip code".to_string(), "text".to_string());

        let date = NaiveDate::from_ymd_opt(2024, 7, 24).unwrap();
        let result = generate_struct(
            "users",
            columns,
            "Tom Blanchard",
            "https://github.com/tomblanchard312/rust_orm_gen",
            date,
        );

        assert!(
            result.contains("pub id: i32,"),
            "Type conversion for 'id' is incorrect or missing"
        );
        assert!(
            result.contains("pub name: String,"),
            "Type conversion for 'name' is incorrect or missing"
        );
        assert!(
            result.contains("pub zip_code: String,"),
            "Type conversion for 'zip code' is incorrect or missing"
        );
    }
}
