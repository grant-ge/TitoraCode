use super::*;
use std::io;

#[test]
fn conpty_replies_only_to_initial_cursor_query() {
    for (source, expected, response) in [
        ("\x1b[6nPS> \x1b[6n", "PS> \x1b[6n", true),
        ("PS> \x1b[6n", "PS> \x1b[6n", false),
        ("\x1b[?9001h", "\x1b[?9001h", false),
        ("\x1b[", "\x1b[", false),
        ("", "", false),
    ] {
        let (tx, rx) = mpsc::sync_channel(1);
        let mut output = String::new();
        conpty_start(source.as_bytes(), tx)
            .read_to_string(&mut output)
            .unwrap();
        assert_eq!(output, expected);
        assert_eq!(
            rx.try_recv().ok().as_deref(),
            response.then_some("\x1b[1;1R")
        );
    }
}

fn decode(body: InvokeResponseBody) -> String {
    match body {
        InvokeResponseBody::Json(data) => serde_json::from_str(&data).unwrap(),
        InvokeResponseBody::Raw(data) => String::from_utf8(data).unwrap(),
    }
}

fn subscribed_flow() -> (Arc<Flow>, mpsc::Receiver<String>) {
    let flow = Arc::new(Flow::default());
    let (tx, rx) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "tab".into(),
        Channel::new(move |body| {
            tx.send(decode(body)).unwrap();
            Ok(())
        }),
    );
    (flow, rx)
}

// Keep the timer far enough away to drive expiry explicitly in race tests.
fn bulk_frame(flow: &Arc<Flow>, rx: &mpsc::Receiver<String>) -> Instant {
    let bytes = "x".repeat(BULK_BYTES);
    assert!(flow.push(&bytes));
    assert_eq!(rx.try_recv().unwrap(), bytes);
    let mut b = flow.buffer.lock().unwrap();
    assert!(b.deadline.is_some() && !b.armed);
    let deadline = Instant::now() + Duration::from_secs(30);
    b.deadline = Some(deadline);
    deadline
}

#[test]
fn burst_deadline_never_slides_and_only_the_current_ack_releases_a_frame() {
    let (flow, rx) = subscribed_flow();
    let deadline = bulk_frame(&flow, &rx);
    flow.push("a");
    flow.acknowledge("old", BULK_BYTES);
    flow.acknowledge("tab", BULK_BYTES - 1);
    assert!(!flow.buffer.lock().unwrap().armed);
    flow.acknowledge("tab", 1);
    for _ in 0..100 {
        flow.push("🌱好");
    }
    {
        let b = flow.buffer.lock().unwrap();
        assert!(b.armed);
        assert_eq!(b.deadline, Some(deadline));
    }
    assert!(rx.try_recv().is_err());
    flow.expire(deadline);
    assert_eq!(rx.try_recv().unwrap(), format!("a{}", "🌱好".repeat(100)));
    assert_eq!(flow.buffer.lock().unwrap().outstanding, 301);
    flow.expire(deadline);
    assert!(rx.try_recv().is_err());
}

#[test]
fn small_echoes_and_input_bypass_batching_without_overtaking_an_ack() {
    let (flow, rx) = subscribed_flow();
    for key in ["q", "好", "🌱"] {
        flow.push(key);
        assert_eq!(rx.try_recv().unwrap(), key);
        flow.acknowledge("tab", key.encode_utf16().count());
    }
    let deadline = bulk_frame(&flow, &rx);
    flow.acknowledge("tab", BULK_BYTES);
    flow.push(&"b".repeat(1024));
    flow.prioritize();
    assert_eq!(rx.try_recv().unwrap(), "b".repeat(1024));
    flow.push("echo");
    flow.prioritize();
    flow.expire(deadline);
    assert!(rx.try_recv().is_err());
    flow.acknowledge("tab", 1024);
    assert_eq!(rx.try_recv().unwrap(), "echo");
}

#[test]
fn full_utf8_batch_is_sent_early_and_an_overdue_ack_never_waits() {
    let (flow, rx) = subscribed_flow();
    let deadline = bulk_frame(&flow, &rx);
    flow.acknowledge("tab", BULK_BYTES);
    let data = "好".repeat(BATCH_BYTES / 3);
    flow.push(&data[3..]);
    assert!(rx.try_recv().is_err());
    flow.push("好");
    assert_eq!(rx.try_recv().unwrap(), data);
    flow.push("trailing");
    flow.buffer.lock().unwrap().deadline = Some(Instant::now());
    flow.expire(deadline);
    flow.acknowledge("tab", BATCH_BYTES / 3);
    assert_eq!(rx.try_recv().unwrap(), "trailing");
}

