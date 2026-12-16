use super::*;
use std::{thread, time::Duration};

pub fn passive() -> bool {
    std::env::var_os("TITORA_TAURI_SMOKE").is_some()
        && std::env::var("TITORA_TEST_PASSIVE").as_deref() == Ok("1")
        && std::env::var_os("TITORA_TEST_LOAD").is_some()
}

pub fn show_passive() {
    unsafe extern "C" {
        fn tt_desktop_test_show();
    }
    // SAFETY: only called on AppKit's main thread after desktop::install.
    unsafe { tt_desktop_test_show() }
}

// Test-only pipe from the process sampler. Accept only a sequential u32,
// never a script or other command. The app event loop must stay responsive.
pub fn sample_acknowledgements(window: tauri::WebviewWindow) {
    use std::io::Read;
    thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        let mut bytes = [0; 4];
        for sequence in 1..=6000_u32 {
            if input.read_exact(&mut bytes).is_err()
                || u32::from_be_bytes(bytes) != sequence
                || window
                    .eval(format!("window.testSampleAck({sequence})"))
                    .is_err()
            {
                break;
            }
        }
    });
}

// Exercise the real close handler. Do not resume WebKit until the shell has
// finished a job whose output exceeds both the PTY and renderer limits.
pub fn check(window: tauri::WebviewWindow, id: String) {
    thread::spawn(move || {
        window.close().unwrap();
        let wait = |predicate: &dyn Fn() -> bool| {
            for _ in 0..400 {
                if predicate() {
                    return true;
                }
                thread::sleep(Duration::from_millis(20));
            }
            false
        };
        let hidden = || window.is_visible().is_ok_and(|visible| !visible);
        let done = || {
            pty_sessions(window.state())
                .iter()
                .any(|s| s.id == id && s.exited)
        };
        let command = "awk 'BEGIN {for(i=0;i<200000;i++) print i; print 9771*53}'; exit 0\r";
        if wait(&hidden)
            && pty_write(window.state(), id.clone(), command.into()).is_ok()
            && wait(&done)
            && hidden()
        {
            window.state::<desktop::Workspace>().signal_for_test();
            if !wait(&|| window.is_visible().is_ok_and(|visible| visible)) {
                eprintln!("FAIL second instance notification did not restore workspace");
                window.app_handle().exit(1);
            }
        } else {
            eprintln!("FAIL background shell did not finish while hidden");
            window.app_handle().exit(1);
        }
    });
}
