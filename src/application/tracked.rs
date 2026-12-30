/// Entity operations implemented by generated PostgreSQL models with a primary key.
pub trait TrackedEntity: Clone + Send + Sync + 'static {
    type New: Send + Sync + 'static;
    type Key: Send + Sync;
    const TABLE: &'static str;
    fn key(entity: &Self) -> Self::Key;
    fn same(original: &Self, current: &Self) -> bool;
    fn validate(original: &Self, current: &Self) -> DbResult<()>;
    fn fetch<'a>(
        client: &'a tokio_postgres::Client,
        key: &'a Self::Key,
    ) -> impl std::future::Future<Output = DbResult<Option<EntitySnapshot<Self>>>> + Send + 'a;
    fn insert<'a>(
        tx: &'a tokio_postgres::Transaction<'_>,
        input: &'a Self::New,
    ) -> impl std::future::Future<Output = DbResult<EntitySnapshot<Self>>> + Send + 'a;
    fn update<'a>(
        tx: &'a tokio_postgres::Transaction<'_>,
        original: &'a Self,
        current: &'a Self,
        version: &'a str,
    ) -> impl std::future::Future<Output = DbResult<EntitySnapshot<Self>>> + Send + 'a;
    fn delete<'a>(
        tx: &'a tokio_postgres::Transaction<'_>,
        original: &'a Self,
        version: &'a str,
    ) -> impl std::future::Future<Output = DbResult<()>> + Send + 'a;
}
/// A database-read entity and its opaque, short-lived PostgreSQL version/identity.
pub struct EntitySnapshot<M> {
    entity: M,
    version: String,
    identity: String,
}
impl<M> EntitySnapshot<M> {
    /// For entity implementors: values must come from the same authoritative database row.
    pub fn new(entity: M, version: String, identity: String) -> Self {
        Self {
            entity,
            version,
            identity,
        }
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntityState {
    Added,
    Unchanged,
    Modified,
    Deleted,
    Detached,
}
/// An owned handle; reading/editing an entity always borrows its context.
pub struct EntityHandle<M> {
    slot: usize,
    owner: std::sync::Arc<()>,
    model: std::marker::PhantomData<fn() -> M>,
}
impl<M> Clone for EntityHandle<M> {
    fn clone(&self) -> Self {
        Self {
            slot: self.slot,
            owner: self.owner.clone(),
            model: std::marker::PhantomData,
        }
    }
}
impl<M> PartialEq for EntityHandle<M> {
    fn eq(&self, other: &Self) -> bool {
        self.slot == other.slot && std::sync::Arc::ptr_eq(&self.owner, &other.owner)
    }
}
impl<M> Eq for EntityHandle<M> {}
struct TrackedRow<M: TrackedEntity> {
    original: Option<EntitySnapshot<M>>,
    current: Option<M>,
    insert: Option<M::New>,
    removed: bool,
}
impl<M: TrackedEntity> TrackedRow<M> {
    fn loaded(snapshot: EntitySnapshot<M>) -> Self {
        Self {
            current: Some(snapshot.entity.clone()),
            original: Some(snapshot),
            insert: None,
            removed: false,
        }
    }
}
type EntryFuture<'a> = std::pin::Pin<
    Box<dyn std::future::Future<Output = DbResult<Box<dyn TrackedEntry>>> + Send + 'a>,
>;
type Identity = (std::any::TypeId, String);
trait TrackedEntry: Send + Sync {
    fn any(&self) -> &dyn std::any::Any;
    fn any_mut(&mut self) -> &mut dyn std::any::Any;
    fn state(&self) -> EntityState;
    fn identity(&self) -> Option<Identity>;
    fn validate(&self) -> DbResult<()>;
    fn save<'a>(&'a self, tx: &'a tokio_postgres::Transaction<'_>) -> EntryFuture<'a>;
}
impl<M: TrackedEntity> TrackedEntry for TrackedRow<M> {
    fn any(&self) -> &dyn std::any::Any {
        self
    }
    fn any_mut(&mut self) -> &mut dyn std::any::Any {
        self
    }
    fn state(&self) -> EntityState {
        if self.removed {
            return if self.original.is_some() {
                EntityState::Deleted
            } else {
                EntityState::Detached
            };
        }
        if self.insert.is_some() {
            return EntityState::Added;
        }
        match (&self.original, &self.current) {
            (Some(original), Some(current)) if M::same(&original.entity, current) => {
                EntityState::Unchanged
            }
            (Some(_), Some(_)) => EntityState::Modified,
            _ => EntityState::Detached,
        }
    }
    fn identity(&self) -> Option<Identity> {
        self.original
            .as_ref()
            .map(|snapshot| (std::any::TypeId::of::<M>(), snapshot.identity.clone()))
    }
    fn validate(&self) -> DbResult<()> {
        if let (Some(original), Some(current)) = (&self.original, &self.current) {
            M::validate(&original.entity, current)?;
        }
        Ok(())
    }
    fn save<'a>(&'a self, tx: &'a tokio_postgres::Transaction<'_>) -> EntryFuture<'a> {
        Box::pin(async move {
            let saved = match self.state() {
                EntityState::Added => {
                    Self::loaded(M::insert(tx, self.insert.as_ref().unwrap()).await?)
                }
                EntityState::Modified => {
                    let original = self.original.as_ref().unwrap();
                    Self::loaded(
                        M::update(
                            tx,
                            &original.entity,
                            self.current.as_ref().unwrap(),
                            &original.version,
                        )
                        .await?,
                    )
                }
                EntityState::Deleted => {
                    let original = self.original.as_ref().unwrap();
                    M::delete(tx, &original.entity, &original.version).await?;
                    Self {
                        original: None,
                        current: None,
                        insert: None,
                        removed: true,
                    }
                }
                _ => return Err(DbError::InvalidInput("entry has no pending write")),
            };
            Ok(Box::new(saved) as Box<dyn TrackedEntry>)
        })
    }
}
/// PostgreSQL unit of work. Owns each save transaction; never accepts an outer transaction.
/// If a save future is dropped or commit/rollback is uncertain, discard this context and connection.
pub struct TrackedContext<'a> {
    client: &'a mut tokio_postgres::Client,
    entries: Vec<Box<dyn TrackedEntry>>,
    identities: std::collections::HashMap<Identity, usize>,
    owner: std::sync::Arc<()>,
    poisoned: bool,
    pub options: QueryOptions,
}
impl<'a> TrackedContext<'a> {
    pub fn new(client: &'a mut tokio_postgres::Client) -> Self {
        Self {
            client,
            entries: Vec::new(),
            identities: std::collections::HashMap::new(),
            owner: std::sync::Arc::new(()),
            poisoned: false,
            options: QueryOptions::default(),
        }
    }
    pub fn is_poisoned(&self) -> bool {
        self.poisoned
    }
    fn ready(&self) -> DbResult<()> {
        if self.poisoned {
            Err(DbError::ContextPoisoned)
        } else {
            Ok(())
        }
    }
    fn handle<M>(&self, slot: usize) -> EntityHandle<M> {
        EntityHandle {
            slot,
            owner: self.owner.clone(),
            model: std::marker::PhantomData,
        }
    }
    fn row<M: TrackedEntity>(&self, handle: &EntityHandle<M>) -> DbResult<&TrackedRow<M>> {
        if !std::sync::Arc::ptr_eq(&handle.owner, &self.owner) {
            return Err(DbError::InvalidInput("handle belongs to another context"));
        }
        self.entries
            .get(handle.slot)
            .and_then(|entry| entry.any().downcast_ref())
            .ok_or(DbError::InvalidInput("invalid entity handle"))
    }
    fn row_mut<M: TrackedEntity>(
        &mut self,
        handle: &EntityHandle<M>,
    ) -> DbResult<&mut TrackedRow<M>> {
        self.ready()?;
        self.row(handle)?;
        Ok(self.entries[handle.slot].any_mut().downcast_mut().unwrap())
    }
    fn capacity(&self) -> DbResult<()> {
        self.ready()?;
        if self.entries.len() >= self.options.row_limit {
            Err(DbError::RowLimitExceeded)
        } else {
            Ok(())
        }
    }
    pub fn add<M: TrackedEntity>(&mut self, input: M::New) -> DbResult<EntityHandle<M>> {
        self.capacity()?;
        let slot = self.entries.len();
        self.entries.push(Box::new(TrackedRow::<M> {
            original: None,
            current: None,
            insert: Some(input),
            removed: false,
        }));
        Ok(self.handle(slot))
    }
    /// Queries the database; an already-tracked identity retains its original snapshot and edits.
    pub async fn find<M: TrackedEntity>(
        &mut self,
        key: &M::Key,
    ) -> DbResult<Option<EntityHandle<M>>> {
        self.ready()?;
        let snapshot = self.options.run(M::fetch(self.client, key)).await?;
        let Some(snapshot) = snapshot else {
            return Ok(None);
        };
        let identity = (std::any::TypeId::of::<M>(), snapshot.identity.clone());
        if let Some(slot) = self.identities.get(&identity) {
            return Ok(Some(self.handle(*slot)));
        }
        self.capacity()?;
        let slot = self.entries.len();
        self.entries.push(Box::new(TrackedRow::loaded(snapshot)));
        self.identities.insert(identity, slot);
        Ok(Some(self.handle(slot)))
    }
    pub fn get<M: TrackedEntity>(&self, handle: &EntityHandle<M>) -> DbResult<&M> {
        let row = self.row(handle)?;
        if row.state() == EntityState::Detached {
            return Err(DbError::NotFound);
        }
        row.current.as_ref().ok_or(DbError::InvalidInput(
            "added entity is available after save_changes; edit its insert input before saving",
        ))
    }
    pub fn edit<M: TrackedEntity>(&mut self, handle: &EntityHandle<M>) -> DbResult<&mut M> {
        let row = self.row_mut(handle)?;
        if row.removed {
            return Err(DbError::InvalidInput("cannot edit a removed entity"));
        }
        row.current.as_mut().ok_or(DbError::InvalidInput(
            "added entity has an insert input until save_changes succeeds",
        ))
    }
    /// Local inspection remains available after uncertain saves; this is not database confirmation.
    pub fn insert_input<M: TrackedEntity>(&self, handle: &EntityHandle<M>) -> DbResult<&M::New> {
        self.row(handle)?
            .insert
            .as_ref()
            .ok_or(DbError::InvalidInput("entity is not pending insertion"))
    }
    pub fn edit_insert<M: TrackedEntity>(
        &mut self,
        handle: &EntityHandle<M>,
    ) -> DbResult<&mut M::New> {
        let row = self.row_mut(handle)?;
        if row.removed {
            return Err(DbError::InvalidInput("cannot edit a removed entity"));
        }
        row.insert
            .as_mut()
            .ok_or(DbError::InvalidInput("entity is not pending insertion"))
    }
    pub fn state<M: TrackedEntity>(&self, handle: &EntityHandle<M>) -> DbResult<EntityState> {
        Ok(self.row(handle)?.state())
    }
    pub fn remove<M: TrackedEntity>(&mut self, handle: &EntityHandle<M>) -> DbResult<()> {
        self.row_mut(handle)?.removed = true;
        Ok(())
    }
    /// Explicitly discards local edits and fetches a fresh version; a missing row detaches the handle.
    pub async fn reload<M: TrackedEntity>(&mut self, handle: &EntityHandle<M>) -> DbResult<()> {
        self.ready()?;
        let old_identity = self
            .row(handle)?
            .identity()
            .ok_or(DbError::InvalidInput("cannot reload an unsaved entity"))?;
        let key = M::key(&self.row(handle)?.original.as_ref().unwrap().entity);
        let snapshot = self.options.run(M::fetch(self.client, &key)).await?;
        if snapshot
            .as_ref()
            .is_some_and(|s| s.identity != old_identity.1)
        {
            return Err(DbError::InvalidInput(
                "reload key identifies a different entity",
            ));
        }
        self.identities.remove(&old_identity);
        let replacement = match snapshot {
            Some(snapshot) => {
                self.identities.insert(old_identity, handle.slot);
                TrackedRow::loaded(snapshot)
            }
            None => TrackedRow::<M> {
                original: None,
                current: None,
                insert: None,
                removed: true,
            },
        };
        self.entries[handle.slot] = Box::new(replacement);
        Ok(())
    }
    /// Returns entity writes committed. Failed confirmed rollbacks retain all pending edits.
    pub async fn save_changes(&mut self) -> DbResult<usize> {
        self.ready()?;
        self.options.validate()?;
        let pending: Vec<usize> = self
            .entries
            .iter()
            .enumerate()
            .filter(|(_, row)| {
                matches!(
                    row.state(),
                    EntityState::Added | EntityState::Modified | EntityState::Deleted
                )
            })
            .map(|(i, _)| i)
            .collect();
        batch_size(pending.len())?;
        for entry in &self.entries {
            entry.validate()?;
        }
        if pending.is_empty() {
            return Ok(0);
        }
        let started = std::time::Instant::now();
        let options = self.options.clone();
        let begin_options = remaining_options(&options, started)?;
        self.poisoned = true;
        // Set before the first await: dropping this future must never leave a retryable tracker.
        let tx = begin_options
            .run(async { self.client.transaction().await.map_err(DbError::database) })
            .await
            .map_err(|error| DbError::SaveOutcomeUnknown(Box::new(error)))?;
        let result = remaining_options(&options, started);
        let staged = match result {
            Ok(remaining) => {
                remaining
                    .run(async {
                        let mut saved = Vec::new();
                        for index in &pending {
                            options.validate()?;
                            check_deadline(started, options.timeout)?;
                            saved.push((*index, self.entries[*index].save(&tx).await?));
                        }
                        let mut identities = std::collections::HashMap::new();
                        for (index, original) in self.entries.iter().enumerate() {
                            let entry = saved
                                .iter()
                                .find(|(slot, _)| *slot == index)
                                .map(|(_, entry)| &**entry)
                                .unwrap_or(&**original);
                            if let Some(identity) = entry.identity() {
                                if identities.insert(identity, index).is_some() {
                                    return Err(DbError::InvalidInput(
                                        "save would track a duplicate entity identity",
                                    ));
                                }
                            }
                        }
                        Ok((saved, identities))
                    })
                    .await
            }
            Err(error) => Err(error),
        };
        let ((saved, identities), commit_options) = match staged
            .and_then(|saved| remaining_options(&options, started).map(|options| (saved, options)))
        {
            Ok(prepared) => prepared,
            Err(error) => {
                let (error, confirmed) = rollback_tracked_save(tx, error).await;
                self.poisoned = !confirmed;
                return Err(error);
            }
        };
        let commit = commit_options
            .run(async { tx.commit().await.map_err(DbError::database) })
            .await;
        if let Err(error) = commit {
            return Err(DbError::SaveOutcomeUnknown(Box::new(error)));
        }
        for (index, entry) in saved {
            self.entries[index] = entry;
        }
        self.identities = identities;
        self.poisoned = false;
        Ok(pending.len())
    }
}
async fn rollback_tracked_save(
    tx: tokio_postgres::Transaction<'_>,
    error: DbError,
) -> (DbError, bool) {
    match tokio::time::timeout(std::time::Duration::from_secs(5), tx.rollback()).await {
        Ok(Ok(())) => (error, true),
        result => {
            let rollback = match result {
                Ok(Err(native)) => DbError::database(native),
                _ => DbError::TimedOut,
            };
            (
                DbError::SaveOutcomeUnknown(Box::new(DbError::RollbackFailed {
                    operation: Box::new(error),
                    rollback: Box::new(rollback),
                })),
                false,
            )
        }
    }
}
fn remaining_options(
    options: &QueryOptions,
    started: std::time::Instant,
) -> DbResult<QueryOptions> {
    options.validate()?;
    let timeout = options
        .timeout
        .checked_sub(started.elapsed())
        .filter(|t| !t.is_zero())
        .ok_or(DbError::TimedOut)?;
    Ok(QueryOptions {
        timeout,
        ..options.clone()
    })
}
