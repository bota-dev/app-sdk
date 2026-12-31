//! Opt-in C seam. Exercise the real Rust transport, not a second handshake.
#![cfg(feature = "local-mode")]
use bota_device_sdk_ffi::local::{NativeCall, run};
#[test]
fn missing_host_is_never_a_local_connection() {
    assert_ne!(run(None), 0);
}

use bota_device_sdk_ffi::local::Bytes;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU32, Ordering};

#[test]
fn unqualified_configuration_never_enables_io_and_bad_security_retires() {
    static LOG: AtomicU32 = AtomicU32::new(0);
    static PROFILE: AtomicU32 = AtomicU32::new(0);
    extern "C" fn profile(
        _: *mut c_void,
        field: u8,
        out: &mut [u8; 32 * 4096],
        limit: usize,
    ) -> i32 {
        let case = PROFILE.load(Ordering::Relaxed);
        let bytes: &[u8] = match field {
            0 if case == 4 => b"SN",
            0 => b"",
            1 if case == 2 => return limit as i32 + 1,
            1 => b"NOTE",
            2 if case == 3 => return -1,
            2 => &[1],
            3 if case == 1 => &[0],
            3 => &[],
            4 => &[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            _ => return -1,
        };
        if bytes.len() > limit {
            return -1;
        }
        out[..bytes.len()].copy_from_slice(bytes);
        bytes.len() as i32
    }
    extern "C" fn now(_: *mut c_void) -> u64 {
        1
    }
    extern "C" fn io(_: *mut c_void, op: u8, _: u64, _: Bytes, _: *mut u8, _: usize) -> i32 {
        LOG.fetch_or(1 << op, Ordering::Relaxed);
        if op == 0 { 513 } else { 0 }
    }
    extern "C" fn slot(_: *mut c_void, _: Bytes, _: Bytes, _: Bytes, _: *mut u8, _: usize) -> i32 {
        LOG.fetch_or(1 << 30, Ordering::Relaxed);
        -1
    }
    let mut request = NativeCall {
        context: std::ptr::from_ref(&LOG).cast_mut().cast(),
        now: Some(now),
        io: Some(io),
        slot: Some(slot),
        profile: Some(profile),
        trusted_time: 1,
        limit: 20,
        intent: 2,
        submit: 0,
        query: 0,
        capability: 0,
    };
    let reject = |request: &NativeCall| assert_ne!(run(Some(request)), 0);
    reject(&request);
    request.intent = 1;
    for case in 1..=3 {
        PROFILE.store(case, Ordering::Relaxed);
        reject(&request);
    }
    PROFILE.store(0, Ordering::Relaxed);
    request.trusted_time = 0;
    reject(&request);
    assert_eq!(LOG.load(Ordering::Relaxed), 0);
    request.trusted_time = 1;
    request.intent = 7;
    PROFILE.store(4, Ordering::Relaxed);
    reject(&request);
    assert_eq!(LOG.load(Ordering::Relaxed), 0);
    // Even a qualified board and matching serial cannot stand in for
    // the binding captured when the user confirmed the operation.
    request.submit = 0x54;
    request.query = 0x55;
    request.capability = 0x10;
    for intent in [5, 6, 7] {
        request.intent = intent;
        reject(&request);
        assert_eq!(LOG.load(Ordering::Relaxed), 0);
    }
    request.intent = 2;
    reject(&request);
    assert_eq!(LOG.load(Ordering::Relaxed), 1 | 1 << 12);
}
