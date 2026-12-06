// The MCP server for agents (Settings → Agents): off until the user turns it
// on, then running inside the app on 127.0.0.1, restarted whenever its
// settings change. Changes it makes reach the open app as
// `quicknote://vault-changed` events.
pub mod config;
mod guard;
mod links;
mod note_file;
pub mod server;
mod store;
mod tools;

#[cfg(test)]
mod tests;

use crate::vault::VaultState;
use config::{Config, Patch};
use serde::Serialize;
use server::{Host, Running};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    // "off", "running" or "error".
    state: &'static str,
    port: u16,
    // For "error": "port-in-use", "permission" or "other", and what happened.
    code: Option<&'static str>,
    message: Option<String>,
}

impl Status {
    fn off() -> Status {
        Status { state: "off", port: 0, code: None, message: None }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    config: Config,
    status: Status,
}

pub struct McpState {
    config: Mutex<Option<Config>>,
    server: tokio::sync::Mutex<Option<Running>>,
    status: Mutex<Status>,
}

impl Default for McpState {
    fn default() -> Self {
        McpState { config: Mutex::new(None), server: tokio::sync::Mutex::new(None), status: Mutex::new(Status::off()) }
    }
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join(config::FILE_NAME))
}

impl McpState {
    // The settings, loaded on first use (which makes the key).
    fn config(&self, app: &AppHandle) -> Result<Config, String> {
        let mut slot = self.config.lock().map_err(|e| e.to_string())?;
        if slot.is_none() {
            *slot = Some(config::load(&config_path(app)?)?);
        }
        Ok(slot.clone().unwrap_or_default())
    }

    fn store(&self, app: &AppHandle, config: Config) -> Result<(), String> {
        config::save(&config_path(app)?, &config)?;
        *self.config.lock().map_err(|e| e.to_string())? = Some(config);
        Ok(())
    }

    fn info(&self, app: &AppHandle) -> Result<McpInfo, String> {
        let status = self.status.lock().map_err(|e| e.to_string())?.clone();
        Ok(McpInfo { config: self.config(app)?, status })
    }

    fn set_status(&self, status: Status) {
        if let Ok(mut slot) = self.status.lock() {
            *slot = status;
        }
    }

    // Stop the server if it runs, and start it again if it's on.
    async fn apply(&self, app: &AppHandle) -> Result<(), String> {
        let config = self.config(app)?;
        let mut server = self.server.lock().await;
        if let Some(running) = server.take() {
            running.stop().await;
        }
        if !config.enabled {
            self.set_status(Status::off());
            return Ok(());
        }
        let port = config.port;
        match server::start(config, host(app)) {
            Ok(running) => {
                self.set_status(Status { state: "running", port: running.port, code: None, message: None });
                *server = Some(running);
            }
            Err(error) => {
                let (code, message) = match error.kind() {
                    std::io::ErrorKind::AddrInUse => ("port-in-use", format!("Port {port} is in use")),
                    std::io::ErrorKind::PermissionDenied => ("permission", format!("Not allowed to use port {port}")),
                    _ => ("other", format!("Couldn't start: {error}")),
                };
                self.set_status(Status { state: "error", port, code: Some(code), message: Some(message) });
            }
        }
        Ok(())
    }
}

// The app as the server sees it: the vault registry, and the event that tells
// the open window what changed.
fn host(app: &AppHandle) -> Arc<Host> {
    let registry_app = app.clone();
    let events_app = app.clone();
    Arc::new(Host {
        vaults: Box::new(move || {
            registry_app
                .try_state::<VaultState>()
                .and_then(|state| state.registry.lock().ok().map(|registry| registry.vaults.clone()))
                .unwrap_or_default()
        }),
        changed: Box::new(move |vault, paths| {
            let _ = events_app.emit("quicknote://vault-changed", serde_json::json!({ "vault": vault, "paths": paths }));
        }),
    })
}

// At launch: start the server if it was left on (no settings file: never set up).
pub fn start_at_launch(app: &AppHandle) {
    let set_up = config_path(app).ok().is_some_and(|path| path.exists());
    if !set_up {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(state) = app.try_state::<McpState>() {
            let _ = state.apply(&app).await;
        }
    });
}

#[tauri::command]
pub fn mcp_get(app: AppHandle, state: State<'_, McpState>) -> Result<McpInfo, String> {
    state.info(&app)
}

#[tauri::command]
pub async fn mcp_update(app: AppHandle, state: State<'_, McpState>, patch: Patch) -> Result<McpInfo, String> {
    let mut config = state.config(&app)?;
    config.apply(patch)?;
    state.store(&app, config)?;
    state.apply(&app).await?;
    state.info(&app)
}

// A new key; the old one stops working at once.
#[tauri::command]
pub async fn mcp_regenerate_key(app: AppHandle, state: State<'_, McpState>) -> Result<McpInfo, String> {
    let mut config = state.config(&app)?;
    config.key = config::new_key()?;
    state.store(&app, config)?;
    state.apply(&app).await?;
    state.info(&app)
}
