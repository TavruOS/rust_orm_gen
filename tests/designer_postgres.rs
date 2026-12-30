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

#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL"]
async fn inspector_retains_deferrable_keys_and_marks_reference_eligibility() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let task = tokio::spawn(connection);
    client.batch_execute("CREATE SCHEMA designer_key_fixture; CREATE TABLE designer_key_fixture.keys(id bigint PRIMARY KEY DEFERRABLE, deferred_unique bigint UNIQUE DEFERRABLE, immediate_unique bigint UNIQUE); CREATE TABLE designer_key_fixture.immediate_pk(id bigint PRIMARY KEY);").await.unwrap();
    let doc = rust_orm_gen::designer::inspect(&mut client, "designer_key_fixture")
        .await
        .unwrap();
    let json = serde_json::to_value(doc).unwrap();
    let keys = json["catalog"]["keys"].as_array().unwrap();
    assert_eq!(keys.len(), 4, "deferrable keys remain in the catalog");
    for (name, referenceable) in [
        ("keys_pkey", false),
        ("keys_deferred_unique_key", false),
        ("keys_immediate_unique_key", true),
        ("immediate_pk_pkey", true),
    ] {
        let key = keys.iter().find(|key| key["name"] == name).unwrap();
        assert_eq!(key["referenceable"], referenceable, "{name}");
    }
    client
        .batch_execute("DROP SCHEMA designer_key_fixture CASCADE")
        .await
        .unwrap();
    task.abort();
}

#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL"]
async fn data_preview_is_bounded_ordered_quoted_and_distinct_from_catalog() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let task = tokio::spawn(connection);
    client.batch_execute("CREATE SCHEMA preview_fixture; CREATE TABLE preview_fixture.\"odd\"\";name\"(id integer PRIMARY KEY, note text, absent text); INSERT INTO preview_fixture.\"odd\"\";name\" SELECT x,repeat('x',2000),NULL FROM generate_series(20,1,-1) x;").await.unwrap();
    let preview = rust_orm_gen::designer::sample(&mut client, "preview_fixture", "odd\";name")
        .await
        .unwrap();
    assert_eq!(preview["rows"].as_array().unwrap().len(), 10);
    assert_eq!(preview["rows"][0][0], "1");
    assert_eq!(preview["rows"][0][1].as_str().unwrap().len(), 1000);
    assert!(preview["rows"][0][2].is_null());
    assert!(
        rust_orm_gen::designer::sample(&mut client, "preview_fixture", "missing")
            .await
            .is_err()
    );
    let workspace = std::env::temp_dir().join(format!("orm-sample-check-{}", std::process::id()));
    std::fs::create_dir_all(&workspace).unwrap();
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
        .args([
            "sample",
            "--schema",
            "preview_fixture",
            "--table",
            "odd\";name",
        ])
        .env("DATABASE_URL", &url)
        .current_dir(&workspace)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap(),
        preview
    );
    assert_eq!(
        std::fs::read_dir(&workspace).unwrap().count(),
        0,
        "sampling must not generate files"
    );
    std::fs::remove_dir(&workspace).unwrap();
    assert_eq!(
        client
            .query_one("SELECT count(*) FROM preview_fixture.\"odd\"\";name\"", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        20
    );
    client
        .batch_execute("DROP SCHEMA preview_fixture CASCADE")
        .await
        .unwrap();
    drop(client);
    task.await.unwrap().unwrap();
}

#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL"]
async fn bounded_query_filters_sorts_and_rejects_untrusted_identifiers() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let task = tokio::spawn(connection);
    client.batch_execute("CREATE SCHEMA query_fixture; CREATE TABLE query_fixture.items(id bigint PRIMARY KEY, note text); INSERT INTO query_fixture.items SELECT n,'preview' FROM generate_series(1,15) n;").await.unwrap();
    let base = serde_json::json!({"schema":"query_fixture","table":"items","columns":["id","note"],"limit":3,"orderBy":"id","descending":true,"filter":{"column":"note","operator":"contains","value":"preview"}});
    let result =
        rust_orm_gen::designer::query(&mut client, serde_json::from_value(base.clone()).unwrap())
            .await
            .unwrap();
    assert_eq!(result["rows"].as_array().unwrap().len(), 3);
    assert_eq!(result["rows"][0][0], "15");
    let mut injection = base.clone();
    injection["filter"]["value"] = serde_json::json!("' OR 1=1; --");
    assert!(
        rust_orm_gen::designer::query(&mut client, serde_json::from_value(injection).unwrap())
            .await
            .unwrap()["rows"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    for patch in [
        serde_json::json!({"columns":["note; DROP TABLE items"]}),
        serde_json::json!({"limit":101}),
        serde_json::json!({"filter":{"column":"note","operator":"DELETE","value":""}}),
    ] {
        let mut request = base.clone();
        for (key, value) in patch.as_object().unwrap() {
            request[key] = value.clone();
        }
        assert!(rust_orm_gen::designer::query(
            &mut client,
            serde_json::from_value(request).unwrap()
        )
        .await
        .is_err());
    }
    let file = std::env::temp_dir().join(format!("orm-query-test-{}.json", std::process::id()));
    std::fs::write(&file, serde_json::to_vec(&base).unwrap()).unwrap();
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
        .args(["query", "--request", file.to_str().unwrap()])
        .env("DATABASE_URL", &url)
        .output()
        .unwrap();
    std::fs::remove_file(file).unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap()["rows"][0][0],
        "15"
    );
    assert_eq!(
        client
            .query_one("SELECT count(*) FROM query_fixture.items", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        15
    );
    drop(client);
    task.await.unwrap().unwrap();
}
