//! Run against a disposable database; creates and drops public.orm_codegen_fixture.
use rust_orm_gen::context::DbContext;
#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL and cargo for generated downstream client"]
async fn generated_client_compiles_and_roundtrips() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let task = tokio::spawn(connection);
    client.batch_execute(r#"CREATE TABLE public.orm_codegen_fixture (id bigint PRIMARY KEY, "type" text, payload jsonb, token uuid, birthday date, "quoted""name" text, amount numeric(12,2) NOT NULL DEFAULT 12.34, tags text[], blobs bytea[]); CREATE TABLE public."type" (tenant integer, number bigint GENERATED ALWAYS AS IDENTITY, note text DEFAULT 'default', doubled bigint GENERATED ALWAYS AS (number*2) STORED, PRIMARY KEY(tenant,number))"#).await.unwrap();
    let dir = std::env::temp_dir().join(format!("orm-generated-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("src")).unwrap();
    for name in ["orm_codegen_fixture", "type"] {
        let table = rust_orm_gen::metadata::get_table_metadata(&client, "public", name)
            .await
            .unwrap();
        let (model, crud) = rust_orm_gen::generator::generate_table(&table).unwrap();
        let module = if name == "type" { "_type" } else { name };
        std::fs::write(dir.join(format!("src/{module}.rs")), model).unwrap();
        std::fs::write(dir.join(format!("src/{module}_crud.rs")), crud).unwrap();
    }
    let root = env!("CARGO_MANIFEST_DIR");
    let manifest = std::fs::read_to_string(format!("{root}/Cargo.toml"))
        .unwrap()
        .replace("name = \"rust_orm_gen\"", "name = \"generated_regression\"");
    std::fs::write(dir.join("Cargo.toml"), manifest).unwrap();
    std::fs::copy(format!("{root}/Cargo.lock"), dir.join("Cargo.lock")).unwrap();
    std::fs::write(dir.join("src/main.rs"), r#"
mod _type;
mod _type_crud;
mod orm_codegen_fixture;
mod orm_codegen_fixture_crud;
use orm_codegen_fixture::NewOrmCodegenFixture;
use orm_codegen_fixture_crud::*;
#[tokio::main]
async fn main() {
 let (client, connection) = tokio_postgres::connect(&std::env::var("TEST_DATABASE_URL").unwrap(), tokio_postgres::NoTls).await.unwrap();
 let task = tokio::spawn(connection);
 let entity = NewOrmCodegenFixture { id: 1, _type: None, payload: Some(serde_json::json!({"ok":true})), token: Some(uuid::Uuid::nil()), birthday: Some(chrono::NaiveDate::from_ymd_opt(2024,1,1).unwrap()), quoted_name: Some("quoted".into()), tags: Some(vec![Some("tag".into()), None]), blobs: Some(vec![Some(vec![0_u8, 255]), None]) };
 let created = create_orm_codegen_fixture(&client, &entity).await.unwrap();
 assert_eq!(created._type, None);
 assert_eq!(created.amount.to_string(), "12.34");
 assert_eq!(created.tags, entity.tags);
 assert_eq!(created.blobs, entity.blobs);
 assert_eq!(created.payload, entity.payload);
 let mut loaded = get_orm_codegen_fixture(&client, 1).await.unwrap();
 loaded._type = Some("updated".into());
 assert_eq!(update_orm_codegen_fixture(&client, &loaded).await.unwrap()._type, loaded._type);
 assert_eq!(list_orm_codegen_fixture(&client, None, None).await.unwrap().len(), 1);
 assert!(delete_orm_codegen_fixture(&client, 1).await.unwrap());
 let new_keyed = _type::NewType { tenant: 42 };
 let mut keyed = _type_crud::create_type(&client, &new_keyed).await.unwrap();
 assert_eq!(keyed.doubled, Some(keyed.number*2));
 assert_eq!(keyed.note.as_deref(), Some("default"));
 keyed.note = Some("changed".into());
 assert_eq!(_type_crud::update_type(&client, &keyed).await.unwrap().note.as_deref(), Some("changed"));
 assert_eq!(_type_crud::get_type(&client, 42, keyed.number).await.unwrap().number, keyed.number);
 assert!(_type_crud::delete_type(&client, 42, keyed.number).await.unwrap());
 task.abort();
}
"#).unwrap();
    let status = std::process::Command::new("cargo")
        .args(["run", "--offline", "--quiet", "--manifest-path"])
        .arg(dir.join("Cargo.toml"))
        .env(
            "CARGO_TARGET_DIR",
            format!("{root}/target/generated-client"),
        )
        .status()
        .unwrap();
    client
        .batch_execute("CREATE TABLE public.zzz_unsupported_codegen(amount interval)")
        .await
        .unwrap();
    let sentinel = dir.join("src/orm_codegen_fixture.rs");
    std::fs::write(&sentinel, "preserve existing output").unwrap();
    assert!(DbContext::new(&url)
        .await
        .unwrap()
        .reverse_engineer(dir.join("src").to_str().unwrap(), "a", "url")
        .await
        .is_err());
    assert_eq!(
        std::fs::read_to_string(sentinel).unwrap(),
        "preserve existing output"
    );
    client
        .batch_execute("DROP TABLE public.zzz_unsupported_codegen")
        .await
        .unwrap();
    client
        .batch_execute(r#"DROP TABLE public.orm_codegen_fixture, public."type""#)
        .await
        .unwrap();
    task.abort();
    assert!(
        status.success(),
        "generated client failed in {}",
        dir.display()
    );
    std::fs::remove_dir_all(dir).unwrap();
}
