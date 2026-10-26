use super::{
    api::{Api, Failure, Transport},
    bootstrap::{records, text},
    policy::{identifier, ConnectionInfo},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
pub const MAX_BLOB: usize = 25 * 1024 * 1024;
pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlobRef {
    pub hash: String,
    pub file_token: String,
    pub mime: String,
    pub size: usize,
    pub record_id: String,
}
impl BlobRef {
    pub fn validate(&self) -> Result<(), Failure> {
        if !valid_hash(&self.hash)
            || !identifier(&self.file_token)
            || !identifier(&self.record_id)
            || self.size > MAX_BLOB
            || !allowed_mime(&self.mime)
        {
            return Err(Failure::new("INVALID_BLOB", "附件定位信息无效。", false));
        }
        Ok(())
    }
}
pub fn allowed_mime(mime: &str) -> bool {
    [
        "application/json",
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "image/bmp",
    ]
    .contains(&mime)
}
pub fn validate_bytes(bytes: &[u8], mime: &str, expected: &str) -> Result<(), Failure> {
    if bytes.is_empty() || bytes.len() > MAX_BLOB || hash(bytes) != expected || !allowed_mime(mime)
    {
        return Err(Failure::new(
            "BLOB_INVALID",
            "附件大小、类型或完整性校验失败，本机原图仍保留。",
            false,
        ));
    }
    if mime == "application/json" {
        serde_json::from_slice::<Value>(bytes)
            .map_err(|_| Failure::new("BLOB_INVALID", "编辑数据不是有效 JSON。", false))?;
    } else if infer::get(bytes).map(|v| v.mime_type()) != Some(mime) {
        return Err(Failure::new(
            "BLOB_INVALID",
            "图片真实类型不匹配，未上传或替换。",
            false,
        ));
    }
    Ok(())
}
pub fn multipart(fields: &[(&str, &str)], bytes: &[u8]) -> (String, Vec<u8>) {
    let boundary = format!("CTB{}", hash(bytes));
    let mut body = Vec::new();
    for (key, value) in fields {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    }
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"blob.bin\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}
pub fn chunks(
    size: usize,
    block_size: usize,
    block_num: usize,
) -> Result<Vec<(usize, usize)>, Failure> {
    if size == 0
        || size > MAX_BLOB
        || block_size == 0
        || block_size > MAX_BLOB
        || block_num == 0
        || block_num > 1000
        || size.div_ceil(block_size) != block_num
    {
        return Err(Failure::new(
            "UPLOAD_POLICY_INVALID",
            "飞书分片策略无效，未丢弃本地上传任务。",
            false,
        ));
    }
    Ok((0..block_num)
        .map(|i| (i * block_size, ((i + 1) * block_size).min(size)))
        .collect())
}
pub fn reference(row: &Value) -> Result<BlobRef, Failure> {
    let f = &row["fields"];
    let token = f["mn_payload"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|a| a.get("file_token"))
        .and_then(Value::as_str)
        .ok_or_else(|| {
            Failure::new(
                "BLOB_MISSING",
                "云端原图或编辑数据缺失，未覆盖本机内容。",
                false,
            )
        })?;
    let size = f["mn_size"]
        .as_f64()
        .filter(|n| n.is_finite() && *n >= 0.0 && n.fract() == 0.0 && *n <= MAX_BLOB as f64)
        .ok_or_else(|| Failure::new("BLOB_INVALID", "云端附件大小无效。", false))?
        as usize;
    let r = BlobRef {
        hash: text(&f["mn_blob_hash"]),
        file_token: token.into(),
        mime: text(&f["mn_mime"]),
        size,
        record_id: row
            .get("record_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
    };
    r.validate()?;
    Ok(r)
}
pub fn confirmed_record<'a>(
    response: &'a Value,
    id: &str,
    expected: &str,
) -> Result<&'a Value, Failure> {
    let row = response.get("record").ok_or_else(Failure::unknown)?;
    if !row
        .get("record_id")
        .and_then(Value::as_str)
        .is_some_and(identifier)
        || text(&row["fields"]["mn_id"]) != id
        || text(&row["fields"]["mn_hash"]) != expected
    {
        return Err(Failure::unknown());
    }
    Ok(row)
}
pub async fn find<T: Transport>(
    api: &Api<'_, T>,
    c: &ConnectionInfo,
    kind: &str,
    id: &str,
) -> Result<Vec<Value>, Failure> {
    let d=api.json("POST",&format!("{}/search",records(c,&c.tables.operations)),Some(json!({"page_size":100,"filter":{"conjunction":"and","conditions":[{"field_name":"mn_id","operator":"is","value":[id]},{"field_name":"mn_type","operator":"is","value":[kind]}]}}))).await?;
    if d.get("has_more").and_then(Value::as_bool) == Some(true) {
        return Err(Failure::new(
            "DUPLICATE_LIMIT",
            "同一附件或操作存在过多重复记录，停止写入等待核对。",
            false,
        ));
    }
    d.get("items")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| Failure::new("PROTOCOL_INVALID", "飞书搜索结果无效。", false))
}
async fn upload<T: Transport>(
    api: &Api<'_, T>,
    c: &ConnectionInfo,
    bytes: &[u8],
    mime: &str,
) -> Result<String, Failure> {
    let name = format!(
        "{}.{}",
        hash(bytes),
        if mime == "application/json" {
            "json"
        } else {
            "bin"
        }
    );
    let value: Value = if bytes.len() <= 20 * 1024 * 1024 {
        let size = bytes.len().to_string();
        let (content_type, body) = multipart(
            &[
                ("file_name", &name),
                ("parent_type", "bitable_file"),
                ("parent_node", &c.app_token),
                ("size", &size),
            ],
            bytes,
        );
        let r = api
            .raw(
                "POST",
                "/drive/v1/medias/upload_all",
                body,
                Some(content_type),
                false,
            )
            .await?;
        serde_json::from_slice::<Value>(&r.bytes).map_err(|_| Failure::unknown())?["data"].clone()
    } else {
        let d=api.json("POST","/drive/v1/medias/upload_prepare",Some(json!({"file_name":name,"parent_type":"bitable_file","parent_node":c.app_token,"size":bytes.len()}))).await?;
        let id = d
            .get("upload_id")
            .and_then(Value::as_str)
            .filter(|v| identifier(v))
            .ok_or_else(|| {
                Failure::new("UPLOAD_POLICY_INVALID", "飞书分片事务标识无效。", false)
            })?;
        let block_size = d.get("block_size").and_then(Value::as_u64).unwrap_or(0) as usize;
        let block_num = d.get("block_num").and_then(Value::as_u64).unwrap_or(0) as usize;
        for (seq, (start, end)) in chunks(bytes.len(), block_size, block_num)?
            .into_iter()
            .enumerate()
        {
            let seq = seq.to_string();
            let size = (end - start).to_string();
            let (content_type, body) = multipart(
                &[("upload_id", id), ("seq", &seq), ("size", &size)],
                &bytes[start..end],
            );
            api.raw(
                "POST",
                "/drive/v1/medias/upload_part",
                body,
                Some(content_type),
                false,
            )
            .await?;
        }
        api.json(
            "POST",
            "/drive/v1/medias/upload_finish",
            Some(json!({"upload_id":id,"block_num":block_num})),
        )
        .await?
    };
    value
        .get("file_token")
        .and_then(Value::as_str)
        .filter(|s| identifier(s))
        .map(str::to_owned)
        .ok_or_else(Failure::unknown)
}
pub async fn put<T: Transport>(
    api: &Api<'_, T>,
    c: &ConnectionInfo,
    bytes: &[u8],
    mime: &str,
    expected: &str,
) -> Result<BlobRef, Failure> {
    validate_bytes(bytes, mime, expected)?;
    let rows = find(api, c, "blob", expected).await?;
    if let Some(row) = rows.first() {
        let r = reference(row)?;
        if r.hash != expected || r.size != bytes.len() || r.mime != mime {
            return Err(Failure::new(
                "BLOB_COLLISION",
                "云端附件标识冲突，停止覆盖。",
                false,
            ));
        }
        return Ok(r);
    }
    let token = upload(api, c, bytes, mime).await?;
    let d=api.json("POST",&records(c,&c.tables.operations),Some(json!({"fields":{"mn_id":expected,"mn_type":"blob","mn_hash":expected,"mn_blob_hash":expected,"mn_mime":mime,"mn_size":bytes.len(),"mn_payload":[{"file_token":token}]}}))).await?;
    let r = reference(confirmed_record(&d, expected, expected)?)?;
    if r.hash != expected || r.mime != mime || r.size != bytes.len() {
        return Err(Failure::unknown());
    }
    Ok(r)
}
pub async fn download<T: Transport>(
    api: &Api<'_, T>,
    c: &ConnectionInfo,
    r: &BlobRef,
) -> Result<Vec<u8>, Failure> {
    r.validate()?;
    let d = api
        .json(
            "GET",
            &format!("{}/{}", records(c, &c.tables.operations), r.record_id),
            None,
        )
        .await?;
    let verified =
        reference(d.get("record").ok_or_else(|| {
            Failure::new("BLOB_MISSING", "附件记录已不存在，请从备份恢复。", false)
        })?)?;
    if verified != *r {
        return Err(Failure::new(
            "BLOB_SCOPE_MISMATCH",
            "附件不属于当前已验证记录，已停止下载。",
            false,
        ));
    }
    let reply = api
        .raw(
            "GET",
            &format!("/drive/v1/medias/{}/download", r.file_token),
            vec![],
            None,
            true,
        )
        .await?;
    if reply.bytes.len() != r.size {
        return Err(Failure::new(
            "BLOB_INVALID",
            "下载附件大小不符，本机原图没有被替换。",
            false,
        ));
    }
    validate_bytes(&reply.bytes, &r.mime, &r.hash)?;
    Ok(reply.bytes)
}
