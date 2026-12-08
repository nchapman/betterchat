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
            let window = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                // Start dragging before the webview regains focus after clicking an
                // unfocused window.
                .accept_first_mouse(true)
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
        .run(|app, event| {
            // Clicking the Dock icon re-shows the hidden window on macOS.
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                if let Some(window) = app.get_webview_window("main") {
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
