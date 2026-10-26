mod api;
mod bootstrap;
pub mod commands;
mod credentials;
mod media;
mod policy;
pub(crate) use policy::ConnectionInfo;
mod storage;
use credentials::{NativeVault, Vault};
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    has_secret: bool,
    masked_app_id: String,
}
#[tauri::command]
pub fn feishu_credential_status(
    app: tauri::AppHandle,
    app_id: String,
) -> Result<CredentialStatus, String> {
    policy::app_id(&app_id)?;
    Ok(CredentialStatus {
        has_secret: NativeVault {
            app: &app,
            app_id: &app_id,
        }
        .read()?
        .is_some(),
        masked_app_id: format!("cli_…{}", &app_id[app_id.len().saturating_sub(4)..]),
    })
}
#[tauri::command]
pub fn feishu_save_credentials(
    app: tauri::AppHandle,
    app_id: String,
    secret: String,
) -> Result<CredentialStatus, String> {
    crate::license::require_write(&app)?;
    policy::app_id(&app_id)?;
    credentials::persist_secret(
        &NativeVault {
            app: &app,
            app_id: &app_id,
        },
        &secret,
    )?;
    feishu_credential_status(app, app_id)
}
#[tauri::command]
pub fn feishu_forget_credentials(app: tauri::AppHandle, app_id: String) -> Result<(), String> {
    crate::license::require_write(&app)?;
    policy::app_id(&app_id)?;
    NativeVault {
        app: &app,
        app_id: &app_id,
    }
    .write(None)
}
#[cfg(test)]
mod tests;
