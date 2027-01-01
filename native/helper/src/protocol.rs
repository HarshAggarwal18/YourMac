//! JSON-lines protocol between Electron (parent) and the helper.
//!
//! Each line on stdin is a request: `{"id": 7, "cmd": "windows.list", "args": {...}}`.
//! Each line on stdout is either a response `{"id": 7, "ok": true, "result": ...}` /
//! `{"id": 7, "ok": false, "error": "..."}` or an event `{"event": "foreground", "data": {...}}`.
//! Responses can arrive out of order: slow commands (snapshots) answer from worker threads.

use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize, PartialEq)]
pub struct Request {
    pub id: u64,
    pub cmd: String,
    #[serde(default)]
    pub args: Value,
}

pub fn parse_request(line: &str) -> Result<Request, String> {
    let line = line.trim();
    if line.is_empty() {
        return Err("empty line".into());
    }
    serde_json::from_str::<Request>(line).map_err(|e| format!("bad request: {e}"))
}

pub fn ok(id: u64, result: Value) -> String {
    json!({ "id": id, "ok": true, "result": result }).to_string()
}

pub fn err(id: u64, message: impl Into<String>) -> String {
    json!({ "id": id, "ok": false, "error": message.into() }).to_string()
}

pub fn event(name: &str, data: Value) -> String {
    json!({ "event": name, "data": data }).to_string()
}

/// Reads an integer argument that may arrive as a JSON number or a decimal string.
pub fn arg_i64(args: &Value, key: &str) -> Option<i64> {
    match args.get(key)? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

pub fn arg_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key)?.as_bool()
}

pub fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)?.as_str()
}

/// Standard base64 (RFC 4648) without line breaks. Used for PNG snapshots.
pub fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_requests() {
        let r = parse_request(r#"{"id":3,"cmd":"window.focus","args":{"hwnd":1234}}"#).unwrap();
        assert_eq!(r.id, 3);
        assert_eq!(r.cmd, "window.focus");
        assert_eq!(arg_i64(&r.args, "hwnd"), Some(1234));
        let r = parse_request(r#"{"id":4,"cmd":"hello"}"#).unwrap();
        assert!(r.args.is_null());
        assert!(parse_request("").is_err());
        assert!(parse_request("{nope").is_err());
        assert!(parse_request(r#"{"cmd":"x"}"#).is_err(), "id is required");
    }

    #[test]
    fn accepts_string_numbers() {
        let v = json!({ "hwnd": "65552", "bad": "x", "flag": true });
        assert_eq!(arg_i64(&v, "hwnd"), Some(65552));
        assert_eq!(arg_i64(&v, "bad"), None);
        assert_eq!(arg_i64(&v, "missing"), None);
        assert_eq!(arg_bool(&v, "flag"), Some(true));
    }

    #[test]
    fn serialises_messages() {
        assert_eq!(ok(1, json!([1])), r#"{"id":1,"ok":true,"result":[1]}"#);
        let e: Value = serde_json::from_str(&err(2, "no")).unwrap();
        assert_eq!(e["ok"], false);
        assert_eq!(e["error"], "no");
        let ev: Value = serde_json::from_str(&event("foreground", json!({ "hwnd": 5 }))).unwrap();
        assert_eq!(ev["event"], "foreground");
        assert_eq!(ev["data"]["hwnd"], 5);
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foob"), "Zm9vYg==");
        assert_eq!(base64(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xff, 0xfe, 0xfd]), "//79");
    }
}