#[test]
fn deferred_output_survives_hide_once_and_cannot_cross_subscriptions() {
    let (flow, rx) = subscribed_flow();
    let old = bulk_frame(&flow, &rx);
    flow.acknowledge("tab", BULK_BYTES);
    flow.push("before");
    flow.buffer.lock().unwrap().set_hidden(true);
    flow.push("hidden");
    flow.expire(old);
    assert!(rx.try_recv().is_err());
    flow.buffer.lock().unwrap().set_hidden(false);
    assert_eq!(rx.try_recv().unwrap(), "beforehidden");
    flow.acknowledge("tab", 12);
    let pending = bulk_frame(&flow, &rx);
    flow.acknowledge("tab", BULK_BYTES);
    flow.push("last");
    flow.detach(None);
    let (tx, replay) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "new".into(),
        Channel::new(move |body| {
            tx.send(decode(body)).unwrap();
            Ok(())
        }),
    );
    flow.expire(pending);
    assert!(replay.try_recv().unwrap().ends_with("last"));
    assert!(replay.try_recv().is_err() && rx.try_recv().is_err());
}

#[test]
fn runtime_flushes_a_quiet_tail() {
    let (flow, rx) = subscribed_flow();
    bulk_frame(&flow, &rx);
    flow.push("end");
    flow.buffer.lock().unwrap().deadline = Some(Instant::now() + Duration::from_millis(40));
    flow.acknowledge("tab", BULK_BYTES);
    assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), "end");
}

#[test]
fn scheduled_timer_does_not_keep_a_dropped_session_alive() {
    let (flow, rx) = subscribed_flow();
    bulk_frame(&flow, &rx);
    flow.acknowledge("tab", BULK_BYTES);
    flow.push("cancelled");
    let weak = Arc::downgrade(&flow);
    drop(flow);
    assert!(weak.upgrade().is_none());
}

#[test]
fn failed_deferred_send_releases_the_queue_and_keeps_replay() {
    let flow = Arc::new(Flow::default());
    flow.buffer.lock().unwrap().attach(
        "tab".into(),
        Channel::new(|_| Err(tauri::Error::WindowNotFound)),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    flow.buffer.lock().unwrap().deadline = Some(deadline);
    assert!(flow.push("中文🌱"));
    assert!(flow.buffer.lock().unwrap().armed);
    flow.expire(deadline);
    let mut b = flow.buffer.lock().unwrap();
    assert!(b.subscriber.is_none() && !b.armed && b.deadline.is_none());
    assert_eq!((b.outstanding, b.queued_units, b.queued.len()), (0, 0, 0));
    assert_eq!(
        String::from_utf16(b.text.make_contiguous()).unwrap(),
        "中文🌱"
    );
}

struct OneByte<'a>(&'a [u8]);

impl Read for OneByte<'_> {
    fn read(&mut self, dest: &mut [u8]) -> io::Result<usize> {
        self.0.read(&mut dest[..1])
    }
}

#[test]
fn decodes_split_utf8_and_preserves_invalid_characters() {
    let flow = Arc::new(Flow::default());
    read_output(OneByte("中文🌱".as_bytes()), &flow);
    read_output(OneByte(b"\xffA\xf0"), &flow);
    let mut buffer = flow.buffer.lock().unwrap();
    assert_eq!(
        String::from_utf16(buffer.text.make_contiguous()).unwrap(),
        "中文🌱�A�"
    );
}

#[test]
fn malformed_sequences_and_partial_eof_match_lossy_decoding_at_every_split() {
    let input = b"A\x00\x80\xf0\x9f\x8c\xb1\xe4\xb8\xad\xfe\xc2\xf1\x90\x80";
    for split in 0..=input.len() {
        let flow = Arc::new(Flow::default());
        read_output(input[..split].chain(&input[split..]), &flow);
        let mut b = flow.buffer.lock().unwrap();
        assert_eq!(
            String::from_utf16(b.text.make_contiguous()).unwrap(),
            String::from_utf8_lossy(input),
            "split at {split}"
        );
    }
}

