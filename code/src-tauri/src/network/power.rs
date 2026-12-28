//! Sleep closes the local gateway immediately. Only a successful fresh
//! exit check may publish its port again. Never acquire a device lease here.
use super::*;

#[derive(Default)]
pub(super) enum Power {
    #[default]
    Ready,
    Sleeping,
    Checking(CancellationToken),
}
impl Power {
    pub(super) fn paused(&self) -> bool {
        !matches!(self, Self::Ready)
    }
    pub(super) fn sleep(&mut self) {
        if let Self::Checking(token) = self {
            token.cancel()
        }
        *self = Self::Sleeping;
    }
    fn wake(&mut self) -> Option<CancellationToken> {
        if !matches!(self, Self::Sleeping) {
            return None;
        }
        let token = CancellationToken::new();
        *self = Self::Checking(token.clone());
        Some(token)
    }
}

impl Network {
    #[cfg(target_os = "macos")]
    pub fn tray_status(&self) -> i32 {
        let d = self.data.lock().unwrap();
        if d.stage.is_some() || d.power.paused() {
            3
        } else if d.error.is_some() || d.live.as_ref().is_some_and(|l| l.probe.is_none()) {
            4
        } else if self.tunnel.has_lease() {
            if self.tunnel.system() {
                5
            } else {
                2
            }
        } else if d.live.is_some() {
            1
        } else {
            0
        }
    }

    #[cfg(target_os = "macos")]
    pub fn power(self: &Arc<Self>, app: &AppHandle, sleeping: bool) {
        if self.closing.load(Ordering::Acquire) {
            return;
        }
        if sleeping {
            {
                let mut d = self.data.lock().unwrap();
                d.power.sleep();
                d.access.suspend();
                self.gateway.route(0);
                self.tunnel.suspend();
            }
            crate::browser::suspend_proxies();
            self.cancel_all();
            crate::login::cancel_current();
            crate::versions::cancel_current();
            crate::updates::cancel_current();
            self.publish(app);
            return;
        }
        let Some(token) = self.data.lock().unwrap().power.wake() else {
            return;
        };
        let net = self.clone();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // A selector rollback or persistent save can still be finishing.
            // A later sleep invalidates this whole wake cycle, including its wait.
            let job = tokio::select! {
                biased;
                _=token.cancelled()=>return,
                job=net.work.acquire()=>job
            };
            if token.is_cancelled() || net.closing.load(Ordering::Acquire) {
                return;
            }
            let current = net
                .data
                .lock()
                .unwrap()
                .live
                .as_ref()
                .map(|l| (l.core.clone(), l.saved.profile.clone()));
            let Some((core, profile)) = current else {
                let mut d = net.data.lock().unwrap();
                if token.is_cancelled() {
                    return;
                }
                d.power = Power::Ready;
                drop(d);
                net.finish(&app, job);
                return;
            };
            let verify = async {
                let first = net.check(&core, &profile).await;
                if matches!(&first,Err(e) if e=="verification_failed") {
                    // Wi-Fi may be unavailable for the first moments after wake.
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    net.check(&core, &profile).await
                } else {
                    first
                }
            };
            let result = tokio::select! {
                biased;
                _=token.cancelled()=>return,
                _=job.1.cancelled()=>Err("cancelled".into()),
                result=verify=>result
            };
            // Keep the gateway gated during cleanup. A newer sleep can still
            // invalidate this check while the native browser closes.
            if result.is_err() {
                let _ = crate::browser::close(&app).await;
            }
            let retired = {
                let mut d = net.data.lock().unwrap();
                if token.is_cancelled() || net.closing.load(Ordering::Acquire) {
                    return;
                }
                d.power = Power::Ready;
                match result {
                    Ok(probe) => {
                        if let Some(live) = &mut d.live {
                            live.probe = Some(probe);
                            d.access.activate(&core);
                            net.gateway.route(core.port);
                        }
                        None
                    }
                    Err(error) => {
                        d.access = Default::default();
                        d.error = Some(error);
                        d.live.take()
                    }
                }
            };
            drop(retired);
            drop(core);
            net.finish(&app, job);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coalesce_duplicate_wakes_and_cancel_stale_checks() {
        let mut p = Power::Ready;
        assert!(p.wake().is_none());
        p.sleep();
        let old = p.wake().unwrap();
        assert!(p.paused() && p.wake().is_none());
        p.sleep();
        assert!(old.is_cancelled());
        let next = p.wake().unwrap();
        assert!(!next.is_cancelled());
    }
}
