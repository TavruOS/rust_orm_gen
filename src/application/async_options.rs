/// A sticky, cloneable cancellation signal. Create a new signal for an independent operation.
#[derive(Clone, Debug)]
pub struct Cancellation(tokio::sync::watch::Sender<bool>);
impl Default for Cancellation {
    fn default() -> Self {
        Self::new()
    }
}
impl Cancellation {
    pub fn new() -> Self {
        Self(tokio::sync::watch::channel(false).0)
    }
    pub fn cancel(&self) {
        self.0.send_replace(true);
    }
    pub fn is_cancelled(&self) -> bool {
        *self.0.borrow()
    }
    async fn cancelled(&self) {
        let mut receiver = self.0.subscribe();
        let _ = receiver.wait_for(|value| *value).await;
    }
}
#[derive(Clone, Debug)]
pub struct QueryOptions {
    pub row_limit: usize,
    pub timeout: std::time::Duration,
    pub cancellation: Cancellation,
}
impl Default for QueryOptions {
    fn default() -> Self {
        Self {
            row_limit: 1000,
            timeout: std::time::Duration::from_secs(30),
            cancellation: Cancellation::new(),
        }
    }
}
impl QueryOptions {
    pub(crate) fn validate(&self) -> DbResult<()> {
        if self.row_limit == 0 || self.timeout.is_zero() {
            return Err(DbError::InvalidInput(
                "row limit and timeout must be positive",
            ));
        }
        if self.cancellation.is_cancelled() {
            return Err(DbError::Cancelled);
        }
        Ok(())
    }
    pub(crate) async fn run<T>(
        &self,
        operation: impl std::future::Future<Output = DbResult<T>>,
    ) -> DbResult<T> {
        self.validate()?;
        let started = std::time::Instant::now();
        tokio::select! {
            biased;
            _ = self.cancellation.cancelled() => Err(DbError::Cancelled),
            result = tokio::time::timeout(self.timeout, operation) => {
                if self.cancellation.is_cancelled() { return Err(DbError::Cancelled); }
                check_deadline(started, self.timeout)?;
                result.map_err(|_| DbError::TimedOut)?
            }
        }
    }
}
