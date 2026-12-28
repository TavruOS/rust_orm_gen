use crate::error::OrmError;
use tokio_postgres::Client;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ColumnMetadata {
    pub name: String,
    /// PostgreSQL base type, with `[]` for arrays and `?` for nullable columns.
    pub data_type: String,
    pub has_default: bool,
    pub generated: bool,
    pub identity: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TableMetadata {
    pub schema: String,
    pub name: String,
    pub columns: Vec<ColumnMetadata>,
    pub primary_key: Vec<String>,
}

pub async fn get_tables(client: &Client) -> Result<Vec<String>, OrmError> {
    get_tables_in_schema(client, "public").await
}

pub async fn get_tables_in_schema(client: &Client, schema: &str) -> Result<Vec<String>, OrmError> {
    let accessible = client
        .query_opt(
            "SELECT has_schema_privilege(oid, 'USAGE') FROM pg_namespace WHERE nspname=$1",
            &[&schema],
        )
        .await?;
    if !accessible.is_some_and(|row| row.get::<_, bool>(0)) {
        return Err(OrmError::ParseError(format!(
            "schema {schema:?} is missing or inaccessible"
        )));
    }
    let rows = client.query(
        "SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p') AND has_table_privilege(c.oid,'SELECT') ORDER BY c.relname", &[&schema]
    ).await?;
    Ok(rows.iter().map(|row| row.get(0)).collect())
}

pub async fn get_columns(
    client: &Client,
    table_name: &str,
) -> Result<Vec<(String, String)>, OrmError> {
    Ok(get_table_metadata(client, "public", table_name)
        .await?
        .columns
        .into_iter()
        .map(|column| (column.name, column.data_type))
        .collect())
}

pub async fn get_table_metadata(
    client: &Client,
    schema: &str,
    table: &str,
) -> Result<TableMetadata, OrmError> {
    let row = client.query_opt(
        "SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p') AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'SELECT')", &[&schema, &table]
    ).await?.ok_or_else(|| OrmError::ParseError(format!("table {schema:?}.{table:?} is missing or inaccessible")))?;
    let oid: u32 = row.get(0);
    let rows = client
        .query(
            r#"
SELECT a.attname::text, format_type(t.oid,NULL), n.nspname::text,
       NOT a.attnotnull, a.atthasdef, a.attgenerated<>'', a.attidentity<>'', t.typtype::text,
       COALESCE(en.nspname::text,'pg_catalog'), COALESCE(e.typtype::text,'b'), a.atttypmod, a.attndims
FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid JOIN pg_namespace n ON n.oid=t.typnamespace
LEFT JOIN pg_type e ON e.oid=t.typelem LEFT JOIN pg_namespace en ON en.oid=e.typnamespace
WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum
"#,
            &[&oid],
        )
        .await?;
    let mut columns = Vec::with_capacity(rows.len());
    for row in rows {
        let name: String = row.get(0);
        let mut data_type: String = row.get(1);
        let namespace: String = row.get(2);
        let kind: String = row.get(7);
        let element_namespace: String = row.get(8);
        let element_kind: String = row.get(9);
        let scalar = data_type.strip_suffix("[]").unwrap_or(&data_type);
        if namespace != "pg_catalog"
            || kind != "b"
            || element_namespace != "pg_catalog"
            || element_kind != "b"
            || !supported_scalar(scalar)
        {
            return Err(OrmError::ParseError(format!("unsupported column {schema}.{table}.{name}: {data_type}; custom PostgreSQL codecs are required")));
        }
        if data_type.ends_with("[]") && row.get::<_, i16>(11) > 1 {
            return Err(OrmError::ParseError(format!(
                "unsupported multidimensional array {schema}.{table}.{name}"
            )));
        }
        if scalar == "numeric" && !supported_numeric_modifier(row.get(10)) {
            return Err(OrmError::ParseError(format!(
                "unsupported numeric precision for {schema}.{table}.{name}: use NUMERIC(p,s) with 1 <= p <= 28 and 0 <= s <= p to avoid Decimal precision loss"
            )));
        }
        if row.get::<_, bool>(3) {
            data_type.push('?');
        }
        columns.push(ColumnMetadata {
            name,
            data_type,
            has_default: row.get(4),
            generated: row.get(5),
            identity: row.get(6),
        });
    }
    let keys = client.query(
        "SELECT a.attname::text FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum WHERE c.conrelid=$1 AND c.contype='p' ORDER BY k.ord", &[&oid]
    ).await?;
    Ok(TableMetadata {
        schema: schema.into(),
        name: table.into(),
        columns,
        primary_key: keys.iter().map(|row| row.get(0)).collect(),
    })
}

fn supported_numeric_modifier(modifier: i32) -> bool {
    if modifier < 4 {
        return false;
    }
    let precision = ((modifier - 4) >> 16) & 0xffff;
    // PostgreSQL encodes negative scales in the low eleven bits; they fail this bound.
    let scale = (modifier - 4) & 0x7ff;
    (1..=28).contains(&precision) && scale <= precision
}

fn supported_scalar(data_type: &str) -> bool {
    matches!(
        data_type,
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
            | "numeric"
            | "uuid"
            | "json"
            | "jsonb"
            | "bytea"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decimal_modifier_requires_lossless_precision() {
        let modifier = |precision, scale| 4 + (precision << 16) + (scale & 0x7ff);
        assert!(supported_numeric_modifier(modifier(28, 28)));
        assert!(supported_numeric_modifier(modifier(12, 0)));
        for value in [
            -1,
            modifier(0, 0),
            modifier(29, 2),
            modifier(12, 13),
            modifier(12, -2),
        ] {
            assert!(!supported_numeric_modifier(value));
        }
    }

    #[tokio::test]
    #[ignore = "requires TEST_DATABASE_URL pointing to a disposable PostgreSQL database"]
    async fn catalog_preserves_keys_defaults_and_column_types() {
        let url = std::env::var("TEST_DATABASE_URL").unwrap();
        let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        let task = tokio::spawn(async move { connection.await.unwrap() });
        client.batch_execute(r#"
CREATE SCHEMA metadata_fixture;
CREATE TABLE metadata_fixture.records (tenant integer, code text, amount numeric(12,2) DEFAULT 0, tags integer[], calculated integer GENERATED ALWAYS AS (tenant+1) STORED, sequence bigint GENERATED ALWAYS AS IDENTITY, PRIMARY KEY(code,tenant));
CREATE TYPE metadata_fixture.mood AS ENUM ('ok');
CREATE TABLE metadata_fixture.multidimensional (grid integer[][]);
CREATE TABLE metadata_fixture.unsupported (mood metadata_fixture.mood);
CREATE DOMAIN metadata_fixture.required AS integer NOT NULL;
CREATE TABLE metadata_fixture.domain_table (required metadata_fixture.required);
CREATE TABLE metadata_fixture.bad_numeric (amount numeric);
CREATE TABLE metadata_fixture.wide_numeric (amount numeric(29,2));
CREATE TABLE metadata_fixture.large_scale (amount numeric(12,13));
CREATE TABLE metadata_fixture.negative_scale (amount numeric(12,-2));
CREATE TABLE metadata_fixture.bad_numeric_array (amount numeric[]);
CREATE TABLE metadata_fixture.numeric_array (amount numeric(28,28)[]);
"#).await.unwrap();
        let table = get_table_metadata(&client, "metadata_fixture", "records")
            .await
            .unwrap();
        assert_eq!(table.primary_key, vec!["code", "tenant"]);
        assert_eq!(table.columns[2].data_type, "numeric?");
        assert!(table.columns[2].has_default);
        assert_eq!(table.columns[3].data_type, "integer[]?");
        assert!(table.columns[4].generated);
        assert!(table.columns[5].identity);
        assert_eq!(
            get_tables_in_schema(&client, "metadata_fixture")
                .await
                .unwrap(),
            vec![
                "bad_numeric",
                "bad_numeric_array",
                "domain_table",
                "large_scale",
                "multidimensional",
                "negative_scale",
                "numeric_array",
                "records",
                "unsupported",
                "wide_numeric"
            ]
        );
        assert!(
            get_table_metadata(&client, "metadata_fixture", "multidimensional")
                .await
                .is_err()
        );
        assert!(get_table_metadata(&client, "metadata_fixture", "missing")
            .await
            .is_err());
        assert!(
            get_table_metadata(&client, "metadata_fixture", "unsupported")
                .await
                .is_err()
        );
        assert!(
            get_table_metadata(&client, "metadata_fixture", "domain_table")
                .await
                .is_err()
        );
        assert!(get_tables_in_schema(&client, "missing_metadata_fixture")
            .await
            .is_err());
        for table in [
            "bad_numeric",
            "wide_numeric",
            "large_scale",
            "negative_scale",
            "bad_numeric_array",
        ] {
            assert!(get_table_metadata(&client, "metadata_fixture", table)
                .await
                .unwrap_err()
                .to_string()
                .contains("NUMERIC(p,s)"));
        }
        assert_eq!(
            get_table_metadata(&client, "metadata_fixture", "numeric_array")
                .await
                .unwrap()
                .columns[0]
                .data_type,
            "numeric[]?"
        );
        client
            .batch_execute("DROP SCHEMA metadata_fixture CASCADE")
            .await
            .unwrap();
        drop(client);
        task.abort();
    }
}
