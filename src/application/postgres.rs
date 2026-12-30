/// Map named columns from a custom projection. Use aliases matching the expected column names.
pub trait FromRow: Sized {
    fn from_row(row: &tokio_postgres::Row) -> DbResult<Self>;
}
/// Borrows an application-owned client or transaction; it never commits implicitly.
pub struct AppContext<'a, C: tokio_postgres::GenericClient + Sync> {
    client: &'a C,
    pub options: QueryOptions,
}
impl<'a, C: tokio_postgres::GenericClient + Sync> AppContext<'a, C> {
    pub fn new(client: &'a C) -> Self {
        Self {
            client,
            options: QueryOptions::default(),
        }
    }
    pub fn client(&self) -> &'a C {
        self.client
    }
    pub async fn query<T: FromRow>(
        &self,
        sql: &str,
        params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
    ) -> DbResult<Vec<T>> {
        let mut result = Vec::new();
        self.query_each(sql, params, |row| {
            result.push(row);
            Ok(())
        })
        .await?;
        Ok(result)
    }
    /// Delivers one typed row at a time. A later error may follow earlier callback deliveries.
    pub async fn query_each<T: FromRow>(
        &self,
        sql: &str,
        params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
        mut visit: impl FnMut(T) -> DbResult<()>,
    ) -> DbResult<()> {
        use futures_util::TryStreamExt;
        self.options
            .run(async {
                let started = std::time::Instant::now();
                let stream = self
                    .client
                    .query_raw(sql, params.iter().copied())
                    .await
                    .map_err(DbError::database)?;
                let mut rows = std::pin::pin!(stream);
                let mut count = 0;
                while let Some(row) = rows.try_next().await.map_err(DbError::database)? {
                    self.options.validate()?;
                    check_deadline(started, self.options.timeout)?;
                    if count == self.options.row_limit {
                        return Err(DbError::RowLimitExceeded);
                    }
                    count += 1;
                    visit(T::from_row(&row)?)?;
                }
                Ok(())
            })
            .await
    }
    pub async fn query_optional<T: FromRow>(
        &self,
        sql: &str,
        params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
    ) -> DbResult<Option<T>> {
        use futures_util::TryStreamExt;
        self.options
            .run(async {
                let stream = self
                    .client
                    .query_raw(sql, params.iter().copied())
                    .await
                    .map_err(DbError::database)?;
                let mut rows = std::pin::pin!(stream);
                let first = rows.try_next().await.map_err(DbError::database)?;
                if first.is_some() && rows.try_next().await.map_err(DbError::database)?.is_some() {
                    return Err(DbError::MultipleRows);
                }
                first.map(|row| T::from_row(&row)).transpose()
            })
            .await
    }
    pub async fn query_one<T: FromRow>(
        &self,
        sql: &str,
        params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
    ) -> DbResult<T> {
        self.query_optional(sql, params)
            .await?
            .ok_or(DbError::NotFound)
    }
    pub async fn execute(
        &self,
        sql: &str,
        params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
    ) -> DbResult<u64> {
        self.options
            .run(async {
                self.client
                    .execute(sql, params)
                    .await
                    .map_err(DbError::database)
            })
            .await
    }
    /// Sequential commands; atomic only when this context borrows a transaction.
    pub async fn execute_many(
        &self,
        sql: &str,
        batches: &[&[&(dyn tokio_postgres::types::ToSql + Sync)]],
    ) -> DbResult<u64> {
        batch_size(batches.len())?;
        self.options
            .run(async {
                if batches.is_empty() {
                    return Ok(0);
                }
                let started = std::time::Instant::now();
                let statement = self.client.prepare(sql).await.map_err(DbError::database)?;
                let mut affected = 0_u64;
                for params in batches {
                    self.options.validate()?;
                    check_deadline(started, self.options.timeout)?;
                    affected += self
                        .client
                        .execute(&statement, params)
                        .await
                        .map_err(DbError::database)?;
                }
                Ok(affected)
            })
            .await
    }
}
