use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Tables {
    pub operations: String,
    pub manifest: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionInfo {
    pub version: u8,
    pub region: String,
    pub app_id: String,
    pub library_id: String,
    pub app_token: String,
    pub tables: Tables,
}
pub fn identifier(v: &str) -> bool {
    (3..=128).contains(&v.len()) && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}
pub fn app_id(v: &str) -> Result<(), String> {
    if identifier(v) && v.starts_with("cli_") {
        Ok(())
    } else {
        Err("飞书 App ID 格式无效。".into())
    }
}
pub fn uuid(v: &str) -> bool {
    let b = v.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                *c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
impl ConnectionInfo {
    pub fn validate(&self) -> Result<(), String> {
        app_id(&self.app_id)?;
        let valid_uuid = uuid(&self.library_id);
        if self.version != 1
            || self.region != "feishu-cn"
            || !valid_uuid
            || !identifier(&self.app_token)
            || !identifier(&self.tables.operations)
            || !identifier(&self.tables.manifest)
            || self.tables.operations == self.tables.manifest
        {
            return Err("连接文件损坏或版本不受支持。".into());
        }
        Ok(())
    }
}
