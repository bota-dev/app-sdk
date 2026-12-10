use bota_device_sdk_core::protocol::{ActiveDiagnosticReply, active_diagnostic_frames};
#[test]
fn minimum_mtu_vectors_and_reassembly() {
    let frames = active_diagnostic_frames(0x10, 2, 23, br#"{"ok":true}"#).unwrap();
    assert_eq!(frames.len(), 2);
    assert_eq!(&frames[0][..10], &[1, 16, 2, 0, 0, 0, 0, 0, 11, 0]);
    assert_eq!(
        u32::from_le_bytes(frames[0][10..14].try_into().unwrap()),
        0xa7d45f90
    );
    let mut frames = frames;
    for f in &mut frames {
        f[1] |= 0x80;
    }
    let mut r = ActiveDiagnosticReply::default();
    assert!(r.push(16, 2, &frames[1]).is_err());
    assert!(r.push(16, 2, &frames[0]).unwrap().is_none());
    assert!(r.push(16, 2, &frames[0]).unwrap().is_none());
    let mut corrupt = frames[0].clone();
    corrupt[14] ^= 1;
    assert!(r.push(16, 2, &corrupt).is_err());
    assert_eq!(r.push(16, 2, &frames[1]).unwrap().unwrap()["ok"], true);
    for size in [0, 1, 4097] {
        assert!(active_diagnostic_frames(1, 1, 23, &vec![0; size]).is_err());
    }
    assert!(active_diagnostic_frames(1, 0, 23, b"{}").is_err());
}
