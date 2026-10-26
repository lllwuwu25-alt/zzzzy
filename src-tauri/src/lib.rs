use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::Manager;
mod ai;
mod ai_settings;
mod license;
mod exports;
mod sync_session;
mod sync_policy;
mod android;
mod sync_backups;
mod feishu;
#[cfg(test)]
mod license_tests;
#[cfg(test)]
use ai::{build_body, parse_response, status_error};

#[cfg(test)]
#[path = "ai_tests.rs"]
mod ai_tests;

const MAX_DROPPED_IMAGE_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DroppedImage {
    name: String,
    data_url: String,
}

#[derive(Serialize)]
struct DroppedImages {
    images: Vec<DroppedImage>,
    skipped: usize,
}

#[tauri::command]
fn read_dropped_images(app: tauri::AppHandle, paths: Vec<String>) -> Result<DroppedImages, String> {
    license::require_write(&app)?;
    read_dropped_images_impl(paths)
}

fn read_dropped_images_impl(paths: Vec<String>) -> Result<DroppedImages, String> {
    if paths.len() > 50 {
        return Err("一次最多拖入 50 个文件".into());
    }
    let mut images = Vec::new();
    let mut skipped = 0;
    for value in paths {
        let path = Path::new(&value);
        let metadata = match fs::metadata(path) {
            Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_DROPPED_IMAGE_BYTES => metadata,
            _ => { skipped += 1; continue; }
        };
        if metadata.len() == 0 { skipped += 1; continue; }
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => { skipped += 1; continue; }
        };
        let mime = match infer::get(&bytes).map(|kind| kind.mime_type()) {
            Some("image/png") => "image/png",
            Some("image/jpeg") => "image/jpeg",
            Some("image/webp") => "image/webp",
            Some("image/gif") => "image/gif",
            Some("image/bmp") | Some("image/x-ms-bmp") => "image/bmp",
            _ => { skipped += 1; continue; }
        };
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("拖入图片").to_string();
        images.push(DroppedImage { name, data_url: format!("data:{mime};base64,{}", STANDARD.encode(bytes)) });
    }
    Ok(DroppedImages { images, skipped })
}

#[tauri::command]
#[cfg(not(target_os = "android"))]
fn choose_workspace_folder() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    let output = Command::new("osascript")
        .args(["-e", "POSIX path of (choose folder with prompt \"选择错题本工作区\")"])
        .output();

    #[cfg(target_os = "windows")]
    let output = Command::new("powershell")
        .args(["-NoProfile", "-Command", "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='选择错题本工作区'; if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.SelectedPath)}"])
        .output();

    #[cfg(target_os = "linux")]
    let output = Command::new("zenity")
        .args(["--file-selection", "--directory", "--title=选择错题本工作区"])
        .output();

    let output = output.map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Ok(None);
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().trim_end_matches('/').to_string();
    Ok((!path.is_empty()).then_some(path))
}

#[tauri::command]
#[cfg(target_os = "android")]
fn choose_workspace_folder() -> Result<Option<String>, String> {
    Err("手机版使用应用私有目录保存，请用备份与恢复导出到系统文件夹。".into())
}

#[tauri::command]
#[cfg(not(target_os = "android"))]
fn open_workspace_folder(path: String) -> Result<(), String> {
    if !Path::new(&path).is_dir() {
        return Err("工作区文件夹不存在".into());
    }

    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(&path).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("explorer").arg(&path).status();
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open").arg(&path).status();

    status.map_err(|error| error.to_string()).and_then(|result| {
        if result.success() { Ok(()) } else { Err("系统没有成功打开文件夹".into()) }
    })
}

#[tauri::command]
#[cfg(target_os = "android")]
fn open_workspace_folder(_path: String) -> Result<(), String> {
    Err("手机应用私有目录不可直接打开，请导出备份到系统文件夹。".into())
}

fn write_atomic(target: &Path, contents: &str) -> Result<(), String> {
    let temporary = target.with_extension("json.tmp");
    let mut file = fs::File::create(&temporary).map_err(|error| error.to_string())?;
    file.write_all(contents.as_bytes()).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    // std::fs::rename replaces an existing file on Windows too. Pre-deleting it
    // creates a crash window where the original notebook/journal is lost.
    fs::rename(&temporary, target).map_err(|error| error.to_string())
}

fn validate_notebook_json(contents: &str) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(contents)
        .map_err(|_| "错题本数据不是有效的 JSON".to_string())?;
    let valid = value.get("version").and_then(|value| value.as_u64()) == Some(1)
        && value.get("items").is_some_and(|value| value.is_array())
        && value.get("reviews").is_some_and(|value| value.is_array())
        && value.get("taxonomy").is_some_and(|value| value.is_object());
    if valid {
        Ok(())
    } else {
        Err("错题本数据结构不完整，已取消写入".into())
    }
}

fn app_notebook_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.join("notebook.json"))
}

