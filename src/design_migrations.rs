//! Additive designer migrations. Only validated operations generate executable SQL.
use crate::{
    designer::{self, DesignerColumn, DesignerSchema},
    error::OrmError,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use tokio_postgres::{Client, Transaction};

const LEDGER: &str = "_rust_orm_designer.migrations";
fn invalid(message: impl Into<String>) -> OrmError {
    OrmError::ParseError(message.into())
}
fn description() -> String {
    "Schema additions".into()
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub table: String,
    pub column: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    #[serde(default)]
    pub default: Option<String>,
    #[serde(default)]
    pub identity: bool,
    #[serde(default)]
    pub generated: bool,
    #[serde(default)]
    pub primary_key: bool,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub reference: Option<Reference>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Table {
    pub name: String,
    pub columns: Vec<Column>,
    #[serde(default)]
    pub draft: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub format_version: u8,
    pub id: String,
    pub project_id: String,
    pub schema: String,
    pub baseline: Option<DesignerSchema>,
    pub tables: Vec<Table>,
    #[serde(default = "description")]
    pub description: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub database: String,
    pub database_oid: String,
    pub server_address: Option<String>,
    pub server_port: Option<i32>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub kind: String,
    pub table: Option<String>,
    pub column: Option<String>,
    pub sql: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub format_version: u8,
    pub id: String,
    pub project_id: String,
    pub schema: String,
    pub description: String,
    pub baseline: Option<DesignerSchema>,
    pub tables: Vec<Table>,
    pub target: Target,
    pub operations: Vec<Operation>,
    pub sql: String,
    pub checksum: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub status: String,
    pub snapshot: Option<DesignerSchema>,
    pub refresh_error: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub project_id: String,
    pub schema: String,
    pub checksum: String,
    pub description: String,
    pub applied_at: String,
}

fn quoted(name: &str) -> Result<String, OrmError> {
    if name.trim().is_empty() || name.len() > 63 || name.contains('\0') {
        return Err(invalid("Names must contain 1–63 UTF-8 bytes and no NUL"));
    }
    Ok(format!("\"{}\"", name.replace('"', "\"\"")))
}
fn validate_identity(id: &str) -> Result<(), OrmError> {
    if id.trim().is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        return Err(invalid(
            "Migration and project IDs must contain 1–128 bytes without control characters",
        ));
    }
    Ok(())
}
fn validate_schema(schema: &str) -> Result<(), OrmError> {
    quoted(schema)?;
    if schema.starts_with("pg_") || ["information_schema", "_rust_orm_designer"].contains(&schema) {
        return Err(invalid(
            "System and designer bookkeeping schemas cannot be designed",
        ));
    }
    Ok(())
}
fn valid_type(value: &str) -> bool {
    if [
        "bigint",
        "integer",
        "smallint",
        "text",
        "boolean",
        "uuid",
        "date",
        "timestamp with time zone",
        "timestamp without time zone",
        "time without time zone",
        "jsonb",
        "bytea",
        "double precision",
        "real",
        "text[]",
        "integer[]",
        "uuid[]",
    ]
    .contains(&value)
    {
        return true;
    }
    let value = value.strip_suffix("[]").unwrap_or(value);
    let Some(inner) = value
        .strip_prefix("numeric(")
        .and_then(|v| v.strip_suffix(')'))
    else {
        return false;
    };
    let Some((p, s)) = inner.split_once(',') else {
        return false;
    };
    matches!((p.parse::<u32>(),s.parse::<u32>()), (Ok(p),Ok(s)) if (1..=28).contains(&p) && s<=p)
}
fn default_sql(default: &Option<String>) -> Result<String, OrmError> {
    let Some(value) = default.as_deref().filter(|v| !v.is_empty()) else {
        return Ok(String::new());
    };
    let numeric = value.strip_prefix('-').unwrap_or(value);
    let mut parts = numeric.split('.');
    let integer = parts.next().unwrap_or("");
    let fraction = parts.next();
    let number = !integer.is_empty()
        && integer.bytes().all(|c| c.is_ascii_digit())
        && fraction.is_none_or(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
        && parts.next().is_none();
    let keyword = ["true", "false", "null", "now()", "gen_random_uuid()"]
        .contains(&value.to_ascii_lowercase().as_str());
    let literal = value
        .strip_prefix('\'')
        .and_then(|v| v.strip_suffix('\''))
        .is_some_and(|inner| {
            let mut chars = inner.chars();
            while let Some(c) = chars.next() {
                if c == '\'' && chars.next() != Some('\'') {
                    return false;
                }
            }
            true
        });
    if value.len() > 2048 || value.contains('\0') || !(number || keyword || literal) {
        return Err(invalid(
            "Defaults must be SQL literals, now(), or gen_random_uuid()",
        ));
    }
    Ok(format!(" DEFAULT {value}"))
}
fn column_sql(c: &Column) -> Result<String, OrmError> {
    if !valid_type(&c.data_type) || c.generated {
        return Err(invalid(
            "Unsupported new column type or generated expression",
        ));
    }
    if c.primary_key && c.nullable {
        return Err(invalid("Primary keys cannot be nullable"));
    }
    if c.identity
        && (!["smallint", "integer", "bigint"].contains(&c.data_type.as_str())
            || c.nullable
            || c.default.as_deref().is_some_and(|v| !v.is_empty()))
    {
        return Err(invalid(
            "Identity requires a non-null integer without a default",
        ));
    }
    Ok(format!(
        "{} {}{}{}",
        quoted(&c.name)?,
        c.data_type,
        if c.identity {
            " GENERATED ALWAYS AS IDENTITY".into()
        } else {
            default_sql(&c.default)?
        },
        if c.nullable { "" } else { " NOT NULL" }
    ))
}
fn same_column(c: &Column, b: &DesignerColumn) -> bool {
    c.name == b.name
        && c.data_type == b.data_type
        && c.nullable == b.nullable
        && c.default == b.default
        && c.identity == b.identity
        && c.generated == b.generated
        && !c.primary_key
        && c.reference.is_none()
        && !c.draft
}
fn compile(
    request: Request,
    baseline: Option<DesignerSchema>,
    target: Target,
) -> Result<Plan, OrmError> {
    if request.format_version != 1 {
        return Err(invalid("Unsupported migration format"));
    }
    validate_identity(&request.id)?;
    validate_identity(&request.project_id)?;
    validate_schema(&request.schema)?;
    if request.description.len() > 512 || request.description.contains('\0') {
        return Err(invalid("Invalid migration description"));
    }
    if request.tables.len() > 200 {
        return Err(invalid("Designer table limit exceeded"));
    }
    let qschema = quoted(&request.schema)?;
    let qt =
        |name: &str| -> Result<String, OrmError> { Ok(format!("{qschema}.{}", quoted(name)?)) };
    let mut operations = Vec::new();
    let mut add = |kind: &str, table: Option<String>, column: Option<String>, sql: String| {
        operations.push(Operation {
            kind: kind.into(),
            table,
            column,
            sql,
        })
    };
    if baseline.is_none() {
        add(
            "createSchema",
            None,
            None,
            format!("CREATE SCHEMA {qschema};"),
        );
    }
    let existing = baseline
        .as_ref()
        .map(|b| b.tables.as_slice())
        .unwrap_or(&[]);
    if baseline
        .as_ref()
        .is_some_and(|b| b.schema != request.schema || b.format_version != 1)
    {
        return Err(invalid("Baseline schema does not match the design"));
    }
    let mut names = BTreeSet::new();
    let mut count = 0;
    for table in &request.tables {
        quoted(&table.name)?;
        if !names.insert(&table.name) {
            return Err(invalid("Duplicate table name"));
        }
        let old = existing.iter().find(|t| t.name == table.name);
        if table.draft == old.is_some() {
            return Err(invalid(
                "Existing tables are immutable; new tables must be marked draft",
            ));
        }
        let mut fields = BTreeSet::new();
        for c in &table.columns {
            quoted(&c.name)?;
            count += 1;
            if count > 10000 || !fields.insert(&c.name) {
                return Err(invalid(
                    "Duplicate column or designer column limit exceeded",
                ));
            }
        }
        if let Some(old) = old {
            for c in &old.columns {
                if !table.columns.iter().any(|v| same_column(v, c)) {
                    return Err(invalid(
                        "Existing columns cannot be removed, renamed, or changed",
                    ));
                }
            }
            for c in table
                .columns
                .iter()
                .filter(|c| !old.columns.iter().any(|b| b.name == c.name))
            {
                if !c.draft
                    || !c.nullable
                    || c.identity
                    || c.generated
                    || c.primary_key
                    || c.default.as_deref().is_some_and(|v| !v.is_empty())
                {
                    return Err(invalid("Existing tables accept only nullable draft columns without defaults, identity, generated values, or primary keys"));
                }
                add(
                    "addColumn",
                    Some(table.name.clone()),
                    Some(c.name.clone()),
                    format!(
                        "ALTER TABLE {} ADD COLUMN {};",
                        qt(&table.name)?,
                        column_sql(c)?
                    ),
                );
            }
        } else {
            if table.columns.is_empty() {
                return Err(invalid("New tables require at least one column"));
            }
            let mut cols = table
                .columns
                .iter()
                .map(column_sql)
                .collect::<Result<Vec<_>, _>>()?;
            let keys = table
                .columns
                .iter()
                .filter(|c| c.primary_key)
                .map(|c| quoted(&c.name))
                .collect::<Result<Vec<_>, _>>()?;
            if !keys.is_empty() {
                cols.push(format!("PRIMARY KEY ({})", keys.join(", ")));
            }
            add(
                "createTable",
                Some(table.name.clone()),
                None,
                format!(
                    "CREATE TABLE {} (\n  {}\n);",
                    qt(&table.name)?,
                    cols.join(",\n  ")
                ),
            );
        }
    }
    if existing
        .iter()
        .any(|b| !request.tables.iter().any(|t| t.name == b.name))
    {
        return Err(invalid("Existing tables cannot be removed or renamed"));
    }
    for table in &request.tables {
        for c in &table.columns {
            let Some(reference) = &c.reference else {
                continue;
            };
            if !table.draft && !c.draft {
                return Err(invalid("Existing relationships cannot be changed"));
            }
            let parent = request
                .tables
                .iter()
                .find(|t| t.name == reference.table)
                .ok_or_else(|| invalid("Foreign key table is missing"))?;
            let field = parent
                .columns
                .iter()
                .find(|c| c.name == reference.column)
                .ok_or_else(|| invalid("Foreign key column is missing"))?;
            let eligible = if parent.draft {
                field.primary_key && parent.columns.iter().filter(|c| c.primary_key).count() == 1
            } else {
                baseline.as_ref().is_some_and(|b| {
                    b.catalog.keys.iter().any(|k| {
                        k.schema == request.schema
                            && k.table == parent.name
                            && k.columns == [field.name.clone()]
                            && k.referenceable == Some(true)
                    })
                })
            };
            if !eligible || c.data_type != field.data_type {
                return Err(invalid("Foreign keys require a compatible, single-column immediate primary or unique target"));
            }
            add(
                "addForeignKey",
                Some(table.name.clone()),
                Some(c.name.clone()),
                format!(
                    "ALTER TABLE {} ADD FOREIGN KEY ({}) REFERENCES {} ({});",
                    qt(&table.name)?,
                    quoted(&c.name)?,
                    qt(&parent.name)?,
                    quoted(&field.name)?
                ),
            );
        }
    }
    if operations.is_empty() {
        return Err(invalid("No pending schema additions"));
    }
    let sql = operations
        .iter()
        .map(|o| o.sql.as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
        + "\n";
    let mut plan = Plan {
        format_version: 1,
        id: request.id,
        project_id: request.project_id,
        schema: request.schema,
        description: request.description,
        baseline,
        tables: request.tables,
        target,
        operations,
        sql,
        checksum: String::new(),
    };
    plan.checksum = Sha256::digest(serde_json::to_vec(&plan).map_err(|e| invalid(e.to_string()))?)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(plan)
}
async fn target(tx: &Transaction<'_>) -> Result<Target, OrmError> {
    let r=tx.query_one("SELECT current_database(), oid::text, inet_server_addr()::text, inet_server_port() FROM pg_database WHERE datname=current_database()",&[]).await?;
    Ok(Target {
        database: r.get(0),
        database_oid: r.get(1),
        server_address: r.get(2),
        server_port: r.get(3),
    })
}
pub async fn plan(client: &mut Client, request: Request) -> Result<Plan, OrmError> {
    validate_schema(&request.schema)?;
    let tx = client
        .build_transaction()
        .read_only(true)
        .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
        .start()
        .await?;
    tx.batch_execute("SET LOCAL statement_timeout='5s'").await?;
    let live = designer::inspect_transaction(&tx, &request.schema).await?;
    if let Some(baseline) = &request.baseline {
        if Some(baseline) != live.as_ref() {
            return Err(invalid(
                "Schema drift detected; refresh and reconcile the design before planning",
            ));
        }
    } else if live.as_ref().is_some_and(|b| !b.tables.is_empty()) {
        return Err(invalid("A live baseline is required for a nonempty schema"));
    }
    let target = target(&tx).await?;
    let plan = compile(request, live, target)?;
    tx.commit().await?;
    Ok(plan)
}
fn verify(plan: &Plan, expected: &str) -> Result<(), OrmError> {
    let rebuilt = compile(
        Request {
            format_version: plan.format_version,
            id: plan.id.clone(),
            project_id: plan.project_id.clone(),
            schema: plan.schema.clone(),
            description: plan.description.clone(),
            baseline: plan.baseline.clone(),
            tables: plan.tables.clone(),
        },
        plan.baseline.clone(),
        plan.target.clone(),
    )?;
    if &rebuilt != plan || expected != plan.checksum {
        return Err(invalid(
            "Migration checksum or contents changed; preview a new plan",
        ));
    }
    Ok(())
}
pub async fn apply(
    client: &mut Client,
    plan: &Plan,
    expected: &str,
) -> Result<ApplyResult, OrmError> {
    verify(plan, expected)?;
    let tx = client.transaction().await?;
    tx.batch_execute("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'; SET LOCAL standard_conforming_strings=on; SELECT pg_advisory_xact_lock(745901239)").await?;
    if target(&tx).await? != plan.target {
        return Err(invalid(
            "Migration target differs from the reviewed database/server",
        ));
    }
    tx.batch_execute("CREATE SCHEMA IF NOT EXISTS _rust_orm_designer; CREATE TABLE IF NOT EXISTS _rust_orm_designer.migrations(project_id text NOT NULL, schema_name text NOT NULL, id text NOT NULL, checksum text NOT NULL, description text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(project_id,schema_name,id))").await?;
    let prior = tx
        .query_opt(
            &format!(
                "SELECT checksum FROM {LEDGER} WHERE project_id=$1 AND schema_name=$2 AND id=$3"
            ),
            &[&plan.project_id, &plan.schema, &plan.id],
        )
        .await?;
    let status = if let Some(row) = prior {
        if row.get::<_, String>(0) != plan.checksum {
            return Err(invalid("Applied migration ID has different contents"));
        }
        "alreadyApplied"
    } else {
        // Freeze inspected table definitions while allowing ordinary application reads and writes.
        if let Some(base) = &plan.baseline {
            let mut tables = base
                .tables
                .iter()
                .map(|t| t.name.as_str())
                .collect::<Vec<_>>();
            tables.sort();
            if !tables.is_empty() {
                let names = tables
                    .into_iter()
                    .map(|n| Ok(format!("{}.{}", quoted(&plan.schema)?, quoted(n)?)))
                    .collect::<Result<Vec<_>, OrmError>>()?;
                tx.batch_execute(&format!(
                    "LOCK TABLE {} IN SHARE UPDATE EXCLUSIVE MODE",
                    names.join(", ")
                ))
                .await?;
            }
        }
        if designer::inspect_transaction(&tx, &plan.schema).await? != plan.baseline {
            return Err(invalid("Schema drift detected; nothing was applied"));
        }
        tx.batch_execute(&plan.sql).await.map_err(|error| {
            OrmError::QueryError(
                error
                    .as_db_error()
                    .map(|db| db.message().to_owned())
                    .unwrap_or_else(|| error.to_string()),
            )
        })?;
        tx.execute(&format!("INSERT INTO {LEDGER}(project_id,schema_name,id,checksum,description) VALUES($1,$2,$3,$4,$5)"),&[&plan.project_id,&plan.schema,&plan.id,&plan.checksum,&plan.description]).await?;
        "applied"
    };
    tx.commit().await.map_err(|_| invalid("The database did not confirm commit; migration state is unknown. Reconnect and inspect migration history before retrying."))?;
    let (snapshot, refresh_error) = match designer::inspect_optional(client, &plan.schema).await {
        Ok(s) => (s, None),
        Err(e) => (None, Some(e.to_string())),
    };
    Ok(ApplyResult {
        status: status.into(),
        snapshot,
        refresh_error,
    })
}
pub async fn history(
    client: &mut Client,
    project_id: &str,
    schema: &str,
) -> Result<Vec<HistoryEntry>, OrmError> {
    validate_identity(project_id)?;
    validate_schema(schema)?;
    let tx = client.build_transaction().read_only(true).start().await?;
    tx.batch_execute("SET LOCAL statement_timeout='5s'").await?;
    let out = history_transaction(&tx, project_id, schema).await?;
    tx.commit().await?;
    Ok(out)
}

/// Reads recovery history only after validating the immutable plan and its database target.
pub async fn history_for_plan(
    client: &mut Client,
    plan: &Plan,
    expected: &str,
) -> Result<Vec<HistoryEntry>, OrmError> {
    verify(plan, expected)?;
    let tx = client.build_transaction().read_only(true).start().await?;
    tx.batch_execute("SET LOCAL statement_timeout='5s'").await?;
    if target(&tx).await? != plan.target {
        return Err(invalid(
            "Migration target differs from the reviewed database/server",
        ));
    }
    let out = history_transaction(&tx, &plan.project_id, &plan.schema).await?;
    tx.commit().await?;
    Ok(out)
}

async fn history_transaction(
    tx: &Transaction<'_>,
    project_id: &str,
    schema: &str,
) -> Result<Vec<HistoryEntry>, OrmError> {
    let exists: Option<u32> = tx
        .query_one(
            "SELECT to_regclass('_rust_orm_designer.migrations')::oid",
            &[],
        )
        .await?
        .get(0);
    let mut out = Vec::new();
    if exists.is_some() {
        for r in tx.query(&format!("SELECT id,project_id,schema_name,checksum,description,applied_at::text FROM {LEDGER} WHERE project_id=$1 AND schema_name=$2 ORDER BY applied_at,id"),&[&project_id,&schema]).await? {out.push(HistoryEntry{id:r.get(0),project_id:r.get(1),schema:r.get(2),checksum:r.get(3),description:r.get(4),applied_at:r.get(5)});}
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Request {
        serde_json::from_value(serde_json::json!({"formatVersion":1,"id":"m1","projectId":"p1","schema":"app","baseline":null,"tables":[{"name":"users","draft":true,"columns":[{"name":"id","dataType":"bigint","nullable":false,"identity":true,"primaryKey":true}]}]})).unwrap()
    }
    fn target_fixture() -> Target {
        Target {
            database: "fixture".into(),
            database_oid: "1".into(),
            server_address: None,
            server_port: None,
        }
    }
    #[test]
    fn plan_is_deterministic_and_edited_sql_never_executes() {
        let p = compile(request(), None, target_fixture()).unwrap();
        assert_eq!(p, compile(request(), None, target_fixture()).unwrap());
        verify(&p, &p.checksum).unwrap();
        assert!(!p.sql.contains("BEGIN"));
        let mut edited = p.clone();
        edited.sql += "COMMIT; DROP TABLE secret;";
        assert!(verify(&edited, &p.checksum).is_err());
        assert!(verify(&p, "wrong").is_err());
    }
    #[test]
    fn rejects_sql_types_and_defaults_and_unsafe_existing_additions() {
        for value in ["text; COMMIT", "numeric(29,2)", "numeric(2,3)"] {
            let mut r = request();
            r.tables[0].columns[0].data_type = value.into();
            assert!(compile(r, None, target_fixture()).is_err());
        }
        for value in ["0; COMMIT", "'abc' || (SELECT secret)", "'unterminated"] {
            assert!(default_sql(&Some(value.into())).is_err());
        }
        assert!(default_sql(&Some("'O''Brien\\file'".into())).is_ok());
        let mut r = request();
        r.tables[0].draft = false;
        r.tables[0].columns[0].draft = true;
        let base = DesignerSchema {
            format_version: 1,
            schema: "app".into(),
            tables: vec![designer::DesignerTable {
                name: "users".into(),
                columns: vec![],
            }],
            catalog: crate::discovery::SchemaSnapshot {
                keys: vec![],
                relationships: vec![],
            },
        };
        assert!(compile(r, Some(base), target_fixture()).is_err());
    }
}
