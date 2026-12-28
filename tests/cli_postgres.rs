use std::path::Path;
use std::process::{Command, Output};

fn cli(url: &str, dir: &Path, extra: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
        .args(["generate", "--schema", "codegen_demo", "--output"])
        .arg(dir)
        .args(extra)
        .env("DATABASE_URL", url)
        .output()
        .unwrap()
}
fn success(output: Output) {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
#[test]
fn help_and_version_work_without_a_database() {
    let help = Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
        .arg("--help")
        .env_remove("DATABASE_URL")
        .output()
        .unwrap();
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("--ssl-root-cert"));
    let version = Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&version.stdout).contains(env!("CARGO_PKG_VERSION")));
}

#[tokio::test]
#[ignore = "requires disposable TEST_DATABASE_URL and TEST_TLS_DATABASE_URL/TEST_TLS_ROOT_CERT"]
async fn cli_generates_a_compiling_demo_and_checks_regeneration() {
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let task = tokio::spawn(connection);
    client
        .batch_execute(include_str!("../examples/schema.sql"))
        .await
        .unwrap();
    let dir = std::env::temp_dir().join(format!("orm-cli-{}", std::process::id()));
    let db = dir.join("src/db");
    success(cli(&url, &db, &[]));
    success(cli(&url, &db, &["--check"]));
    let root = env!("CARGO_MANIFEST_DIR");
    std::fs::write(
        dir.join("Cargo.toml"),
        include_str!("../examples/demo-app/Cargo.toml.example"),
    )
    .unwrap();
    std::fs::copy(format!("{root}/Cargo.lock"), dir.join("Cargo.lock")).unwrap();
    std::fs::write(
        dir.join("src/main.rs"),
        include_str!("../examples/demo-app/src/main.rs"),
    )
    .unwrap();
    let built = Command::new("cargo")
        .args(["run", "--offline", "--quiet", "--manifest-path"])
        .arg(dir.join("Cargo.toml"))
        .env("DATABASE_URL", &url)
        .env(
            "CARGO_TARGET_DIR",
            format!("{root}/target/generated-client"),
        )
        .status()
        .unwrap();
    assert!(built.success());
    let before = std::fs::read(db.join("customers.rs")).unwrap();
    client
        .batch_execute("ALTER TABLE codegen_demo.customers ADD COLUMN phone text")
        .await
        .unwrap();
    assert!(!cli(&url, &db, &["--check"]).status.success());
    assert!(!cli(&url, &db, &[]).status.success());
    assert_eq!(std::fs::read(db.join("customers.rs")).unwrap(), before);
    success(cli(&url, &db, &["--force"]));
    success(cli(&url, &db, &["--check"]));
    std::fs::write(db.join("application.rs"), "preserve me").unwrap();
    success(cli(&url, &db, &["--table", "customers", "--force"]));
    assert!(!db.join("orders.rs").exists());
    assert!(db.join("application.rs").exists());
    assert!(!cli(&url, &db, &["--table", "missing"]).status.success());
    let tls_url = std::env::var("TEST_TLS_DATABASE_URL").unwrap();
    let ca = std::env::var("TEST_TLS_ROOT_CERT").unwrap();
    success(cli(
        &url,
        &dir.join("tls"),
        &[
            "--table",
            "customers",
            "--database-url",
            &tls_url,
            "--ssl-root-cert",
            &ca,
        ],
    ));
    client
        .batch_execute("DROP SCHEMA codegen_demo CASCADE")
        .await
        .unwrap();
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}
