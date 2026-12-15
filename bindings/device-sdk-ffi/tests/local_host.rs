//! Opt-in C seam. Exercise the real Rust transport, not a second handshake.
#![cfg(feature = "local-mode")]
use bota_device_sdk_ffi::local::{NativeCall, run};
#[test]
fn missing_host_is_never_a_local_connection() {
    // SAFETY: a null host is an invalid argument, no callbacks can run.
    assert_ne!(unsafe { run(std::ptr::null::<NativeCall>()) }, 0);
}

use bota_device_sdk_ffi::local::Bytes;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU32, Ordering};

#[test]
fn unqualified_configuration_never_enables_io_and_bad_security_retires() {
    struct Log(AtomicU32);
    extern "C" fn now(_: *mut c_void) -> u64 {
        1
    }
    extern "C" fn io(ctx: *mut c_void, op: u8, _: u64, _: Bytes, _: *mut u8, _: usize) -> i32 {
        // SAFETY: run only lends this callback its live test log.
        let log = unsafe { &*ctx.cast::<Log>() };
        log.0.fetch_or(1 << op, Ordering::Relaxed);
        if op == 0 { 513 } else { 0 }
    }
    extern "C" fn slot(
        ctx: *mut c_void,
        _: Bytes,
        _: Bytes,
        _: Bytes,
        _: *mut u8,
        _: usize,
    ) -> i32 {
        // SAFETY: the same synchronous test lifetime applies to the storage port.
        unsafe { &*ctx.cast::<Log>() }
            .0
            .fetch_or(1 << 30, Ordering::Relaxed);
        -1
    }

    let mut log = Log(AtomicU32::new(0));
    let empty = Bytes::from(&[][..]);
    let mut request = NativeCall {
        context: std::ptr::from_mut(&mut log).cast(),
        now: Some(now),
        io: Some(io),
        slot: Some(slot),
        serial: empty,
        sku: Bytes::from(&b"NOTE"[..]),
        root: Bytes::from(&[1][..]),
        revoked: empty,
        commands: Bytes::from(&[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12][..]),
        trusted_time: 1,
        limit: 20,
        intent: 2,
    };
    // SAFETY: all slices are static and the host log lives across each call.
    let reject = |request: &NativeCall| assert_ne!(unsafe { run(request) }, 0);
    reject(&request);
    request.intent = 1;
    request.revoked = Bytes::from(&[0][..]);
    reject(&request);
    request.revoked = empty;
    request.trusted_time = 0;
    reject(&request);
    assert_eq!(log.0.load(Ordering::Relaxed), 0);
    request.trusted_time = 1;
    reject(&request);
    assert_eq!(log.0.load(Ordering::Relaxed), 1 | 1 << 12);
}
