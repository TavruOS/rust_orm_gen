use crate::error::OrmError;
use tokio_postgres::Client;

pub async fn get_tables(client: &Client) -> Result<Vec<String>, OrmError> {
    let rows = client
        .query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name", &[])
        .await?;
    Ok(rows.iter().map(|row| row.get(0)).collect())
}

pub async fn get_columns(
    client: &Client,
    table_name: &str,
) -> Result<Vec<(String, String)>, OrmError> {
    let query = "SELECT column_name, data_type, is_nullable, is_generated, identity_generation FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position";
    let rows = client.query(query, &[&table_name]).await?;
    rows.iter()
        .map(|row| {
            let name: String = row.get(0);
            let data_type: String = row.get(1);
            let nullable: String = row.get(2);
            let generated: String = row.get(3);
            let identity: Option<String> = row.get(4);
            if generated != "NEVER" || identity.as_deref() == Some("ALWAYS") {
                return Err(OrmError::ParseError(format!(
                    "generated/identity-always column {table_name}.{name} is not supported for writes"
                )));
            }
            if !matches!(
                data_type.as_str(),
                "integer"
                    | "bigint"
                    | "smallint"
                    | "boolean"
                    | "text"
                    | "character varying"
                    | "character"
                    | "date"
                    | "timestamp without time zone"
                    | "timestamp with time zone"
                    | "time without time zone"
                    | "real"
                    | "double precision"
                    | "uuid"
                    | "json"
                    | "jsonb"
                    | "bytea"
            ) {
                return Err(OrmError::ParseError(format!(
                    "unsupported column {table_name}.{name}: {data_type}"
                )));
            }
            Ok((
                name,
                if nullable == "YES" {
                    format!("{data_type}?")
                } else {
                    data_type
                },
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::PostgresConnectionManager;
    use dotenv::dotenv;
    use std::env;
    use tokio;

    #[tokio::test]
    #[ignore = "requires DATABASE_URL pointing to a disposable PostgreSQL database"]
    async fn test_get_tables() {
        dotenv().ok();
        let database_url = env::var("DATABASE_URL").expect("DATABASE_URL must be set");
        let manager = PostgresConnectionManager::new(database_url);
        let client = manager
            .connect()
            .await
            .expect("Failed to connect to database");

        let tables = get_tables(&client).await;
        assert!(tables.is_ok(), "Failed to get tables: {:?}", tables.err());
    }

    #[tokio::test]
    #[ignore = "requires DATABASE_URL pointing to a disposable PostgreSQL database"]
    async fn test_get_columns() {
        dotenv().ok();
        let database_url = env::var("DATABASE_URL").expect("DATABASE_URL must be set");
        let manager = PostgresConnectionManager::new(database_url);
        let client = manager
            .connect()
            .await
            .expect("Failed to connect to database");

        let columns = get_columns(&client, "your_table_name").await;
        assert!(
            columns.is_ok(),
            "Failed to get columns: {:?}",
            columns.err()
        );
    }
}
