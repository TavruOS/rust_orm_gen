use rust_orm_gen::{
    design_migrations::{self as migrations, Request},
    designer::{self, DesignerSchema},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio_postgres::{Client, NoTls};

async fn connect(url: &str) -> Client {
    let (client, connection) = tokio_postgres::connect(url, NoTls).await.unwrap();
    tokio::spawn(async move {
        connection.await.unwrap();
    });
    client
}
fn request(id: &str, schema: &str, baseline: Option<DesignerSchema>, extra: Value) -> Request {
    let mut tables = baseline
        .as_ref()
        .map(|b| serde_json::to_value(&b.tables).unwrap())
        .unwrap_or(json!([]));
    if let Some(column) = extra.get("column") {
        tables[0]["columns"]
            .as_array_mut()
            .unwrap()
            .push(column.clone());
    }
    if let Some(table) = extra.get("table") {
        tables.as_array_mut().unwrap().push(table.clone());
    }
    serde_json::from_value(json!({"formatVersion":1,"id":id,"projectId":"designer-fixture","schema":schema,"baseline":baseline,"tables":tables})).unwrap()
}
fn new_table(name: &str) -> Value {
    json!({"name":name,"draft":true,"columns":[{"name":"id","dataType":"bigint","nullable":false,"identity":true,"primaryKey":true},{"name":"label","dataType":"text","nullable":true}]})
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL pointing to an isolated disposable PostgreSQL database"]
async fn additive_loop_is_atomic_idempotent_and_drift_checked() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let mut client = connect(&url).await;
    assert!(designer::inspect_optional(&mut client, "designer_additive")
        .await
        .unwrap()
        .is_none());
    assert!(
        migrations::history(&mut client, "designer-fixture", "designer_additive")
            .await
            .unwrap()
            .is_empty()
    );
    let absent: Option<u32> = client
        .query_one("SELECT to_regnamespace('_rust_orm_designer')::oid", &[])
        .await
        .unwrap()
        .get(0);
    assert!(absent.is_none(), "history never initializes bookkeeping");

    // Both namespace creation and a preceding valid table must roll back on later DDL failure.
    let mut bad = request(
        "bad",
        "designer_additive",
        None,
        json!({"table":new_table("a_valid")}),
    );
    bad.tables.push(serde_json::from_value(json!({"name":"z_bad","draft":true,"columns":[{"name":"value","dataType":"integer","nullable":true,"default":"'not-an-integer'"}]})).unwrap());
    let bad_plan = migrations::plan(&mut client, bad).await.unwrap();
    assert!(
        migrations::apply(&mut client, &bad_plan, &bad_plan.checksum)
            .await
            .is_err()
    );
    assert!(designer::inspect_optional(&mut client, "designer_additive")
        .await
        .unwrap()
        .is_none());
    let absent: Option<u32> = client
        .query_one("SELECT to_regnamespace('_rust_orm_designer')::oid", &[])
        .await
        .unwrap()
        .get(0);
    assert!(
        absent.is_none(),
        "failed DDL does not create ledger outside its transaction"
    );

    let first = migrations::plan(
        &mut client,
        request(
            "first",
            "designer_additive",
            None,
            json!({"table":new_table("records")}),
        ),
    )
    .await
    .unwrap();
    assert!(
        designer::inspect_optional(&mut client, "designer_additive")
            .await
            .unwrap()
            .is_none(),
        "planning is read-only"
    );
    assert!(
        migrations::history_for_plan(&mut client, &first, &first.checksum)
            .await
            .unwrap()
            .is_empty()
    );
    let absent: Option<u32> = client
        .query_one("SELECT to_regnamespace('_rust_orm_designer')::oid", &[])
        .await
        .unwrap()
        .get(0);
    assert!(
        absent.is_none(),
        "bound history is read-only before the first apply"
    );
    assert!(migrations::history_for_plan(&mut client, &first, "wrong")
        .await
        .is_err());
    for change in ["database", "oid", "server"] {
        let mut wrong_target = first.clone();
        match change {
            "database" => wrong_target.target.database = "another_database".into(),
            "oid" => wrong_target.target.database_oid = "0".into(),
            _ => wrong_target.target.server_port = Some(1),
        }
        wrong_target.checksum.clear();
        wrong_target.checksum = Sha256::digest(serde_json::to_vec(&wrong_target).unwrap())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let error =
            migrations::history_for_plan(&mut client, &wrong_target, &wrong_target.checksum)
                .await
                .unwrap_err();
        assert!(error.to_string().contains("target differs"), "{error}");
    }
    let mut altered = first.clone();
    altered.sql += "COMMIT;";
    assert!(
        migrations::history_for_plan(&mut client, &altered, &first.checksum)
            .await
            .is_err()
    );
    assert!(migrations::apply(&mut client, &altered, &first.checksum)
        .await
        .is_err());
    assert!(migrations::apply(&mut client, &first, "wrong")
        .await
        .is_err());
    let applied = migrations::apply(&mut client, &first, &first.checksum)
        .await
        .unwrap();
    assert_eq!(applied.status, "applied");
    assert!(applied.refresh_error.is_none());
    assert_eq!(
        migrations::apply(&mut client, &first, &first.checksum)
            .await
            .unwrap()
            .status,
        "alreadyApplied"
    );
    let base = applied.snapshot.unwrap();
    let history = migrations::history(&mut client, "designer-fixture", "designer_additive")
        .await
        .unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].checksum, first.checksum);
    let reused_id = migrations::plan(
        &mut client,
        request(
            "first",
            "designer_additive",
            Some(base.clone()),
            json!({"column":{"name":"changed","dataType":"text","nullable":true,"draft":true}}),
        ),
    )
    .await
    .unwrap();
    assert!(
        migrations::apply(&mut client, &reused_id, &reused_id.checksum)
            .await
            .is_err(),
        "applied IDs cannot be reused with different contents"
    );

    for unsafe_column in [
        json!({"name":"required","dataType":"text","nullable":false,"draft":true}),
        json!({"name":"defaulted","dataType":"text","nullable":true,"default":"now()","draft":true}),
        json!({"name":"sequence","dataType":"bigint","nullable":false,"identity":true,"draft":true}),
    ] {
        assert!(migrations::plan(
            &mut client,
            request(
                "unsafe",
                "designer_additive",
                Some(base.clone()),
                json!({"column":unsafe_column})
            )
        )
        .await
        .is_err());
    }
    let mut removed = request("remove", "designer_additive", Some(base.clone()), json!({}));
    removed.tables.clear();
    assert!(migrations::plan(&mut client, removed).await.is_err());
    let mut changed = request("change", "designer_additive", Some(base.clone()), json!({}));
    changed.tables[0].columns[1].data_type = "integer".into();
    assert!(migrations::plan(&mut client, changed).await.is_err());
    let add = migrations::plan(
        &mut client,
        request(
            "add",
            "designer_additive",
            Some(base.clone()),
            json!({"column":{"name":"note","dataType":"text","nullable":true,"draft":true}}),
        ),
    )
    .await
    .unwrap();
    client
        .batch_execute("ALTER TABLE designer_additive.records ADD COLUMN external_change integer")
        .await
        .unwrap();
    assert!(migrations::apply(&mut client, &add, &add.checksum)
        .await
        .is_err());
    assert!(migrations::plan(
        &mut client,
        request(
            "stale",
            "designer_additive",
            Some(base),
            json!({"table":new_table("other")})
        )
    )
    .await
    .is_err());
    assert_eq!(
        migrations::history(&mut client, "designer-fixture", "designer_additive")
            .await
            .unwrap()
            .len(),
        1
    );

    let base = designer::inspect(&mut client, "designer_additive")
        .await
        .unwrap();
    let mut child = new_table("children");
    child["columns"].as_array_mut().unwrap().push(json!({"name":"record_id","dataType":"bigint","nullable":true,"reference":{"table":"records","column":"id"}}));
    let concurrent = migrations::plan(
        &mut client,
        request(
            "concurrent",
            "designer_additive",
            Some(base),
            json!({"table":child}),
        ),
    )
    .await
    .unwrap();
    let mut left = connect(&url).await;
    let mut right = connect(&url).await;
    let (left, right) = tokio::join!(
        migrations::apply(&mut left, &concurrent, &concurrent.checksum),
        migrations::apply(&mut right, &concurrent, &concurrent.checksum)
    );
    let mut statuses = [left.unwrap().status, right.unwrap().status];
    statuses.sort();
    assert_eq!(statuses, ["alreadyApplied", "applied"]);
    let refreshed = designer::inspect(&mut client, "designer_additive")
        .await
        .unwrap();
    assert_eq!(refreshed.tables.len(), 2);
    assert_eq!(refreshed.catalog.relationships.len(), 1);
    assert_eq!(
        migrations::history(&mut client, "designer-fixture", "designer_additive")
            .await
            .unwrap()
            .len(),
        2
    );

    client
        .batch_execute("CREATE SCHEMA designer_empty")
        .await
        .unwrap();
    let empty = migrations::plan(
        &mut client,
        request(
            "empty",
            "designer_empty",
            None,
            json!({"table":new_table("records")}),
        ),
    )
    .await
    .unwrap();
    assert!(empty.baseline.is_some());
    assert!(!empty.operations.iter().any(|o| o.kind == "createSchema"));
    migrations::apply(&mut client, &empty, &empty.checksum)
        .await
        .unwrap();
    let mut wrong_target = first.clone();
    wrong_target.target.database = "somewhere_else".into();
    assert!(
        migrations::apply(&mut client, &wrong_target, &first.checksum)
            .await
            .is_err()
    );

    client.batch_execute("CREATE SCHEMA designer_deferred; CREATE TABLE designer_deferred.parent(id bigint UNIQUE DEFERRABLE)").await.unwrap();
    let deferred_base = designer::inspect(&mut client, "designer_deferred")
        .await
        .unwrap();
    let mut child = new_table("child");
    child["columns"].as_array_mut().unwrap().push(json!({"name":"parent_id","dataType":"bigint","nullable":true,"reference":{"table":"parent","column":"id"}}));
    assert!(migrations::plan(
        &mut client,
        request(
            "deferred",
            "designer_deferred",
            Some(deferred_base),
            json!({"table":child})
        )
    )
    .await
    .is_err());

    // Exercise the real CLI file protocol and null inspection, without using application credentials.
    let path =
        std::env::temp_dir().join(format!("orm-designer-request-{}.json", std::process::id()));
    std::fs::write(
        &path,
        serde_json::to_vec(&request(
            "cli",
            "designer_cli",
            None,
            json!({"table":new_table("records")}),
        ))
        .unwrap(),
    )
    .unwrap();
    let cli = env!("CARGO_BIN_EXE_rust_orm_gen");
    let out = std::process::Command::new(cli)
        .args(["inspect", "--schema", "designer_cli", "--allow-missing"])
        .env("DATABASE_URL", &url)
        .output()
        .unwrap();
    assert!(out.status.success());
    assert_eq!(String::from_utf8(out.stdout).unwrap().trim(), "null");
    let out = std::process::Command::new(cli)
        .args(["plan", "--request", path.to_str().unwrap()])
        .env("DATABASE_URL", &url)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let cli_plan: migrations::Plan = serde_json::from_slice(&out.stdout).unwrap();
    std::fs::write(&path, &out.stdout).unwrap();
    let out = std::process::Command::new(cli)
        .args([
            "apply",
            "--plan",
            path.to_str().unwrap(),
            "--expected-checksum",
            &cli_plan.checksum,
        ])
        .env("DATABASE_URL", &url)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let response: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(response["status"], "applied");
    let out = std::process::Command::new(cli)
        .args([
            "history",
            "--plan",
            path.to_str().unwrap(),
            "--expected-checksum",
            &cli_plan.checksum,
        ])
        .env("DATABASE_URL", &url)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let history: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 1);
    assert_eq!(history[0]["id"], cli_plan.id);
    // Simulate a successful commit followed by a denied catalog refresh.
    client.batch_execute("CREATE ROLE designer_refresh LOGIN PASSWORD 'fixture-refresh-only'; CREATE SCHEMA designer_refresh_schema; GRANT USAGE,CREATE ON SCHEMA designer_refresh_schema,_rust_orm_designer TO designer_refresh; GRANT SELECT,INSERT ON _rust_orm_designer.migrations TO designer_refresh; CREATE FUNCTION public.designer_revoke_usage() RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN IF session_user='designer_refresh' AND EXISTS(SELECT 1 FROM pg_event_trigger_ddl_commands() WHERE schema_name='designer_refresh_schema' AND object_type='table') THEN REVOKE USAGE ON SCHEMA designer_refresh_schema FROM designer_refresh; END IF; END $$; CREATE EVENT TRIGGER designer_revoke_usage ON ddl_command_end WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION public.designer_revoke_usage()").await.unwrap();
    let database: String = client
        .query_one("SELECT current_database()", &[])
        .await
        .unwrap()
        .get(0);
    client
        .batch_execute(&format!(
            "GRANT CREATE ON DATABASE \"{}\" TO designer_refresh",
            database.replace('"', "\"\"")
        ))
        .await
        .unwrap();
    let mut config: tokio_postgres::Config = url.parse().unwrap();
    config
        .user("designer_refresh")
        .password("fixture-refresh-only");
    let (mut limited, connection) = config.connect(NoTls).await.unwrap();
    let connection_task = tokio::spawn(connection);
    let refresh_plan = migrations::plan(
        &mut limited,
        request(
            "refresh",
            "designer_refresh_schema",
            None,
            json!({"table":new_table("records")}),
        ),
    )
    .await
    .unwrap();
    let refresh_result = migrations::apply(&mut limited, &refresh_plan, &refresh_plan.checksum)
        .await
        .unwrap();
    assert_eq!(refresh_result.status, "applied");
    assert!(refresh_result.snapshot.is_none());
    assert!(refresh_result.refresh_error.is_some());
    assert_eq!(
        migrations::history(&mut limited, "designer-fixture", "designer_refresh_schema")
            .await
            .unwrap()
            .len(),
        1
    );
    connection_task.abort();
    client.batch_execute("DROP EVENT TRIGGER designer_revoke_usage; DROP FUNCTION public.designer_revoke_usage(); DROP SCHEMA designer_refresh_schema CASCADE").await.unwrap();
    client
        .batch_execute("DROP OWNED BY designer_refresh; DROP ROLE designer_refresh")
        .await
        .unwrap();
    std::fs::remove_file(path).unwrap();
    client.batch_execute("DROP SCHEMA designer_deferred CASCADE; DROP SCHEMA designer_cli CASCADE; DROP SCHEMA designer_empty CASCADE; DROP SCHEMA designer_additive CASCADE; DROP SCHEMA _rust_orm_designer CASCADE").await.unwrap();
}
