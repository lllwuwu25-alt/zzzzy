use super::{
    api::{Api, Failure, NativeHttp, TokenCache},
    bootstrap,
    credentials::{NativeVault, Vault},
    media::{self, BlobRef},
    policy::{self, ConnectionInfo},
    storage::{self, NativeJournal},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::OnceLock;
fn tokens() -> &'static TokenCache {
    static TOKENS: OnceLock<TokenCache> = OnceLock::new();
    TOKENS.get_or_init(TokenCache::default)
}
#[tauri::command]
pub fn feishu_device_id(app: tauri::AppHandle, seed: String) -> Result<String, Failure> {
    crate::license::require_write(&app).map_err(Failure::local)?;
    storage::device_id(&storage::directory(&app)?, &seed)
}
fn context(app: &tauri::AppHandle, app_id: &str) -> Result<(String, NativeHttp), Failure> {
    crate::license::require_write(app).map_err(Failure::local)?;
    policy::app_id(app_id).map_err(Failure::local)?;
    let secret = NativeVault { app, app_id }
        .read()
        .map_err(Failure::local)?
        .ok_or_else(|| {
            Failure::new(
                "CREDENTIALS_MISSING",
                "请先在这台设备填写自己的飞书 App Secret。",
                false,
            )
        })?;
    Ok((secret, NativeHttp::new()?))
}
#[tauri::command]
pub async fn feishu_check_connection(
    app: tauri::AppHandle,
    app_id: String,
) -> Result<Value, Failure> {
    let (secret, http) = context(&app, &app_id)?;
    let api = Api::new(&app_id, &secret, &http, tokens());
    api.check_token().await?;
    Ok(json!({"valid":true}))
}
#[tauri::command]
pub fn feishu_connections(app: tauri::AppHandle) -> Result<Vec<ConnectionInfo>, Failure> {
    let list: Vec<ConnectionInfo> =
        storage::read(&storage::directory(&app)?.join("connections.json"))?.unwrap_or_default();
    for c in &list {
        c.validate().map_err(Failure::local)?;
    }
    Ok(list)
}
#[tauri::command]
pub async fn feishu_bootstrap(
    app: tauri::AppHandle,
    app_id: String,
    request_id: String,
) -> Result<ConnectionInfo, Failure> {
    if !policy::uuid(&request_id) {
        return Err(Failure::new(
            "INVALID_REQUEST",
            "初始化请求标识无效。",
            false,
        ));
    }
    let (secret, http) = context(&app, &app_id)?;
    let api = Api::new(&app_id, &secret, &http, tokens());
    let dir = storage::directory(&app)?;
    let key = media::hash(app_id.as_bytes());
    let _lock = storage::lock(&dir.join(format!("{key}.bootstrap.lock")))?;
    let c = bootstrap::bootstrap(
        &api,
        &app_id,
        &request_id,
        &NativeJournal {
            path: dir.join(format!("{key}.bootstrap.json")),
        },
    )
    .await?;
    storage::register(&app, &c)?;
    Ok(c)
}
#[tauri::command]
pub async fn feishu_join(
    app: tauri::AppHandle,
    connection: ConnectionInfo,
) -> Result<ConnectionInfo, Failure> {
    connection.validate().map_err(Failure::local)?;
    let (secret, http) = context(&app, &connection.app_id)?;
    let api = Api::new(&connection.app_id, &secret, &http, tokens());
    bootstrap::verify(&api, &connection).await?;
    storage::register(&app, &connection)?;
    Ok(connection)
}
#[tauri::command]
pub async fn feishu_scan_operations(
    app: tauri::AppHandle,
    connection: ConnectionInfo,
    page_token: Option<String>,
) -> Result<Value, Failure> {
    storage::require_connection(&app, &connection)?;
    let (secret, http) = context(&app, &connection.app_id)?;
    let api = Api::new(&connection.app_id, &secret, &http, tokens());
    let mut path = bootstrap::with_query(
        &bootstrap::records(&connection, &connection.tables.operations),
        "page_size",
        "100",
    );
    if let Some(token) = page_token {
        if token.len() > 4096 {
            return Err(Failure::new("PAGINATION_INVALID", "分页标识无效。", false));
        }
        path = bootstrap::with_query(&path, "page_token", &token);
    }
    let d = api.json("GET", &path, None).await?;
    let rows = d
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| Failure::new("PROTOCOL_INVALID", "飞书操作列表无效。", false))?;
    let mut output = Vec::new();
    for row in rows {
        let kind = bootstrap::text(&row["fields"]["mn_type"]);
        let id = bootstrap::text(&row["fields"]["mn_id"]);
        let hash = bootstrap::text(&row["fields"]["mn_hash"]);
        if !["blob", "operation"].contains(&kind.as_str())
            || !media::valid_hash(&hash)
            || (kind == "operation" && !policy::uuid(&id))
            || (kind == "blob" && !media::valid_hash(&id))
        {
            return Err(Failure::new(
                "REMOTE_RECORD_INVALID",
                "云端同步记录损坏，已停止覆盖本机数据。",
                false,
            ));
        }
        output.push(json!({"kind":kind,"id":id,"hash":hash,"reference":media::reference(row)?}));
    }
    let more = d
        .get("has_more")
        .and_then(Value::as_bool)
        .ok_or_else(|| Failure::new("PAGINATION_INVALID", "分页状态无效。", false))?;
    let next = d
        .get("page_token")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty());
    if more && next.is_none() {
        return Err(Failure::new(
            "PAGINATION_INVALID",
            "飞书缺少下一页标识。",
            false,
        ));
    }
    Ok(json!({"rows":output,"hasMore":more,"pageToken":if more{next}else{None}}))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OperationBody {
    version: u8,
    pub id: String,
    device_id: String,
    sequence: u64,
    pub changes: Vec<Change>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    kind: String,
    id: String,
    parents: Vec<String>,
    pub payload: Value,
    deleted: Option<bool>,
}
pub fn parse_body(body: &str, hash: &str) -> Result<OperationBody, Failure> {
    if body.len() > media::MAX_BLOB || media::hash(body.as_bytes()) != hash {
        return Err(Failure::new(
            "OPERATION_INVALID",
            "操作记录完整性校验失败。",
            false,
        ));
    }
    let op: OperationBody = serde_json::from_str(body)
        .map_err(|_| Failure::new("OPERATION_INVALID", "操作记录结构无效。", false))?;
    if op.version != 1
        || !policy::uuid(&op.id)
        || op.device_id.is_empty()
        || op.device_id.len() > 128
        || op.sequence == 0
        || op.changes.is_empty()
        || op.changes.len() > 10000
    {
        return Err(Failure::new(
            "OPERATION_INVALID",
            "操作记录标识无效。",
            false,
        ));
    }
    let mut keys = std::collections::HashSet::new();
    for c in &op.changes {
        if !["question", "review", "taxonomy", "settings"].contains(&c.kind.as_str())
            || !policy::uuid(&c.id)
            || !c.payload.is_object()
            || c.parents.iter().any(|p| !policy::uuid(p))
            || !keys.insert(format!("{}:{}", c.kind, c.id))
        {
            return Err(Failure::new(
                "OPERATION_INVALID",
                "操作记录实体无效。",
                false,
            ));
        }
        let _ = c.deleted;
        safe_tree(&c.payload, 0)?;
    }
    Ok(op)
}
fn safe_tree(v: &Value, depth: usize) -> Result<(), Failure> {
    if depth > 32 {
        return Err(Failure::new(
            "OPERATION_INVALID",
            "操作记录嵌套过深。",
            false,
        ));
    }
    if let Some(map) = v.as_object() {
        for (key, value) in map {
            if [
                "secret",
                "appsecret",
                "apikey",
                "accesstoken",
                "refreshtoken",
                "authorization",
                "password",
                "license",
                "workspacepath",
                "dataurl",
                "localsyncspaces",
                "byoc",
                "__proto__",
                "constructor",
                "prototype",
            ]
            .contains(&key.to_ascii_lowercase().as_str())
            {
                return Err(Failure::new(
                    "PRIVATE_FIELD",
                    "操作含不允许同步的本地字段。",
                    false,
                ));
            }
            safe_tree(value, depth + 1)?;
        }
    }
    if let Some(list) = v.as_array() {
        for value in list {
            safe_tree(value, depth + 1)?;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn feishu_append_operation(
    app: tauri::AppHandle,
    connection: ConnectionInfo,
    body: String,
    hash: String,
) -> Result<Value, Failure> {
    let op = parse_body(&body, &hash)?;
    storage::require_connection(&app, &connection)?;
    let (secret, http) = context(&app, &connection.app_id)?;
    let api = Api::new(&connection.app_id, &secret, &http, tokens());
    let rows = media::find(&api, &connection, "operation", &op.id).await?;
    if !rows.is_empty() {
        if rows
            .iter()
            .any(|r| bootstrap::text(&r["fields"]["mn_hash"]) != hash)
        {
            return Err(Failure::new(
                "OPERATION_COLLISION",
                "同一操作标识存在不同内容，停止同步。",
                false,
            ));
        }
        return Ok(json!({"id":op.id}));
    }
    let mut required = std::collections::HashSet::new();
    for c in &op.changes {
        if let Some(images) = c.payload.get("images").and_then(Value::as_array) {
            for image in images {
                if let Some(h) = image.get("blobHash").and_then(Value::as_str) {
                    required.insert(h.to_owned());
                }
            }
        }
    }
    for h in required {
        if !media::valid_hash(&h) || media::find(&api, &connection, "blob", &h).await?.is_empty() {
            return Err(Failure::new(
                "BLOB_PENDING",
                "图片尚未上传完整，操作未发布，请重试同步。",
                true,
            ));
        }
    }
    // Preserve the exact canonical JS bytes rather than reserializing floating-point coordinates.
    let envelope = json!({"body":body,"hash":hash}).to_string().into_bytes();
    let blob_hash = media::hash(&envelope);
    let reference =
        media::put(&api, &connection, &envelope, "application/json", &blob_hash).await?;
    let confirmed=api.json("POST",&bootstrap::records(&connection,&connection.tables.operations),Some(json!({"fields":{"mn_id":op.id,"mn_type":"operation","mn_hash":hash,"mn_blob_hash":reference.hash,"mn_mime":"application/json","mn_size":reference.size,"mn_payload":[{"file_token":reference.file_token}]}}))).await?;
    media::confirmed_record(&confirmed, &op.id, &hash)?;
    Ok(json!({"id":op.id}))
}
#[tauri::command]
pub async fn feishu_upload_blob(
    app: tauri::AppHandle,
    connection: ConnectionInfo,
    mime: String,
    data_base64: String,
    sha256: String,
) -> Result<BlobRef, Failure> {
    if data_base64.len() > ((media::MAX_BLOB + 2) / 3) * 4 {
        return Err(Failure::new(
            "BLOB_TOO_LARGE",
            "附件超过上传限制，本地资料仍保留。",
            false,
        ));
    }
    let bytes = STANDARD
        .decode(data_base64)
        .map_err(|_| Failure::new("BLOB_INVALID", "附件编码无效。", false))?;
    media::validate_bytes(&bytes, &mime, &sha256)?;
    storage::require_connection(&app, &connection)?;
    let (secret, http) = context(&app, &connection.app_id)?;
    let api = Api::new(&connection.app_id, &secret, &http, tokens());
    media::put(&api, &connection, &bytes, &mime, &sha256).await
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    data_base64: String,
    mime: String,
    hash: String,
}
#[tauri::command]
pub async fn feishu_download_blob(
    app: tauri::AppHandle,
    connection: ConnectionInfo,
    reference: BlobRef,
) -> Result<Download, Failure> {
    storage::require_connection(&app, &connection)?;
    let (secret, http) = context(&app, &connection.app_id)?;
    let api = Api::new(&connection.app_id, &secret, &http, tokens());
    let bytes = media::download(&api, &connection, &reference).await?;
    Ok(Download {
        data_base64: STANDARD.encode(bytes),
        mime: reference.mime,
        hash: reference.hash,
    })
}
