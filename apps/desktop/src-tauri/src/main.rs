#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod identity;

use std::sync::{Arc, Mutex};
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .manage(Arc::new(Mutex::new(identity::Host::new())))
        .invoke_handler(tauri::generate_handler![identity::desktop_identity])
        .setup(|app| {
            if identity::synthetic_mode() {
                tauri::WebviewWindowBuilder::new(
                    app,
                    "workspace-synthetic",
                    tauri::WebviewUrl::App("index.html".into()),
                )
                .title("NovelOS synthetic identity test")
                .build()?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let state = window.state::<identity::Shared>().inner().clone();
                let label = window.label().to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(mut host) = state.lock() {
                        host.forget(&label);
                    }
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run NovelOS desktop");
}
