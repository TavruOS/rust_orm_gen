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

/// A generated SELECT request, never arbitrary SQL or a schema modification.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QueryRequest {
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub limit: usize,
    pub order_by: Option<String>,
    #[serde(default)]
    pub descending: bool,
    pub filter: Option<QueryFilter>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QueryFilter {
    pub column: String,
    pub operator: String,
    #[serde(default)]
    pub value: String,
}
pub async fn query(
    client: &mut Client,
    request: QueryRequest,
) -> Result<serde_json::Value, OrmError> {
    let invalid = || OrmError::ParseError("Invalid bounded SELECT request".into());
    if !(1..=100).contains(&request.limit)
        || request.columns.is_empty()
        || request.columns.len() > 20
        || request
            .columns
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != request.columns.len()
    {
        return Err(invalid());
    }
    let tx = client.build_transaction().read_only(true).start().await?;
    tx.batch_execute("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s'")
        .await?;
    let snapshot = inspect_transaction(&tx, &request.schema)
        .await?
        .ok_or_else(invalid)?;
    let table = snapshot
        .tables
        .iter()
        .find(|table| table.name == request.table)
        .ok_or_else(invalid)?;
    let exists = |name: &str| table.columns.iter().any(|column| column.name == name);
    if request.columns.iter().any(|name| !exists(name))
        || request.order_by.as_ref().is_some_and(|name| !exists(name))
    {
        return Err(invalid());
    }
    let quote = crate::crud::quote_identifier;
    let fields = request
        .columns
        .iter()
        .map(|name| format!("left({}::text,1000)", quote(name)))
        .collect::<Vec<_>>()
        .join(",");
    let mut sql = format!(
        "SELECT {fields} FROM {}.{}",
        quote(&request.schema),
        quote(&request.table)
    );
    let mut value = None;
    if let Some(filter) = &request.filter {
        if !exists(&filter.column) || filter.value.len() > 1000 || filter.value.contains('\0') {
            return Err(invalid());
        }
        let field = quote(&filter.column);
        let condition = match filter.operator.as_str() {
            "null" => format!("{field} IS NULL"),
            "notNull" => format!("{field} IS NOT NULL"),
            "equals" | "notEquals" | "contains" => {
                value = Some(filter.value.clone());
                match filter.operator.as_str() {
                    "contains" => format!("strpos({field}::text,$1)>0"),
                    "equals" => format!("{field}::text=$1"),
                    _ => format!("{field}::text<>$1"),
                }
            }
            _ => return Err(invalid()),
        };
        sql.push_str(&format!(" WHERE {condition}"));
    }
    if let Some(order) = &request.order_by {
        sql.push_str(&format!(
            " ORDER BY {} {}",
            quote(order),
            if request.descending { "DESC" } else { "ASC" }
        ));
    }
    sql.push_str(&format!(" LIMIT {}", request.limit));
    let params: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = value
        .as_ref()
        .map(|v| vec![v as &(dyn tokio_postgres::types::ToSql + Sync)])
        .unwrap_or_default();
    let rows = tx
        .query(&sql, &params)
        .await?
        .iter()
        .map(|row| {
            (0..request.columns.len())
                .map(|i| row.get::<_, Option<String>>(i))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let result = serde_json::json!({"columns":request.columns,"rows":rows,"sql":sql,"parameters":value.into_iter().collect::<Vec<_>>(),"note":"Read-only SELECT; at most 100 rows, 20 columns and 1,000 characters per cell. Text filters use database text representation/collation; no order unless selected."});
    if serde_json::to_vec(&result)
        .map_err(|error| OrmError::ParseError(error.to_string()))?
        .len()
        > 1024 * 1024
    {
        return Err(OrmError::ParseError(
            "Query results exceed 1 MiB; reduce columns or row limit".into(),
        ));
    }
    tx.commit().await?;
    Ok(result)
}
