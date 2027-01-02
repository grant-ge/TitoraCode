#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod chat;
use chat::*;
mod cli;
#[cfg(target_os = "macos")]
mod desktop;
mod history;
mod lane;
mod login;
mod network;
mod transfer;
mod updates;
mod versions;
use network::Network;
mod terminal;
use history::*;
use std::sync::Arc;

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn private_dir(path: &std::path::Path) -> std::io::Result<()> {
    let mut options = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        options.mode(0o700);
    }
    options.recursive(true).create(path)?;
    if !path.symlink_metadata()?.is_dir() {
        return Err(std::io::Error::other("Invalid private directory"));
    }
    Ok(())
}

mod workspace;

use tauri::{webview::PageLoadEvent, Manager, RunEvent, WebviewWindowBuilder};
use terminal::*;
use workspace::*;

#[tauri::command]
fn host_info(
    #[allow(unused_variables)] app: tauri::AppHandle,
    network: tauri::State<Arc<Network>>,
) -> serde_json::Value {
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        os => os,
    };
    #[cfg(target_os = "macos")]
    let interrupted = app.state::<desktop::Workspace>().interrupted();
    #[cfg(not(target_os = "macos"))]
    let interrupted = false;
    #[cfg(target_os = "macos")]
    let can_set_default = browser::macos::supported(&app);
    #[cfg(not(target_os = "macos"))]
    let can_set_default = cfg!(any(windows, target_os = "linux"));
    serde_json::json!({"platform":platform,"browserProfiles":browser::profiles_enabled(&app),"canSetDefaultBrowser":can_set_default,"interrupted":interrupted,"appUpdates":updates::SUPPORTED,"cliVersions":versions::SUPPORTED,"homedir":std::env::home_dir(),"mihomo":network.available(),"tunnelCapable":network.tunnel_capable()})
}

#[cfg(target_os = "macos")]
fn reopen(window: &tauri::WebviewWindow) {
    #[cfg(debug_assertions)]
    if background::passive() {
        background::show_passive();
        window.state::<Terminals>().set_hidden(false);
        return;
    }
    let _ = window.unminimize();
    if window.show().is_ok() {
        window.state::<Terminals>().set_hidden(false);
        let _ = window.set_focus();
    }
}

#[cfg(all(debug_assertions, target_os = "macos"))]
#[path = "../tests/smoke/background.rs"]
mod background;

// Both navigation and unexpected WebContent termination invalidate the old
// JS channels. PTYs and the verified network belong to the host.
fn detach_page(app: &tauri::AppHandle) {
    app.state::<Terminals>().detach();
    app.state::<Directories>().clear();
    app.state::<Arc<Chats>>().stop_all(false);
    app.state::<Arc<Network>>().detach();
    login::cancel_current();
    versions::cancel_current();
    updates::cancel_current();
}

