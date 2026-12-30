//! Explicit, parameterized PostgreSQL queries over caller-owned clients and transactions.
//! Generated applications receive the same support code and need no generator runtime dependency.
include!("application/error.rs");
include!("application/async_options.rs");
include!("application/postgres.rs");
include!("application/tracked.rs");
pub(crate) mod generation;

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancelled_and_invalid_options_never_poll_the_operation() {
        let mut options = QueryOptions::default();
        let polled = std::cell::Cell::new(false);
        options.cancellation.cancel();
        assert!(matches!(
            options
                .run(async {
                    polled.set(true);
                    Ok(())
                })
                .await,
            Err(DbError::Cancelled)
        ));
        assert!(!polled.get());
        options.cancellation = Cancellation::new();
        options.row_limit = 0;
        assert!(matches!(
            options
                .run(async {
                    polled.set(true);
                    Ok(())
                })
                .await,
            Err(DbError::InvalidInput(_))
        ));
        assert!(!polled.get());
    }
    #[tokio::test]
    async fn deadline_and_shared_cancellation_are_distinct() {
        let mut options = QueryOptions {
            timeout: std::time::Duration::from_millis(10),
            ..QueryOptions::default()
        };
        assert!(matches!(
            options.run(std::future::pending::<DbResult<()>>()).await,
            Err(DbError::TimedOut)
        ));
        options.timeout = std::time::Duration::from_secs(2);
        let token = options.cancellation.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            token.cancel();
        });
        assert!(matches!(
            options.run(std::future::pending::<DbResult<()>>()).await,
            Err(DbError::Cancelled)
        ));
        assert!(options.cancellation.is_cancelled());
    }
    #[tokio::test]
    async fn synchronous_work_cannot_report_success_after_its_deadline() {
        let options = QueryOptions {
            timeout: std::time::Duration::from_millis(5),
            ..QueryOptions::default()
        };
        assert!(matches!(
            options
                .run(async {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    Ok(())
                })
                .await,
            Err(DbError::TimedOut)
        ));
    }
    #[test]
    fn batches_and_error_sources_are_explicit() {
        assert!(batch_size(0).is_ok());
        assert!(batch_size(MAX_BATCH).is_ok());
        assert!(matches!(
            batch_size(MAX_BATCH + 1),
            Err(DbError::InvalidInput(_))
        ));
        let error = DbError::database(std::io::Error::other("fixture"));
        assert!(std::error::Error::source(&error)
            .unwrap()
            .downcast_ref::<std::io::Error>()
            .is_some());
    }
}
