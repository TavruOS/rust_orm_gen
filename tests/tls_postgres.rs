use rust_orm_gen::db::PostgresConnectionManager;

fn fixture() -> (String, String) {
    let url = std::env::var("TEST_TLS_DATABASE_URL")
        .expect("set TLS PostgreSQL URL with host localhost and sslmode=require");
    let root = std::env::var("TEST_TLS_ROOT_CERT").expect("set path to fixture CA PEM");
    assert!(
        url.contains("localhost"),
        "fixture must use localhost for hostname verification"
    );
    (url, root)
}

#[tokio::test]
#[ignore = "requires TLS PostgreSQL fixture signed by private CA with SAN localhost only"]
async fn trusted_tls_connects() {
    let (url, root) = fixture();
    let client = PostgresConnectionManager::new(url)
        .with_root_certificate(root)
        .connect()
        .await
        .unwrap();
    let row = client
        .query_one(
            "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
            &[],
        )
        .await
        .unwrap();
    assert!(row.get::<_, bool>(0));
}

#[tokio::test]
#[ignore = "requires TLS PostgreSQL fixture signed by private CA with SAN localhost only"]
async fn untrusted_certificate_is_rejected() {
    let (url, _) = fixture();
    let error = PostgresConnectionManager::new(url)
        .connect()
        .await
        .unwrap_err();
    assert!(error.to_string().contains("TLS handshake"), "{error}");
}

#[tokio::test]
#[ignore = "requires TLS PostgreSQL fixture signed by private CA with SAN localhost only"]
async fn wrong_hostname_is_rejected() {
    let (url, root) = fixture();
    let wrong_hostname = url.replace("localhost", "127.0.0.1");
    let error = PostgresConnectionManager::new(wrong_hostname)
        .with_root_certificate(root)
        .connect()
        .await
        .unwrap_err();
    assert!(error.to_string().contains("TLS handshake"), "{error}");
}
