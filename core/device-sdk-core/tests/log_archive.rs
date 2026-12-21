use bota_device_sdk_core::protocol::{LogAction, LogArchive, LogCheckpoint};

fn bytes(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}
fn frames() -> Vec<Vec<u8>> {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../protocol/vectors/firmware-logs-v1.json"
    ))
    .unwrap();
    fixture["frames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| bytes(v.as_str().unwrap()))
        .collect()
}
#[test]
fn two_windows_and_disk_verification() {
    let f = frames();
    let mut rx = LogArchive::default();
    let LogAction::Start { write, checkpoint } = rx.start(23, &f[0], None) else {
        panic!()
    };
    assert_eq!(checkpoint.size, 133);
    assert_eq!(write, f[1]);
    for p in &f[2..17] {
        assert_eq!(rx.push(p), LogAction::Progress);
    }
    let LogAction::Request {
        write,
        offset,
        mut data,
    } = rx.push(&f[17])
    else {
        panic!()
    };
    assert_eq!((offset, data.len(), write), (0, 128, f[18].clone()));
    assert_eq!(rx.push(&f[19]), LogAction::Progress);
    let LogAction::Verify { offset, data: tail } = rx.push(&f[20]) else {
        panic!()
    };
    assert_eq!(offset, 128);
    data.extend(tail);
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../protocol/vectors/firmware-logs-v1.json"
    ))
    .unwrap();
    assert_eq!(data, bytes(fixture["zip"].as_str().unwrap()));
    assert_eq!(
        rx.finish(133, 0xa12e80ed),
        LogAction::Ack {
            write: f[21].clone(),
            valid: true
        }
    );
}
#[test]
fn gaps_duplicates_timeouts_and_reconnect() {
    let f = frames();
    let mut rx = LogArchive::default();
    let LogAction::Start { mut checkpoint, .. } = rx.start(23, &f[0], None) else {
        panic!()
    };
    for p in &f[2..7] {
        rx.push(p);
    }
    assert_eq!(rx.push(&f[6]), LogAction::Ignore);
    for p in &f[8..17] {
        assert_eq!(rx.push(p), LogAction::Ignore);
    }
    let LogAction::Request { write, data, .. } = rx.push(&f[17]) else {
        panic!()
    };
    assert_eq!(data.len(), 40);
    assert_eq!(write, bytes("a7110403020105000000"));
    checkpoint.offset = 40;
    let mut next = f[0].clone();
    next[2] = 8;
    assert!(
        matches!(rx.start(23,&next,Some(checkpoint)),LogAction::Start{write,..} if write == bytes("a7110803020105000000"))
    );
    assert_eq!(rx.push(&f[7]), LogAction::Ignore);
    for _ in 0..3 {
        assert!(matches!(rx.timeout(), LogAction::Request { .. }));
    }
    assert!(matches!(rx.timeout(), LogAction::Fail { code: "timeout" }));
    for cp in [
        LogCheckpoint {
            crc32: 0,
            ..checkpoint
        },
        LogCheckpoint {
            offset: 41,
            ..checkpoint
        },
        LogCheckpoint {
            size: 127,
            ..checkpoint
        },
        LogCheckpoint {
            block_size: 16,
            ..checkpoint
        },
    ] {
        assert!(matches!(rx.start(23,&f[0],Some(cp)),LogAction::Start{write,..} if write==f[1]));
    }
}

#[test]
fn limits_and_malformed_frames() {
    let f = frames();
    let mut rx = LogArchive::default();
    for length in 0..20 {
        assert!(!matches!(
            rx.start(23, &f[0][..length], None),
            LogAction::Start { .. }
        ));
    }
    for reason in 1..=3 {
        assert!(matches!(
            rx.start(23, &[0xa7, 4, reason], None),
            LogAction::Fail { .. }
        ));
    }
    for (mtu, block) in [(23, 8u16), (247, 232), (517, 472)] {
        let mut start = f[0].clone();
        start[10..12].copy_from_slice(&block.to_le_bytes());
        for size in [0u32, 1, 4194304, 4194305, u32::MAX] {
            start[6..10].copy_from_slice(&size.to_le_bytes());
            start[12..16].copy_from_slice(&size.div_ceil(u32::from(block)).to_le_bytes());
            let action = rx.start(mtu, &start, None);
            assert_eq!(
                matches!(action, LogAction::Start { .. }),
                (1..=4194304).contains(&size)
            );
        }
    }
    for (index, value) in [(10, 0), (10, 9), (12, 16)] {
        let mut bad = f[0].clone();
        bad[index] = value;
        assert!(matches!(rx.start(23, &bad, None), LogAction::Fail { .. }));
    }
    rx.start(23, &f[0], None);
    assert!(matches!(rx.push(&f[2][..19]), LogAction::Fail { .. }));
    let mut end = f[20].clone();
    end[6] = 18;
    assert!(matches!(rx.push(&end), LogAction::Fail { .. }));
    assert!(matches!(rx.finish(133, 0xa12e80ed), LogAction::Fail { .. }));
}

#[test]
fn full_last_window_waits_for_end_and_never_duplicates_the_last_block() {
    let mut f = frames();
    f[0][6] = 128;
    f[0][12] = 16;
    f[20][6] = 16;
    for (length, crc) in [(127, 0xa12e80ed), (128, 1)] {
        let mut rx = LogArchive::default();
        rx.start(23, &f[0], None);
        for p in &f[2..18] {
            assert_eq!(rx.push(p), LogAction::Progress);
        }
        assert!(
            matches!(rx.timeout(),LogAction::Request{write,data,..} if write==bytes("a711040302010f000000") && data.len()==128)
        );
        assert_eq!(rx.push(&f[17]), LogAction::Ignore);
        assert_eq!(
            rx.push(&f[20]),
            LogAction::Verify {
                offset: 128,
                data: vec![]
            }
        );
        assert_eq!(
            rx.finish(length, crc),
            LogAction::Ack {
                write: bytes("a7120403020100"),
                valid: false
            }
        );
    }
}
