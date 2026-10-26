use super::{credentials::{service, checked_secret, persist_secret, Vault}, policy::ConnectionInfo};
use serde_json::json;
#[test]
fn connection_rejects_secret_and_invalid_location() {
    let value = json!({"version":1,"region":"feishu-cn","appId":"cli_example123","libraryId":"11111111-1111-4111-8111-111111111111","appToken":"bascnExample123","tables":{"operations":"tblOperations123","manifest":"tblManifest123"}});
    let info: ConnectionInfo = serde_json::from_value(value.clone()).unwrap();
    assert!(info.validate().is_ok());
    let mut unsafe_value = value; unsafe_value["secret"] = json!("no");
    assert!(serde_json::from_value::<ConnectionInfo>(unsafe_value).is_err());
    assert_ne!(service("product", "cli_a"), service("test", "cli_a"));
    assert_ne!(service("product", "cli_a"), service("product", "cli_b"));
    assert!(checked_secret("bad\nsecret").is_err());
}
#[test]
fn credential_store_failure_never_reports_success() {
    struct Locked;
    impl Vault for Locked {
        fn read(&self) -> Result<Option<String>, String> { Err("locked".into()) }
        fn write(&self, _: Option<&str>) -> Result<(), String> { Err("locked".into()) }
    }
    assert!(persist_secret(&Locked, "test-secret").is_err());
}
