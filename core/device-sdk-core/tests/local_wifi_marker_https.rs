use bota_device_sdk_core::{generated::protocol as p, protocol::*};
use sha2::{Digest, Sha256};

fn hash(b: &[u8]) -> [u8; 32] {
    Sha256::digest(b).into()
}
fn document(n: u8, kind: u16, len: usize) -> Vec<u8> {
    let mut doc = vec![n; len];
    doc[..8].copy_from_slice(p::RECORDING_MARKER_MAGIC);
    doc[8..10].copy_from_slice(&1u16.to_le_bytes());
    doc[10..12].copy_from_slice(&kind.to_le_bytes());
    doc[12..16].copy_from_slice(&(len as u32).to_le_bytes());
    doc[32..64].fill(7);
    doc
}
fn docs() -> Vec<Vec<u8>> {
    vec![
        document(1, p::RECORDING_MARKER_SEAL, 200),
        document(2, p::RECORDING_MARKER_PAGE, 402),
        document(3, p::RECORDING_MARKER_PAGE, 217),
    ]
}
fn fixture(docs: &[Vec<u8>]) -> (Vec<u8>, Vec<u8>) {
    let mut index = vec![];
    for doc in docs {
        index.extend((doc.len() as u32).to_le_bytes());
        index.extend(hash(doc));
    }
    let mut header = vec![0xb2, 2, 0, 0];
    header.extend(7u64.to_le_bytes());
    header.extend((docs.len() as u32).to_le_bytes());
    header.extend((docs.concat().len() as u32).to_le_bytes());
    header.extend([7; 32]);
    header.extend(hash(&index));
    header.extend(hash(&docs.concat()));
    (header, index)
}
fn prepare() -> LocalWifiPrepare {
    LocalWifiPrepare {
        transport_session_id: 7,
        upload_session_uuid: [1; 16],
        recording_uuid: [2; 16],
        recording_generation: 3,
        authorization_sha256: [4; 32],
        owner_revision: 5,
    }
}
fn open(docs: &[Vec<u8>]) -> LocalWifiMarkerDownload {
    let (header, index) = fixture(docs);
    let mut transfer = LocalWifiMarkerDownload::new(&prepare(), [7; 32], &header).unwrap();
    let req = transfer.index_request();
    assert!(req.path.ends_with("/3/markers/index"));
    assert_eq!(req.length, index.len() as u64);
    transfer.index(&response(&req), &index).unwrap();
    transfer
}
fn response(req: &LocalWifiMarkerRequest) -> LocalWifiHttpResponse {
    let total = req.offset + req.length;
    LocalWifiHttpResponse {
        status: if req.offset == 0 { 200 } else { 206 },
        content_length: req.length,
        etag: req.etag.clone(),
        content_encoding: None,
        content_range: (req.offset != 0)
            .then(|| format!("bytes {}-{}/{}", req.offset, total - 1, total)),
    }
}
#[test]
fn interrupted_page_resumes_only_after_replaying_the_last_complete_document() {
    let files = docs();
    let mut first = open(&files);
    let req = first.next_request().unwrap();
    assert_eq!(req.offset, 0);
    assert!(req.path.ends_with("/3/markers"));
    first.response(&response(&req)).unwrap();
    assert!(first.saved(&files[0][..199]).is_err());
    first.saved(&files[0]).unwrap();
    assert!(first.finish().is_err());
    let mut resumed = open(&files);
    assert!(resumed.restore(&files[1]).is_err());
    resumed.restore(&files[0]).unwrap();
    let req = resumed.next_request().unwrap();
    assert_eq!((req.offset, req.length), (200, 619));
    let mut bad = response(&req);
    bad.status = 200;
    assert!(resumed.response(&bad).is_err());
    let mut bad = response(&req);
    bad.content_range = Some("bytes 201-818/819".into());
    assert!(resumed.response(&bad).is_err());
    let mut bad = response(&req);
    bad.etag = "W/\"stale\"".into();
    assert!(resumed.response(&bad).is_err());
    resumed.response(&response(&req)).unwrap();
    assert!(resumed.restore(&files[1]).is_err());
    assert!(resumed.saved(&files[2]).is_err());
    for doc in &files[1..] {
        resumed.saved(doc).unwrap();
    }
    assert!(resumed.saved(&files[2]).is_err());
    resumed.finish().unwrap();
    assert!(resumed.next_request().is_none());
}
#[test]
fn descriptor_scope_boundaries_and_index_are_checked_before_any_marker_data() {
    let files = docs();
    let (header, index) = fixture(&files);
    for offset in [0, 1, 2, 4, 13, 19, 20] {
        let mut bad = header.clone();
        bad[offset] ^= 1;
        assert!(LocalWifiMarkerDownload::new(&prepare(), [7; 32], &bad).is_err());
    }
    let mut reader = LocalWifiMarkerDownload::new(&prepare(), [7; 32], &header).unwrap();
    assert!(reader.next_request().is_none());
    assert!(reader.restore(&files[0]).is_err());
    let req = reader.index_request();
    let mut bad = index.clone();
    bad[36] ^= 1;
    assert!(reader.index(&response(&req), &bad).is_err());
    let mut bad = response(&req);
    bad.content_encoding = Some("gzip".into());
    assert!(reader.index(&bad, &index).is_err());
    reader.index(&response(&req), &index).unwrap();
    assert!(reader.index(&response(&req), &index).is_err());
}
#[test]
fn content_scope_and_final_digest_cannot_be_bypassed_by_a_valid_http_response() {
    for fault in ["context", "kind", "duplicate", "aggregate"] {
        let mut files = docs();
        match fault {
            "context" => files[1][32] ^= 1,
            "kind" => files[1][10] = 2,
            "duplicate" => files[1][16..32].fill(1),
            _ => (),
        }
        let (mut header, index) = fixture(&files);
        if fault == "aggregate" {
            header[84] ^= 1;
        }
        let mut r = LocalWifiMarkerDownload::new(&prepare(), [7; 32], &header).unwrap();
        r.index(&response(&r.index_request()), &index).unwrap();
        r.restore(&files[0]).unwrap();
        if fault == "aggregate" {
            for page in &files[1..] {
                r.restore(page).unwrap();
            }
        } else {
            assert!(r.restore(&files[1]).is_err());
        }
        assert!(r.finish().is_err());
    }
}

#[test]
fn replay_checks_snapshot_identity_headers_and_both_descriptor_hashes() {
    let files = docs();
    let (descriptor, _) = fixture(&files);
    let open = |d: &[u8]| LocalWifiMarkerSnapshot::new(&prepare(), [7; 32], d).unwrap();
    let mut snapshot = open(&descriptor);
    assert_eq!(snapshot.document_limits(), (3, 402));
    assert!(snapshot.readback(&files[1]).is_err());
    snapshot.readback(&files[0]).unwrap();
    let mut wrong_context = files[1].clone();
    wrong_context[32] ^= 1;
    assert!(snapshot.readback(&wrong_context).is_err());
    snapshot.readback(&files[1]).unwrap();
    assert!(snapshot.finish().is_err());
    snapshot.readback(&files[2]).unwrap();
    assert!(snapshot.readback(&files[2]).is_err());
    snapshot.finish().unwrap();
    for offset in [52, 84] {
        let mut bad = descriptor.clone();
        bad[offset] ^= 1;
        let mut replay = open(&bad);
        for file in &files {
            replay.readback(file).unwrap();
        }
        assert!(replay.finish().is_err());
    }
}
