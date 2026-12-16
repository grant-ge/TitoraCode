//! One cancellable operation at a time. A late cancel only affects its request.
use std::sync::Mutex;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq)]
enum Owner {
    Page(Uuid),
    Host,
}

pub struct Lane {
    slot: Mutex<Option<(Owner, CancellationToken)>>,
    busy: &'static str,
    idle: tokio::sync::Notify,
}
pub struct Job<'a>(&'a Lane, pub CancellationToken);
impl Drop for Job<'_> {
    fn drop(&mut self) {
        self.0.slot.lock().unwrap().take();
        self.0.idle.notify_waiters();
    }
}
impl Lane {
    pub const fn new(busy: &'static str) -> Self {
        Self {
            slot: Mutex::new(None),
            idle: tokio::sync::Notify::const_new(),
            busy,
        }
    }
    pub fn begin(&self, id: Uuid) -> Result<Job<'_>, String> {
        self.claim(Owner::Page(id))
    }
    pub fn begin_host(&self) -> Result<Job<'_>, String> {
        self.claim(Owner::Host)
    }
    fn claim(&self, owner: Owner) -> Result<Job<'_>, String> {
        let mut slot = self.slot.lock().unwrap();
        if slot.is_some() {
            return Err(self.busy.into());
        }
        let cancel = CancellationToken::new();
        *slot = Some((owner, cancel.clone()));
        Ok(Job(self, cancel))
    }
    #[cfg(target_os = "macos")]
    pub async fn acquire(&self) -> Job<'_> {
        loop {
            let idle = self.idle.notified();
            if let Ok(job) = self.begin_host() {
                return job;
            }
            idle.await;
        }
    }
    pub fn cancel_page(&self) {
        if let Some((Owner::Page(_), token)) = &*self.slot.lock().unwrap() {
            token.cancel()
        }
    }
    pub fn cancel(&self, id: Option<Uuid>) {
        if let Some((key, token)) = &*self.slot.lock().unwrap() {
            if id.is_none_or(|id| Owner::Page(id) == *key) {
                token.cancel()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn page_loss_does_not_cancel_host_recovery_but_shutdown_does() {
        let lane = Lane::new("busy");
        let page = lane.begin(Uuid::new_v4()).unwrap();
        lane.cancel_page();
        assert!(page.1.is_cancelled());
        drop(page);
        let host = lane.begin_host().unwrap();
        lane.cancel_page();
        assert!(!host.1.is_cancelled());
        lane.cancel(None);
        assert!(host.1.is_cancelled());
    }
}
