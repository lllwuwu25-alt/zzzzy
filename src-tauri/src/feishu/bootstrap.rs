use super::{
    api::{Api, Failure, Transport},
    policy::{identifier, ConnectionInfo, Tables},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Journal {
    pub library_id: String,
    pub app_token: Option<String>,
    pub tables: BTreeMap<String, String>,
    pub pending: Option<String>,
}
impl Journal {
    pub fn new(id: &str) -> Self {
        Self {
            library_id: id.into(),
            app_token: None,
            tables: BTreeMap::new(),
            pending: None,
        }
    }
    pub fn can_create_base(&self) -> bool {
        self.app_token.is_none() && self.pending.is_none()
    }
}
pub trait JournalStore {
    fn load(&self) -> Result<Option<Journal>, Failure>;
    fn save(&self, j: &Journal) -> Result<(), Failure>;
}
// Keep the host fixed; query values never become a URL or path segment.
pub fn with_query(path: &str, key: &str, value: &str) -> String {
    let mut url =
        reqwest::Url::parse(&format!("https://open.feishu.cn{path}")).expect("internal path");
    url.query_pairs_mut().append_pair(key, value);
    let text = url.to_string();
    text["https://open.feishu.cn".len()..].into()
}
pub fn base(c: &ConnectionInfo) -> String {
    format!("/bitable/v1/apps/{}", c.app_token)
}
pub fn records(c: &ConnectionInfo, table: &str) -> String {
    format!("{}/tables/{table}/records", base(c))
}
pub fn text(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        s.into()
    } else if let Some(a) = v.as_array() {
        a.iter()
            .filter_map(|v| v.get("text").and_then(Value::as_str))
            .collect()
    } else {
        String::new()
    }
}
pub async fn pages<T: Transport>(api: &Api<'_, T>, path: &str) -> Result<Vec<Value>, Failure> {
    let mut result = Vec::new();
    let mut token = String::new();
    let mut seen = std::collections::HashSet::new();
    loop {
        let mut path = with_query(path, "page_size", "100");
        if !token.is_empty() {
            path = with_query(&path, "page_token", &token);
        }
        let d = api.json("GET", &path, None).await?;
        let items = d
            .get("items")
            .and_then(Value::as_array)
            .ok_or_else(|| Failure::new("SCHEMA_INVALID", "飞书分页记录不完整。", false))?;
        result.extend(items.clone());
        if result.len() > 50000 {
            return Err(Failure::new(
                "SCAN_LIMIT",
                "题库超过本轮安全扫描上限，请保留备份并联系支持。",
                false,
            ));
        }
        if d.get("has_more").and_then(Value::as_bool) == Some(false) {
            return Ok(result);
        }
        token = d
            .get("page_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() < 4096)
            .ok_or_else(|| Failure::new("PAGINATION_INVALID", "飞书分页标识无效。", false))?
            .into();
        if !seen.insert(token.clone()) {
            return Err(Failure::new(
                "PAGINATION_INVALID",
                "飞书分页重复，未标记为同步完成。",
                false,
            ));
        }
    }
}
fn fields(kind: &str, library: &str) -> Vec<Value> {
    let mut fields = vec![
        json!({"field_name":"mn_id","type":1}),
        json!({"field_name":format!("__ctb_{}",library.replace('-',"")),"type":1}),
    ];
    if kind == "manifest" {
        fields.push(json!({"field_name":"mn_connection","type":1}));
    } else {
        for (name, t) in [
            ("mn_type", 1),
            ("mn_hash", 1),
            ("mn_blob_hash", 1),
            ("mn_mime", 1),
            ("mn_size", 2),
            ("mn_payload", 17),
        ] {
            fields.push(json!({"field_name":name,"type":t}));
        }
    }
    fields
}
pub async fn bootstrap<T: Transport>(
    api: &Api<'_, T>,
    app_id: &str,
    request_id: &str,
    store: &impl JournalStore,
) -> Result<ConnectionInfo, Failure> {
    let mut j = store.load()?.unwrap_or_else(|| Journal::new(request_id));
    if j.app_token.is_none() {
        if !j.can_create_base() {
            return Err(Failure::new("BOOTSTRAP_UNCERTAIN","上次建库结果未知，已停止重复建库。请保留本机资料，核对飞书创建结果或导入已保存的连接文件。",false));
        }
        j.pending = Some("base".into());
        store.save(&j)?;
        let result = api
            .json(
                "POST",
                "/bitable/v1/apps",
                Some(json!({"name":format!("错题本-{}",j.library_id),"time_zone":"Asia/Shanghai"})),
            )
            .await;
        let d = match result {
            Ok(d) => d,
            Err(e) => {
                if !e.unknown_outcome {
                    j.pending = None;
                    store.save(&j)?;
                }
                return Err(e);
            }
        };
        let token = d
            .pointer("/app/app_token")
            .and_then(Value::as_str)
            .filter(|v| identifier(v))
            .ok_or_else(Failure::unknown)?;
        j.app_token = Some(token.into());
        j.pending = None;
        store.save(&j)?;
    }
    for kind in ["operations", "manifest"] {
        if j.tables.contains_key(kind) {
            continue;
        }
        let path = format!("/bitable/v1/apps/{}/tables", j.app_token.as_ref().unwrap());
        let name = format!("CTB_{}_{}", kind, j.library_id.replace('-', ""));
        let list = pages(api, &path).await?;
        let matches: Vec<_> = list
            .iter()
            .filter(|t| t.get("name").and_then(Value::as_str) == Some(&name))
            .collect();
        if matches.len() > 1 {
            return Err(Failure::new(
                "BOOTSTRAP_AMBIGUOUS",
                "发现重复的题库数据表，已停止初始化，请先备份并核对。",
                false,
            ));
        }
        if let Some(t) = matches.first() {
            let id = t
                .get("table_id")
                .and_then(Value::as_str)
                .filter(|v| identifier(v))
                .ok_or_else(Failure::unknown)?;
            let remote = pages(api, &format!("{path}/{id}/fields")).await?;
            if !remote.iter().any(|f| {
                f.get("field_name")
                    == Some(&json!(format!("__ctb_{}", j.library_id.replace('-', ""))))
            }) {
                return Err(Failure::new(
                    "OWNER_UNVERIFIED",
                    "同名表缺少本题库标记，未认领或覆盖。",
                    false,
                ));
            }
            j.tables.insert(kind.into(), id.into());
            j.pending = None;
            store.save(&j)?;
            continue;
        }
        if j.pending.as_deref() == Some(kind) {
            return Err(Failure::new(
                "BOOTSTRAP_UNCERTAIN",
                "数据表创建结果尚未查明，已停止重复创建；稍后重新检查或导入连接文件。",
                false,
            ));
        }
        j.pending = Some(kind.into());
        store.save(&j)?;
        let result=api.json("POST",&path,Some(json!({"table":{"name":name,"default_view_name":"错题本同步数据","fields":fields(kind,&j.library_id)}}))).await;
        let d = match result {
            Ok(d) => d,
            Err(e) => {
                if !e.unknown_outcome {
                    j.pending = None;
                    store.save(&j)?;
                }
                return Err(e);
            }
        };
        let id = d
            .get("table_id")
            .and_then(Value::as_str)
            .filter(|v| identifier(v))
            .ok_or_else(Failure::unknown)?;
        j.tables.insert(kind.into(), id.into());
        j.pending = None;
        store.save(&j)?;
    }
    let c = ConnectionInfo {
        version: 1,
        region: "feishu-cn".into(),
        app_id: app_id.into(),
        library_id: j.library_id.clone(),
        app_token: j.app_token.clone().unwrap(),
        tables: Tables {
            operations: j.tables["operations"].clone(),
            manifest: j.tables["manifest"].clone(),
        },
    };
    c.validate().map_err(Failure::local)?;
    let rows = pages(api, &records(&c, &c.tables.manifest)).await?;
    let existing: Vec<_> = rows
        .iter()
        .filter(|r| text(&r["fields"]["mn_id"]) == c.library_id)
        .collect();
    if existing.is_empty() {
        api.json("POST",&records(&c,&c.tables.manifest),Some(json!({"fields":{"mn_id":c.library_id,"mn_connection":serde_json::to_string(&c).unwrap()}}))).await?;
    }
    verify(api, &c).await?;
    Ok(c)
}
pub async fn verify<T: Transport>(api: &Api<'_, T>, c: &ConnectionInfo) -> Result<(), Failure> {
    c.validate().map_err(Failure::local)?;
    api.json("GET", &base(c), None).await?;
    for (kind, id) in [
        ("operations", &c.tables.operations),
        ("manifest", &c.tables.manifest),
    ] {
        let remote = pages(api, &format!("{}/tables/{id}/fields", base(c))).await?;
        for f in fields(kind, &c.library_id) {
            if !remote.iter().any(|r| {
                r.get("field_name") == f.get("field_name") && r.get("type") == f.get("type")
            }) {
                return Err(Failure::new(
                    "SCHEMA_CHANGED",
                    "飞书题库字段已变化，停止同步以保护本地资料。",
                    false,
                ));
            }
        }
    }
    let rows = pages(api, &records(c, &c.tables.manifest)).await?;
    let mut found = false;
    for r in rows
        .iter()
        .filter(|r| text(&r["fields"]["mn_id"]) == c.library_id)
    {
        let value: ConnectionInfo = serde_json::from_str(&text(&r["fields"]["mn_connection"]))
            .map_err(|_| Failure::new("MANIFEST_INVALID", "云端连接信息损坏。", false))?;
        if value != *c {
            return Err(Failure::new(
                "SCOPE_MISMATCH",
                "二维码或连接文件与云端题库不一致。",
                false,
            ));
        }
        found = true;
    }
    if !found {
        return Err(Failure::new(
            "OWNER_UNVERIFIED",
            "云端题库缺少所有者标记，未建立连接。",
            false,
        ));
    }
    Ok(())
}
