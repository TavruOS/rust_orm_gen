/// Errors from application queries. Cancellation/timeout does not prove a write rolled back.
#[derive(Debug)]
pub enum DbError {
    InvalidInput(&'static str),
    NotFound,
    MultipleRows,
    RowLimitExceeded,
    Cancelled,
    TimedOut,
    ConcurrencyConflict {
        table: &'static str,
    },
    ContextPoisoned,
    SaveOutcomeUnknown(Box<DbError>),
    RollbackFailed {
        operation: Box<DbError>,
        rollback: Box<DbError>,
    },
    Database(Box<dyn std::error::Error + Send + Sync>),
}
impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput(message) => f.write_str(message),
            Self::ConcurrencyConflict { table } => write!(f, "concurrency conflict saving {table}; reload or resolve the pending changes"),
            Self::ContextPoisoned => f.write_str("tracked context has an uncertain save outcome; discard it and its connection and reconcile writes"),
            Self::SaveOutcomeUnknown(error) => write!(f, "save outcome is uncertain; discard context and connection before reconciling writes: {error}"),
            Self::RollbackFailed { operation, rollback } => write!(f, "save failed ({operation}) and rollback failed ({rollback})"),
            Self::NotFound => f.write_str("query returned no row"),
            Self::MultipleRows => f.write_str("query returned more than one row"),
            Self::RowLimitExceeded => f.write_str("query exceeded its row limit"),
            Self::Cancelled => {
                f.write_str("operation cancelled; verify write outcomes before retrying")
            }
            Self::TimedOut => {
                f.write_str("operation timed out; verify write outcomes before retrying")
            }
            Self::Database(error) => write!(f, "database operation failed: {error}"),
        }
    }
}
impl std::error::Error for DbError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error.as_ref()),
            Self::SaveOutcomeUnknown(error) => Some(error.as_ref()),
            Self::RollbackFailed { rollback, .. } => Some(rollback.as_ref()),
            _ => None,
        }
    }
}
impl DbError {
    pub fn database(error: impl std::error::Error + Send + Sync + 'static) -> Self {
        Self::Database(Box::new(error))
    }
}
pub type DbResult<T> = Result<T, DbError>;
pub const MAX_BATCH: usize = 1000;
pub(crate) fn batch_size(size: usize) -> DbResult<()> {
    if size > MAX_BATCH {
        Err(DbError::InvalidInput("batch exceeds 1000 commands"))
    } else {
        Ok(())
    }
}

pub(crate) fn check_deadline(
    start: std::time::Instant,
    timeout: std::time::Duration,
) -> DbResult<()> {
    if start.elapsed() >= timeout {
        Err(DbError::TimedOut)
    } else {
        Ok(())
    }
}
