use rust_orm_gen::context::{DbContext, GenerateOptions};
#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL and Cargo"]
async fn generated_application_context_runs_in_a_downstream_project() {
    run_generated("orm_application_fixture", "CREATE TABLE orm_application_fixture.items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,name text UNIQUE NOT NULL,note text); CREATE TABLE orm_application_fixture.orders(tenant integer,number bigint,item_id bigint NOT NULL REFERENCES orm_application_fixture.items(id),PRIMARY KEY(tenant,number)); CREATE TABLE orm_application_fixture.\"AppContext\"(id bigint PRIMARY KEY); CREATE TABLE orm_application_fixture.\"Repository\"(id bigint PRIMARY KEY); CREATE TABLE orm_application_fixture.query(id bigint PRIMARY KEY);", include_str!("fixtures/application-postgres.rs")).await;
}
#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL and Cargo"]
async fn generated_tracked_context_transactions_and_concurrency() {
    run_generated("orm_tracking_fixture", r#"
CREATE TABLE orm_tracking_fixture.items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,name text UNIQUE NOT NULL,note text);
CREATE TABLE orm_tracking_fixture.orders(tenant integer,number bigint,item_id bigint NOT NULL REFERENCES orm_tracking_fixture.items(id),PRIMARY KEY(tenant,number));
CREATE TABLE orm_tracking_fixture.generated(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,name text NOT NULL,label text GENERATED ALWAYS AS (upper(name)) STORED, note text DEFAULT 'server default');
CREATE TABLE orm_tracking_fixture.floats(id integer PRIMARY KEY,value double precision,"values" real[]);
CREATE TABLE orm_tracking_fixture.key_only(id integer PRIMARY KEY);
CREATE TABLE orm_tracking_fixture.no_key(label text);
CREATE TABLE orm_tracking_fixture.schema_drift(id integer PRIMARY KEY,name text NOT NULL);
CREATE TABLE orm_tracking_fixture.slow(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,name text NOT NULL);
CREATE FUNCTION orm_tracking_fixture.wait_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$;
CREATE TRIGGER wait_write BEFORE INSERT ON orm_tracking_fixture.slow FOR EACH ROW EXECUTE FUNCTION orm_tracking_fixture.wait_write();
CREATE TABLE orm_tracking_fixture.commit_wait(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,name text NOT NULL);
CREATE CONSTRAINT TRIGGER wait_commit AFTER INSERT ON orm_tracking_fixture.commit_wait DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orm_tracking_fixture.wait_write();
CREATE TABLE orm_tracking_fixture."TrackedContext"(id integer PRIMARY KEY);
"#, include_str!("fixtures/tracked-postgres.rs")).await;
}
async fn run_generated(schema: &str, ddl: &str, fixture: &str) {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let driver = tokio::spawn(connection);
    client
        .batch_execute(&format!("CREATE SCHEMA {schema};{ddl}"))
        .await
        .unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let dir = std::env::temp_dir().join(format!("orm-application-{schema}-{}", std::process::id()));
    let output = dir.join("src/db");
    let generated = DbContext::new(&url)
        .await
        .unwrap()
        .generate(
            &output,
            &GenerateOptions {
                schema: schema.into(),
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
        std::fs::write(dir.join("src/main.rs"), fixture).unwrap();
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
        .batch_execute(&format!("DROP SCHEMA {schema} CASCADE"))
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
