use std::sync::Arc;

use tauri::{Manager, State};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    let context = tauri::generate_context!();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // boot/start/serve_local use tokio::spawn. AppKit's setup callback has no
            // current Tokio context; tokage_app::enter_runtime() installs one when needed.
            let data = app.path().app_data_dir()?;
            let config = app.path().app_config_dir()?;
            let host = tokage_app::boot(data, config).map_err(std::io::Error::other)?;
            app.manage(host.clone());
            tokage_app::serve_local(host).map_err(std::io::Error::other)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![host_call])
        .build(context)
        .expect("error while building tokage")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(host) = app.try_state::<Arc<tokage_app::Host>>() {
                    host.shutdown();
                }
            }
        });
}

/// Leftover direct invokes and unit tests that mock the Tauri invoke still have one entry.
#[tauri::command]
async fn host_call(
    host: State<'_, Arc<tokage_app::Host>>,
    command: String,
    args: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let args = args.unwrap_or_else(|| serde_json::Value::Object(Default::default()));
    tokage_app::invoke(host.inner().clone(), &command, args).await
}
