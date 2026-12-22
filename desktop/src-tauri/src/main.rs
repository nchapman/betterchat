#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod updater;

use tauri::{webview::NewWindowResponse, Manager, Url, WebviewWindowBuilder};
use tauri_plugin_window_state::StateFlags;

#[tauri::command]
async fn desktop_check_update(app: tauri::AppHandle) -> Result<updater::UpdateCheckResult, String> {
    updater::check(&app).await
}

#[tauri::command]
async fn desktop_install_update(app: tauri::AppHandle) -> Result<(), String> {
    updater::download_and_install(&app).await
}

/// Whether a URL belongs to the bundled app (or the dev server) rather than an
/// external site. Navigation to anything else is blocked so the webview stays
/// inside BetterChat.
fn is_local_page(url: &Url, dev_origin: Option<&Url>) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if let Some(dev) = dev_origin {
        return url.origin() == dev.origin();
    }
    url.port().is_none()
        && if cfg!(target_os = "windows") {
            url.scheme() == "http" && url.host_str() == Some("tauri.localhost")
        } else {
            url.scheme() == "tauri" && url.host_str() == Some("localhost")
        }
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            desktop_check_update,
            desktop_install_update,
        ])
        .plugin(tauri_plugin_opener::init())
        // macOS gets single-instancing from the OS; on Windows/Linux a second
        // launch would otherwise share the window-state and storage files.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .setup(|app| {
            let dev_origin = if tauri::is_dev() {
                app.config().build.dev_url.clone()
            } else {
                None
            };
            let builder = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                // Start dragging before the webview regains focus after clicking an
                // unfocused window.
                .accept_first_mouse(true);

            // ChatGPT-style custom titlebar: on macOS the native traffic lights
            // float over a 48px band the client draws itself; on Windows/Linux
            // the window loses its decorations and the client draws the
            // min/max/close buttons. The client learns which it got from the
            // initialization script instead of sniffing the user agent.
            //
            // On macOS the window is transparent so native vibrancy (blurred
            // glass) can sit behind the page wherever the page CSS is
            // transparent — the sidebar column, like a native sidebar.
            #[cfg(target_os = "macos")]
            let (builder, chrome_flag) = {
                (
                    builder
                        .title_bar_style(tauri::TitleBarStyle::Overlay)
                        .hidden_title(true)
                        // 26pt centers the native buttons on the 48px band.
                        .traffic_light_position(tauri::LogicalPosition::new(14.0, 26.0))
                        // Lets the vibrancy layer show through the page CSS.
                        .transparent(true),
                    "traffic-lights",
                )
            };
            #[cfg(not(target_os = "macos"))]
            let (builder, chrome_flag) = (builder.decorations(false), "window-buttons");

            // The client styles itself as glass only once the vibrancy layer
            // is confirmed, so a vibrancy failure falls back to opaque
            // backgrounds instead of raw desktop showing through. The Sidebar
            // material adapts to light/dark automatically. Done here rather
            // than at window creation because the page must exist before the
            // styling class can be added to it.
            #[cfg(target_os = "macos")]
            let builder = builder.on_page_load(|window, _| {
                let vibrancy = window_vibrancy::apply_vibrancy(
                    &window,
                    window_vibrancy::NSVisualEffectMaterial::Sidebar,
                    None,
                    None,
                );
                match vibrancy {
                    Ok(()) => {
                        if let Err(err) = window
                            .eval("document.documentElement.classList.add('mac-glass')")
                        {
                            eprintln!("could not enable glass styling: {err}");
                        }
                    }
                    Err(err) => eprintln!("window vibrancy unavailable: {err}"),
                }
            });

            let window = builder
                .initialization_script(format!(
                    "Object.defineProperty(window, '__BETTERCHAT_TITLEBAR__', {{ value: '{chrome_flag}' }})"
                ))
                .on_navigation(move |url| is_local_page(url, dev_origin.as_ref()))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;

            // On macOS, closing the window hides the app instead of quitting,
            // matching native app conventions.
            #[cfg(target_os = "macos")]
            {
                let win = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win.hide();
                    }
                });
            }
            let _ = window;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("unable to build BetterChat Desktop")
        .run(|_app, _event| {
            // Clicking the Dock icon re-shows the hidden window on macOS.
            // Reopen is only emitted on macOS.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = _event
            {
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_stays_in_the_embedded_app() {
        let local = if cfg!(target_os = "windows") {
            "http://tauri.localhost/settings"
        } else {
            "tauri://localhost/settings"
        };
        assert!(is_local_page(&Url::parse(local).unwrap(), None));
        let dev = Url::parse("http://127.0.0.1:1420").unwrap();
        assert!(is_local_page(&dev.join("/settings").unwrap(), Some(&dev)));
        assert!(!is_local_page(&dev, None));
        for other in [
            "tauri://localhost.example",
            "http://tauri.localhost:8888",
            "http://nas.local:3000",
            "file:///tmp/test",
        ] {
            let other = Url::parse(other).unwrap();
            assert!(!is_local_page(&other, None));
            assert!(!is_local_page(&other, Some(&dev)));
        }
    }
}
