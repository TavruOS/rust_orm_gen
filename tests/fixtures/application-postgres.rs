mod db;
use db::items::{Items, NewItems};
use db::items_crud::ItemsKey;
use db::{AppContext, DbError, DbResult, FromRow};

#[derive(Debug)]
struct Projection {
    n: i64,
    label: String,
}
impl FromRow for Projection {
    fn from_row(row: &tokio_postgres::Row) -> DbResult<Self> {
        Ok(Self {
            n: row.try_get("n").map_err(DbError::database)?,
            label: row.try_get("label").map_err(DbError::database)?,
        })
    }
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (mut client, connection) =
        tokio_postgres::connect(&std::env::var("TEST_DATABASE_URL")?, tokio_postgres::NoTls)
            .await?;
    let driver = tokio::spawn(connection);
    let transaction = client.transaction().await?;
    {
        let context = AppContext::new(&transaction);
        let item = context
            .table_items()
            .create(&NewItems {
                name: "transactional".into(),
                note: None,
            })
            .await?;
        let key = ItemsKey { id: item.id };
        assert!(context.table_items().get(&key).await?.is_some());
        context
            .table_orders()
            .create(&db::orders::NewOrders {
                tenant: 7,
                number: 9,
                item_id: item.id,
            })
            .await?;
        assert!(context
            .table_orders()
            .get(&db::orders_crud::OrdersKey {
                tenant: 7,
                number: 9
            })
            .await?
            .is_some());
        let projection=context.query_one::<Projection>("SELECT i.id AS n,i.name AS label FROM orm_application_fixture.items i JOIN orm_application_fixture.orders o ON o.item_id=i.id WHERE o.tenant=$1 AND o.number=$2",&[&7_i32,&9_i64]).await?;
        assert_eq!(projection.label, "transactional");
        assert_eq!(projection.n, item.id);
        let rows = context
            .query::<Items>(
                "SELECT note,name,id FROM orm_application_fixture.items WHERE id=$1",
                &[&item.id],
            )
            .await?;
        assert_eq!(rows[0].note, None);
        let extra = context
            .table_items()
            .create_many(&[
                NewItems {
                    name: "batch1".into(),
                    note: Some("' OR 1=1 --".into()),
                },
                NewItems {
                    name: "batch2".into(),
                    note: None,
                },
            ])
            .await?;
        assert_eq!(extra.len(), 2);
        let params1: [&(dyn tokio_postgres::types::ToSql + Sync); 1] = [&"raw1"];
        let params2: [&(dyn tokio_postgres::types::ToSql + Sync); 1] = [&"raw2"];
        assert_eq!(
            context
                .execute_many(
                    "INSERT INTO orm_application_fixture.items(name) VALUES($1)",
                    &[&params1, &params2]
                )
                .await?,
            2
        );
    }
    transaction.rollback().await?;
    let mut context = AppContext::new(&client);
    assert!(context.table_items().list(10, 0).await?.is_empty());
    assert!(context.table_orders().list(10, 0).await?.is_empty());
    assert!(context
        .table_items()
        .get(&ItemsKey { id: -1 })
        .await?
        .is_none());
    assert_eq!(context.table_items().delete(&ItemsKey { id: -1 }).await?, 0);
    assert!(context
        .table_items()
        .update(&Items {
            id: -1,
            name: "absent".into(),
            note: None
        })
        .await?
        .is_none());
    assert!(context
        .query_optional::<Items>("SELECT * FROM orm_application_fixture.items", &[])
        .await?
        .is_none());
    assert!(matches!(
        context
            .query_one::<Items>("SELECT * FROM orm_application_fixture.items", &[])
            .await,
        Err(DbError::NotFound)
    ));
    assert!(matches!(
        context
            .query_optional::<Projection>(
                "SELECT n,'value'::text AS label FROM generate_series(1,1) AS n(n)",
                &[]
            )
            .await,
        Err(DbError::Database(_))
    ));
    // An explicit bigint projection has the expected codec and detects excess rows.
    assert!(matches!(
        context
            .query_optional::<Projection>(
                "SELECT n::bigint AS n,'value'::text AS label FROM generate_series(1,2) AS n(n)",
                &[]
            )
            .await,
        Err(DbError::MultipleRows)
    ));
    context.options.row_limit = 2;
    let mut seen = 0;
    assert!(matches!(
        context
            .query_each::<Projection>(
                "SELECT n::bigint AS n,'value'::text AS label FROM generate_series(1,3) AS n(n)",
                &[],
                |_| {
                    seen += 1;
                    Ok(())
                }
            )
            .await,
        Err(DbError::RowLimitExceeded)
    ));
    assert_eq!(seen, 2);
    assert!(matches!(
        context
            .query::<Projection>(
                "SELECT n::bigint AS n,'value'::text AS label FROM generate_series(1,3) AS n(n)",
                &[]
            )
            .await,
        Err(DbError::RowLimitExceeded)
    ));
    assert!(matches!(
        context.table_items().list(3, 0).await,
        Err(DbError::InvalidInput(_))
    ));
    context.options = db::QueryOptions::default();
    let token = context.options.cancellation.clone();
    let mut delivered = 0;
    assert!(matches!(
        context
            .query_each::<Projection>(
                "SELECT n::bigint AS n,'value'::text AS label FROM generate_series(1,10) AS n(n)",
                &[],
                |_| {
                    delivered += 1;
                    token.cancel();
                    Ok(())
                }
            )
            .await,
        Err(DbError::Cancelled)
    ));
    assert_eq!(delivered, 1);
    context.options = db::QueryOptions::default();
    context.options.timeout = std::time::Duration::from_secs(1);
    let mut delivered = 0;
    assert!(matches!(
        context
            .query_each::<Projection>(
                "SELECT n::bigint AS n,'value'::text AS label FROM generate_series(1,10) AS n(n)",
                &[],
                |_| {
                    delivered += 1;
                    std::thread::sleep(std::time::Duration::from_millis(1100));
                    Ok(())
                }
            )
            .await,
        Err(DbError::TimedOut)
    ));
    assert_eq!(delivered, 1, "no buffered callbacks after the deadline");
    context.options = db::QueryOptions::default();
    let oversized: Vec<&[&(dyn tokio_postgres::types::ToSql + Sync)]> = vec![&[]; 1001];
    assert!(matches!(
        context
            .execute_many(
                "INSERT INTO orm_application_fixture.items(name) VALUES('must-not-run')",
                &oversized
            )
            .await,
        Err(DbError::InvalidInput(_))
    ));
    assert!(context.table_items().list(10, 0).await?.is_empty());
    context.options.cancellation.cancel();
    assert!(matches!(
        context
            .execute(
                "INSERT INTO orm_application_fixture.items(name) VALUES('cancelled')",
                &[]
            )
            .await,
        Err(DbError::Cancelled)
    ));
    context.options = db::QueryOptions::default();
    assert!(context.table_items().list(10, 0).await?.is_empty());
    let error = context
        .query_one::<Projection>("SELECT 1 AS unrelated", &[])
        .await
        .unwrap_err();
    assert!(std::error::Error::source(&error).is_some());
    context.options.timeout = std::time::Duration::from_millis(10);
    assert!(matches!(
        context
            .query_one::<Projection>(
                "SELECT 1::bigint AS n,'delay'::text AS label FROM pg_sleep(0.08)",
                &[]
            )
            .await,
        Err(DbError::TimedOut)
    ));
    context.options = db::QueryOptions::default();
    let token = context.options.cancellation.clone();
    let cancel = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        token.cancel();
    });
    assert!(matches!(
        context
            .query_one::<Projection>(
                "SELECT 1::bigint AS n,'delay'::text AS label FROM pg_sleep(0.08)",
                &[]
            )
            .await,
        Err(DbError::Cancelled)
    ));
    cancel.await?;
    drop(context);
    let transaction = client.transaction().await?;
    {
        let context = AppContext::new(&transaction);
        context
            .table_items()
            .create(&NewItems {
                name: "commit".into(),
                note: None,
            })
            .await?;
    }
    transaction.commit().await?;
    assert_eq!(
        AppContext::new(&client)
            .table_items()
            .list(10, 0)
            .await?
            .len(),
        1
    );
    let transaction = client.transaction().await?;
    {
        // Existing free functions now compose with a real transaction too.
        db::items_crud::create_items(
            &transaction,
            &NewItems {
                name: "legacy".into(),
                note: None,
            },
        )
        .await?;
        let context = AppContext::new(&transaction);
        assert!(context
            .execute_many(
                "INSERT INTO orm_application_fixture.items(name) VALUES($1)",
                &[&[&"duplicate"], &[&"duplicate"]]
            )
            .await
            .is_err());
    }
    transaction.rollback().await?;
    assert_eq!(
        AppContext::new(&client)
            .table_items()
            .list(10, 0)
            .await?
            .len(),
        1
    );
    driver.abort();
    println!("PASS: generated PostgreSQL context, custom mapping/joins, client/transaction CRUD, bounded streams/batches, cancellation/deadlines and rollback");
    Ok(())
}