#[tauri::command]
fn read_app_notebook(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let target = app_notebook_path(&app)?;
    if !target.exists() {
        let temporary = target.with_extension("json.tmp");
        if !temporary.exists() {
            return Ok(None);
        }
        let contents = fs::read_to_string(temporary).map_err(|error| error.to_string())?;
        validate_notebook_json(&contents)?;
        return Ok(Some(contents));
    }
    let contents = fs::read_to_string(&target).map_err(|error| error.to_string())?;
    if validate_notebook_json(&contents).is_ok() {
        return Ok(Some(contents));
    }
    let temporary = target.with_extension("json.tmp");
    if temporary.exists() {
        let recovery = fs::read_to_string(temporary).map_err(|error| error.to_string())?;
        validate_notebook_json(&recovery)?;
        return Ok(Some(recovery));
    }
    Err("本地 notebook.json 已损坏。原文件仍保留，请从备份恢复。".into())
}

#[tauri::command]
fn write_app_notebook(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    license::require_write(&app)?;
    validate_notebook_json(&contents)?;
    let target = app_notebook_path(&app)?;
    write_atomic(&target, &contents)
}

#[tauri::command]
fn write_workspace_notebook(app: tauri::AppHandle, path: String, contents: String) -> Result<(), String> {
    license::require_write(&app)?;
    validate_notebook_json(&contents)?;
    let directory = Path::new(&path);
    if !directory.is_dir() {
        return Err("工作区文件夹不存在".into());
    }
    let target = directory.join("notebook.json");
    write_atomic(&target, &contents)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(target_os = "android")]
            {
                if !android::is_test(app.handle()) { return Err("Android test application identity mismatch".into()); }
                app.handle().plugin(android::init())?;
                app.handle().plugin(tauri_plugin_barcode_scanner::init())?;
            }
            #[cfg(not(target_os = "android"))]
            let _ = app;
            Ok(())
        })
        .manage(ai::Requests::default())
        .invoke_handler(tauri::generate_handler![exports::export_feishu_connection, feishu::commands::feishu_device_id, feishu::commands::feishu_check_connection, feishu::commands::feishu_connections, feishu::commands::feishu_bootstrap, feishu::commands::feishu_join, feishu::commands::feishu_scan_operations, feishu::commands::feishu_append_operation, feishu::commands::feishu_upload_blob, feishu::commands::feishu_download_blob, feishu::feishu_save_credentials, feishu::feishu_credential_status, feishu::feishu_forget_credentials, choose_workspace_folder, open_workspace_folder, read_app_notebook, write_app_notebook, write_workspace_notebook, read_dropped_images, license::get_license_status, license::import_license, exports::export_license_request, exports::export_notebook_backup, ai_settings::get_ai_settings, ai_settings::save_ai_settings, ai_settings::delete_ai_key, ai::recognize_ai_question, ai::cancel_ai_request, ai::test_ai_connection, sync_session::sync_gateway_request, sync_session::open_feishu_authorization, sync_session::create_sync_backup, sync_session::open_sync_backup_folder, android::pick_android_images, android::export_sync_backup])
        .run(app_context())
        .expect("error while running mistake notebook");
}

fn app_context() -> tauri::Context<tauri::Wry> { tauri::generate_context!() }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_main_window_can_subscribe_and_release_native_drop_events() {
        let mut context = app_context();
        let authority = context.runtime_authority_mut();
        for command in ["plugin:event|listen", "plugin:event|unlisten"] {
            assert!(authority.resolve_access(command, "main", "main", &tauri::ipc::Origin::Local).is_some(), "main window is missing {command}");
            assert!(authority.resolve_access(command, "other", "other", &tauri::ipc::Origin::Local).is_none());
            assert!(authority.resolve_access(command, "main", "main", &tauri::ipc::Origin::Remote { url: "https://example.com".parse().unwrap() }).is_none());
        }
        assert!(authority.resolve_access("plugin:event|emit", "main", "main", &tauri::ipc::Origin::Local).is_none());
    }

    #[test]
    fn dropped_images_accept_png_and_skip_other_files() {
        let directory = std::env::temp_dir().join(format!("mistake-notebook-test-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let png = directory.join("question.png");
        let text = directory.join("notes.txt");
        let bytes = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nS8AAAAASUVORK5CYII=").unwrap();
        fs::write(&png, bytes).unwrap();
        fs::write(&text, b"not an image").unwrap();
        let result = read_dropped_images_impl(vec![png.to_string_lossy().into_owned(), text.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(result.images.len(), 1);
        assert_eq!(result.skipped, 1);
        assert!(result.images[0].data_url.starts_with("data:image/png;base64,"));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn atomic_notebook_write_replaces_existing_contents() {
        let directory = std::env::temp_dir().join(format!(
            "mistake-notebook-write-test-{}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).unwrap();
        let target = directory.join("notebook.json");
        write_atomic(&target, r#"{"version":1}"#).unwrap();
        write_atomic(&target, r#"{"version":2,"items":[]}"#).unwrap();
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            r#"{"version":2,"items":[]}"#
        );
        assert!(!directory.join("notebook.json.tmp").exists());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn invalid_notebook_json_is_rejected_before_writing() {
        assert!(validate_notebook_json("not json").is_err());
        assert!(validate_notebook_json(r#"{"version":1,"items":[]}"#).is_err());
        assert!(validate_notebook_json(r#"{"version":1,"items":[],"reviews":[],"taxonomy":{}}"#).is_ok());
    }
}
