use std::time::{SystemTime, UNIX_EPOCH};

use crate::domain::catalog::{CatalogItem, MediaType};

use super::*;

pub(super) fn load_watchlist(store: &dyn GatewayStore) -> Vec<WatchlistEntry> {
    store
        .read_state(GatewayStateFile::Watchlist)
        .and_then(|contents| serde_json::from_str(&contents).ok())
        .unwrap_or_default()
}

fn same_item(left: &CatalogItem, right: &CatalogItem) -> bool {
    left.plugin_id == right.plugin_id && left.media_type == right.media_type && left.id == right.id
}

fn now_ms() -> u64 {
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    u64::try_from(millis).unwrap_or(u64::MAX)
}

impl Gateway {
    #[must_use]
    pub fn watchlist(&self) -> Vec<WatchlistEntry> {
        let mut entries = self.watchlist.read().unwrap_or_else(|e| e.into_inner()).clone();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.added_at_ms));
        entries
    }

    pub fn add_to_watchlist(&self, item: CatalogItem) -> GatewayResult<WatchlistEntry> {
        let mut entries = self.watchlist.write().unwrap_or_else(|e| e.into_inner());
        let entry = if let Some(existing) =
            entries.iter_mut().find(|entry| same_item(&entry.item, &item))
        {
            existing.item = item;
            existing.clone()
        } else {
            let entry = WatchlistEntry { item, added_at_ms: now_ms() };
            entries.push(entry.clone());
            entry
        };
        self.write_state_json(GatewayStateFile::Watchlist, &*entries)?;
        Ok(entry)
    }

    pub fn remove_from_watchlist(
        &self,
        plugin_id: &str,
        media_type: MediaType,
        id: &str,
    ) -> GatewayResult<()> {
        let mut entries = self.watchlist.write().unwrap_or_else(|e| e.into_inner());
        let before = entries.len();
        entries.retain(|entry| {
            entry.item.plugin_id != plugin_id
                || entry.item.media_type != media_type
                || entry.item.id != id
        });
        if entries.len() != before {
            self.write_state_json(GatewayStateFile::Watchlist, &*entries)?;
        }
        Ok(())
    }
}
