use bota_device_sdk_core::protocol::*;
use serde_json::Value;
fn vector() -> Value {
    serde_json::from_str(include_str!("fixtures/local-wifi-handover.json")).unwrap()
}
fn bytes(v: &Value) -> Vec<u8> {
    let s = v.as_str().unwrap();
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}
fn grant(v: &Value) -> LocalWifiHandover {
    LocalWifiHandover::parse(&v["grant_response"].to_string(), 7, 2)
        .unwrap()
        .0
}
#[test]
fn five_exact_posts_and_pinned_response_scope() {
    let v = vector();
    let mut h = grant(&v);
    let prepared = bytes(&v["prepared_hex"]);
    for op in v["operations"].as_object().unwrap().values() {
        let original = bytes(&op["request_hex"]);
        let response = bytes(&op["response_hex"]);
        let status = op["http_status"].as_u64().unwrap() as u16;
        let path = op["path"].as_str().unwrap();
        let finish = if path.ends_with("finish") {
            &original[48..172]
        } else {
            &[][..]
        };
        let id = original[32..48].try_into().unwrap();
        let request = h
            .request(path.rsplit('/').next().unwrap(), id, &prepared, finish)
            .unwrap();
        assert_eq!(request.path, path);
        assert_eq!(request.body, original);
        let snapshot = h.response(&original, status, &response).unwrap();
        assert_eq!(snapshot.evidence, response[56..]);
        for i in [0, 1, 2, 4, 12, 16, 32, 48, 49, 51, 56, 60, 88, 137, 183] {
            let mut wrong = response.clone();
            wrong[i] ^= 128;
            assert!(
                h.response(&original, status, &wrong).is_err(),
                "{path} byte {i}"
            );
        }
        assert!(h.response(&original, 201, &response).is_err());
        assert!(h.response(&original, status, &response[..183]).is_err());
    }
}
#[test]
fn marked_posts_use_their_own_grant_and_domain() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use hmac::{Hmac, KeyInit, Mac};
    use sha2::Sha256;

    let mut v = vector();
    let original = v["grant_response"].to_string();
    assert!(LocalWifiHandover::parse_marked(&original, 7, 2).is_err());
    let g = &mut v["grant_response"];
    g["format"] = Value::from("bota-local-wifi-handover-marked-v1");
    assert!(LocalWifiHandover::parse_marked(&g.to_string(), 7, 2).is_err());
    let mut envelope = STANDARD
        .decode(g["handover_envelope_base64"].as_str().unwrap())
        .unwrap();
    envelope[..8].copy_from_slice(b"BOTAWFM1");
    g["handover_envelope_base64"] = Value::from(STANDARD.encode(envelope));
    let key = STANDARD
        .decode(g["handover_key_base64"].as_str().unwrap())
        .unwrap();
    assert!(LocalWifiHandover::parse(&g.to_string(), 7, 2).is_err());
    let mut h = LocalWifiHandover::parse_marked(&g.to_string(), 7, 2)
        .unwrap()
        .0;
    for op in v["operations"].as_object().unwrap().values() {
        let old = bytes(&op["request_hex"]);
        let name = op["path"].as_str().unwrap().rsplit('/').next().unwrap();
        let finish = if name == "finish" {
            &old[48..172]
        } else {
            &[][..]
        };
        let post = h
            .request(
                name,
                old[32..48].try_into().unwrap(),
                &bytes(&v["prepared_hex"]),
                finish,
            )
            .unwrap();
        assert_eq!(post.body[0], 2);
        let mut mac = Hmac::<Sha256>::new_from_slice(&key).unwrap();
        mac.update(b"bota/local-wifi/marked/v1/request");
        let (message, tag) = post.body.split_at(post.body.len() - 32);
        mac.update(message);
        mac.verify_slice(tag).unwrap();
        let mut response = bytes(&op["response_hex"]);
        let status = op["http_status"].as_u64().unwrap() as u16;
        assert!(h.response(&post.body, status, &response).is_err());
        response[0] = 2;
        assert!(h.response(&post.body, status, &response).is_ok());
    }
}

#[test]
fn rejects_mismatched_grants_owners_and_conflicting_request_ids() {
    let v = vector();
    for (key, bad) in [
        ("expires_in_seconds", serde_json::json!(7201)),
        (
            "grant_id",
            serde_json::json!("00000000000000000000000000000000"),
        ),
        (
            "handover_key_base64",
            v["grant_response"]["control"]["control_key_base64"].clone(),
        ),
        ("extra", serde_json::json!(true)),
    ] {
        let mut g = v["grant_response"].clone();
        g[key] = bad;
        assert!(LocalWifiHandover::parse(&g.to_string(), 7, 2).is_err());
    }
    let mut h = grant(&v);
    let mut p = bytes(&v["prepared_hex"]);
    assert!(h.request("takeover", [4; 16], &p, &[]).is_err());
    assert!(h.request("stop", [0; 16], &p, &[]).is_err());
    h.request("status", [5; 16], &p, &[]).unwrap();
    assert!(h.request("close", [5; 16], &p, &[]).is_err());
    p[48] ^= 1;
    assert!(h.request("status", [7; 16], &p, &[]).is_err());
}
#[test]
fn history_survives_protected_ble_and_refuses_foreign_evidence() {
    let v = vector();
    let p = bytes(&v["prepared_hex"]);
    let id = grant(&v).grant_id();
    let query = local_wifi_result_query(9, 7, id).unwrap();
    assert_eq!(query, bytes(&v["ble_history_query_hex"]));
    let mut result = bytes(&v["ble_history_result_hex"]);
    let mut phone = LocalWifiControl::new([9; 32], [1; 32], 9, false).unwrap();
    let mut board = LocalWifiControl::new([9; 32], [1; 32], 9, true).unwrap();
    assert_eq!(board.open(&phone.seal(&query).unwrap()).unwrap(), query);
    let wire = board.seal(&result).unwrap();
    assert_eq!(wire.len(), 180);
    assert_eq!(phone.open(&wire).unwrap(), result);
    let snapshot = local_wifi_result(9, id, &p, &result).unwrap().unwrap();
    assert_eq!((snapshot.link, snapshot.phase), (0, 2));
    result[70] ^= 1;
    assert!(local_wifi_result(9, id, &p, &result).is_err());
    result[12] = 1;
    result[13..16].fill(0);
    result[32..].fill(0);
    assert!(local_wifi_result(9, id, &p, &result).unwrap().is_none());
}
