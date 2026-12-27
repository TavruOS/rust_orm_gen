use chrono::NaiveDate;
use convert_case::{Case, Casing};
use std::collections::HashMap;
use tokio_postgres::NoTls;

pub async fn generate_structs(database_url: &str) -> Result<(), crate::error::OrmError> {
    let (client, connection) = tokio_postgres::connect(database_url, NoTls).await?;

    tokio::spawn(async move {
        if let Err(e) = connection.await {
            eprintln!("connection error: {}", e);
        }
    });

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
        let rust_type = if let Some(base) = data_type.strip_suffix('?') {
            format!("Option<{}>", map_data_type(base))
        } else {
            map_data_type(&data_type).to_string()
        };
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
        "numeric" => "bigdecimal::BigDecimal",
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
        "extern", "unsafe", "true", "false", "abstract", "become", "box", "do", "final", "macro",
        "override", "priv", "typeof", "unsized", "virtual", "yield", "try",
    ]
    .contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    use std::collections::HashMap;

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
