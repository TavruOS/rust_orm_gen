use dotenv::dotenv;
use log::error;
use rust_orm_gen::generator::generate_structs;
use rust_orm_gen::migrations::run_migrations;
use std::env;
use std::io::{Error, ErrorKind};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenv().ok();
    env_logger::init();

    let args: Vec<String> = env::args().collect();
    let command = args.get(1).map(String::as_str).unwrap_or_default();

    match command {
        "migrate" => {
            let db_url = args.get(2).ok_or_else(|| {
                Error::new(
                    ErrorKind::InvalidInput,
                    "Database URL required for migration",
                )
            })?;
            let (mut client, connection) =
                tokio_postgres::connect(db_url, tokio_postgres::NoTls).await?;
            tokio::spawn(async move {
                if let Err(error) = connection.await {
                    error!("Database connection error: {error}");
                }
            });
            let migrations = vec![]; // You need to define your migrations here
            run_migrations(&mut client, &migrations).await?;
        }
        "generate-schema" => {
            let db_url = args.get(2).ok_or_else(|| {
                Error::new(
                    ErrorKind::InvalidInput,
                    "Database URL required for schema generation",
                )
            })?;
            generate_structs(db_url).await?;
        }
        _ => {
            error!("Unknown command or insufficient arguments");
            std::process::exit(1);
        }
    }

    Ok(())
}
