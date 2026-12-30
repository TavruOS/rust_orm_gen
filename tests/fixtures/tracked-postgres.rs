mod db;
use db::items::{Items, NewItems};
use db::items_crud::ItemsKey;
use db::{DbError, EntityState, TrackedContext};
type Result<T = ()> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
async fn connection() -> Result<(
    tokio_postgres::Client,
    tokio::task::JoinHandle<std::result::Result<(), tokio_postgres::Error>>,
)> {
    let (client, driver) =
        tokio_postgres::connect(&std::env::var("TEST_DATABASE_URL")?, tokio_postgres::NoTls)
            .await?;
    Ok((client, tokio::spawn(driver)))
}
fn new(name: &str) -> NewItems {
    NewItems {
        name: name.into(),
        note: None,
    }
}
async fn count(client: &tokio_postgres::Client, table: &str) -> Result<i64> {
    Ok(client
        .query_one(
            &format!("SELECT count(*) FROM orm_tracking_fixture.{table}"),
            &[],
        )
        .await?
        .get(0))
}
#[tokio::main]
async fn main() -> Result {
    let (mut client, driver) = connection().await?;
    let (other, other_driver) = connection().await?;
    let mut context = TrackedContext::new(&mut client);
    assert_eq!(context.save_changes().await?, 0);
    let cancelled = context.add::<Items>(new("never-insert"))?;
    context.remove(&cancelled)?;
    assert_eq!(context.state(&cancelled)?, EntityState::Detached);
    assert_eq!(context.save_changes().await?, 0);
    let first = context.add::<Items>(new("one"))?;
    let second = context.add::<Items>(new("two"))?;
    assert_eq!(context.state(&first)?, EntityState::Added);
    assert!(matches!(context.get(&first), Err(DbError::InvalidInput(_))));
    assert_eq!(count(&other, "items").await?, 0);
    assert_eq!(context.save_changes().await?, 2);
    let id = context.get(&first)?.id;
    let second_id = context.get(&second)?.id;
    assert!(id > 0 && second_id > id);
    assert_eq!(context.state(&first)?, EntityState::Unchanged);
    assert_eq!(context.save_changes().await?, 0);
    context.edit(&first)?.name = "local update".into();
    let same = context.find::<Items>(&ItemsKey { id }).await?.unwrap();
    assert!(first == same);
    assert_eq!(context.get(&same)?.name, "local update");
    assert_eq!(context.state(&first)?, EntityState::Modified);
    assert_eq!(context.save_changes().await?, 1);
    other.batch_execute("CREATE FUNCTION orm_tracking_fixture.reject_name_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'unchanged name must not be written'; END $$; CREATE TRIGGER reject_name_write BEFORE UPDATE OF name ON orm_tracking_fixture.items FOR EACH ROW EXECUTE FUNCTION orm_tracking_fixture.reject_name_write();").await?;
    context.edit(&first)?.note = Some("next update".into());
    assert_eq!(
        context.save_changes().await?,
        1,
        "successful saves refresh the version"
    );
    other
        .batch_execute("DROP TRIGGER reject_name_write ON orm_tracking_fixture.items")
        .await?;
    context.edit(&first)?.name = "local conflict".into();
    other
        .execute(
            "UPDATE orm_tracking_fixture.items SET name='remote winner' WHERE id=$1",
            &[&second_id],
        )
        .await?;
    // Earlier writes must roll back when a later row conflicts.
    let earlier = context.add::<Items>(new("must roll back"))?;
    context.edit(&second)?.name = "rollback update".into();
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ConcurrencyConflict { .. })
    ));
    assert!(!context.is_poisoned());
    assert_eq!(context.state(&first)?, EntityState::Modified);
    assert_eq!(context.state(&earlier)?, EntityState::Added);
    assert_eq!(count(&other, "items").await?, 2);
    assert_eq!(
        other
            .query_one(
                "SELECT name FROM orm_tracking_fixture.items WHERE id=$1",
                &[&second_id]
            )
            .await?
            .get::<_, String>(0),
        "remote winner"
    );
    assert_eq!(
        other
            .query_one(
                "SELECT name FROM orm_tracking_fixture.items WHERE id=$1",
                &[&id]
            )
            .await?
            .get::<_, String>(0),
        "local update",
        "earlier update rolls back when a later row conflicts"
    );
    context.reload(&second).await?;
    assert_eq!(context.get(&second)?.name, "remote winner");
    assert_eq!(context.state(&second)?, EntityState::Unchanged);
    assert_eq!(context.save_changes().await?, 2);
    // Key/identity edits are rejected before writes.
    context.edit(&first)?.id = id + 10000;
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::InvalidInput(_))
    ));
    assert!(!context.is_poisoned());
    context.edit(&first)?.id = id;
    context.remove(&first)?;
    other
        .execute(
            "UPDATE orm_tracking_fixture.items SET note='competing delete' WHERE id=$1",
            &[&id],
        )
        .await?;
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ConcurrencyConflict { .. })
    ));
    context.reload(&first).await?;
    context.remove(&first)?;
    assert_eq!(context.save_changes().await?, 1);
    assert_eq!(context.state(&first)?, EntityState::Detached);
    assert!(matches!(context.get(&first), Err(DbError::NotFound)));
    let vanished = context
        .find::<Items>(&ItemsKey { id: second_id })
        .await?
        .unwrap();
    other
        .execute(
            "DELETE FROM orm_tracking_fixture.items WHERE id=$1",
            &[&second_id],
        )
        .await?;
    context.edit(&vanished)?.name = "missing".into();
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ConcurrencyConflict { .. })
    ));
    context.reload(&vanished).await?;
    assert_eq!(context.state(&vanished)?, EntityState::Detached);
    drop(context);

    // Failure in a later insert must not accept earlier generated keys or persist any row.
    let mut context = TrackedContext::new(&mut client);
    let a = context.add::<Items>(new("duplicate"))?;
    let b = context.add::<Items>(new("duplicate"))?;
    let before = count(&other, "items").await?;
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::Database(_))
    ));
    assert_eq!(count(&other, "items").await?, before);
    assert_eq!(context.state(&a)?, EntityState::Added);
    assert!(context.get(&a).is_err());
    context.edit_insert(&b)?.name = "unique now".into();
    assert_eq!(context.save_changes().await?, 2);
    let parent = context.get(&a)?.id;
    let order = context.add::<db::orders::Orders>(db::orders::NewOrders {
        tenant: 1,
        number: 2,
        item_id: parent,
    })?;
    assert_eq!(context.save_changes().await?, 1);
    let order_key = db::orders_crud::OrdersKey {
        tenant: 1,
        number: 2,
    };
    assert!(
        order
            == context
                .find::<db::orders::Orders>(&order_key)
                .await?
                .unwrap()
    );
    context.edit(&order)?.item_id = context.get(&b)?.id;
    assert_eq!(context.save_changes().await?, 1);
    context.remove(&order)?;
    assert_eq!(context.save_changes().await?, 1);
    let generated = context.add::<db::generated::Generated>(db::generated::NewGenerated {
        name: "mixed".into(),
    })?;
    context.save_changes().await?;
    assert_eq!(context.get(&generated)?.label.as_deref(), Some("MIXED"));
    assert_eq!(
        context.get(&generated)?.note.as_deref(),
        Some("server default")
    );
    context.edit(&generated)?.name = "changed".into();
    context.save_changes().await?;
    assert_eq!(context.get(&generated)?.label.as_deref(), Some("CHANGED"));
    context.edit(&generated)?.label = Some("forged".into());
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::InvalidInput(_))
    ));
    context.reload(&generated).await?;
    let float = context.add::<db::floats::Floats>(db::floats::NewFloats {
        id: 1,
        value: Some(f64::NAN),
        values: Some(vec![Some(f32::NAN), None]),
    })?;
    context.save_changes().await?;
    assert_eq!(context.state(&float)?, EntityState::Unchanged);
    assert_eq!(
        context.save_changes().await?,
        0,
        "NaN scalars and arrays are stable snapshots"
    );
    context.edit(&float)?.value = None;
    assert_eq!(context.save_changes().await?, 1, "NULL and NaN differ");
    let key = context.add::<db::key_only::KeyOnly>(db::key_only::NewKeyOnly { id: 3 })?;
    context.save_changes().await?;
    context.remove(&key)?;
    assert_eq!(context.save_changes().await?, 1);
    drop(context);

    // Handles cannot be used with another context, even when both contain slot zero.
    let mut context = TrackedContext::new(&mut client);
    let foreign = context.add::<Items>(new("foreign"))?;
    let (mut separate, separate_driver) = connection().await?;
    let mut another = TrackedContext::new(&mut separate);
    another.add::<Items>(new("another"))?;
    assert!(matches!(
        another.get(&foreign),
        Err(DbError::InvalidInput(_))
    ));
    drop(another);
    separate_driver.abort();
    context.options.cancellation.cancel();
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::Cancelled)
    ));
    assert!(!context.is_poisoned());
    context.options.cancellation = db::Cancellation::new();
    context.options.row_limit = 1;
    assert!(matches!(
        context.add::<Items>(new("over limit")),
        Err(DbError::RowLimitExceeded)
    ));
    context.remove(&foreign)?;
    drop(context);

    // The failed save's earlier update must roll back even when a later insert fails.
    let mut context = TrackedContext::new(&mut client);
    let loaded = context
        .find::<Items>(&ItemsKey { id: parent })
        .await?
        .unwrap();
    let original = context.get(&loaded)?.name.clone();
    context.edit(&loaded)?.name = "rolled back edit".into();
    context.add::<Items>(new("unique now"))?;
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::Database(_))
    ));
    assert_eq!(
        other
            .query_one(
                "SELECT name FROM orm_tracking_fixture.items WHERE id=$1",
                &[&parent]
            )
            .await?
            .get::<_, String>(0),
        original
    );
    assert_eq!(context.state(&loaded)?, EntityState::Modified);
    drop(context);
    // Two tracked units of work cannot silently overwrite one another.
    let mut left = TrackedContext::new(&mut client);
    let (mut peer, peer_driver) = connection().await?;
    let mut right = TrackedContext::new(&mut peer);
    let a = left.find::<Items>(&ItemsKey { id: parent }).await?.unwrap();
    let b = right
        .find::<Items>(&ItemsKey { id: parent })
        .await?
        .unwrap();
    left.edit(&a)?.name = "tracked winner".into();
    right.edit(&b)?.note = Some("stale edit".into());
    assert_eq!(left.save_changes().await?, 1);
    assert!(matches!(
        right.save_changes().await,
        Err(DbError::ConcurrencyConflict { .. })
    ));
    right.reload(&b).await?;
    assert_eq!(right.get(&b)?.name, "tracked winner");
    drop(left);
    drop(right);
    peer_driver.abort();

    let mut context = TrackedContext::new(&mut client);
    let stale = context.add::<db::key_only::KeyOnly>(db::key_only::NewKeyOnly { id: 7 })?;
    context.save_changes().await?;
    other
        .execute("DELETE FROM orm_tracking_fixture.key_only WHERE id=7", &[])
        .await?;
    let replacement = context.add::<db::key_only::KeyOnly>(db::key_only::NewKeyOnly { id: 7 })?;
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::InvalidInput(_))
    ));
    assert_eq!(
        count(&other, "key_only").await?,
        0,
        "identity collision must roll back before commit"
    );
    context.reload(&stale).await?;
    context.save_changes().await?;
    assert_eq!(context.get(&replacement)?.id, 7);
    drop(context);

    let mut context = TrackedContext::new(&mut client);
    context.options.row_limit = 1001;
    for i in 0..1001 {
        context.add::<Items>(new(&format!("oversized {i}")))?;
    }
    let before = count(&other, "items").await?;
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::InvalidInput(_))
    ));
    assert!(!context.is_poisoned());
    assert_eq!(count(&other, "items").await?, before);
    drop(context);
    // Schema additions after generation cannot shift version/identity metadata.
    other.batch_execute("ALTER TABLE orm_tracking_fixture.schema_drift ADD COLUMN future_text text DEFAULT 'future'; BEGIN; INSERT INTO orm_tracking_fixture.schema_drift(id,name) VALUES(1,'first'),(2,'second'); COMMIT;").await?;
    let mut context = TrackedContext::new(&mut client);
    let a = context
        .find::<db::schema_drift::SchemaDrift>(&db::schema_drift_crud::SchemaDriftKey { id: 1 })
        .await?
        .unwrap();
    let b = context
        .find::<db::schema_drift::SchemaDrift>(&db::schema_drift_crud::SchemaDriftKey { id: 2 })
        .await?
        .unwrap();
    assert!(
        a != b,
        "same-transaction rows have distinct primary-key identities after ALTER TABLE"
    );
    assert_eq!(context.get(&a)?.id, 1);
    assert_eq!(context.get(&b)?.id, 2);
    context.edit(&a)?.name = "updated after text addition".into();
    assert_eq!(context.save_changes().await?, 1);
    drop(context);
    other.batch_execute("ALTER TABLE orm_tracking_fixture.schema_drift ADD COLUMN future_count integer DEFAULT 7").await?;
    let mut context = TrackedContext::new(&mut client);
    let b = context
        .find::<db::schema_drift::SchemaDrift>(&db::schema_drift_crud::SchemaDriftKey { id: 2 })
        .await?
        .unwrap();
    context.edit(&b)?.name = "updated after integer addition".into();
    let added = context.add::<db::schema_drift::SchemaDrift>(db::schema_drift::NewSchemaDrift {
        id: 3,
        name: "insert after schema addition".into(),
    })?;
    assert_eq!(context.save_changes().await?, 2);
    assert_eq!(context.get(&added)?.id, 3);
    other
        .execute(
            "UPDATE orm_tracking_fixture.schema_drift SET future_count=8 WHERE id=2",
            &[],
        )
        .await?;
    context.edit(&b)?.name = "stale after unseen column change".into();
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ConcurrencyConflict { .. })
    ));
    context.reload(&b).await?;
    context.remove(&added)?;
    assert_eq!(context.save_changes().await?, 1);
    drop(context);
    cancellation_and_unknown(&other).await?;
    driver.abort();
    other_driver.abort();
    println!("PASS: tracked inserts/updates/deletes, identity resolution, generated keys/defaults, composite keys, snapshots, rollback, optimistic conflicts, cancellation and uncertain commits");
    Ok(())
}
async fn cancellation_and_unknown(observer: &tokio_postgres::Client) -> Result {
    let (mut client, driver) = connection().await?;
    let mut context = TrackedContext::new(&mut client);
    let slow = context.add::<db::slow::Slow>(db::slow::NewSlow {
        name: "timeout".into(),
    })?;
    context.options.timeout = std::time::Duration::from_millis(100);
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::TimedOut)
    ));
    assert!(!context.is_poisoned());
    assert_eq!(context.state(&slow)?, EntityState::Added);
    assert_eq!(count(observer, "slow").await?, 0);
    context.options.timeout = std::time::Duration::from_secs(5);
    let cancel = context.options.cancellation.clone();
    let cancellation = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        cancel.cancel();
    });
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::Cancelled)
    ));
    cancellation.await?;
    assert!(!context.is_poisoned());
    assert_eq!(count(observer, "slow").await?, 0);
    context.options.cancellation = db::Cancellation::new();
    assert_eq!(context.save_changes().await?, 1);
    drop(context);
    driver.abort();

    let (mut client, driver) = connection().await?;
    let mut context = TrackedContext::new(&mut client);
    context.add::<db::slow::Slow>(db::slow::NewSlow {
        name: "dropped".into(),
    })?;
    assert!(tokio::time::timeout(
        std::time::Duration::from_millis(100),
        context.save_changes()
    )
    .await
    .is_err());
    assert!(context.is_poisoned());
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ContextPoisoned)
    ));
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    assert_eq!(count(observer, "slow").await?, 1);
    drop(context);
    driver.abort();

    let (mut client, driver) = connection().await?;
    let pid: i32 = client
        .query_one("SELECT pg_backend_pid()", &[])
        .await?
        .get(0);
    let mut context = TrackedContext::new(&mut client);
    context.add::<db::slow::Slow>(db::slow::NewSlow {
        name: "broken connection".into(),
    })?;
    let terminate = async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        observer
            .query_one("SELECT pg_terminate_backend($1)", &[&pid])
            .await
    };
    let (saved, terminated) = tokio::join!(context.save_changes(), terminate);
    assert!(terminated?.get::<_, bool>(0));
    assert!(matches!(saved, Err(DbError::SaveOutcomeUnknown(_))));
    assert!(context.is_poisoned());
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ContextPoisoned)
    ));
    drop(context);
    driver.abort();

    let (mut client, driver) = connection().await?;
    let mut context = TrackedContext::new(&mut client);
    let pending = context.add::<db::commit_wait::CommitWait>(db::commit_wait::NewCommitWait {
        name: "commit deadline".into(),
    })?;
    context.options.timeout = std::time::Duration::from_millis(100);
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::SaveOutcomeUnknown(_))
    ));
    assert!(context.is_poisoned());
    assert_eq!(context.state(&pending)?, EntityState::Added);
    assert_eq!(
        context.insert_input(&pending)?.name,
        "commit deadline",
        "uncertain saves retain inspectable pending inputs"
    );
    assert!(matches!(
        context.edit_insert(&pending),
        Err(DbError::ContextPoisoned)
    ));
    assert!(matches!(
        context.save_changes().await,
        Err(DbError::ContextPoisoned)
    ));
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    assert_eq!(
        count(observer, "commit_wait").await?,
        1,
        "commit may finish after the caller stops waiting"
    );
    drop(context);
    driver.abort();
    Ok(())
}