fn workspace_builder(
    app: &tauri::AppHandle,
) -> tauri::Result<WebviewWindowBuilder<'_, tauri::Wry, tauri::AppHandle>> {
    Ok(
        WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
            .on_navigation(|url| {
                matches!(
                    (url.scheme(), url.host_str()),
                    ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                )
            })
            .on_page_load(|window, load| {
                if load.event() == PageLoadEvent::Started {
                    detach_page(window.app_handle());
                }
            }),
    )
}

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(network::supervisor::FLAG.as_ref()) {
        std::process::exit(if network::supervisor::run().is_ok() {
            0
        } else {
            1
        });
    }
    #[cfg(target_os = "linux")]
    let owner = match browser::linux::Instance::acquire() {
        Ok(instance) => instance,
        Err(_) => {
            eprintln!("TitoraCode could not accept this launch request.");
            std::process::exit(1);
        }
    };
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(desktop::terminated);
    let app = builder
        .manage(Terminals::default())
        .manage(Directories::default())
        .manage(PastedImages::default())
        .invoke_handler(tauri::generate_handler![
            host_info,
            #[cfg(target_os = "macos")]
            desktop::desktop_login,
            #[cfg(target_os = "macos")]
            desktop::desktop_menu,
            #[cfg(target_os = "macos")]
            desktop::desktop_acknowledge,
            #[cfg(target_os = "linux")]
            browser::linux::browser_default,
            #[cfg(windows)]
            browser::windows::browser_default,
            #[cfg(target_os = "macos")]
            browser::macos::browser_default,
            browser::browser_open,
            browser::browser_instances,
            browser::browser_remove_instance,
            browser::browser_stop_instance,
            browser::browser_has_windows,
            browser::browser_close_all,
            network::network_action,
            network::access::network_access,
            network::access::network_policy,
            network::access::network_share,
            network::access::network_copy,
            network::network_tunnel,
            network::service::network_service,
            network::network_state,
            network::traffic::network_traffic,
            network::network_cancel,
            network::network_profile,
            network::network_profiles,
            network::network_import,
            network::network_measure,
            network::network_catalog,
            updates::app_release,
            updates::cancel_release,
            cli::cli_info,
            cli::local::cli_choose,
            cli::diagnostics::cli_diagnose,
            versions::cli_versions,
            versions::cli_change,
            versions::cli_cancel_change,
            login::cli_login,
            login::cli_cancel_login,
            chat_list,
            chat_create,
            chat_rename,
            chat_delete,
            chat_history,
            chat_send,
            chat_cancel,
            session_list,
            session_search,
            session_page,
            session_delete,
            select_directory,
            is_directory,
            open_external,
            open_path,
            git_branch,
            directory_page,
            close_directory,
            read_preview,
            read_image,
            save_image,
            pty_create,
            pty_sessions,
            pty_cwd,
            pty_write,
            pty_resize,
            pty_attach,
            pty_detach,
            pty_consumed,
            pty_kill,
            pty_kill_all,
        ])
        .setup(move |app| {
            #[cfg(any(windows,target_os = "linux"))]
            network::recover_desktop();
            let root = app.path().app_local_data_dir()?.join("workspace-v1");
            #[cfg(debug_assertions)]
            let root = if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
                let sandbox = tempfile::tempdir()?;
                let dir = sandbox.path().to_owned();
                #[cfg(target_os = "macos")]
                std::fs::File::create_new(dir.join(".running-v1"))?;
                app.manage(sandbox);
                dir
            } else {
                root
            };
            #[cfg(target_os = "macos")]
            match desktop::Workspace::acquire(&root)? {
                Some(owner) => { app.manage(owner); }
                None => std::process::exit(0),
            }
            #[cfg(debug_assertions)]
            let assets =
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist/tauri-assets");
            #[cfg(not(debug_assertions))]
            let assets = app.path().resource_dir()?;
            app.manage(Arc::new(Network::new(
                assets.join("mihomo/mihomo").with_extension(std::env::consts::EXE_EXTENSION),
                root.clone(),
            )));
            app.manage(updates::Updates::new(root.join("updates-v1"), &app.config().identifier, app.package_info().version.clone()));
            cli::initialize(root.join("local-tools-v1"));
            versions::initialize(root.join("cli-v1"));
            app.manage(Arc::new(Chats::new(root.join("chats"))));
            app.manage(Arc::new(History::new(root.join("recordings"))));
            #[cfg(target_os = "linux")]
            if let Some(owner) = owner {
                if owner.start(app.handle().clone()) {
                    return Ok(());
                }
            }
            #[cfg(windows)]
            let instance=match browser::windows::Instance::acquire(&root)? {
                Some(owner)=>owner,
                None=>std::process::exit(0),
            };
            let builder = workspace_builder(app.handle())?;
            #[cfg(debug_assertions)]
            let builder = if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
                let handle = app.handle().clone();
                let soak = std::env::var("TITORA_NETWORK_SOAK_SECONDS")
                    .ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0).min(86400);
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(90 + soak));
                    eprintln!("Workspace test timed out");
                    #[cfg(windows)]
                    std::thread::spawn(|| {
                        std::thread::sleep(std::time::Duration::from_secs(10));
                        std::process::exit(1);
                    });
                    handle.exit(1);
                });
                // Run unattended measurements in a separate test window without
                // taking keyboard focus. The interactive smoke keeps normal activation.
                #[cfg(target_os = "macos")]
                let builder = if ["TITORA_TEST_LOAD", "TITORA_TEST_MODEL_PORT", "TITORA_TEST_NO_FOCUS"]
                    .iter()
                    .any(|name| std::env::var_os(name).is_some())
                {
                    app.handle().set_activation_policy(tauri::ActivationPolicy::Accessory)?;
                    if background::passive() {
                        builder.visible(false).focused(false).focusable(false).shadow(false)
                    } else {
                        builder.focused(false)
                    }
                } else {
                    builder
                };
                builder
                    .incognito(true)
                    .initialization_script(format!(
                        "window.testProject = {}; window.testSubscription = {}; window.testNetworkOnly = {}; window.testSoakSeconds = {soak}; window.testLoad = {}; window.testProjects = {};",
                        serde_json::to_string(env!("CARGO_MANIFEST_DIR"))?,
                        serde_json::to_string(&std::env::var("TITORA_NETWORK_SMOKE").ok())?,
                        std::env::var_os("TITORA_NETWORK_ONLY").is_some(),
                        serde_json::to_string(&std::env::var("TITORA_TEST_LOAD").ok())?,
                        std::env::var_os("TITORA_TEST_MODEL_PORT").is_some(),
                    ))
                    .initialization_script(include_str!("../../tests/bench/workspace.js"))
                    .initialization_script(include_str!("../../tests/bench/terminal.js"))
                    .initialization_script(include_str!("../tests/smoke/workflows.js"))
                    .initialization_script(include_str!("../tests/smoke/projects.js"))
                    .initialization_script(include_str!("../tests/smoke/soak.js"))
                    .initialization_script(include_str!("../tests/smoke/network.js"))
                    .initialization_script(include_str!("../tests/workspace.js"))
                    .on_document_title_changed(|window, title| {
                        if let Some(result) = title.strip_prefix("TitoraTest:") {
                            #[cfg(target_os = "macos")]
                            if let Some(id) = result.strip_prefix("HIDE ") {
                                background::check(window.clone(), id.to_owned());
                                return;
                            }
                            #[cfg(target_os = "macos")]
                            if result.starts_with("BROWSER ") {
                                unsafe extern "C" {
                                    fn titora_browser_probe() -> i32;
                                }
                                // SAFETY: local debug window on the AppKit thread.
                                let status = unsafe { titora_browser_probe() };
                                let _ = window.eval(format!("window.testBrowserStatus = {status}"));
                                return;
                            }
                            #[cfg(target_os = "macos")]
                            if let Some(power) = result.strip_prefix("POWER ") {
                                let sleeping = power.starts_with("sleep");
                                window.state::<Arc<Network>>().power(window.app_handle(), sleeping);
                                let _ = window.eval(format!("window.testPower = {}", serde_json::to_string(power).unwrap()));
                                return;
                            }
                            if result.starts_with("CRASH ") {
                                window.state::<Arc<Network>>().crash_for_test();
                                return;
                            }
                            if result.starts_with("STEP sample ") {
                                println!("{result} {}", std::process::id());
                                return;
                            }
                            if result.starts_with("FAIL") {
                                window.state::<Terminals>().report_buffers();
                            }
                            println!("{result}");
                            if result.starts_with("STEP ") {
                                return;
                            }
                            window.app_handle().exit(if result.starts_with("PASS") {
                                0
                            } else {
                                1
                            });
                        }
                    })
            } else {
                builder
            };
            let _window = builder.build()?;
            #[cfg(windows)]
            instance.start(app.handle().clone());
            #[cfg(target_os = "macos")]
            {
                desktop::install(&_window)?;
                #[cfg(debug_assertions)]
                if background::passive() {
                    background::show_passive();
                }
                #[cfg(debug_assertions)]
                if std::env::var_os("TITORA_TAURI_SMOKE").is_some()
                    && std::env::var_os("TITORA_TEST_SAMPLE_ACK").is_some()
                {
                    background::sample_acknowledgements(_window.clone());
                }
                let window = _window.clone();
                _window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        desktop::hide(&window);
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to initialize TitoraCode");
    #[cfg(target_os = "macos")]
    let mut links = browser::macos::Links::new(app.handle());
    app.run(move |app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => links.enqueue(urls),
        #[cfg(target_os = "macos")]
        RunEvent::Ready => links.start(app),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Some(window) = app.get_webview_window("main") {
                reopen(&window);
            }
        }
        RunEvent::Exit => {
            #[cfg(target_os = "macos")]
            links.stop();
            #[cfg(target_os = "macos")]
            desktop::shutdown();
            login::shutdown();
            versions::cancel_current();
            updates::cancel_current();
            browser::shutdown();
            app.state::<Arc<Network>>().shutdown();
            app.state::<Arc<Chats>>().stop_all(true);
            app.state::<Terminals>().clear();
            app.state::<PastedImages>().clear();
            app.state::<Arc<History>>().drain();
            #[cfg(target_os = "macos")]
            app.state::<desktop::Workspace>().clean_exit();
        }
        _ => {}
    });
}

#[cfg(windows)]
fn system_binary(relative: &str) -> std::io::Result<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buf = [0u16; 32768];
    // SAFETY: GetSystemDirectoryW writes at most the specified buffer length.
    let len = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if len == 0 || len >= buf.len() {
        return Err(std::io::Error::last_os_error());
    }
    Ok(std::path::PathBuf::from(std::ffi::OsString::from_wide(&buf[..len])).join(relative))
}

#[cfg(windows)]
fn windows_resource(relative: &str) -> Option<std::path::PathBuf> {
    #[cfg(debug_assertions)]
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist/tauri-assets");
    #[cfg(not(debug_assertions))]
    let root = std::env::current_exe().ok()?.parent()?.to_owned();
    Some(root.join(relative))
}
