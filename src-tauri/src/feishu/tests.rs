use super::{
    credentials::{checked_secret, persist_secret, service, Vault},
    policy::ConnectionInfo,
};
use serde_json::json;
#[test]
fn connection_rejects_secret_and_invalid_location() {
    let value = json!({"version":1,"region":"feishu-cn","appId":"cli_example123","libraryId":"11111111-1111-4111-8111-111111111111","appToken":"bascnExample123","tables":{"operations":"tblOperations123","manifest":"tblManifest123"}});
    let info: ConnectionInfo = serde_json::from_value(value.clone()).unwrap();
    assert!(info.validate().is_ok());
    let mut unsafe_value = value;
    unsafe_value["secret"] = json!("no");
    assert!(serde_json::from_value::<ConnectionInfo>(unsafe_value).is_err());
    assert_ne!(service("product", "cli_a"), service("test", "cli_a"));
    assert_ne!(service("product", "cli_a"), service("product", "cli_b"));
    assert!(checked_secret("bad\nsecret").is_err());
}
#[test]
fn credential_store_failure_never_reports_success() {
    struct Locked;
    impl Vault for Locked {
        fn read(&self) -> Result<Option<String>, String> {
            Err("locked".into())
        }
        fn write(&self, _: Option<&str>) -> Result<(), String> {
            Err("locked".into())
        }
    }
    assert!(persist_secret(&Locked, "test-secret").is_err());
}

