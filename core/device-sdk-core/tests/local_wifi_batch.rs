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

#[test]
fn a_single_hotspot_has_ordered_signed_pages_without_a_singleton_tail() {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).unwrap();
    let plan = |count| plan_local_wifi_sequence(&[1, 8, 2, 0], nonce, count).unwrap();
    for (count, sizes) in [(9, vec![7, 2]), (16, vec![8, 8]), (17, vec![8, 7, 2])] {
        let pages = plan(count);
        assert_eq!(pages.iter().map(|p| p.count).collect::<Vec<_>>(), sizes);
        for (index, page) in pages.iter().enumerate() {
            assert_eq!(&page.batch_id[..12], &nonce[..12]);
            assert_eq!(&page.batch_id[12..14], &count.to_be_bytes());
            assert_eq!(&page.batch_id[14..], &(index as u16).to_be_bytes());
        }
    }
    for count in 9..=512 {
        let pages = plan(count);
        assert!(pages.iter().all(|p| (2..=8).contains(&p.count)));
        assert_eq!(pages.iter().map(|p| u16::from(p.count)).sum::<u16>(), count);
    }
    for bytes in [
        &[1, 8, 0, 9][..],
        &[1, 8, 2, 1],
        &[2, 8, 2, 0],
        &[1, 7, 0, 64],
        &[1, 8, 0],
    ] {
        assert!(plan_local_wifi_sequence(bytes, nonce, 10).is_err());
    }
    for count in [0, 8, 513] {
        assert!(plan_local_wifi_sequence(&[1, 8, 2, 0], nonce, count).is_err());
    }
    // A nonzero tail cannot rescue an empty run ID, since the page header replaces it.
    let mut empty_run = nonce;
    empty_run[..12].fill(0);
    assert!(plan_local_wifi_sequence(&[1, 8, 0, 64], empty_run, 9).is_err());
}
