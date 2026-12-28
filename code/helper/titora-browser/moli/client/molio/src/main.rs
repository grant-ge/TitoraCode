mod address;
mod address_target;
mod browser;
mod cli;
mod devtools;
mod download_page;
mod downloads;
mod favicon;
mod host;
mod icons;
mod palette;
mod surface;
mod text_input;
mod titora;
mod touch;
mod viewport_edit_sequence;

use std::{future, rc::Rc};

use clap::Parser;
use gpui::{
    App, Bounds, TitlebarOptions, WindowBounds, WindowOptions, point, prelude::*, px, size,
};
use tokio::sync::oneshot;

use crate::{browser::BrowserWindow, cli::Cli, host::BrowserHost};

fn main() -> anyhow::Result<()> {
    // Graphics helpers must not open a window or acquire the browser profile.
    if let Some(ok) = moli_webgl::initialize_executable() {
        anyhow::ensure!(ok, "WebGL helper initialization failed");
        return Ok(());
    }
    let mut cli = Cli::parse();
    titora::initialize(&mut cli)?;
    let local_file_policy = cli.local_file_policy()?;
    let (quit_on_signal, quit_requested) = oneshot::channel();
    let (host, mut host_events) = BrowserHost::start_with_debugging(
        cli.profile_dir,
        cli.max_fps,
        Some(quit_on_signal),
        cli.remote_debugging_port,
        local_file_policy,
    )?;
    let host = Rc::new(host);
    gpui_platform::application().run(move |cx: &mut App| {
        browser::bind_keys(cx);
        let quitting_host = Rc::clone(&host);
        cx.on_app_quit(move |_| {
            quitting_host.shutdown();
            future::ready(())
        })
        .detach();
        cx.spawn(async move |cx| {
            if quit_requested.await.is_ok() {
                cx.update(|cx| cx.quit());
            }
        })
        .detach();
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        // Both channels live for the entire application, independently of
        // which windows are still open or currently in front.
        cx.spawn(async move |cx| {
            while let Some(event) = host_events.recv().await {
                cx.update(|cx| {
                    let target = cx
                        .windows()
                        .iter()
                        .filter_map(|w| w.downcast::<BrowserWindow>())
                        .find(|w| w.read(cx).is_ok_and(|v| v.owns_event(&event)))
                        .or_else(|| front(cx));
                    if let Some(target) = target {
                        let _ = target.update(cx, |browser, window, cx| {
                            browser.receive_host_event(event, window, cx)
                        });
                    }
                });
            }
        })
        .detach();
        let dock = cli.devtools_dock;
        if open_window(cx, host.clone(), cli.url, dock).is_err() {
            cx.quit();
            return;
        }
        let windows = host.clone();
        cx.on_action(move |_: &browser::NewWindow, cx| {
            let _ = open_window(cx, windows.clone(), None, dock);
        });
        if cli.titora_stdio {
            let Ok(mut requests) = titora::requests() else {
                cx.quit();
                return;
            };
            cx.spawn(async move |cx| {
                while let Some(request) = requests.recv().await {
                    cx.update(|cx| {
                        let ok = if request.new_window {
                            open_window(cx, host.clone(), request.url.map(Into::into), dock).is_ok()
                        } else {
                            front(cx).is_some_and(|target| {
                                target
                                    .update(cx, |browser, window, cx| {
                                        browser.reveal(request.url, window, cx)
                                    })
                                    .unwrap_or(false)
                            })
                        };
                        let _ = request.reply.send(ok);
                    });
                }
                cx.update(|cx| cx.quit());
            })
            .detach();
        }
    });
    Ok(())
}

fn front(cx: &App) -> Option<gpui::WindowHandle<BrowserWindow>> {
    cx.active_window()
        .into_iter()
        .chain(cx.window_stack().unwrap_or_default())
        .chain(cx.windows())
        .find_map(|w| w.downcast::<BrowserWindow>().filter(|h| h.read(cx).is_ok()))
}

fn open_window(
    cx: &mut App,
    host: Rc<BrowserHost>,
    url: Option<String>,
    dock: devtools::DockSide,
) -> anyhow::Result<()> {
    let bounds = Bounds::centered(None, size(px(1200.), px(800.)), cx);
    let handle = cx.open_window(
        WindowOptions {
            titlebar: Some(TitlebarOptions {
                title: Some(titora::title(titora::NAME.into()).into()),
                appears_transparent: cfg!(target_os = "macos"),
                traffic_light_position: Some(point(px(12.), px(12.))),
            }),
            app_owns_titlebar_drag: cfg!(target_os = "macos"),
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(480.), px(300.))),
            app_id: Some("com.titora.code.browser".into()),
            ..Default::default()
        },
        move |window, cx| cx.new(|cx| BrowserWindow::new(host, None, url, dock, window, cx)),
    )?;
    if !handle.read(cx)?.ready() {
        handle.update(cx, |_, window, _| window.remove_window())?;
        anyhow::bail!("could not open browser tab");
    }
    cx.activate(true);
    Ok(())
}
