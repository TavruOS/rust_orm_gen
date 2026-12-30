pub(crate) fn postgres_support() -> String {
    [
        include_str!("error.rs"),
        include_str!("async_options.rs"),
        include_str!("postgres.rs"),
        include_str!("tracked.rs"),
    ]
    .join("\n")
}

pub(crate) fn postgres_repository(
    table: &crate::metadata::TableMetadata,
) -> Result<String, crate::error::OrmError> {
    use crate::generator::{field_name, module_name, rust_type, type_name};
    let module = module_name(&table.name);
    let row = type_name(&table.name);
    let function = module.trim_start_matches('_');
    let function = if function.is_empty() {
        "table"
    } else {
        function
    };
    let model = format!("super::{module}::{row}");
    let new = format!("super::{module}::New{row}");
    let mut code = format!(
        r#"
use super::__orm_db as __db;
impl __db::FromRow for {model} {{
    fn from_row(row: &tokio_postgres::Row) -> __db::DbResult<Self> {{ from_row(row).map_err(__db::DbError::database) }}
}}
pub struct __OrmRepository<'ctx, 'conn, C: tokio_postgres::GenericClient + Sync> {{ context: &'ctx __db::AppContext<'conn, C> }}
impl<'ctx, 'conn, C: tokio_postgres::GenericClient + Sync> __OrmRepository<'ctx, 'conn, C> {{
    pub(super) fn new(context: &'ctx __db::AppContext<'conn,C>) -> Self {{ Self {{ context }} }}
    pub async fn create(&self, entity: &{new}) -> __db::DbResult<{model}> {{
        self.context.options.run(async {{ create_{function}(self.context.client(), entity).await.map_err(__db::DbError::database) }}).await
    }}
    pub async fn create_many(&self, entities: &[{new}]) -> __db::DbResult<Vec<{model}>> {{
        __db::batch_size(entities.len())?;
        self.context.options.run(async {{ let started=std::time::Instant::now(); let mut rows=Vec::new(); for entity in entities {{ if self.context.options.cancellation.is_cancelled() {{ return Err(__db::DbError::Cancelled); }} __db::check_deadline(started,self.context.options.timeout)?; rows.push(create_{function}(self.context.client(), entity).await.map_err(__db::DbError::database)?); }} Ok(rows) }}).await
    }}
    pub async fn list(&self, limit: i64, offset: i64) -> __db::DbResult<Vec<{model}>> {{
        if !(1..=1000).contains(&limit) || offset<0 || limit as u128 > self.context.options.row_limit as u128 {{ return Err(__db::DbError::InvalidInput("list limit must be 1..=1000 within the context row limit; offset must be nonnegative")); }}
        self.context.options.run(async {{ list_{function}(self.context.client(), Some(limit), Some(offset)).await.map_err(__db::DbError::database) }}).await
    }}
"#
    );
    if !table.primary_key.is_empty() {
        let mut fields = String::new();
        let mut args = Vec::new();
        for name in &table.primary_key {
            let column = table
                .columns
                .iter()
                .find(|column| column.name == *name)
                .unwrap();
            fields += &format!(
                "pub {}: {},\n",
                field_name(name),
                rust_type(&column.data_type)?
            );
            args.push(format!("key.{}.clone()", field_name(name)));
        }
        let args = args.join(",");
        code += &format!(
            r#"
    pub async fn get(&self, key: &{row}Key) -> __db::DbResult<Option<{model}>> {{
        self.context.options.run(async {{ find_{function}(self.context.client(), {args}).await.map_err(__db::DbError::database) }}).await
    }}
    pub async fn delete(&self, key: &{row}Key) -> __db::DbResult<u64> {{
        self.context.options.run(async {{ delete_{function}(self.context.client(), {args}).await.map(u64::from).map_err(__db::DbError::database) }}).await
    }}
"#
        );
        if table.columns.iter().any(|column| {
            !column.generated && !column.identity && !table.primary_key.contains(&column.name)
        }) {
            code += &format!(
                r#"
    pub async fn update(&self, entity: &{model}) -> __db::DbResult<Option<{model}>> {{
        self.context.options.run(async {{ update_optional_{function}(self.context.client(), entity).await.map_err(__db::DbError::database) }}).await
    }}
"#
            );
        }
        code += &format!("}}\n#[derive(Debug, Clone)]\npub struct {row}Key {{ {fields} }}\n");
    } else {
        code += "}\n";
    }
    code += &postgres_tracking(table)?;
    Ok(code)
}

pub(crate) fn postgres_index(modules: &[String]) -> String {
    let mut code = String::from("pub mod __orm_db;\npub use __orm_db::{\n    AppContext, FromRow, DbError, DbResult, QueryOptions, Cancellation,\n    TrackedContext, TrackedEntity, EntityHandle, EntityState,\n};\nimpl<'conn, C: tokio_postgres::GenericClient + Sync> AppContext<'conn, C> {\n");
    for module in modules {
        code += &format!("pub fn table_{module}(&self) -> {module}_crud::__OrmRepository<'_, 'conn, C> {{ {module}_crud::__OrmRepository::new(self) }}\n");
    }
    code + "}\n"
}

pub(crate) fn relational_support(provider: &str) -> String {
    let driver = if provider == "duckdb" {
        include_str!("duckdb.rs.txt").to_string()
    } else {
        let (database, connection, row, arguments) = if provider == "sqlite" {
            (
                "sqlx::Sqlite",
                "sqlx::SqliteConnection",
                "sqlx::sqlite::SqliteRow",
                "sqlx::sqlite::SqliteArguments<'q>",
            )
        } else {
            (
                "sqlx::MySql",
                "sqlx::MySqlConnection",
                "sqlx::mysql::MySqlRow",
                "sqlx::mysql::MySqlArguments",
            )
        };
        format!(
            "{}\n{}",
            include_str!("async_options.rs"),
            include_str!("sqlx.rs.txt")
                .replace("__DB__", database)
                .replace("__CONNECTION__", connection)
                .replace("__ROW__", row)
                .replace("__ARGS__", arguments)
        )
    };
    format!("{}\n{driver}", include_str!("error.rs"))
}

pub(crate) fn relational_index(provider: &str, modules: &[String]) -> String {
    let mutable = if provider == "duckdb" { "" } else { "mut " };
    let mut code=String::from("pub use __orm_db::{AppContext, FromRow, DbError, DbResult, QueryOptions, Cancellation};\nimpl<'conn> AppContext<'conn> {\n");
    for module in modules {
        code+=&format!("pub fn table_{module}(&{mutable}self)->{module}_crud::__OrmRepository<'_, 'conn> {{ {module}_crud::__OrmRepository::new(self) }}\n");
    }
    code + "}\n"
}

fn same_value(ty: &str, a: &str, b: &str) -> String {
    if let Some(inner) = ty.strip_suffix('?') {
        return format!(
            "match ({a},{b}) {{ (None,None)=>true,(Some(__a),Some(__b))=>{},_=>false }}",
            same_value(inner, "__a", "__b")
        );
    }
    if let Some(inner) = ty.strip_suffix("[]") {
        return format!(
            "({a}).len()==({b}).len() && ({a}).iter().zip(({b}).iter()).all(|(__a,__b)|{})",
            same_value(&format!("{inner}?"), "__a", "__b")
        );
    }
    if ["real", "double precision", "float4", "float8"].contains(&ty) {
        format!("(({a})==({b}) || (({a}).is_nan() && ({b}).is_nan()))")
    } else {
        format!("({a})==({b})")
    }
}
fn postgres_tracking(
    table: &crate::metadata::TableMetadata,
) -> Result<String, crate::error::OrmError> {
    use crate::{
        crud::quote_identifier as quote,
        generator::{field_name, module_name, type_name},
    };
    if table.primary_key.is_empty() {
        return Ok(String::new());
    }
    let module = module_name(&table.name);
    let name = type_name(&table.name);
    let model = format!("super::{module}::{name}");
    let target = format!("{}.{}", quote(&table.schema), quote(&table.name));
    let keys = table
        .primary_key
        .iter()
        .map(|k| quote(k))
        .collect::<Vec<_>>();
    let returning = format!("*,xmin::text,jsonb_build_array({})::text", keys.join(","));
    let condition = keys
        .iter()
        .enumerate()
        .map(|(i, k)| format!("{k}=${}", i + 1))
        .collect::<Vec<_>>()
        .join(" AND ");
    let key_params = table
        .primary_key
        .iter()
        .map(|k| format!("&key.{}", field_name(k)))
        .collect::<Vec<_>>()
        .join(",");
    let fetch = format!("SELECT {returning} FROM {target} WHERE {condition}");
    let inserted = table
        .columns
        .iter()
        .filter(|c| !c.has_default && !c.generated && !c.identity)
        .collect::<Vec<_>>();
    let insert = if inserted.is_empty() {
        format!("INSERT INTO {target} DEFAULT VALUES RETURNING {returning}")
    } else {
        format!(
            "INSERT INTO {target} ({}) VALUES ({}) RETURNING {returning}",
            inserted
                .iter()
                .map(|c| quote(&c.name))
                .collect::<Vec<_>>()
                .join(","),
            (1..=inserted.len())
                .map(|i| format!("${i}"))
                .collect::<Vec<_>>()
                .join(",")
        )
    };
    let insert_params = inserted
        .iter()
        .map(|c| format!("&input.{}", field_name(&c.name)))
        .collect::<Vec<_>>()
        .join(",");
    let comparisons = table
        .columns
        .iter()
        .map(|c| {
            same_value(
                &c.data_type,
                &format!("&original.{}", field_name(&c.name)),
                &format!("&current.{}", field_name(&c.name)),
            )
        })
        .collect::<Vec<_>>();
    let mut validation = String::new();
    let mut assignments = String::new();
    for (column, equal) in table.columns.iter().zip(&comparisons) {
        if column.generated || column.identity || table.primary_key.contains(&column.name) {
            validation+=&format!("if !({equal}) {{ return Err(__db::DbError::InvalidInput(\"tracked primary keys, identity and generated fields cannot be edited\")); }}\n");
        } else {
            let quoted = quote(&column.name);
            let field = field_name(&column.name);
            assignments+=&format!("if !({equal}) {{ values.push(&current.{field}); assignments.push(format!(\"{{}}=${{}}\",{quoted:?},values.len())); }}\n");
        }
    }
    let original_params = table
        .primary_key
        .iter()
        .map(|k| format!("&original.{}", field_name(k)))
        .collect::<Vec<_>>()
        .join(",");
    let update_conditions = table.primary_key.iter().zip(&keys).map(|(name,key)| format!("values.push(&original.{}); conditions.push(format!(\"{{}}=${{}}\",{key:?},values.len()));\n",field_name(name))).collect::<String>();
    let key_fields = table
        .primary_key
        .iter()
        .map(|name| {
            let field = field_name(name);
            format!("{field}:entity.{field}.clone()")
        })
        .collect::<Vec<_>>()
        .join(",");
    let delete = format!(
        "DELETE FROM {target} WHERE {condition} AND xmin::text=${}",
        keys.len() + 1
    );
    let version_index = table.columns.len();
    let identity_index = version_index + 1;
    let table_label = format!("{}.{}", table.schema, table.name);
    Ok(format!(
        r#"
fn __orm_snapshot(row: &tokio_postgres::Row) -> __db::DbResult<__db::EntitySnapshot<{model}>> {{
    Ok(__db::EntitySnapshot::new(from_row(row).map_err(__db::DbError::database)?, row.try_get({version_index}).map_err(__db::DbError::database)?, row.try_get({identity_index}).map_err(__db::DbError::database)?))
}}
impl __db::TrackedEntity for {model} {{
    type New=super::{module}::New{name};
    type Key={name}Key;
    const TABLE:&'static str={table_label:?};
    fn key(entity:&Self)->Self::Key {{ {name}Key {{ {key_fields} }} }}
    fn same(original:&Self,current:&Self)->bool {{ {} }}
    fn validate(original:&Self,current:&Self)->__db::DbResult<()> {{ {validation} Ok(()) }}
    fn fetch<'a>(client:&'a tokio_postgres::Client,key:&'a Self::Key)->impl std::future::Future<Output=__db::DbResult<Option<__db::EntitySnapshot<Self>>>>+Send+'a {{ async move {{
        client.query_opt({fetch:?},&[{key_params}]).await.map_err(__db::DbError::database)?.as_ref().map(__orm_snapshot).transpose()
    }} }}
    fn insert<'a>(tx:&'a tokio_postgres::Transaction<'_>,input:&'a Self::New)->impl std::future::Future<Output=__db::DbResult<__db::EntitySnapshot<Self>>>+Send+'a {{ async move {{
        __orm_snapshot(&tx.query_one({insert:?},&[{insert_params}]).await.map_err(__db::DbError::database)?)
    }} }}
    fn update<'a>(tx:&'a tokio_postgres::Transaction<'_>,original:&'a Self,current:&'a Self,version:&'a str)->impl std::future::Future<Output=__db::DbResult<__db::EntitySnapshot<Self>>>+Send+'a {{ async move {{
        <Self as __db::TrackedEntity>::validate(original,current)?;
        let mut values:Vec<&(dyn tokio_postgres::types::ToSql+Sync)>=Vec::new();
        let mut assignments:Vec<String>=Vec::new(); {assignments}
        if assignments.is_empty() {{ return Err(__db::DbError::InvalidInput("no mutable changes")); }}
        let mut conditions=Vec::new(); {update_conditions}
        values.push(&version); conditions.push(format!("xmin::text=${{}}",values.len()));
        let sql=format!("UPDATE {{}} SET {{}} WHERE {{}} RETURNING {{}}",{target:?},assignments.join(","),conditions.join(" AND "),{returning:?});
        let row=tx.query_opt(&sql,&values).await.map_err(__db::DbError::database)?.ok_or(__db::DbError::ConcurrencyConflict{{table:Self::TABLE}})?;
        __orm_snapshot(&row)
    }} }}
    fn delete<'a>(tx:&'a tokio_postgres::Transaction<'_>,original:&'a Self,version:&'a str)->impl std::future::Future<Output=__db::DbResult<()>>+Send+'a {{ async move {{
        if tx.execute({delete:?},&[{original_params},&version]).await.map_err(__db::DbError::database)?==0 {{ return Err(__db::DbError::ConcurrencyConflict{{table:Self::TABLE}}); }} Ok(())
    }} }}
}}
"#,
        comparisons.join(" && ")
    ))
}
