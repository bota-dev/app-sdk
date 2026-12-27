use bota_device_sdk_core::protocol::*;
use sha2::{Digest, Sha256};

#[test]
fn batch_admission_and_fragment_boundaries_match_the_pinned_list() {
    assert_eq!(
        decode_local_wifi_batch_capability(&[1, 2, 2, 133]).unwrap(),
        2
    );
    for bad in [
        [1, 2, 2, 132],
        [1, 1, 2, 133],
        [1, 9, 255, 255],
        [2, 2, 2, 133],
    ] {
        assert!(decode_local_wifi_batch_capability(&bad).is_err());
    }
    let mut grant = b"BOTAWFB1\x00\x10\x00\x01\x00\x03\x02\x02".to_vec();
    grant.resize(645, 7);
    let install = |bytes: &[u8], limit| encode_local_wifi_batch_install([4; 16], 2, bytes, limit);
    assert!(install(&grant, 6).is_err());
    assert!(install(&grant[..644], 512).is_err());
    for i in [0, 9, 11, 13, 14, 15] {
        grant[i] ^= 128;
        assert!(install(&grant, 512).is_err());
        grant[i] ^= 128;
    }
    let plan = install(&grant, 514).unwrap();
    assert_eq!(plan.frames.len(), 2);
    assert_eq!(&plan.frames[0][..6], &[1, 1, 2, 133, 0, 0]);
    assert_eq!(&plan.frames[1][..6], &[1, 2, 2, 133, 1, 250]);
    assert_eq!([&plan.frames[0][6..], &plan.frames[1][6..]].concat(), grant);
    assert_eq!(&plan.acknowledgement[..2], &[1, 2]);
    assert_eq!(&plan.acknowledgement[2..18], &[4; 16]);
    assert_eq!(&plan.acknowledgement[18..], &Sha256::digest(&grant)[..]);
}
