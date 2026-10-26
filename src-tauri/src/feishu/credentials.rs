use sha2::{Digest, Sha256};
pub fn service(identifier: &str, app_id: &str) -> String {
    format!(
        "{identifier}.feishu-cn.{:x}",
        Sha256::digest(app_id.as_bytes())
    )
}
pub fn checked_secret(secret: &str) -> Result<&str, String> {
    if !(8..=1024).contains(&secret.len())
        || secret.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        Err("App Secret 格式无效，请重新复制。".into())
    } else {
        Ok(secret)
    }
}
pub trait Vault {
    fn read(&self) -> Result<Option<String>, String>;
    fn write(&self, secret: Option<&str>) -> Result<(), String>;
}
pub fn persist_secret(vault: &impl Vault, secret: &str) -> Result<(), String> {
    checked_secret(secret)?;
    vault.write(Some(secret))?;
    if vault.read()?.as_deref() != Some(secret) {
        return Err("安全存储未确认保存，请解锁系统后重试。".into());
    }
    Ok(())
}
pub struct NativeVault<'a> {
    pub app: &'a tauri::AppHandle,
    pub app_id: &'a str,
}
#[cfg(not(target_os = "android"))]
impl NativeVault<'_> {
    fn entry(&self) -> Result<keyring::Entry, String> {
        keyring::Entry::new(
            &service(&self.app.config().identifier, self.app_id),
            "application-secret",
        )
        .map_err(|_| "无法访问系统安全存储。".into())
    }
}
impl Vault for NativeVault<'_> {
    fn read(&self) -> Result<Option<String>, String> {
        #[cfg(target_os = "android")]
        {
            return crate::android::secure_read(
                self.app,
                &service(&self.app.config().identifier, self.app_id),
            );
        }
        #[cfg(not(target_os = "android"))]
        match self.entry()?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("无法读取飞书密钥，请解锁系统安全存储。".into()),
        }
    }
    fn write(&self, secret: Option<&str>) -> Result<(), String> {
        #[cfg(target_os = "android")]
        {
            return crate::android::secure_write(
                self.app,
                &service(&self.app.config().identifier, self.app_id),
                secret,
            );
        }
        #[cfg(not(target_os = "android"))]
        {
            let entry = self.entry()?;
            match secret {
                Some(value) => entry
                    .set_password(value)
                    .map_err(|_| "飞书密钥未保存，请解锁系统安全存储。".into()),
                None => match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                    Err(_) => Err("无法删除飞书凭据，请解锁系统后重试。".into()),
                },
            }
        }
    }
}
