//! Catalog discovery and explicit bounded data sampling for the VS Code designer.
use crate::{discovery, error::OrmError};
use serde::{Deserialize, Serialize};
use tokio_postgres::{Client, IsolationLevel, Transaction};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesignerSchema {
    pub format_version: u8,
    pub schema: String,
    pub tables: Vec<DesignerTable>,
    pub catalog: discovery::SchemaSnapshot,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesignerTable {
    pub name: String,
    pub columns: Vec<DesignerColumn>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesignerColumn {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub default: Option<String>,
    #[serde(default)]
    pub identity: bool,
    #[serde(default)]
    pub generated: bool,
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
    let snapshot = inspect_transaction(&transaction, schema).await?;
    transaction.commit().await?;
    snapshot.ok_or_else(|| OrmError::ParseError("Schema is missing or inaccessible".into()))
}

pub async fn inspect_optional(
    client: &mut Client,
    schema: &str,
) -> Result<Option<DesignerSchema>, OrmError> {
    let transaction = client
        .build_transaction()
        .read_only(true)
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await?;
    transaction
        .batch_execute("SET LOCAL statement_timeout = '5s'")
        .await?;
    let snapshot = inspect_transaction(&transaction, schema).await?;
    transaction.commit().await?;
    Ok(snapshot)
}

pub(crate) async fn inspect_transaction(
    transaction: &Transaction<'_>,
    schema: &str,
) -> Result<Option<DesignerSchema>, OrmError> {
    if schema.is_empty() || schema.len() > 63 || schema.contains('\0') {
        return Err(OrmError::ParseError("Invalid schema selection".into()));
    }
    let accessible = transaction
        .query_opt(
            "SELECT has_schema_privilege(oid,'USAGE') FROM pg_namespace WHERE nspname=$1",
            &[&schema],
        )
        .await?;
    let Some(accessible) = accessible else {
        return Ok(None);
    };
    if !accessible.get::<_, bool>(0) {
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
    let catalog = discovery::discover_transaction(transaction, &[schema.into()]).await?;
    if tables.len() > 200 {
        return Err(OrmError::ParseError("Designer table limit exceeded".into()));
    }
    Ok(Some(DesignerSchema {
        format_version: 1,
        schema: schema.into(),
        tables,
        catalog,
    }))
}

/// Explicit, bounded application-data read for the designer's selected table.
pub async fn sample(
    client: &mut Client,
    schema: &str,
    table: &str,
) -> Result<serde_json::Value, OrmError> {
    let tx = client.build_transaction().read_only(true).start().await?;
    tx.batch_execute("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s'")
        .await?;
    let catalog = inspect_transaction(&tx, schema)
        .await?
        .ok_or_else(|| OrmError::ParseError("Schema is inaccessible".into()))?;
    let selected = catalog
        .tables
        .iter()
        .find(|t| t.name == table)
        .ok_or_else(|| OrmError::ParseError("Selected table is missing or inaccessible".into()))?;
    let columns: Vec<_> = selected
        .columns
        .iter()
        .take(100)
        .map(|c| c.name.clone())
        .collect();
    if columns.is_empty() {
        return Ok(serde_json::json!({"columns":[],"rows":[],"note":"No visible columns."}));
    }
    let quote = crate::crud::quote_identifier;
    let fields = columns
        .iter()
        .map(|c| format!("left({}::text,1000)", quote(c)))
        .collect::<Vec<_>>()
        .join(",");
    let order = catalog
        .catalog
        .keys
        .iter()
        .find(|k| k.table == table && k.schema == schema && k.primary)
        .map(|k| {
            format!(
                " ORDER BY {}",
                k.columns
                    .iter()
                    .map(|c| quote(c))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        })
        .unwrap_or_default();
    let sql = format!(
        "SELECT {fields} FROM {}.{}{order} LIMIT 10",
        quote(schema),
        quote(table)
    );
    let rows = tx
        .query(&sql, &[])
        .await?
        .iter()
        .map(|row| {
            (0..columns.len())
                .map(|i| row.get::<_, Option<String>>(i))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    tx.commit().await?;
    Ok(
        serde_json::json!({"columns":columns,"rows":rows,"note":format!("Up to 10 rows; {}. At most 100 columns; cells capped at 1,000 characters.",if order.is_empty(){"order is unspecified"}else{"primary-key order"})}),
    )
}
