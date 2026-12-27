use crate::crud::generate_crud_with_key;
use crate::db::PostgresConnectionManager;
use crate::error::OrmError;
use crate::generator::generate_struct;
use crate::metadata::{get_columns, get_tables};
use chrono::Utc;
use log::info;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub struct DbContext {
    pub manager: PostgresConnectionManager,
}

impl DbContext {
    pub async fn new(database_url: &str) -> Result<Self, OrmError> {
        let manager = PostgresConnectionManager::new(database_url.to_string());
        Ok(Self { manager })
    }

    pub async fn reverse_engineer(
        &self,
        output_dir: &str,
        author: &str,
        github_link: &str,
    ) -> Result<(), OrmError> {
        info!("Reverse engineering the database schema");
        let conn = self.manager.connect().await?;
        let tables = get_tables(&conn).await?;
        let date = Utc::now().date_naive();
        let mut filenames = std::collections::HashSet::new();
        for table in &tables {
            let name = crate::generator::module_name(table);
            for filename in [format!("{name}.rs"), format!("{name}_crud.rs")] {
                if !filenames.insert(filename) {
                    return Err(OrmError::ParseError(
                        "table names produce colliding filenames".into(),
                    ));
                }
            }
        }
        let mut outputs = Vec::new();
        for table in tables {
            info!("Processing table: {}", table);
            let columns = get_columns(&conn, &table).await?;
            {
                let columns_map: HashMap<String, String> = columns.into_iter().collect();
                let mut fields = std::collections::HashSet::new();
                if columns_map
                    .keys()
                    .any(|name| !fields.insert(crate::generator::field_name(name)))
                {
                    return Err(OrmError::ParseError(format!(
                        "columns in {table} produce colliding Rust fields"
                    )));
                }
                let struct_def =
                    generate_struct(&table, columns_map.clone(), author, github_link, date);
                let has_id_key: bool = conn.query_one("SELECT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = c.conkey[1] WHERE n.nspname = 'public' AND t.relname = $1 AND c.contype = 'p' AND cardinality(c.conkey) = 1 AND a.attname = 'id')", &[&table]).await?.get(0);
                let crud_ops = generate_crud_with_key(
                    &table,
                    columns_map,
                    author,
                    github_link,
                    date,
                    has_id_key,
                );

                let name = crate::generator::module_name(&table);
                outputs.push((format!("{name}.rs"), struct_def));
                outputs.push((format!("{name}_crud.rs"), crud_ops));

                info!("Completed processing table: {}", table);
            }
        }
        fs::create_dir_all(output_dir)?;
        for (filename, contents) in outputs {
            fs::write(Path::new(output_dir).join(filename), contents)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dotenv::dotenv;
    use std::env;
    use tokio;

    #[tokio::test]
    #[ignore = "requires DATABASE_URL pointing to disposable PostgreSQL"]
    async fn test_reverse_engineer() {
        dotenv().ok();
        let database_url = env::var("DATABASE_URL").expect("DATABASE_URL must be set");
        let db_context = DbContext::new(&database_url).await.unwrap();
        let result = db_context
            .reverse_engineer(
                "db",
                "Tom Blanchard",
                "https://github.com/tomblanchard312/rust_orm_gen",
            )
            .await;
        if let Err(e) = &result {
            eprintln!("Reverse engineering failed: {:?}", e);
        }
        assert!(result.is_ok(), "Reverse engineering should succeed");
    }
}
