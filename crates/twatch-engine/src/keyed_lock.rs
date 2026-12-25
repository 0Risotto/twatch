//! Per-key asynchronous locks that release their key map entries when unused.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};

use tokio::sync::Mutex as AsyncMutex;

#[derive(Default)]
pub struct KeyedLock {
    locks: Mutex<HashMap<String, Weak<AsyncMutex<()>>>>,
}

impl KeyedLock {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Return the shared async lock for `key`.
    ///
    /// Callers keep the returned `Arc` while awaiting the guard, so the weak
    /// entry remains live until the last user drops it; stale entries are
    /// pruned on the next lookup.
    #[must_use]
    pub fn lock_for(&self, key: &str) -> Arc<AsyncMutex<()>> {
        let mut locks = self.locks.lock().unwrap_or_else(|e| e.into_inner());
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(key).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(AsyncMutex::new(()));
        locks.insert(key.to_owned(), Arc::downgrade(&lock));
        lock
    }
}

#[cfg(test)]
mod tests {
    use super::KeyedLock;

    #[test]
    fn shares_live_locks_and_prunes_unused_keys() {
        let locks = KeyedLock::new();
        let first = locks.lock_for("a");
        let second = locks.lock_for("a");
        assert!(std::sync::Arc::ptr_eq(&first, &second));
        let other = locks.lock_for("b");
        assert!(!std::sync::Arc::ptr_eq(&first, &other));

        drop(second);
        drop(other);
        drop(first);
        assert_eq!(locks.locks.lock().unwrap().len(), 2);

        let _fresh = locks.lock_for("c");
        assert_eq!(locks.locks.lock().unwrap().len(), 1);
    }
}
