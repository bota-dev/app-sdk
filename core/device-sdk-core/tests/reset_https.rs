use bota_device_sdk_core::protocol::{ResetHttps, reset_https_state};

fn frame(kind: u8, offset: u32, payload: &[u8]) -> Vec<u8> {
    let mut bytes = vec![kind, 1, 0, 0, 0];
    bytes.extend_from_slice(&offset.to_le_bytes());
    bytes.extend_from_slice(payload);
    bytes
}

#[test]
fn reset_https_status_and_open_match_the_firmware_contract() {
    for bad in [
        &[1, 5, 64, 0][..],
        &[1, 0, 0],
        &[1, 0, 63, 0],
        &[2, 0, 64, 0],
        &[1, 0, 1, 2],
    ] {
        assert!(reset_https_state(bad).is_err());
    }
    let cap = [1, 3, 244, 0];
    assert_eq!(reset_https_state(&cap).unwrap(), 3);
    let (_, bytes) = ResetHttps::open(&cap, 1, 247, 512, None).unwrap();
    assert_eq!(bytes, [1, 1, 0, 0, 0, 0, 0, 0, 0, 2, 244, 0]);
    assert!(ResetHttps::open(&cap, 1, 66, 512, None).is_err());
    assert!(ResetHttps::open(&cap, 1, 247, 512, Some(("cmd_a", &[1; 16]))).is_err());
    for state in [0, 1, 2, 4] {
        assert!(ResetHttps::open(&[1, state, 244, 0], 1, 247, 244, None).is_err());
    }
    let (_, bytes) =
        ResetHttps::open(&[1, 0, 244, 0], 1, 67, 244, Some(("cmd_example", &[1; 16]))).unwrap();
    assert_eq!(bytes.len(), 60);
    assert_eq!(&bytes[9..28], &[&[1, 64, 0][..], &[1; 16]].concat());
}

#[test]
fn reset_https_requires_ready_and_fences_stream_and_offsets() {
    let open = || ResetHttps::open(&[1, 3, 64, 0], 1, 67, 64, None).unwrap().0;
    assert!(open().send(&[1]).is_err());
    assert!(open().receive(&frame(2, 0, &[1, 64, 0])).is_err());
    assert!(open().receive(&frame(3, 0, &[1])).is_err());
    let mut s = open();
    let mut wrong = frame(2, 0, &[2, 64, 0]);
    wrong[1] = 2;
    assert!(s.receive(&wrong).unwrap().is_none());
    assert_eq!(
        s.receive(&frame(2, 0, &[2, 64, 0])).unwrap().unwrap().0,
        "ready"
    );
    assert_eq!(s.send(&[10; 55]).unwrap(), frame(3, 0, &[10; 55]));
    assert_eq!(s.receive(&frame(3, 0, &[2, 3])).unwrap().unwrap().1, [2, 3]);
    assert_eq!(s.send(&[0]).unwrap(), frame(3, 55, &[0]));
    assert!(s.receive(&frame(3, 0, &[2, 3])).is_err());
    assert!(s.send(&[0]).is_err());
}