#[test]
fn mixed_frames_use_utf16_counts_and_preserve_bom_nul_and_emoji() {
    let flow = Arc::new(Flow::default());
    let (tx, rx) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "tab".into(),
        Channel::new(move |body| {
            tx.send(body).unwrap();
            Ok(())
        }),
    );
    let small = "好🌱";
    let large = "\u{feff}中文\0🌱\r\n".repeat(900);
    let units = large.encode_utf16().count();
    flow.push(small);
    let first = rx.try_recv().unwrap();
    assert!(matches!(first, InvokeResponseBody::Json(_)));
    assert_eq!(decode(first), small);
    flow.push(&large);
    assert_eq!(flow.buffer.lock().unwrap().queued_units, units);
    flow.acknowledge("tab", 2);
    assert!(rx.try_recv().is_err());
    flow.acknowledge("tab", 1);
    let frame = rx.try_recv().unwrap();
    assert!(matches!(frame, InvokeResponseBody::Raw(_)));
    assert_eq!(decode(frame), large);
    flow.acknowledge("tab", large.len());
    assert_eq!(flow.buffer.lock().unwrap().outstanding, units);
    flow.acknowledge("tab", units);
    let b = flow.buffer.lock().unwrap();
    assert_eq!((b.outstanding, b.queued_units), (0, 0));
}

#[test]
fn failed_binary_send_drops_the_queue_and_preserves_a_bounded_replay() {
    let flow = Arc::new(Flow::default());
    flow.buffer.lock().unwrap().attach(
        "gone".into(),
        Channel::new(|frame| match frame {
            InvokeResponseBody::Json(_) => Ok(()),
            InvokeResponseBody::Raw(_) => Err(tauri::Error::WindowNotFound),
        }),
    );
    flow.push("x");
    flow.push(&"a".repeat(HIGH - 2));
    flow.acknowledge("gone", 1);
    assert!(flow.push("🌱"));
    let mut b = flow.buffer.lock().unwrap();
    assert!(b.subscriber.is_none());
    assert_eq!(
        (b.outstanding, b.queued_units, b.queued.capacity()),
        (0, 0, 0)
    );
    assert!(b.text.capacity() <= 2 * TAIL);
    assert_eq!(b.text.len(), TAIL);
    assert!(String::from_utf16(b.text.make_contiguous())
        .unwrap()
        .ends_with('🌱'));
}

#[test]
fn slow_consumer_keeps_one_replay_tail_without_losing_live_output() {
    let (flow, rx) = subscribed_flow();
    let chunk = "a".repeat(16 * 1024);
    for _ in 0..7 {
        assert!(flow.push(&chunk));
    }
    assert_eq!(rx.try_recv().unwrap(), chunk);
    {
        let buffer = flow.buffer.lock().unwrap();
        assert_eq!(buffer.text.len(), TAIL);
        assert!(buffer.text.capacity() <= 2 * TAIL);
        assert_eq!(buffer.queued_units, 6 * chunk.len());
    }
    flow.acknowledge("tab", chunk.len());
    assert_eq!(rx.try_recv().unwrap(), chunk.repeat(6));
    flow.acknowledge("tab", 6 * chunk.len());
    assert!(rx.try_recv().is_err());
}

#[test]
fn replacing_a_stalled_subscriber_discards_its_queue_and_preserves_unicode() {
    let (flow, rx) = subscribed_flow();
    flow.push("old");
    flow.push(&format!("{}🌱{}", "x".repeat(TAIL), "y".repeat(TAIL - 1)));
    assert_eq!(rx.try_recv().unwrap(), "old");
    let (tx, next) = mpsc::channel();
    {
        let mut b = flow.buffer.lock().unwrap();
        b.attach(
            "replacement".into(),
            Channel::new(move |body| {
                tx.send(decode(body)).unwrap();
                Ok(())
            }),
        );
        assert_eq!(b.queued.capacity(), 0);
        assert!(b.truncated);
    }
    let replay = next.try_recv().unwrap();
    assert_eq!(
        replay,
        format!(
            "[Earlier terminal output truncated]\r\n{}",
            "y".repeat(TAIL - 1)
        )
    );
    flow.detach(Some("tab"));
    flow.acknowledge("tab", 3);
    assert!(flow.push("live"));
    assert!(next.try_recv().is_err());
    flow.prioritize();
    flow.acknowledge("replacement", replay.encode_utf16().count());
    assert_eq!(next.try_recv().unwrap(), "live");
}

#[test]
fn replay_handles_uneven_reads_and_oversized_unicode_chunks() {
    let mut buffer = Buffer::default();
    for chunk in ["a".repeat(7000), "好🌱".repeat(TAIL), "b".repeat(88009)] {
        let units = buffer.remember(&chunk);
        assert_eq!(units, chunk.encode_utf16().count());
        assert!(buffer.text.capacity() <= 2 * TAIL);
        assert!(buffer.text.len() <= TAIL);
        let replay = String::from_utf16(buffer.text.make_contiguous()).unwrap();
        assert!(chunk.ends_with(&replay));
        assert!(buffer.text.len() >= units.min(TAIL) - 1);
    }
}

