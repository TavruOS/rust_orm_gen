use crate::error::OrmError;
use postgres_native_tls::MakeTlsConnector;
use std::future::Future;
use std::path::{Path, PathBuf};
use tokio_postgres::config::SslMode;
use tokio_postgres::{Client, NoTls};

pub trait ConnectionManager {
    fn connect(&self) -> impl Future<Output = Result<Client, OrmError>> + Send;
    fn is_valid<'a>(
        &'a self,
        client: &'a Client,
    ) -> impl Future<Output = Result<(), OrmError>> + Send + 'a;
}

pub struct PostgresConnectionManager {
    database_url: String,
    root_certificate: Option<PathBuf>,
}

impl PostgresConnectionManager {
    pub fn new(database_url: String) -> Self {
        Self {
            database_url,
            root_certificate: None,
        }
    }

    /// Trust an additional PEM-encoded CA without disabling hostname verification.
    pub fn with_root_certificate(mut self, path: impl Into<PathBuf>) -> Self {
        self.root_certificate = Some(path.into());
        self
    }

    pub async fn connect(&self) -> Result<Client, OrmError> {
        let config = secure_config(&self.database_url)?;
        if config.get_ssl_mode() == SslMode::Disable {
            let (client, connection) = config
                .connect(NoTls)
                .await
                .map_err(|e| OrmError::ConnectionError(e.to_string()))?;
            tokio::spawn(async move {
                if let Err(error) = connection.await {
                    log::error!("PostgreSQL connection failed: {error}");
                }
            });
            return Ok(client);
        }

        let mut tls = native_tls::TlsConnector::builder();
        if let Some(path) = &self.root_certificate {
            tls.add_root_certificate(read_root_certificate(path)?);
        }
        let tls = tls
            .build()
            .map_err(|_| OrmError::ConnectionError("Could not initialize verified TLS".into()))?;
        let (client, connection) = config
            .connect(MakeTlsConnector::new(tls))
            .await
            .map_err(|e| OrmError::ConnectionError(e.to_string()))?;
        tokio::spawn(async move {
            if let Err(error) = connection.await {
                log::error!("PostgreSQL connection failed: {error}");
            }
        });
        Ok(client)
    }

    pub async fn is_valid(&self, client: &Client) -> Result<(), OrmError> {
        client
            .simple_query("SELECT 1")
            .await
            .map_err(|e| OrmError::QueryError(e.to_string()))?;
        Ok(())
    }
}

fn secure_config(database_url: &str) -> Result<tokio_postgres::Config, OrmError> {
    let mut config: tokio_postgres::Config = database_url
        .parse()
        .map_err(|_| OrmError::ParseError("Invalid PostgreSQL connection configuration".into()))?;
    if config.get_ssl_mode() == SslMode::Prefer {
        config.ssl_mode(SslMode::Require);
    }
    Ok(config)
}

fn read_root_certificate(path: &Path) -> Result<native_tls::Certificate, OrmError> {
    let pem = std::fs::read(path)
        .map_err(|_| OrmError::ConnectionError("Could not read TLS root certificate".into()))?;
    native_tls::Certificate::from_pem(&pem)
        .map_err(|_| OrmError::ConnectionError("Invalid PEM TLS root certificate".into()))
}

impl ConnectionManager for PostgresConnectionManager {
    fn connect(&self) -> impl Future<Output = Result<Client, OrmError>> + Send {
        self.connect()
    }

    fn is_valid<'a>(
        &'a self,
        client: &'a Client,
    ) -> impl Future<Output = Result<(), OrmError>> + Send + 'a {
        self.is_valid(client)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dotenv::dotenv;
    use std::env;
    use tokio;

    #[tokio::test]
    #[ignore = "Requires DATABASE_URL pointing to a test PostgreSQL database"]
    async fn test_connect() {
        dotenv().ok();
        let database_url = env::var("DATABASE_URL").expect("DATABASE_URL must be set");
        let manager = PostgresConnectionManager::new(database_url);
        let result = ConnectionManager::connect(&manager).await;

        match result {
            Ok(client) => {
                let valid = ConnectionManager::is_valid(&manager, &client).await;
                assert!(valid.is_ok(), "Connection should be valid");
            }
            Err(e) => {
                panic!("Failed to connect to database: {:?}", e);
            }
        }
    }
    #[test]
    fn tls_is_required_unless_explicitly_disabled() {
        assert_eq!(
            secure_config("host=localhost").unwrap().get_ssl_mode(),
            SslMode::Require
        );
        assert_eq!(
            secure_config("host=localhost sslmode=prefer")
                .unwrap()
                .get_ssl_mode(),
            SslMode::Require
        );
        assert_eq!(
            secure_config("host=localhost sslmode=disable")
                .unwrap()
                .get_ssl_mode(),
            SslMode::Disable
        );
        assert!(!secure_config("password=secret invalid")
            .unwrap_err()
            .to_string()
            .contains("secret"));
    }
}
