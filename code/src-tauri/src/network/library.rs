//! Small encrypted collection. A stable ID identifies a saved route; the
//! revision rejects stale editors. Neither is a provider's catalog UUID.
use super::profile::{Profile, Saved, Snapshot};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc};
use uuid::Uuid;

const MAX_PROFILES: usize = 32;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct Key {
    pub id: Uuid,
    pub revision: Uuid,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Library {
    #[serde(default)]
    pub settings: super::policy::Settings,
    selected: Option<Uuid>,
    entries: Vec<Saved>,
}

impl Library {
    pub fn current(&self) -> Option<&Saved> {
        self.selected.and_then(|id| self.get(id))
    }

    pub fn get(&self, id: Uuid) -> Option<&Saved> {
        self.entries
            .iter()
            .find(|s| s.profile.key.is_some_and(|key| key.id == id))
    }

    pub fn snapshot(&self, id: Uuid) -> Option<&Arc<Snapshot>> {
        self.entries
            .iter()
            .filter_map(|e| e.snapshot.as_ref())
            .find(|s| s.catalog.id == id)
    }

    // The status menu never receives URLs, tokens, or subscription contents.
    pub fn summary(&self) -> Value {
        let items: Vec<_> = self
            .entries
            .iter()
            .map(|s| {
                json!({
                    "key": s.profile.key, "name": s.profile.name
                })
            })
            .collect();
        json!({"selected": self.selected, "items": items})
    }

    pub fn validate(&self) -> Result<(), String> {
        self.settings.policy.compile()?;
        if self.entries.len() > MAX_PROFILES
            || self.selected.is_none() != self.entries.is_empty()
            || (self.selected.is_some() && self.current().is_none())
        {
            return Err("invalid_snapshot".into());
        }
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        let mut catalogs = HashSet::new();
        for s in &self.entries {
            let key = s.profile.key.ok_or("invalid_snapshot")?;
            if !ids.insert(key.id)
                || key.id.is_nil()
                || key.revision.is_nil()
                || s.snapshot
                    .as_ref()
                    .is_some_and(|v| !catalogs.insert(v.catalog.id))
            {
                return Err("invalid_snapshot".into());
            }
            let name = &s.profile.name;
            if name.trim().is_empty()
                || name.chars().count() > 64
                || name.chars().any(char::is_control)
            {
                return Err("invalid_name".into());
            }
            if !names.insert(name.trim().to_lowercase()) {
                return Err("duplicate_name".into());
            }
            s.validate()?;
        }
        Ok(())
    }

    fn index(&self, key: Key) -> Result<usize, String> {
        self.entries
            .iter()
            .position(|s| s.profile.key == Some(key))
            .ok_or_else(|| "stale_profile".into())
    }

    pub fn choose(&mut self, key: Key) -> Result<(), String> {
        self.index(key)?;
        self.selected = Some(key.id);
        Ok(())
    }

    pub fn remove(&mut self, key: Key, live: Option<Uuid>) -> Result<(), String> {
        let index = self.index(key)?;
        if live == Some(key.id) {
            return Err("active_profile".into());
        }
        self.entries.remove(index);
        if self.selected == Some(key.id) {
            self.selected = self
                .entries
                .first()
                .and_then(|s| s.profile.key)
                .map(|k| k.id);
        }
        Ok(())
    }

    // Changed copies are committed only after validation and the atomic vault write.
    pub fn put(&mut self, mut saved: Saved, select: bool) -> Result<Key, String> {
        let index = saved.profile.key.map(|key| self.index(key)).transpose()?;
        if index.is_none() && self.entries.len() >= MAX_PROFILES {
            return Err("profile_limit".into());
        }
        let key = Key {
            id: saved.profile.key.map_or_else(Uuid::new_v4, |k| k.id),
            revision: Uuid::new_v4(),
        };
        saved.profile.key = Some(key);
        saved.profile.name = saved.profile.name.trim().to_owned();
        if saved.profile.name.is_empty() {
            saved.profile.name = self.default_name(&saved.profile)?;
        }
        if let Some(index) = index {
            self.entries[index] = saved;
        } else {
            self.entries.push(saved);
        }
        if select || self.selected.is_none() {
            self.selected = Some(key.id);
        }
        self.validate()?;
        Ok(key)
    }

    fn default_name(&self, profile: &Profile) -> Result<String, String> {
        let base = if profile.subscription()? {
            "Subscription"
        } else {
            "Proxy"
        };
        (1..=MAX_PROFILES + 1)
            .map(|i| format!("{base} {i}"))
            .find(|candidate| {
                !self
                    .entries
                    .iter()
                    .any(|s| s.profile.name.eq_ignore_ascii_case(candidate))
            })
            .ok_or_else(|| "profile_limit".into())
    }
}