#[test]
fn replay_is_bounded_and_never_starts_with_half_a_surrogate() {
    let flow = Arc::new(Flow::default());
    flow.push(&format!("🌱{}", "A".repeat(TAIL - 1)));
    let mut b = flow.buffer.lock().unwrap();
    assert!(b.truncated);
    assert_eq!(b.text.len(), TAIL - 1);
    assert!(String::from_utf16(b.text.make_contiguous()).is_ok());
}

#[test]
fn only_the_current_subscriber_can_acknowledge_utf16_units() {
    let flow = Arc::new(Flow::default());
    flow.push("🌱");
    let attach = |key: &str| {
        flow.buffer
            .lock()
            .unwrap()
            .attach(key.into(), Channel::new(|_| Ok(())));
    };
    attach("old");
    attach("new");
    flow.acknowledge("old", 2);
    flow.acknowledge("new", 3);
    assert_eq!(flow.buffer.lock().unwrap().outstanding, 2);
    flow.acknowledge("new", 2);
    assert_eq!(flow.buffer.lock().unwrap().outstanding, 0);
}

#[test]
fn slow_renderer_pauses_until_low_water_then_keeps_the_tail() {
    let flow = Arc::new(Flow::default());
    let (tx, rx) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "tab".into(),
        Channel::new(move |_| {
            tx.send(()).unwrap();
            Ok(())
        }),
    );
    let output = flow.clone();
    let job = thread::spawn(move || output.push(&"x".repeat(HIGH)));
    rx.recv_timeout(Duration::from_secs(3)).unwrap();
    flow.acknowledge("tab", HIGH - LOW - 1);
    assert!(!job.is_finished());
    flow.acknowledge("tab", 1);
    assert!(job.join().unwrap());
    let mut buffer = flow.buffer.lock().unwrap();
    buffer.detach();
    assert_eq!(buffer.text.len(), TAIL);
    assert!(buffer.truncated);
}

#[test]
fn detaching_a_dead_renderer_releases_backpressure_without_stopping_the_pty() {
    let flow = Arc::new(Flow::default());
    let (sent, ready) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "stale".into(),
        Channel::new(move |_| {
            sent.send(()).unwrap();
            Ok(())
        }),
    );
    let output = flow.clone();
    let (complete, done) = mpsc::channel();
    let reader = thread::spawn(move || {
        let running = output.push(&"p".repeat(HIGH));
        complete.send(()).unwrap();
        running
    });
    ready.recv_timeout(Duration::from_secs(3)).unwrap();
    flow.detach(Some("another-tab"));
    assert_eq!(flow.buffer.lock().unwrap().outstanding, HIGH);
    flow.detach(None);
    done.recv_timeout(Duration::from_secs(3)).unwrap();
    assert!(reader.join().unwrap());
    assert!(flow.push("still running"));
    let mut buffer = flow.buffer.lock().unwrap();
    assert_eq!(buffer.outstanding, 0);
    assert_eq!(buffer.text.len(), TAIL);
    assert!(String::from_utf16(buffer.text.make_contiguous())
        .unwrap()
        .ends_with("still running"));
}

#[test]
fn rejects_an_invalid_directory() {
    assert!(start(
        PathBuf::from("relative"),
        None,
        false,
        None,
        Default::default(),
        |_, _| {}
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn interactive_shell_can_resize_write_and_exit() {
    let (tx, rx) = mpsc::channel();
    let session = start(
        std::env::temp_dir(),
        None,
        false,
        None,
        Default::default(),
        move |id, code| tx.send((id, code)).unwrap(),
    )
    .unwrap();
    {
        let device = session.device.lock().unwrap();
        let shell = device.as_ref().unwrap();
        shell.master.resize(size(91, 32)).unwrap();
        shell.input.send("exit 23\r".to_owned()).unwrap();
    }
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(8)).unwrap(),
        (session.meta.id.clone(), 23)
    );
    assert!(session.device.lock().unwrap().is_none());
}

#[test]
fn hidden_workspace_keeps_only_unsent_tail_without_waiting_for_ack() {
    let flow = Arc::new(Flow::default());
    let (tx, rx) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "tab".into(),
        Channel::new(move |body| {
            tx.send(decode(body)).unwrap();
            Ok(())
        }),
    );
    flow.push("visible");
    assert_eq!(rx.try_recv().unwrap(), "visible");
    let hide = |value| flow.buffer.lock().unwrap().set_hidden(value);
    hide(true);
    flow.push("中文");
    hide(true);
    flow.push("🌱");
    assert!(rx.try_recv().is_err());
    hide(false);
    hide(false);
    for _ in 0..32 {
        hide(true);
        flow.push("!");
        hide(false);
    }
    assert!(rx.try_recv().is_err());
    flow.acknowledge("tab", "visible".len());
    assert_eq!(rx.try_recv().unwrap(), format!("中文🌱{}", "!".repeat(32)));
    flow.acknowledge("tab", 36);
    assert!(rx.try_recv().is_err());
    hide(true);
    flow.push(&format!("{}🌱", "a".repeat(HIGH * 3)));
    assert_eq!(flow.buffer.lock().unwrap().text.len(), TAIL);
    hide(false);
    let replay = rx.try_recv().unwrap();
    assert!(replay.contains("truncated"));
    assert!(replay.ends_with('🌱'));
}

