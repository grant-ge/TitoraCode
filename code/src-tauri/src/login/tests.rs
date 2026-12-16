use super::*;

#[test]
fn authorization_stays_with_the_expected_provider_and_loopback() {
    let target = |host: &str, callback: &str| {
        format!("https://{host}/oauth/authorize?redirect_uri={callback}")
    };
    for (engine, host) in [
        (Engine::Claude, "claude.ai"),
        (Engine::Codex, "auth.openai.com"),
    ] {
        let local = "http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";
        let url = target(host, local);
        assert!(validate(engine, &url).is_ok());
        for invalid in [
            url.replace("https:", "http:"),
            url.replace(host, &format!("{host}.invalid")),
            url.replace(host, &format!("user@{host}")),
            url.replace(host, &format!("{host}:9000")),
            url.replace("localhost", "example.com"),
            url.replace("1455", "80"),
            url.replace("/oauth/authorize", "/other"),
            format!("{url}&redirect_uri={local}"),
        ] {
            assert!(validate(engine, &invalid).is_err());
        }
    }
}

#[test]
fn cancelled_and_stale_jobs_cannot_take_over_or_close_a_successor() {
    let request = Uuid::new_v4();
    let first = Reservation(Attempt::reserve(request).unwrap());
    let id = first.0.id;
    assert!(Attempt::reserve(Uuid::new_v4()).is_err());
    cli_cancel_login(request);
    assert!(!pending(id));
    drop(first);
    let next = Reservation(Attempt::reserve(Uuid::new_v4()).unwrap());
    closed(id);
    cli_cancel_login(request);
    assert!(pending(next.0.id));
    closed(next.0.id);
    assert!(!pending(next.0.id));
}

#[test]
fn installed_claude_endpoint_uses_local_callback_not_manual_code() {
    let url = "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A51783%2Fcallback";
    assert!(validate(Engine::Claude, url).is_ok());
    assert!(validate(Engine::Codex, url).is_err());
    let manual = "https://claude.com/cai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback";
    assert!(validate(Engine::Claude, manual).is_err());
}

#[tokio::test]
async fn deadline_reaps_an_unresponsive_login_process() {
    let mut cmd = cli::command("/bin/sleep".into());
    let child = cmd.arg("30").spawn().unwrap();
    let pid = child.id().unwrap();
    let job = Attempt {
        id: 0,
        request: Uuid::new_v4(),
        cancel: CancellationToken::new(),
        child: Mutex::new(Some(child)),
    };
    let result = job
        .supervise(std::future::pending(), Duration::from_millis(30))
        .await;
    assert_eq!(result.unwrap_err(), TIMEOUT);
    assert!(job.child.lock().unwrap().is_none());
    // SAFETY: signal zero only checks whether this test child still exists.
    assert_eq!(unsafe { libc::kill(pid as i32, 0) }, -1);
}

#[tokio::test]
async fn codex_rejects_unbounded_output_and_failed_requests() {
    for script in [
        "printf '{\"id\":1,\"error\":{\"message\":\"private\"}}\\n'; cat >/dev/null",
        "awk 'BEGIN {for(i=0;i<300000;i++) printf \"x\"}'",
    ] {
        let mut cmd = cli::command("/bin/sh".into());
        let mut child = cmd
            .args(["-c", script])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut rpc = codex::Server::new(child.stdin.take().unwrap(), child.stdout.take().unwrap());
        assert_eq!(rpc.start().await.unwrap_err(), FAILED);
        drop(rpc);
        let _ = child.wait().await;
    }
}