use super::api::{Api, Failure, Reply, Request, ResponseFuture, TokenCache, Transport};
use std::{collections::VecDeque, sync::Mutex};
struct FakeHttp {
    replies: Mutex<VecDeque<Result<Reply, Failure>>>,
    requests: Mutex<Vec<Request>>,
}
impl Transport for FakeHttp {
    fn send(&self, request: Request) -> ResponseFuture<'_> {
        self.requests.lock().unwrap().push(request);
        let next = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected extra HTTP request");
        Box::pin(async move { next })
    }
}
fn response(status: u16, value: serde_json::Value) -> Result<Reply, Failure> {
    Ok(Reply {
        status,
        bytes: value.to_string().into_bytes(),
        retry_after: 17,
    })
}
fn token() -> Result<Reply, Failure> {
    response(
        200,
        json!({"code":0,"access_token":"a".repeat(6000),"expires_in":7200}),
    )
}
#[tokio::test]
async fn application_token_is_cached_native_only_and_expiration_retries_once() {
    let http = FakeHttp {
        replies: Mutex::new(VecDeque::from([
            token(),
            response(401, json!({"code":99991663})),
            token(),
            response(200, json!({"code":0,"data":{"ok":true}})),
            response(200, json!({"code":0,"data":{"ok":true}})),
        ])),
        requests: Mutex::new(vec![]),
    };
    let cache = TokenCache::default();
    let api = Api::new("cli_example123", "own-secret", &http, &cache);
    assert_eq!(
        api.json("GET", "/bitable/v1/apps/bascnExample123", None)
            .await
            .unwrap(),
        json!({"ok":true})
    );
    api.json("GET", "/bitable/v1/apps/bascnExample123", None)
        .await
        .unwrap();
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests.len(), 5);
    assert_eq!(requests[0].url, "https://accounts.feishu.cn/oauth/v3/token");
    assert_eq!(requests[1].bearer.as_ref().unwrap().len(), 6000);
}
#[tokio::test]
async fn transport_does_not_leak_server_messages_and_rejects_unsafe_paths() {
    let http = FakeHttp {
        replies: Mutex::new(VecDeque::from([
            token(),
            response(429, json!({"code":99991400,"msg":"sensitive server text"})),
        ])),
        requests: Mutex::new(vec![]),
    };
    let cache = TokenCache::default();
    let api = Api::new("cli_example123", "own-secret", &http, &cache);
    assert!(api.json("GET", "//evil.example", None).await.is_err());
    let error = api
        .json("GET", "/bitable/v1/apps/bascnExample123", None)
        .await
        .unwrap_err();
    assert_eq!(error.code, "RATE_LIMITED");
    assert_eq!(error.retry_after, Some(17));
    assert!(!serde_json::to_string(&error).unwrap().contains("sensitive"));
}
#[test]
fn unknown_write_result_blocks_blind_bootstrap_retry() {
    let mut journal = super::bootstrap::Journal::new("11111111-1111-4111-8111-111111111111");
    assert!(journal.can_create_base());
    journal.pending = Some("base".into());
    assert!(!journal.can_create_base());
    journal.app_token = Some("bascnKnown".into());
    assert!(!journal.can_create_base());
}
#[test]
fn multipart_preserves_binary_and_chunk_policy_is_validated() {
    let bytes = vec![0, 255, 13, 10, 1];
    let (content_type, body) = super::media::multipart(&[("seq", "0"), ("size", "5")], &bytes);
    assert!(content_type.starts_with("multipart/form-data; boundary="));
    assert!(body.windows(bytes.len()).any(|part| part == bytes));
    assert!(super::media::chunks(25 * 1024 * 1024, 4 * 1024 * 1024, 7).is_ok());
    assert!(super::media::chunks(25 * 1024 * 1024, 0, 7).is_err());
    assert!(super::media::chunks(25 * 1024 * 1024, 4 * 1024 * 1024, 6).is_err());
}
#[test]
fn bootstrap_lock_excludes_another_instance_and_releases_on_drop() {
    let path = std::env::temp_dir().join(format!(
        "ctb-byoc-lock-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let first = super::storage::lock(&path).unwrap();
    assert!(super::storage::lock(&path).is_err());
    drop(first);
    assert!(super::storage::lock(&path).is_ok());
    std::fs::remove_file(path).unwrap();
}
#[derive(Default)]
struct MemoryJournal(Mutex<Option<super::bootstrap::Journal>>);
impl super::bootstrap::JournalStore for MemoryJournal {
    fn load(&self) -> Result<Option<super::bootstrap::Journal>, Failure> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, j: &super::bootstrap::Journal) -> Result<(), Failure> {
        *self.0.lock().unwrap() = Some(j.clone());
        Ok(())
    }
}
#[tokio::test]
async fn lost_base_response_is_durable_and_never_recreates_base() {
    let http = FakeHttp {
        replies: Mutex::new(VecDeque::from([
            token(),
            Err(Failure::new("NETWORK", "offline", true)),
        ])),
        requests: Mutex::new(vec![]),
    };
    let cache = TokenCache::default();
    let api = Api::new("cli_example123", "own-secret", &http, &cache);
    let store = MemoryJournal::default();
    let id = "11111111-1111-4111-8111-111111111111";
    assert!(
        super::bootstrap::bootstrap(&api, "cli_example123", id, &store)
            .await
            .unwrap_err()
            .unknown_outcome
    );
    assert_eq!(
        store.0.lock().unwrap().as_ref().unwrap().pending.as_deref(),
        Some("base")
    );
    assert_eq!(
        super::bootstrap::bootstrap(&api, "cli_example123", id, &store)
            .await
            .unwrap_err()
            .code,
        "BOOTSTRAP_UNCERTAIN"
    );
    assert_eq!(http.requests.lock().unwrap().len(), 2);
}
fn fixture_fields(kind: &str) -> serde_json::Value {
    let mut fields = vec![
        json!({"field_name":"mn_id","type":1}),
        json!({"field_name":"__ctb_11111111111141118111111111111111","type":1}),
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
    json!({"code":0,"data":{"items":fields,"has_more":false}})
}
#[tokio::test]
async fn bootstrap_resumes_existing_library_and_verifies_manifest_not_a_same_name() {
    use super::bootstrap::{Journal, JournalStore};
    let id = "11111111-1111-4111-8111-111111111111";
    let conn = json!({"version":1,"region":"feishu-cn","appId":"cli_example123","libraryId":id,"appToken":"bascnExample123","tables":{"operations":"tblOperations123","manifest":"tblManifest123"}});
    let store = MemoryJournal::default();
    let mut j = Journal::new(id);
    j.app_token = Some("bascnExample123".into());
    j.tables
        .insert("operations".into(), "tblOperations123".into());
    j.tables.insert("manifest".into(), "tblManifest123".into());
    store.save(&j).unwrap();
    let manifest = json!({"code":0,"data":{"items":[{"record_id":"recManifest","fields":{"mn_id":id,"mn_connection":conn.to_string()}}],"has_more":false}});
    let http = FakeHttp {
        replies: Mutex::new(VecDeque::from([
            token(),
            response(200, manifest.clone()),
            response(
                200,
                json!({"code":0,"data":{"app":{"app_token":"bascnExample123"}}}),
            ),
            response(200, fixture_fields("operations")),
            response(200, fixture_fields("manifest")),
            response(200, manifest),
        ])),
        requests: Mutex::new(vec![]),
    };
    let cache = TokenCache::default();
    let api = Api::new("cli_example123", "own-secret", &http, &cache);
    let c = super::bootstrap::bootstrap(
        &api,
        "cli_example123",
        "22222222-2222-4222-8222-222222222222",
        &store,
    )
    .await
    .unwrap();
    assert_eq!(c.app_token, "bascnExample123");
    assert_eq!(c.library_id, id);
    assert!(http
        .requests
        .lock()
        .unwrap()
        .iter()
        .skip(1)
        .all(|r| r.method == "GET"));
}
#[tokio::test]
async fn changed_manifest_cannot_join_a_different_library() {
    let c:ConnectionInfo=serde_json::from_value(json!({"version":1,"region":"feishu-cn","appId":"cli_example123","libraryId":"11111111-1111-4111-8111-111111111111","appToken":"bascnExample123","tables":{"operations":"tblOperations123","manifest":"tblManifest123"}})).unwrap();
    let mut other = c.clone();
    other.app_token = "bascnOther".into();
    let http = FakeHttp {
        replies: Mutex::new(VecDeque::from([
            token(),
            response(200, json!({"code":0,"data":{}})),
            response(200, fixture_fields("operations")),
            response(200, fixture_fields("manifest")),
            response(
                200,
                json!({"code":0,"data":{"items":[{"fields":{"mn_id":c.library_id,"mn_connection":serde_json::to_string(&other).unwrap()}}],"has_more":false}}),
            ),
        ])),
        requests: Mutex::new(vec![]),
    };
    let cache = TokenCache::default();
    let api = Api::new("cli_example123", "own-secret", &http, &cache);
    assert_eq!(
        super::bootstrap::verify(&api, &c).await.unwrap_err().code,
        "SCOPE_MISMATCH"
    );
}
#[test]
fn write_ack_requires_matching_record_not_just_http_success() {
    assert!(super::media::confirmed_record(&json!({}), "expected", "a").is_err());
    let wrong = json!({"record":{"record_id":"recOk123","fields":{"mn_id":"wrong","mn_hash":"a"}}});
    assert!(super::media::confirmed_record(&wrong, "expected", "a").is_err());
    let good =
        json!({"record":{"record_id":"recOk123","fields":{"mn_id":"expected","mn_hash":"a"}}});
    assert!(super::media::confirmed_record(&good, "expected", "a").is_ok());
}
#[test]
fn installation_device_id_is_stable_and_does_not_come_from_imported_notebook() {
    let dir = std::env::temp_dir().join(format!(
        "ctb-device-id-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    assert_eq!(
        super::storage::device_id(&dir, "11111111-1111-4111-8111-111111111111").unwrap(),
        "11111111-1111-4111-8111-111111111111"
    );
    assert_eq!(
        super::storage::device_id(&dir, "22222222-2222-4222-8222-222222222222").unwrap(),
        "11111111-1111-4111-8111-111111111111"
    );
    std::fs::write(dir.join("device.json"), b"corrupt").unwrap();
    assert!(super::storage::device_id(&dir, "22222222-2222-4222-8222-222222222222").is_err());
    std::fs::remove_dir_all(dir).unwrap();
}
#[tokio::test]
async fn token_endpoint_transient_failures_do_not_accuse_the_owner_of_wrong_credentials() {
    for (status, remote_code, expected) in [
        (429, 99991400, "RATE_LIMITED"),
        (500, 20050, "REMOTE_UNAVAILABLE"),
    ] {
        let http = FakeHttp {
            replies: Mutex::new(VecDeque::from([response(
                status,
                json!({"code":remote_code}),
            )])),
            requests: Mutex::new(vec![]),
        };
        let cache = TokenCache::default();
        let api = Api::new("cli_example123", "own-secret", &http, &cache);
        let error = api.check_token().await.unwrap_err();
        assert_eq!(error.code, expected);
        assert!(error.retryable);
    }
}
