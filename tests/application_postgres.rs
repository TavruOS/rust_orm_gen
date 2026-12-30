use rust_orm_gen::context::{DbContext, GenerateOptions};
#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL and Cargo"]
async fn generated_application_context_runs_in_a_downstream_project() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let driver = tokio::spawn(connection);
    client.batch_execute("CREATE SCHEMA orm_application_fixture; CREATE TABLE orm_application_fixture.items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,name text UNIQUE NOT NULL,note text); CREATE TABLE orm_application_fixture.orders(tenant integer,number bigint,item_id bigint NOT NULL REFERENCES orm_application_fixture.items(id),PRIMARY KEY(tenant,number)); CREATE TABLE orm_application_fixture.\"AppContext\"(id bigint PRIMARY KEY); CREATE TABLE orm_application_fixture.\"Repository\"(id bigint PRIMARY KEY); CREATE TABLE orm_application_fixture.query(id bigint PRIMARY KEY);").await.unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let dir = std::env::temp_dir().join(format!("orm-application-{}", std::process::id()));
    let output = dir.join("src/db");
    let generated = DbContext::new(&url)
        .await
        .unwrap()
        .generate(
            &output,
            &GenerateOptions {
                schema: "orm_application_fixture".into(),
                ..GenerateOptions::default()
            },
        )
        .await;
    let status = if generated.is_ok() {
        let manifest = std::fs::read_to_string(root.join("Cargo.toml"))
            .unwrap()
            .replace(
                "name = \"rust_orm_gen\"",
                "name = \"orm_application_regression\"",
            );
        std::fs::write(dir.join("Cargo.toml"), manifest).unwrap();
        std::fs::copy(root.join("Cargo.lock"), dir.join("Cargo.lock")).unwrap();
        std::fs::write(
            dir.join("src/main.rs"),
            include_str!("fixtures/application-postgres.rs"),
        )
        .unwrap();
        Some(
            std::process::Command::new("cargo")
                .args(["run", "--offline", "--quiet", "--manifest-path"])
                .arg(dir.join("Cargo.toml"))
                .env("CARGO_TARGET_DIR", root.join("target/generated-client"))
                .status()
                .unwrap(),
        )
    } else {
        None
    };
    client
        .batch_execute("DROP SCHEMA orm_application_fixture CASCADE")
        .await
        .unwrap();
    driver.abort();
    generated.unwrap();
    assert!(
        status.unwrap().success(),
        "generated application failed in {}",
        dir.display()
    );
    std::fs::remove_dir_all(dir).unwrap();
}
