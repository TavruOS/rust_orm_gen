use std::error::Error;
use tokio_postgres::Client;

pub struct Migration {
    pub version: i32,
    pub up: String,
    pub down: String,
}

/// Applies pending migrations atomically, serializing concurrent runners.
pub async fn run_migrations(
    client: &mut Client,
    migrations: &[Migration],
) -> Result<(), Box<dyn Error>> {
    let transaction = client.transaction().await?;
    transaction.batch_execute("SELECT pg_advisory_xact_lock(745901238); CREATE TABLE IF NOT EXISTS public.migrations (version INTEGER PRIMARY KEY)").await?;
    for migration in migrations {
        if transaction
            .query_opt(
                "SELECT version FROM public.migrations WHERE version = $1",
                &[&migration.version],
            )
            .await?
            .is_none()
        {
            transaction.batch_execute(&migration.up).await?;
            transaction
                .execute(
                    "INSERT INTO public.migrations (version) VALUES ($1)",
                    &[&migration.version],
                )
                .await?;
        }
    }
    transaction.commit().await?;
    Ok(())
}
