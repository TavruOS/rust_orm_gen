use super::*;

fn quote(provider: &str, name: &str) -> String {
    if provider == "mariadb" {
        format!("`{}`", name.replace('`', "``"))
    } else {
        crate::crud::quote_identifier(name)
    }
}
fn input_struct(
    name: &str,
    columns: &[&Column],
    provider: &str,
    key: bool,
) -> Result<String, OrmError> {
    emit_struct(
        name,
        &columns
            .iter()
            .map(|c| {
                Ok(field(
                    &c.name,
                    &sql_type(provider, &c.data_type, 0)?,
                    !key && c.nullable,
                ))
            })
            .collect::<Result<Vec<_>, OrmError>>()?,
        false,
    )
}
fn sql(request: &Request, table: &Table) -> Result<String, OrmError> {
    let provider = request.provider.as_str();
    let duck = provider == "duckdb";
    let input = type_name(&table.name);
    let model = format!("super::{}::{}", module_name(&table.name), input);
    let mut code = format!(
        "{}\n",
        if duck {
            "use duckdb::Connection;"
        } else {
            "use sqlx::Row;"
        }
    );
    code += "pub type CrudResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;\n";
    let columns = table.columns.iter().collect::<Vec<_>>();
    if columns.is_empty() {
        return Err(invalid("CRUD requires at least one visible column"));
    }
    let mut keys = Vec::new();
    for name in &table.primary_key {
        if keys.iter().any(|c: &&Column| c.name == *name) {
            return Err(invalid("Duplicate primary-key column"));
        }
        keys.push(
            *columns
                .iter()
                .find(|c| c.name == *name)
                .ok_or_else(|| invalid("Primary key references a missing column"))?,
        );
    }
    for key in &keys {
        let ty = sql_type(provider, &key.data_type, 0)?;
        if ty.starts_with("Vec<") || ty == "serde_json::Value" {
            return Err(invalid("CRUD primary keys require scalar codecs"));
        }
    }
    let insert = columns
        .iter()
        .copied()
        .filter(|c| !c.identity && !c.generated && c.default.is_none())
        .collect::<Vec<_>>();
    let changes = columns
        .iter()
        .copied()
        .filter(|c| !c.identity && !c.generated && !keys.iter().any(|k| k.name == c.name))
        .collect::<Vec<_>>();
    let mut selected = Vec::new();
    let mut mapping = Vec::new();
    for c in &columns {
        let index = format!("{:?}", c.name);
        let ty = sql_type(provider, &c.data_type, 0)?;
        let nullable_ty = if c.nullable {
            format!("Option<{ty}>")
        } else {
            ty.clone()
        };
        let mut select = quote(provider, &c.name);
        let decode = if duck && ty.starts_with("Vec<Option<") {
            if ["i128", "u128", "chrono::", "rust_decimal::", "serde_json::"]
                .iter()
                .any(|s| ty.contains(s))
            {
                return Err(invalid(format!(
                    "{}.{}: CRUD array codec is unsupported; use models-only generation",
                    table.name, c.name
                )));
            }
            select = format!("CAST({select} AS JSON)");
            if c.nullable {
                format!("row.get::<_,Option<String>>({index})?.map(|json|serde_json::from_str(&json)).transpose()?")
            } else {
                format!("serde_json::from_str(&row.get::<_,String>({index})?)?")
            }
        } else if !duck && ty == "serde_json::Value" {
            if c.nullable {
                format!("row.try_get::<Option<sqlx::types::Json<serde_json::Value>>,_>({index})?.map(|json|json.0)")
            } else {
                format!("row.try_get::<sqlx::types::Json<serde_json::Value>,_>({index})?.0")
            }
        } else {
            if provider == "sqlite" && ty == "rust_decimal::Decimal" {
                return Err(invalid(
                    "SQLite CRUD does not infer a lossless Decimal storage codec",
                ));
            }
            if provider == "mariadb" && c.data_type.to_ascii_lowercase().starts_with("bit") {
                select = format!("CAST({select} AS BINARY)");
            }
            if provider == "mariadb" && c.data_type.to_ascii_lowercase().starts_with("timestamp") {
                select = format!("CAST({select} AS DATETIME(6))");
            }
            if provider == "mariadb"
                && c.data_type.to_ascii_lowercase().starts_with("time")
                && ty == "String"
            {
                select = format!("CAST({select} AS CHAR)");
            }
            if duck {
                format!("row.get::<_,{nullable_ty}>({index})?")
            } else {
                format!("row.try_get::<{nullable_ty},_>({index})?")
            }
        };
        selected.push(format!("{select} AS {}", quote(provider, &c.name)));
        mapping.push(format!("{}: {decode}", field_name(&c.name)));
    }
    let decode = format!("Ok({model} {{ {} }})", mapping.join(","));
    code += &format!(
        "fn decode(row: &{}) -> CrudResult<{model}> {{ {decode} }}\n",
        if duck {
            "duckdb::Row<'_>"
        } else if provider == "mariadb" {
            "sqlx::mysql::MySqlRow"
        } else {
            "sqlx::sqlite::SqliteRow"
        }
    );
    code += &input_struct(&format!("New{input}"), &insert, provider, false)?;
    let connection = if duck {
        "&Connection"
    } else if provider == "mariadb" {
        "&mut sqlx::MySqlConnection"
    } else {
        "&mut sqlx::SqliteConnection"
    };
    let sql_table = format!(
        "{}.{}",
        quote(provider, &request.schema),
        quote(provider, &table.name)
    );
    let projection = selected.join(",");
    code += &format!("pub const SELECT_COLUMNS: &str = {projection:?};\n");
    if provider == "mariadb"
        && columns
            .iter()
            .any(|c| c.data_type.to_ascii_lowercase().starts_with("bit"))
    {
        code+="fn bits(bytes:&[u8],width:u32)->CrudResult<u64>{if bytes.len()>8{return Err(\"BIT input exceeds 64 bits\".into());}let value=bytes.iter().fold(0u64,|n,b|(n<<8)|u64::from(*b));if width<64 && value>=(1u64<<width){return Err(\"BIT input exceeds declared width\".into());}Ok(value)}\n";
    }
    let statement = |sql: &str,
                     fields: &[&Column],
                     entity: &str,
                     read: bool|
     -> Result<String, OrmError> {
        let mut bindings = Vec::new();
        let mut prepare = String::new();
        for (i, c) in fields.iter().enumerate() {
            let owner = if entity == "update" {
                if keys.iter().any(|k| k.name == c.name) {
                    "key"
                } else {
                    "entity"
                }
            } else {
                entity
            };
            let value = format!("{owner}.{}", field_name(&c.name));
            let ty = sql_type(provider, &c.data_type, 0)?;
            if provider == "mariadb" && c.data_type.to_ascii_lowercase().starts_with("bit") {
                let raw = c.data_type.to_ascii_lowercase();
                let width = raw
                    .strip_prefix("bit(")
                    .and_then(|s| s.strip_suffix(')'))
                    .and_then(|s| s.parse::<u32>().ok())
                    .filter(|n| (1..=64).contains(n))
                    .ok_or_else(|| invalid("MariaDB BIT requires a declared width 1..=64"))?;
                prepare += &format!(
                    "let encoded_{i} = {};\n",
                    if c.nullable {
                        format!("{value}.as_ref().map(|bytes|bits(bytes,{width})).transpose()?")
                    } else {
                        format!("bits(&{value},{width})?")
                    }
                );
                bindings.push(format!("encoded_{i}"));
            } else if duck && ty.starts_with("Vec<Option<") {
                prepare += &format!(
                    "let encoded_{i} = {};\n",
                    if c.nullable {
                        format!("{value}.as_ref().map(serde_json::to_string).transpose()?")
                    } else {
                        format!("serde_json::to_string(&{value})?")
                    }
                );
                bindings.push(format!("&encoded_{i}"));
            } else if !duck && ty == "serde_json::Value" {
                bindings.push(if c.nullable {
                    format!("{value}.as_ref().map(sqlx::types::Json)")
                } else {
                    format!("sqlx::types::Json(&{value})")
                });
            } else {
                bindings.push(format!("&{value}"));
            }
        }
        if duck {
            if read {
                Ok(format!("{prepare} let mut statement=client.prepare({sql:?})?; let mut rows=statement.query(duckdb::params![{}])?; if let Some(row)=rows.next()? {{ Ok(Some(decode(row)?)) }} else {{ Ok(None) }}",bindings.join(",")))
            } else {
                Ok(format!(
                    "{prepare} Ok(client.execute({sql:?},duckdb::params![{}])? as u64)",
                    bindings.join(",")
                ))
            }
        } else {
            let binds = bindings
                .iter()
                .map(|s| format!(".bind({s})"))
                .collect::<String>();
            if read {
                Ok(format!("{prepare} let row=sqlx::query({sql:?}){binds}.fetch_optional(&mut *client).await?; row.as_ref().map(decode).transpose()"))
            } else {
                Ok(format!(
                    "{prepare} Ok(sqlx::query({sql:?}){binds}.execute(&mut *client).await?.rows_affected())"
                ))
            }
        }
    };
    let async_kw = if duck { "" } else { "async " };
    let names = insert
        .iter()
        .map(|c| quote(provider, &c.name))
        .collect::<Vec<_>>()
        .join(",");
    let placeholder = |c: &&Column| {
        if duck && sql_type(provider, &c.data_type, 0).is_ok_and(|t| t.starts_with("Vec<Option<")) {
            format!("CAST(CAST(? AS JSON) AS {})", c.data_type)
        } else {
            "?".into()
        }
    };
    let insert_sql = if insert.is_empty() {
        if provider == "mariadb" {
            format!("INSERT INTO {sql_table} () VALUES ()")
        } else {
            format!("INSERT INTO {sql_table} DEFAULT VALUES")
        }
    } else {
        format!(
            "INSERT INTO {sql_table} ({names}) VALUES ({})",
            insert.iter().map(placeholder).collect::<Vec<_>>().join(",")
        )
    };
    code+=&format!("pub {async_kw}fn create(client: {connection}, entity: &New{input}) -> CrudResult<u64> {{ {} }}\n",statement(&insert_sql,&insert,"entity",false)?);
    let order = if keys.is_empty() {
        String::new()
    } else {
        format!(
            " ORDER BY {}",
            keys.iter()
                .map(|c| quote(provider, &c.name))
                .collect::<Vec<_>>()
                .join(",")
        )
    };
    let list = format!("SELECT {projection} FROM {sql_table}{order} LIMIT ? OFFSET ?");
    code+=&format!("pub {async_kw}fn list(client: {connection}, limit: i64, offset: i64) -> CrudResult<Vec<{model}>> {{ if !(1..=1000).contains(&limit) || offset<0 {{return Err(\"limit must be 1..=1000 and offset nonnegative\".into());}} ");
    code += &if duck {
        format!("let mut statement=client.prepare({list:?})?; let mut rows=statement.query(duckdb::params![limit,offset])?; let mut result=Vec::new(); while let Some(row)=rows.next()? {{result.push(decode(row)?);}} Ok(result) }}\n")
    } else {
        format!("sqlx::query({list:?}).bind(limit).bind(offset).fetch_all(&mut *client).await?.iter().map(decode).collect() }}\n")
    };
    if !keys.is_empty() {
        code += &input_struct(&format!("{input}Key"), &keys, provider, true)?;
        let predicate = keys
            .iter()
            .map(|c| format!("{} = ?", quote(provider, &c.name)))
            .collect::<Vec<_>>()
            .join(" AND ");
        code+=&format!("pub {async_kw}fn get(client: {connection}, key: &{input}Key) -> CrudResult<Option<{model}>> {{ {} }}\n",statement(&format!("SELECT {projection} FROM {sql_table} WHERE {predicate} LIMIT 1"),&keys,"key",true)?);
        code+=&format!("pub {async_kw}fn delete(client: {connection}, key: &{input}Key) -> CrudResult<u64> {{ {} }}\n",statement(&format!("DELETE FROM {sql_table} WHERE {predicate}"),&keys,"key",false)?);
        if !changes.is_empty() {
            code += &input_struct(&format!("Update{input}"), &changes, provider, false)?;
            // The key is a separate input, so updates cannot accidentally re-key a record.
            let updates = changes
                .iter()
                .map(|c| format!("{} = {}", quote(provider, &c.name), placeholder(c)))
                .collect::<Vec<_>>()
                .join(",");
            let update_sql = format!("UPDATE {sql_table} SET {updates} WHERE {predicate}");
            let all = changes
                .iter()
                .chain(keys.iter())
                .copied()
                .collect::<Vec<_>>();
            let update = statement(&update_sql, &all, "update", false)?;
            code+=&format!("pub {async_kw}fn update(client: {connection}, key: &{input}Key, entity: &Update{input}) -> CrudResult<u64> {{ {update} }}\n");
        }
    } else {
        code += "// No primary key: get/update/delete are deliberately not emitted.\n";
    }
    code += &relational_repository(provider, table, !keys.is_empty(), !changes.is_empty());
    Ok(code)
}