#[cfg(unix)]
#[test]
fn closing_workspace_reaps_shells_that_ignore_hangup() {
    let state = Terminals::default();
    let mut pids = Vec::new();
    for _ in 0..3 {
        let session = start(
            std::env::temp_dir(),
            None,
            false,
            None,
            Default::default(),
            |_, _| {},
        )
        .unwrap();
        {
            let current = session.device.lock().unwrap();
            let device = current.as_ref().unwrap();
            pids.push(device.pid.unwrap() as i32);
            device
                .input
                .send("trap '' HUP; echo $((9837*13))\r".into())
                .unwrap();
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        while !String::from_utf16_lossy(session.flow.buffer.lock().unwrap().text.make_contiguous())
            .contains("127881")
        {
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(Duration::from_millis(20));
        }
        state
            .sessions
            .lock()
            .unwrap()
            .insert(session.meta.id.clone(), session);
    }
    state.clear();
    for pid in pids {
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }
}

#[test]
fn exit_waits_for_every_detached_reaper_without_holding_sessions() {
    let state = Arc::new(Terminals::default());
    let first = state.reapers.register();
    let second = state.reapers.register();
    let exiting = state.clone();
    let (tx, rx) = mpsc::channel();
    let worker = thread::spawn(move || {
        exiting.clear();
        tx.send(()).unwrap();
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while state.generation.load(std::sync::atomic::Ordering::Relaxed) == 0 {
        assert!(std::time::Instant::now() < deadline);
        thread::yield_now();
    }
    drop(first);
    assert_eq!(
        rx.recv_timeout(Duration::from_millis(30)),
        Err(mpsc::RecvTimeoutError::Timeout)
    );
    assert!(state.sessions.try_lock().is_ok());
    drop(second);
    rx.recv_timeout(Duration::from_secs(3)).unwrap();
    worker.join().unwrap();
}

#[test]
fn async_close_reaps_children_and_invalidates_pending_creation_even_when_empty() {
    let state = Terminals::default();
    let session = start(
        std::env::temp_dir(),
        None,
        false,
        None,
        Default::default(),
        |_, _| {},
    )
    .unwrap();
    let device = session.device.clone();
    state
        .sessions
        .lock()
        .unwrap()
        .insert(session.meta.id.clone(), session);
    tauri::async_runtime::block_on(state.close_all()).unwrap();
    assert!(state.sessions.lock().unwrap().is_empty());
    assert!(device.lock().unwrap().is_none());
    tauri::async_runtime::block_on(state.close_all()).unwrap();
    assert_eq!(
        state.generation.load(std::sync::atomic::Ordering::Relaxed),
        2
    );
    assert_eq!(*state.reapers.active.lock().unwrap(), 0);
}

#[test]
fn burst_is_batched_until_ack_and_hidden_output_is_recovered_once() {
    let flow = Arc::new(Flow::default());
    let (tx, rx) = mpsc::channel();
    flow.buffer.lock().unwrap().attach(
        "a".into(),
        Channel::new(move |body| {
            tx.send(decode(body)).unwrap();
            Ok(())
        }),
    );
    flow.push("first");
    assert_eq!(rx.try_recv().unwrap(), "first");
    for _ in 0..4000 {
        flow.push("a");
    }
    assert!(rx.try_recv().is_err());
    flow.acknowledge("a", 5);
    assert_eq!(rx.try_recv().unwrap(), "a".repeat(4000));
    flow.push("排队🌱");
    flow.buffer.lock().unwrap().set_hidden(true);
    flow.acknowledge("a", 4000);
    flow.push("后台");
    flow.buffer.lock().unwrap().set_hidden(false);
    assert_eq!(rx.try_recv().unwrap(), "排队🌱后台");
    assert!(rx.try_recv().is_err());
}
