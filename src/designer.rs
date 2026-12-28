//! Read-only catalog document for the VS Code designer. No application rows are read.
use crate::{discovery, error::OrmError};
use serde::Serialize;
use tokio_postgres::{Client, IsolationLevel};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignerSchema {
    format_version: u8,
    schema: String,
    tables: Vec<DesignerTable>,
    catalog: discovery::SchemaSnapshot,
}

#[derive(Serialize)]
pub struct DesignerTable {
    name: String,
    columns: Vec<DesignerColumn>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignerColumn {
    name: String,
    data_type: String,
    nullable: bool,
    default: Option<String>,
    identity: bool,
    generated: bool,
}

pub async fn inspect(client: &mut Client, schema: &str) -> Result<DesignerSchema, OrmError> {
    if schema.is_empty() || schema.len() > 128 || schema.contains('\0') {
        return Err(OrmError::ParseError("Invalid schema selection".into()));
    }
    let transaction = client
        .build_transaction()
        .read_only(true)
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await?;
    transaction
        .batch_execute("SET LOCAL statement_timeout = '5s'")
        .await?;
    let accessible = transaction
        .query_opt(
            "SELECT has_schema_privilege(oid,'USAGE') FROM pg_namespace WHERE nspname=$1",
            &[&schema],
        )
        .await?;
    if !accessible.is_some_and(|row| row.get::<_, bool>(0)) {
        return Err(OrmError::ParseError(
            "Schema is missing or inaccessible".into(),
        ));
    }
    let rows = transaction.query(
        "SELECT c.relname::text, a.attname::text, format_type(a.atttypid,a.atttypmod), NOT a.attnotnull, pg_get_expr(d.adbin,d.adrelid), a.attidentity<>'', a.attgenerated<>'' FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname=$1 AND c.relkind IN ('r','p') AND has_table_privilege(c.oid,'SELECT') ORDER BY c.relname,a.attnum LIMIT 10001", &[&schema]
    ).await?;
    if rows.len() > 10000 {
        return Err(OrmError::ParseError(
            "Designer catalog column limit exceeded".into(),
        ));
    }
    let mut tables: Vec<DesignerTable> = Vec::new();
    for row in rows {
        let name: String = row.get(0);
        if tables.last().is_none_or(|table| table.name != name) {
            tables.push(DesignerTable {
                name,
                columns: Vec::new(),
            });
        }
        if let Some(name) = row.get::<_, Option<String>>(1) {
            tables.last_mut().unwrap().columns.push(DesignerColumn {
                name,
                data_type: row.get(2),
                nullable: row.get(3),
                default: row.get(4),
                identity: row.get(5),
                generated: row.get(6),
            });
        }
    }
    let catalog = discovery::discover_transaction(&transaction, &[schema.into()]).await?;
    transaction.commit().await?;
    Ok(DesignerSchema {
        format_version: 1,
        schema: schema.into(),
        tables,
        catalog,
    })
}
