use super::{
    api::Failure,
    bootstrap::{Journal, JournalStore},
    policy::ConnectionInfo,
};
use fs2::FileExt;
use serde::{de::DeserializeOwned, Serialize};
use std::{
    fs::{File, OpenOptions},
    path::{Path, PathBuf},
};
use tauri::Manager;
pub fn lock(path: &Path) -> Result<File, Failure> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| {
            Failure::new(
                "LOCAL_STORAGE",
                "无法创建初始化锁，请检查空间和应用目录权限。",
                false,
            )
        })?;
    file.try_lock_exclusive().map_err(|_| {
        Failure::new(
            "BOOTSTRAP_BUSY",
            "另一个错题本窗口正在初始化，请等待其完成。",
            true,
        )
    })?;
    Ok(file)
}
pub fn directory(app: &tauri::AppHandle) -> Result<PathBuf, Failure> {
    let p = app
        .path()
        .app_data_dir()
        .map_err(|_| Failure::new("LOCAL_STORAGE", "无法定位飞书连接目录。", false))?
        .join("feishu-direct");
    std::fs::create_dir_all(&p)
        .map_err(|_| Failure::new("LOCAL_STORAGE", "无法创建飞书连接目录。", false))?;
    Ok(p)
}
pub fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, Failure> {
    match std::fs::metadata(path) {
        Ok(m) => {
            if !m.is_file() || m.len() > 1024 * 1024 {
                return Err(Failure::new(
                    "LOCAL_STATE_INVALID",
                    "飞书连接状态损坏或过大，已停止自动覆盖。",
                    false,
                ));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(Failure::new(
                "LOCAL_STORAGE",
                "无法检查飞书连接文件，请检查权限。",
                false,
            ))
        }
    }
    let bytes = std::fs::read(path)
        .map_err(|_| Failure::new("LOCAL_STORAGE", "无法读取飞书连接文件。", false))?;
    serde_json::from_slice(&bytes).map(Some).map_err(|_| {
        Failure::new(
            "LOCAL_STATE_INVALID",
            "飞书连接文件损坏；原文件没有被覆盖，请从备份恢复连接信息。",
            false,
        )
    })
}
pub fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), Failure> {
    crate::write_atomic(
        path,
        &serde_json::to_string(value)
            .map_err(|_| Failure::new("LOCAL_STATE_INVALID", "连接信息无法编码。", false))?,
    )
    .map_err(Failure::local)
}
pub struct NativeJournal {
    pub path: PathBuf,
}
impl JournalStore for NativeJournal {
    fn load(&self) -> Result<Option<Journal>, Failure> {
        read(&self.path)
    }
    fn save(&self, j: &Journal) -> Result<(), Failure> {
        write(&self.path, j)
    }
}
pub fn require_connection(app: &tauri::AppHandle, c: &ConnectionInfo) -> Result<(), Failure> {
    c.validate().map_err(Failure::local)?;
    let known: Vec<ConnectionInfo> =
        read(&directory(app)?.join("connections.json"))?.unwrap_or_default();
    if !known.contains(c) {
        return Err(Failure::new(
            "CONNECTION_UNVERIFIED",
            "请先检查应用密钥并加入这份题库，再开始同步。",
            false,
        ));
    }
    Ok(())
}
pub fn register(app: &tauri::AppHandle, c: &ConnectionInfo) -> Result<(), Failure> {
    let dir = directory(app)?;
    let _lock = lock(&dir.join("connections.lock"))?;
    let mut list: Vec<ConnectionInfo> = read(&dir.join("connections.json"))?.unwrap_or_default();
    if !list.contains(c) {
        if list.len() >= 100 {
            return Err(Failure::new(
                "CONNECTION_LIMIT",
                "本机保存的题库连接过多，请先导出整理。",
                false,
            ));
        }
        list.push(c.clone());
        write(&dir.join("connections.json"), &list)?;
    }
    Ok(())
}
pub fn device_id(directory: &Path, seed: &str) -> Result<String, Failure> {
    if !super::policy::uuid(seed) {
        return Err(Failure::new("INVALID_DEVICE", "设备标识格式无效。", false));
    }
    let _lock = lock(&directory.join("device.lock"))?;
    let target = directory.join("device.json");
    if let Some(id) = read::<String>(&target)? {
        if !super::policy::uuid(&id) {
            return Err(Failure::new(
                "INVALID_DEVICE",
                "本机设备标识损坏，请先导出备份；未自动重置身份。",
                false,
            ));
        }
        return Ok(id);
    }
    write(&target, &seed.to_owned())?;
    Ok(seed.into())
}
