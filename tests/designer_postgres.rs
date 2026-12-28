#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL"]
async fn inspector_preserves_catalog_and_never_reads_application_rows() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let task = tokio::spawn(connection);
    client.batch_execute("CREATE SCHEMA designer_fixture; CREATE TABLE designer_fixture.accounts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, duration interval, name text DEFAULT 'secret default'); CREATE TABLE designer_fixture.orders(id bigint PRIMARY KEY, account_id bigint REFERENCES designer_fixture.accounts(id)); CREATE TABLE designer_fixture.empty(); INSERT INTO designer_fixture.accounts(duration,name) VALUES('1 day','row-secret-not-metadata');").await.unwrap();
    let doc = rust_orm_gen::designer::inspect(&mut client, "designer_fixture")
        .await
        .unwrap();
    let json = serde_json::to_value(doc).unwrap();
    assert_eq!(json["formatVersion"], 1);
    assert_eq!(json["tables"].as_array().unwrap().len(), 3);
    assert_eq!(json["tables"][0]["columns"][1]["dataType"], "interval");
    assert_eq!(json["tables"][1]["columns"].as_array().unwrap().len(), 0);
    assert_eq!(
        json["catalog"]["relationships"][0]["columns"][0]["to"],
        "id"
    );
    assert!(!json.to_string().contains("row-secret-not-metadata"));
    assert!(
        rust_orm_gen::designer::inspect(&mut client, "missing_designer")
            .await
            .is_err()
    );
    assert!(rust_orm_gen::designer::inspect(&mut client, "")
        .await
        .is_err());
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
        .args(["inspect", "--schema", "designer_fixture"])
        .env("DATABASE_URL", &url)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let cli: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(cli, json);
    client
        .batch_execute("DROP SCHEMA designer_fixture CASCADE")
        .await
        .unwrap();
    task.abort();
}
