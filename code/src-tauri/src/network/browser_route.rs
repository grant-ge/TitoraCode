//! A named browser owns its own authenticated loopback route. Never change
//! the workspace selector, export ports, or acquire a device lease here.
use super::*;

pub(crate) struct BrowserRoute {
    gateway: Gateway,
    core: Option<Arc<Core>>,
    regional: Regional,
}

impl BrowserRoute {
    pub fn launch(&self) -> Launch<'_> {
        Launch {
            version: 0,
            regional: self.regional,
            proxy: self
                .gateway
                .port()
                .map(|port| (port, self.gateway.password())),
        }
    }

    pub async fn lost(&self) {
        let Some(core) = &self.core else {
            return std::future::pending().await;
        };
        while core.running() {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        self.gateway.close();
    }
}

impl Network {
    pub(crate) fn can_start_browser(&self) -> bool {
        !self.closing.load(Ordering::Acquire) && !self.data.lock().unwrap().power.paused()
    }

    pub(crate) async fn isolated_browser(
        self: &Arc<Self>,
        id: Option<Uuid>,
        node: Option<&str>,
        region: &str,
    ) -> Result<BrowserRoute, String> {
        if !self.can_start_browser() {
            return Err("network_unavailable".into());
        }
        if !region::valid(region) {
            return Err("invalid_region".into());
        }
        let gateway = Gateway::new();
        let Some(id) = id else {
            if node.is_some() || region == "exit" {
                return Err("invalid_region".into());
            }
            return Ok(BrowserRoute {
                gateway,
                core: None,
                regional: Regional::resolve(region, None),
            });
        };
        let library = self.library().await?;
        let mut saved = library.get(id).ok_or("stale_profile")?.clone();
        if let Some(name) = node {
            saved.profile.choice.as_mut().ok_or("missing_node")?.nodes = Some(name.to_owned());
        }
        saved.profile.region = region.to_owned();
        saved.validate()?;
        let mut settings = library.settings.clone();
        settings.policy.fixed = false;
        settings.policy.extras = false;
        gateway.bind().await?;
        let core = self
            .launch(
                saved.profile.clone(),
                saved.snapshot,
                Some((gateway.password().to_owned(), settings)),
            )
            .await?;
        core.apply(&saved.profile).await?;
        let probe = self.check(&core, &saved.profile).await?;
        if matches!(probe.regional, Regional::Unresolved) {
            return Err("invalid_region".into());
        }
        if !self.can_start_browser() {
            return Err("network_unavailable".into());
        }
        gateway.route(core.port);
        Ok(BrowserRoute {
            gateway,
            core: Some(core),
            regional: probe.regional,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn isolated_regions_are_per_instance_and_missing_routes_never_fall_back() {
        let root = tempfile::tempdir().unwrap();
        let net = Arc::new(Network::new(PathBuf::new(), root.path().into()));
        net.data.lock().unwrap().library = Some(Arc::new(Library::default()));
        let jp = net.isolated_browser(None, None, "jp").await.unwrap();
        let sg = net.isolated_browser(None, None, "sg").await.unwrap();
        assert_eq!(jp.launch().regional.timezone(), "Asia/Tokyo");
        assert_eq!(sg.launch().regional.timezone(), "Asia/Singapore");
        assert!(net.isolated_browser(None, None, "exit").await.is_err());
        assert!(net
            .isolated_browser(None, None, "../invalid")
            .await
            .is_err());
        assert!(net
            .isolated_browser(Some(Uuid::new_v4()), None, "jp")
            .await
            .is_err());
        assert!(net
            .isolated_browser(None, Some("orphan"), "auto")
            .await
            .is_err());
        net.shutdown();
        assert!(net.isolated_browser(None, None, "auto").await.is_err());
    }
}