fn relational_repository(provider: &str, table: &Table, keyed: bool, writable: bool) -> String {
    let module = module_name(&table.name);
    let input = type_name(&table.name);
    let model = format!("super::{module}::{input}");
    let duck = provider == "duckdb";
    let async_kw = if duck { "" } else { "async " };
    let await_kw = if duck { "" } else { ".await" };
    let mutable = if duck { "" } else { "mut " };
    let run = |body: &str| {
        if duck {
            format!("self.context.options.run(self.context.client(), |__orm_started| {{ {body} }})")
        } else {
            format!(
                "let options=self.context.options.clone(); options.run(async {{ {body} }}).await"
            )
        }
    };
    let row = if duck {
        "duckdb::Row<'_>"
    } else if provider == "mariadb" {
        "sqlx::mysql::MySqlRow"
    } else {
        "sqlx::sqlite::SqliteRow"
    };
    let mut code = format!(
        r#"
use super::__orm_db as __db;
impl __db::FromRow for {model} {{ fn from_row(row:&{row}) -> __db::DbResult<Self> {{ decode(row).map_err(__db::DbError::Database) }} }}
pub struct __OrmRepository<'ctx,'conn> {{ context: &'ctx {mutable}__db::AppContext<'conn> }}
impl<'ctx,'conn> __OrmRepository<'ctx,'conn> {{
    pub(super) fn new(context:&'ctx {mutable}__db::AppContext<'conn>) -> Self {{ Self {{ context }} }}
"#
    );
    for (method, args, call, result) in [
        (
            "create",
            format!("entity:&New{input}"),
            "create(self.context.client(),entity)".to_string(),
            "u64".to_string(),
        ),
        (
            "list",
            "limit:i64,offset:i64".into(),
            "list(self.context.client(),limit,offset)".into(),
            format!("Vec<{model}>"),
        ),
    ] {
        code += &format!(
            "pub {async_kw}fn {method}(&{mutable}self,{args})->__db::DbResult<{result}> {{ "
        );
        if method == "list" {
            code+="if !(1..=1000).contains(&limit) || offset<0 || limit as u128>self.context.options.row_limit as u128 { return Err(__db::DbError::InvalidInput(\"list limit must be 1..=1000 within the context row limit; offset must be nonnegative\")); }";
        }
        code += &run(&format!(
            "{call}{await_kw}.map_err(__db::DbError::Database)"
        ));
        code += "}\n";
    }
    let started = if duck {
        "__orm_started"
    } else {
        "std::time::Instant::now()"
    };
    code+=&format!("pub {async_kw}fn create_many(&{mutable}self,entities:&[New{input}])->__db::DbResult<u64>{{ __db::batch_size(entities.len())?; {} }}\n",run(&format!("let started={started}; let mut affected=0; for entity in entities {{ if self.context.options.cancellation.is_cancelled() {{ return Err(__db::DbError::Cancelled); }} __db::check_deadline(started,self.context.options.timeout)?; affected+=create(self.context.client(),entity){await_kw}.map_err(__db::DbError::Database)?; }} Ok(affected)")));
    if keyed {
        code+=&format!("pub {async_kw}fn get(&{mutable}self,key:&{input}Key)->__db::DbResult<Option<{model}>> {{ {} }}\n",run(&format!("get(self.context.client(),key){await_kw}.map_err(__db::DbError::Database)")));
        code+=&format!("pub {async_kw}fn delete(&{mutable}self,key:&{input}Key)->__db::DbResult<u64> {{ {} }}\n",run(&format!("delete(self.context.client(),key){await_kw}.map_err(__db::DbError::Database)")));
        if writable {
            code+=&format!("pub {async_kw}fn update(&{mutable}self,key:&{input}Key,entity:&Update{input})->__db::DbResult<u64> {{ {} }}\n",run(&format!("update(self.context.client(),key,entity){await_kw}.map_err(__db::DbError::Database)")));
        }
    }
    code + "}\n"
}

pub(super) fn add(request: &Request, files: &mut BTreeMap<String, String>) -> Result<(), OrmError> {
    if request.provider == "postgres" {
        return Err(invalid(
            "PostgreSQL CRUD uses the live generate command, not offline models --crud",
        ));
    }
    let mut modules = Vec::new();
    for table in &request.tables {
        let module = format!("{}_crud", module_name(&table.name));
        let file = format!("{module}.rs");
        if files.contains_key(&file) {
            return Err(invalid("CRUD and model module names collide"));
        }
        let source = if ["duckdb", "mariadb", "sqlite"].contains(&request.provider.as_str()) {
            sql(request, table)?
        } else {
            vector(request, table)?
        };
        files.insert(file, format!("{}{source}", context::MARKER));
        modules.push(module);
    }
    if !["duckdb", "mariadb", "sqlite"].contains(&request.provider.as_str()) {
        if files.contains_key("__orm_http.rs") {
            return Err(invalid("Model collides with HTTP support module"));
        }
        files.insert(
            "__orm_http.rs".into(),
            format!("{}{}", context::MARKER, include_str!("http.rs.txt")),
        );
        modules.push("__orm_http".into());
    }
    let relational = ["duckdb", "mariadb", "sqlite"].contains(&request.provider.as_str());
    if relational {
        if files.contains_key("__orm_db.rs") {
            return Err(invalid("Model collides with application support module"));
        }
        files.insert(
            "__orm_db.rs".into(),
            format!(
                "{}{}",
                context::MARKER,
                crate::application::generation::relational_support(&request.provider)
            ),
        );
        modules.push("__orm_db".into());
    }
    let index = files.get_mut("mod.rs").unwrap();
    *index = index
        .replace("Typed models only.", "Typed models and provider CRUD.")
        .replace(
            "Application code owns connections, codecs and validation.",
            "Application code supplies connections and validates its data.",
        );
    *index+="// CRUD dependencies: sqlx 0.8 (runtime-tokio, mysql/sqlite, chrono, rust_decimal, json), or duckdb 1.20001 (chrono, uuid, serde_json, rust_decimal), or reqwest 0.12 (json).\n";
    for module in modules {
        *index += &format!("pub mod {module};\n");
    }
    if relational {
        *index += &crate::application::generation::relational_index(
            &request.provider,
            &request
                .tables
                .iter()
                .map(|table| module_name(&table.name))
                .collect::<Vec<_>>(),
        );
    }
    Ok(())
}

fn vector(request: &Request, table: &Table) -> Result<String, OrmError> {
    let model = format!(
        "super::{}::{}",
        module_name(&table.name),
        type_name(&table.name)
    );
    let mut code = String::from(
        "use super::__orm_http::{HttpClient,CrudResult};\nuse serde_json::{json,Value};\n",
    );
    let headers = match request.provider.as_str() {
        "pinecone" => {
            r#"vec![("Api-Key",token.to_string()),("X-Pinecone-Api-Version","2026-10".into())]"#
        }
        "qdrant" => r#"if token.is_empty(){vec![]}else{vec![("api-key",token.to_string())]}"#,
        _ => {
            r#"if token.is_empty(){vec![]}else{vec![("Authorization",format!("Bearer {token}"))]}"#
        }
    };
    code+=&format!("pub fn client(origin: &str, token: &str) -> CrudResult<HttpClient> {{ HttpClient::new(origin,&{headers}) }}\n");
    let name = format!("{:?}", table.name);
    let schema = table
        .record_schema
        .as_ref()
        .ok_or_else(|| invalid("Missing record schema"))?;
    let validation = validation(schema)?;
    code+=&format!("fn encode(entity: &{model}) -> CrudResult<Value> {{ let value=serde_json::to_value(entity)?; {validation} Ok(value) }}\n");
    match schema {
        RecordSchema::Chroma { .. } => {
            code += &format!(
                r#"
fn path<'a>(tenant: &'a str, database: &'a str, collection_id: &'a str, operation: &'a str) -> [&'a str;9] {{ ["api","v2","tenants",tenant,"databases",database,"collections",collection_id,operation] }}
pub async fn create(client:&HttpClient, tenant:&str, database:&str, collection_id:&str, entity:&{model}) -> CrudResult<()> {{ write(client,tenant,database,collection_id,entity,"add").await }}
pub async fn update(client:&HttpClient, tenant:&str, database:&str, collection_id:&str, entity:&{model}) -> CrudResult<()> {{ write(client,tenant,database,collection_id,entity,"update").await }}
async fn write(client:&HttpClient, tenant:&str, database:&str, collection_id:&str, entity:&{model},operation:&str) -> CrudResult<()> {{ let value=encode(entity)?; let mut body=json!({{"ids":[value["id"]]}}); for (field,wire) in [("embedding","embeddings"),("document","documents"),("metadata","metadatas")] {{if let Some(value)=value.get(field).filter(|v|!v.is_null()){{body[wire]=json!([value]);}}}} client.call("POST",&path(tenant,database,collection_id,operation),&[],Some(body),false).await?; Ok(()) }}
pub async fn get(client:&HttpClient, tenant:&str, database:&str, collection_id:&str, id:&str) -> CrudResult<Option<{model}>> {{ let data=client.call("POST",&path(tenant,database,collection_id,"get"),&[],Some(json!({{"ids":[id],"include":["embeddings","documents","metadatas"]}})),false).await?; super::__orm_http::chroma_rows(data)?.into_iter().next().map(serde_json::from_value).transpose().map_err(Into::into) }}
pub async fn list(client:&HttpClient, tenant:&str, database:&str, collection_id:&str, limit:usize, offset:usize) -> CrudResult<Vec<{model}>> {{ let limit=super::__orm_http::limit(limit)?; let data=client.call("POST",&path(tenant,database,collection_id,"get"),&[],Some(json!({{"limit":limit,"offset":offset,"include":["embeddings","documents","metadatas"]}})),false).await?; super::__orm_http::chroma_rows(data)?.into_iter().map(|row|serde_json::from_value(row).map_err(Into::into)).collect() }}
pub async fn delete(client:&HttpClient, tenant:&str, database:&str, collection_id:&str, id:&str) -> CrudResult<()> {{ client.call("POST",&path(tenant,database,collection_id,"delete"),&[],Some(json!({{"ids":[id]}})),false).await?;Ok(()) }}
"#
            );
        }
        RecordSchema::Qdrant { .. } => {
            code += &format!(
                r#"
/// Upsert inserts or replaces one point, including its vectors and payload.
pub async fn upsert(client:&HttpClient, entity:&{model}) -> CrudResult<()> {{ let point=encode(entity)?; client.call("PUT",&["collections",{name},"points"],&[("wait","true".into())],Some(json!({{"points":[point]}})),false).await?;Ok(()) }}
pub async fn get(client:&HttpClient, id:&super::__orm_model_types::PointId) -> CrudResult<Option<{model}>> {{ let data=client.call("POST",&["collections",{name},"points"],&[],Some(json!({{"ids":[id],"with_payload":true,"with_vector":true}})),false).await?; data["result"].as_array().ok_or("missing points")?.first().cloned().map(serde_json::from_value).transpose().map_err(Into::into) }}
pub async fn list(client:&HttpClient, limit:usize, offset:Option<&super::__orm_model_types::PointId>) -> CrudResult<Vec<{model}>> {{ let limit=super::__orm_http::limit(limit)?; let mut body=json!({{"limit":limit,"with_payload":true,"with_vector":true}});if let Some(offset)=offset{{body["offset"]=serde_json::to_value(offset)?;}} let data=client.call("POST",&["collections",{name},"points","scroll"],&[],Some(body),false).await?; serde_json::from_value(data["result"]["points"].clone()).map_err(Into::into) }}
pub async fn delete(client:&HttpClient,id:&super::__orm_model_types::PointId) -> CrudResult<()> {{ client.call("POST",&["collections",{name},"points","delete"],&[("wait","true".into())],Some(json!({{"points":[id]}})),false).await?;Ok(()) }}
"#
            );
        }
        RecordSchema::Weaviate { .. } => {
            code += &format!(
                r#"
pub async fn create(client:&HttpClient,id:&uuid::Uuid,entity:&{model}) -> CrudResult<()> {{ let properties=encode(entity)?;client.call("POST",&["v1","objects"],&[],Some(json!({{"class":{name},"id":id,"properties":properties}})),false).await?;Ok(()) }}
pub async fn update(client:&HttpClient,id:&uuid::Uuid,entity:&{model}) -> CrudResult<()> {{ let properties=encode(entity)?;client.call("PUT",&["v1","objects",{name},&id.to_string()],&[],Some(json!({{"class":{name},"id":id,"properties":properties}})),false).await?;Ok(()) }}
pub async fn get(client:&HttpClient,id:&uuid::Uuid) -> CrudResult<Option<{model}>> {{ let data=client.call("GET",&["v1","objects",{name},&id.to_string()],&[],None,true).await?;if data.is_null(){{Ok(None)}}else{{serde_json::from_value(data["properties"].clone()).map(Some).map_err(Into::into)}} }}
pub async fn list(client:&HttpClient,limit:usize,offset:usize) -> CrudResult<Vec<{model}>> {{ let limit=super::__orm_http::limit(limit)?;let data=client.call("GET",&["v1","objects"],&[("class",{name}.into()),("limit",limit.to_string()),("offset",offset.to_string())],None,false).await?;data["objects"].as_array().ok_or("missing objects")?.iter().map(|object|serde_json::from_value(object["properties"].clone()).map_err(Into::into)).collect() }}
pub async fn delete(client:&HttpClient,id:&uuid::Uuid) -> CrudResult<()> {{client.call("DELETE",&["v1","objects",{name},&id.to_string()],&[],None,false).await?;Ok(())}}
"#
            );
        }
        RecordSchema::Pinecone { fields, .. } => {
            if fields.is_some() {
                code += &format!(
                    r#"
/// Uses the index's data-plane origin; namespace is explicit. Upsert replaces existing documents.
pub async fn upsert(client:&HttpClient,namespace:&str,entity:&{model}) -> CrudResult<()> {{let value=encode(entity)?;client.call("POST",&["namespaces",namespace,"documents","upsert"],&[],Some(json!({{"documents":[value]}})),false).await?;Ok(())}}
pub async fn get(client:&HttpClient,namespace:&str,id:&str) -> CrudResult<Option<{model}>> {{let data=client.call("POST",&["namespaces",namespace,"documents","fetch"],&[],Some(json!({{"ids":[id]}})),false).await?;data["documents"].get(id).cloned().map(serde_json::from_value).transpose().map_err(Into::into)}}
pub async fn list(client:&HttpClient,namespace:&str,limit:usize,pagination_token:Option<&str>) -> CrudResult<Value> {{let limit=super::__orm_http::limit(limit)?;let mut body=json!({{"limit":limit}});if let Some(token)=pagination_token{{body["pagination_token"]=json!(token);}}client.call("POST",&["namespaces",namespace,"documents","list"],&[],Some(body),false).await}}
pub async fn delete(client:&HttpClient,namespace:&str,id:&str) -> CrudResult<()> {{client.call("POST",&["namespaces",namespace,"documents","delete"],&[],Some(json!({{"ids":[id]}})),false).await?;Ok(())}}
"#
                );
            } else {
                code += &format!(
                    r#"
pub async fn upsert(client:&HttpClient,namespace:&str,entity:&{model}) -> CrudResult<()> {{let value=encode(entity)?;client.call("POST",&["vectors","upsert"],&[],Some(json!({{"namespace":namespace,"vectors":[value]}})),false).await?;Ok(())}}
pub async fn get(client:&HttpClient,namespace:&str,id:&str) -> CrudResult<Option<{model}>> {{let data=client.call("GET",&["vectors","fetch"],&[("namespace",namespace.into()),("ids",id.into())],None,false).await?;data["vectors"].get(id).cloned().map(serde_json::from_value).transpose().map_err(Into::into)}}
pub async fn list(client:&HttpClient,namespace:&str,limit:usize,pagination_token:Option<&str>) -> CrudResult<Value> {{let limit=super::__orm_http::limit(limit)?;let mut query=vec![("namespace",namespace.into()),("limit",limit.to_string())];if let Some(token)=pagination_token{{query.push(("paginationToken",token.into()));}}client.call("GET",&["vectors","list"],&query,None,false).await}}
pub async fn delete(client:&HttpClient,namespace:&str,id:&str) -> CrudResult<()> {{client.call("POST",&["vectors","delete"],&[],Some(json!({{"namespace":namespace,"ids":[id]}})),false).await?;Ok(())}}
"#
                );
            }
        }
        RecordSchema::Milvus {
            fields, auto_id, ..
        } => {
            if *auto_id {
                return Err(invalid("Milvus auto-ID CRUD needs an explicit insert/update policy; use models-only generation"));
            }
            let key = fields.iter().find(|f| f.primary_key).ok_or_else(|| {
                invalid("Milvus primary-key metadata is absent; Refresh before generating CRUD")
            })?;
            let id_type = milvus_type(&key.data_type, None)?;
            if !["i64", "String"].contains(&id_type.as_str()) {
                return Err(invalid("Milvus CRUD primary key must be Int64 or VarChar"));
            }
            for f in fields {
                if [
                    "BinaryVector",
                    "Float16Vector",
                    "BFloat16Vector",
                    "Int8Vector",
                ]
                .contains(&f.data_type.as_str())
                {
                    return Err(invalid("Milvus binary/half/int8 CRUD codecs are not implemented; use models-only generation"));
                }
            }
            if key.name.is_empty()
                || key.name.starts_with(|c: char| c.is_ascii_digit())
                || !key
                    .name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                return Err(invalid("Milvus primary-key identifier is unsupported"));
            }
            let key_name = format!("{:?}", key.name);
            let database = format!("{:?}", request.schema);
            code += &format!(
                r#"
pub async fn create(client:&HttpClient,entity:&{model}) -> CrudResult<Value> {{let value=encode(entity)?;client.call("POST",&["v2","vectordb","entities","insert"],&[],Some(json!({{"dbName":{database},"collectionName":{name},"data":[value]}})),false).await}}
/// Full-record upsert. Use collections with manual primary keys; auto-ID schemas require a dedicated update policy.
pub async fn upsert(client:&HttpClient,entity:&{model}) -> CrudResult<Value> {{let value=encode(entity)?;client.call("POST",&["v2","vectordb","entities","upsert"],&[],Some(json!({{"dbName":{database},"collectionName":{name},"data":[value]}})),false).await}}
pub async fn get(client:&HttpClient,id:&{id_type}) -> CrudResult<Option<{model}>> {{let data=client.call("POST",&["v2","vectordb","entities","get"],&[],Some(json!({{"dbName":{database},"collectionName":{name},"id":[id],"outputFields":["*"]}})),false).await?;data["data"].as_array().ok_or("missing entities")?.first().cloned().map(serde_json::from_value).transpose().map_err(Into::into)}}
pub async fn list(client:&HttpClient,limit:usize,offset:usize) -> CrudResult<Vec<{model}>> {{let limit=super::__orm_http::limit(limit)?;let data=client.call("POST",&["v2","vectordb","entities","query"],&[],Some(json!({{"dbName":{database},"collectionName":{name},"filter":"","limit":limit,"offset":offset,"outputFields":["*"]}})),false).await?;serde_json::from_value(data["data"].clone()).map_err(Into::into)}}
pub async fn delete(client:&HttpClient,id:&{id_type}) -> CrudResult<()> {{client.call("POST",&["v2","vectordb","entities","delete"],&[],Some(json!({{"dbName":{database},"collectionName":{name},"filter":format!("{{}} in [{{}}]",{key_name},serde_json::to_string(id)?)}})),false).await?;Ok(())}}
"#
            );
        }
    }
    Ok(code)
}
fn validation(schema: &RecordSchema) -> Result<String, OrmError> {
    let mut code = String::new();
    let dense = |path: &str, dimension: Option<u32>, multi: bool| {
        format!("if let Some(vector)=value.pointer({path:?}).filter(|v|!v.is_null()) {{super::__orm_http::dense(vector,{}, {multi})?;}}\n",dimension.map(|n|format!("Some({n})")).unwrap_or("None".into()))
    };
    let sparse = |path: &str| {
        format!("if let Some(vector)=value.pointer({path:?}).filter(|v|!v.is_null()) {{super::__orm_http::sparse(vector)?;}}\n")
    };
    let escape = |s: &str| s.replace('~', "~0").replace('/', "~1");
    match schema {
        RecordSchema::Chroma { dimension } => code += &dense("/embedding", *dimension, false),
        RecordSchema::Pinecone {
            fields, dimension, ..
        } => {
            if let Some(fields) = fields {
                for (name, f) in fields {
                    let path = format!("/{}", escape(name));
                    match f.data_type.as_str() {
                        "dense_vector" => code += &dense(&path, f.dimension, false),
                        "sparse_vector" => code += &sparse(&path),
                        _ => (),
                    }
                }
            } else {
                code += &dense("/values", *dimension, false);
                code += &sparse("/sparse_values");
            }
        }
        RecordSchema::Qdrant {
            single,
            vectors,
            sparse: names,
        } => {
            for (name, v) in vectors {
                code += &dense(
                    &if *single {
                        "/vector".into()
                    } else {
                        format!("/vector/{}", escape(name))
                    },
                    Some(v.dimension),
                    v.multi,
                );
            }
            for name in names {
                code += &sparse(&format!("/vector/{}", escape(name)));
            }
        }
        RecordSchema::Milvus { fields, .. } => {
            for f in fields {
                if f.data_type == "SparseFloatVector" {
                    let path = format!("/{}", escape(&f.name));
                    code+=&format!("if let Some(vector)=value.pointer({path:?}).filter(|v|!v.is_null()) {{if vector.as_object().ok_or(\"sparse vector must be a map\")?.values().any(|v|v.as_f64().is_none_or(|n|!n.is_finite())) {{return Err(\"invalid sparse values\".into());}}}}\n");
                }
                if f.data_type == "FloatVector" {
                    code += &dense(&format!("/{}", escape(&f.name)), f.dimension, false);
                }
            }
        }
        _ => (),
    }
    Ok(code)
}
