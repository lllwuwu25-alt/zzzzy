use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    pub retry_after: Option<u64>,
    pub unknown_outcome: bool,
}
impl Failure {
    pub fn new(code: &str, message: &str, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable,
            retry_after: None,
            unknown_outcome: false,
        }
    }
    pub fn unknown() -> Self {
        Self {
            unknown_outcome: true,
            ..Self::new(
                "OUTCOME_UNKNOWN",
                "飞书写入结果尚未确认；请保留本机资料并重新核对，不要重复建库。",
                true,
            )
        }
    }
    pub fn local(message: String) -> Self {
        Self::new("LOCAL_STORAGE", &message, false)
    }
}
pub struct Request {
    pub url: String,
    pub method: String,
    pub bearer: Option<String>,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
}
pub struct Reply {
    pub status: u16,
    pub bytes: Vec<u8>,
    pub retry_after: u64,
}
pub type ResponseFuture<'a> = Pin<Box<dyn Future<Output = Result<Reply, Failure>> + Send + 'a>>;
pub trait Transport: Send + Sync {
    fn send(&self, request: Request) -> ResponseFuture<'_>;
}
pub struct NativeHttp(reqwest::Client);
impl NativeHttp {
    pub fn new() -> Result<Self, Failure> {
        Ok(Self(
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(90))
                .build()
                .map_err(|_| Failure::new("HTTP_INIT", "无法初始化飞书安全连接。", false))?,
        ))
    }
}
impl Transport for NativeHttp {
    fn send(&self, r: Request) -> ResponseFuture<'_> {
        Box::pin(async move {
            let mut builder = self.0.request(
                reqwest::Method::from_bytes(r.method.as_bytes())
                    .map_err(|_| Failure::new("INVALID_REQUEST", "请求方法无效。", false))?,
                &r.url,
            );
            if let Some(token) = r.bearer {
                builder = builder.bearer_auth(token);
            }
            if let Some(kind) = r.content_type {
                builder = builder.header("Content-Type", kind);
            }
            let mut response = builder.body(r.body).send().await.map_err(|_| {
                Failure::new(
                    "NETWORK",
                    "暂时无法连接飞书；本机资料和待同步队列均保留。",
                    true,
                )
            })?;
            let status = response.status().as_u16();
            let retry_after = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse().ok())
                .unwrap_or(30);
            let mut bytes = Vec::new();
            while let Some(part) = response
                .chunk()
                .await
                .map_err(|_| Failure::new("NETWORK", "飞书响应读取中断，稍后将重新核对。", true))?
            {
                if bytes.len() + part.len() > 30 * 1024 * 1024 {
                    return Err(Failure::new(
                        "RESPONSE_TOO_LARGE",
                        "飞书响应超过安全上限，本机资料未被替换。",
                        false,
                    ));
                }
                bytes.extend_from_slice(&part);
            }
            Ok(Reply {
                status,
                bytes,
                retry_after,
            })
        })
    }
}
#[derive(Default)]
pub struct TokenCache {
    entries: Mutex<HashMap<String, (String, Instant)>>,
}
impl TokenCache {
    pub async fn clear(&self, app_id: &str) {
        self.entries
            .lock()
            .await
            .retain(|key, _| !key.starts_with(&format!("{app_id}:")));
    }
}
pub struct Api<'a, T: Transport> {
    app_id: &'a str,
    secret: &'a str,
    http: &'a T,
    cache: &'a TokenCache,
}
impl<'a, T: Transport> Api<'a, T> {
    pub fn new(app_id: &'a str, secret: &'a str, http: &'a T, cache: &'a TokenCache) -> Self {
        Self {
            app_id,
            secret,
            http,
            cache,
        }
    }
    async fn token(&self) -> Result<String, Failure> {
        let mut cache = self.cache.entries.lock().await;
        let cache_key = format!(
            "{}:{:x}",
            self.app_id,
            Sha256::digest(self.secret.as_bytes())
        );
        if let Some((token, expiry)) = cache.get(&cache_key) {
            if *expiry > Instant::now() {
                return Ok(token.clone());
            }
        }
        let response=self.http.send(Request{url:"https://accounts.feishu.cn/oauth/v3/token".into(),method:"POST".into(),bearer:None,content_type:Some("application/json; charset=utf-8".into()),body:json!({"grant_type":"client_credentials","client_id":self.app_id,"client_secret":self.secret}).to_string().into_bytes()}).await?;
        let remote_code = serde_json::from_slice::<Value>(&response.bytes)
            .ok()
            .and_then(|v| v.get("code").and_then(Value::as_i64));
        if response.status == 429 || remote_code == Some(99991400) {
            return Err(Failure {
                retry_after: Some(response.retry_after.max(1).min(3600)),
                ..Failure::new(
                    "RATE_LIMITED",
                    "飞书凭据服务暂时限流，请稍后重新检查，不必重置自己的密钥。",
                    true,
                )
            });
        }
        if response.status >= 500 || remote_code == Some(20050) {
            return Err(Failure::new(
                "REMOTE_UNAVAILABLE",
                "飞书凭据服务暂时不可用，请稍后重试。",
                true,
            ));
        }
        let value: Value = serde_json::from_slice(&response.bytes)
            .map_err(|_| Failure::new("TOKEN_INVALID", "飞书凭据响应无效，请稍后重试。", true))?;
        if response.status != 200 || value.get("code").and_then(Value::as_i64).unwrap_or(-1) != 0 {
            return Err(Failure::new(
                "CREDENTIALS_REJECTED",
                "飞书未接受应用凭据，请检查 App ID、App Secret、应用启用状态和管理员发布审批。",
                false,
            ));
        }
        let token = value
            .get("access_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 64 * 1024)
            .ok_or_else(|| {
                Failure::new("TOKEN_INVALID", "飞书没有返回有效的应用身份凭据。", false)
            })?;
        let seconds = value
            .get("expires_in")
            .and_then(Value::as_u64)
            .filter(|v| *v > 30 && *v <= 86400)
            .ok_or_else(|| Failure::new("TOKEN_INVALID", "飞书凭据有效期无效。", false))?;
        cache.retain(|_, (_, expiry)| *expiry > Instant::now());
        cache.insert(
            cache_key,
            (
                token.into(),
                Instant::now() + Duration::from_secs(seconds - 30),
            ),
        );
        Ok(token.into())
    }
    pub async fn check_token(&self) -> Result<(), Failure> {
        self.token().await.map(|_| ())
    }
    pub async fn raw(
        &self,
        method: &str,
        path: &str,
        body: Vec<u8>,
        content_type: Option<String>,
        binary: bool,
    ) -> Result<Reply, Failure> {
        if !["GET", "POST"].contains(&method)
            || (!path.starts_with("/bitable/v1/apps") && !path.starts_with("/drive/v1/medias/"))
            || path.contains(['\\', '#', '\r', '\n'])
            || path.contains("..")
            || path.contains("//")
        {
            return Err(Failure::new(
                "INVALID_REQUEST",
                "飞书请求地址未通过安全检查。",
                false,
            ));
        }
        for attempt in 0..2 {
            let token = self.token().await?;
            let response = self
                .http
                .send(Request {
                    url: format!("https://open.feishu.cn/open-apis{path}"),
                    method: method.into(),
                    bearer: Some(token),
                    content_type: content_type.clone(),
                    body: body.clone(),
                })
                .await
                .map_err(|e| {
                    if method == "POST" {
                        Failure::unknown()
                    } else {
                        e
                    }
                })?;
            let json: Option<Value> = serde_json::from_slice(&response.bytes).ok();
            let code = json
                .as_ref()
                .and_then(|v| v.get("code"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if response.status == 401 || [99991663, 99991664, 99991668].contains(&code) {
                self.cache.clear(self.app_id).await;
                if attempt == 0 {
                    continue;
                }
                return Err(Failure::new(
                    "REAUTH_REQUIRED",
                    "应用凭据已失效，请更新自己的 App Secret 后重新检查。",
                    false,
                ));
            }
            if response.status == 429 || [99991400, 1254290, 1254291, 1254607].contains(&code) {
                return Err(Failure {
                    retry_after: Some(response.retry_after.max(1).min(3600)),
                    ..Failure::new("RATE_LIMITED", "飞书繁忙或请求受限，稍后自动重试。", true)
                });
            }
            if response.status == 403
                || [99991672, 99991679, 1254302, 1254303, 1254304, 1061073].contains(&code)
            {
                return Err(Failure::new(
                    "PERMISSION_DENIED",
                    "应用权限或题库访问权限不足，请按向导检查应用身份权限并发布审批。",
                    false,
                ));
            }
            if [1061101, 1254100, 1254101, 1061042, 1061547].contains(&code) {
                return Err(Failure::new(
                    "QUOTA_EXCEEDED",
                    "飞书容量或资源额度不足；请保留本机备份并处理飞书空间。",
                    false,
                ));
            }
            if response.status >= 500 {
                return Err(if method == "POST" {
                    Failure::unknown()
                } else {
                    Failure::new(
                        "REMOTE_UNAVAILABLE",
                        "飞书暂时不可用，本地资料已保留。",
                        true,
                    )
                });
            }
            if response.status != 200 || code != 0 {
                return Err(Failure::new(
                    "REMOTE_REJECTED",
                    "飞书未确认请求，请检查题库结构和权限，或导出脱敏诊断。",
                    false,
                ));
            }
            if !binary && json.is_none() {
                return Err(if method == "POST" {
                    Failure::unknown()
                } else {
                    Failure::new("PROTOCOL_INVALID", "飞书响应格式无效。", true)
                });
            }
            return Ok(response);
        }
        Err(Failure::new(
            "REAUTH_REQUIRED",
            "请重新检查飞书连接。",
            false,
        ))
    }
    pub async fn json(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, Failure> {
        let reply = self
            .raw(
                method,
                path,
                body.map(|v| v.to_string().into_bytes()).unwrap_or_default(),
                Some("application/json; charset=utf-8".into()),
                false,
            )
            .await?;
        let value: Value = serde_json::from_slice(&reply.bytes)
            .map_err(|_| Failure::new("PROTOCOL_INVALID", "飞书响应无效。", true))?;
        Ok(value.get("data").cloned().unwrap_or(Value::Null))
    }
}
