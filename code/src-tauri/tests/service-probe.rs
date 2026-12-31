#![cfg(unix)]

// No networking, credentials, routing commands or child processes.
#[path = "../../helper/tunnel/src/activation.rs"]
mod activation;

fn main() {
    activation::run(
        "/Applications/Titora Network Check.app/Contents/Library/LaunchServices/com.titora.code.smcheck.network",
        "probe",
        |uid, _| if uid != 0 { 42 } else { 0 },
    );
}
