pub(crate) fn postgres_support() -> String {
    [
        include_str!("error.rs"),
        include_str!("async_options.rs"),
        include_str!("postgres.rs"),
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
    Ok(code)
}

pub(crate) fn postgres_index(modules: &[String]) -> String {
    let mut code = String::from("pub mod __orm_db;\npub use __orm_db::{AppContext, FromRow, DbError, DbResult, QueryOptions, Cancellation};\nimpl<'conn, C: tokio_postgres::GenericClient + Sync> AppContext<'conn, C> {\n");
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
