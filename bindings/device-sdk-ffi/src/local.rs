//! Private native adapter. No changes to ABI v1, the JS bridge or Online.
//! All callbacks execute on the caller's worker and expire when run returns.
use crate::error::error_code;
use bota_device_sdk_core::{
    error::{DeviceSdkError, ErrorCode, Operation},
    protocol::local_mode::*,
    workflow::reset::{FactoryReset, Local, LocalConfirmation, ResetProgress},
};
use std::{ffi::c_void, panic::catch_unwind};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, DeviceSdkError>;
fn fail() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::ConnectionFailed, Operation::Connect, false)
}
fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::InvalidInput, Operation::Connect, false)
}

#[derive(Clone, Copy)]
#[repr(C)]
pub struct Bytes {
    pub data: *const u8,
    pub len: usize,
}
impl From<&[u8]> for Bytes {
    fn from(b: &[u8]) -> Self {
        Self {
            data: b.as_ptr(),
            len: b.len(),
        }
    }
}
// The host copies each public profile field into Rust-owned scratch storage.
// One allocation accommodates at most 4096 SHA-256 denials. Never truncate.
type ProfileBuffer = [u8; 32 * 4096];
type Profile = extern "C" fn(*mut c_void, u8, &mut ProfileBuffer, usize) -> i32;
type Io = extern "C" fn(*mut c_void, u8, u64, Bytes, *mut u8, usize) -> i32;
type Slot = extern "C" fn(*mut c_void, Bytes, Bytes, Bytes, *mut u8, usize) -> i32;

#[repr(C)]
pub struct NativeCall {
    pub context: *mut c_void,
    pub now: Option<extern "C" fn(*mut c_void) -> u64>,
    pub io: Option<Io>,
    pub slot: Option<Slot>,
    pub profile: Option<Profile>,
    pub trusted_time: u64,
    pub limit: u16,
    pub intent: u8,
    pub submit: u8,
    pub query: u8,
    pub capability: u16,
}

#[derive(Clone, Copy)]
struct Port<'a> {
    call: &'a NativeCall,
    io: Io,
    now: extern "C" fn(*mut c_void) -> u64,
    slot: Slot,
}

impl Port<'_> {
    fn request(&self, op: u8, end: u64, input: &[u8], out: &mut [u8]) -> i32 {
        (self.io)(
            self.call.context,
            op,
            end,
            input.into(),
            out.as_mut_ptr(),
            out.len(),
        )
    }
    fn notify(&self, op: u8, end: u64, input: &[u8]) -> Result<()> {
        match self.request(op, end, input, &mut []) {
            0 => Ok(()),
            _ => Err(fail()),
        }
    }
    fn bytes(&self, op: u8, end: u64) -> Result<Option<Vec<u8>>> {
        let mut out = [0; 512];
        match self.request(op, end, &[], &mut out) {
            -2 if matches!(op, 1 | 2) => Ok(None),
            n if n > 0 && n as usize <= out.len() => Ok(Some(out[..n as usize].to_vec())),
            _ => Err(fail()),
        }
    }
}
impl Gatt for Port<'_> {
    // This port is created once, never rebound. The host also checks the
    // physical generation on each callback before and after awaiting I/O.
    fn generation(&self) -> u64 {
        self.call.context as usize as u64
    }
    fn now_ms(&self) -> u64 {
        (self.now)(self.call.context)
    }
    fn check_link(&mut self, g: u64) -> Result<()> {
        if g != self.generation() {
            return Err(fail());
        }
        self.notify(5, self.now_ms().saturating_add(1000), &[])
    }
    fn value_limit(&self) -> usize {
        self.call.limit as usize
    }
    fn read(&mut self, field: Field, end: u64) -> Result<Option<Vec<u8>>> {
        self.bytes(
            match field {
                Field::Security => 0,
                Field::Serial => 1,
                Field::VendorSerial => 2,
                Field::Pairing => 3,
                Field::Discovery => 4,
            },
            end,
        )
    }
    fn subscribe(&mut self, end: u64) -> Result<()> {
        self.notify(6, end, &[])
    }
    fn write(&mut self, value: &[u8], end: u64) -> Result<()> {
        self.notify(7, end, value)
    }
    fn indicate(&mut self, end: u64) -> Result<Vec<u8>> {
        self.bytes(8, end)?.ok_or_else(fail)
    }
    fn disconnect(&mut self, g: u64) {
        if g == self.generation() {
            let _ = self.notify(12, 0, &[]);
        }
    }
    fn fill_random(&mut self, b: &mut [u8]) -> Result<()> {
        if self.request(9, 0, &[], b) == b.len() as i32 {
            Ok(())
        } else {
            Err(fail())
        }
    }
    fn show_presses(&mut self, long: [bool; 4], end: u64) -> Result<()> {
        self.notify(10, end, &long.map(u8::from))
    }
    fn wait_until(&mut self, at: u64) -> Result<()> {
        self.notify(11, at, &[])
    }
}
impl SecureSlots for Port<'_> {
    fn read(&mut self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
        let mut out = Zeroizing::new(vec![0; 98]);
        let empty = Bytes::from(&[][..]);
        match (self.slot)(
            self.call.context,
            name.as_bytes().into(),
            empty,
            empty,
            out.as_mut_ptr(),
            out.len(),
        ) {
            -2 => Ok(None),
            n @ (82 | 98) => {
                out.truncate(n as usize);
                Ok(Some(out))
            }
            _ => Err(fail()),
        }
    }
    fn compare_exchange(&mut self, name: &str, old: Option<&[u8]>, new: &[u8]) -> Result<bool> {
        match (self.slot)(
            self.call.context,
            name.as_bytes().into(),
            old.unwrap_or_default().into(),
            new.into(),
            std::ptr::null_mut(),
            0,
        ) {
            1 => Ok(true),
            0 => Ok(false),
            _ => Err(fail()),
        }
    }
}

fn drive(c: &NativeCall) -> Result<()> {
    let port = Port {
        call: c,
        io: c.io.ok_or_else(invalid)?,
        slot: c.slot.ok_or_else(invalid)?,
        now: c.now.ok_or_else(invalid)?,
    };
    if c.context.is_null() || !(20..=512).contains(&c.limit) || c.trusted_time == 0 {
        return Err(invalid());
    }
    let profile = c.profile.ok_or_else(invalid)?;
    let mut scratch: Box<ProfileBuffer> = vec![0u8; 32 * 4096]
        .into_boxed_slice()
        .try_into()
        .map_err(|_| invalid())?;
    let mut read = |field: u8, max: usize| -> Result<Vec<u8>> {
        scratch[..max].fill(0);
        let len =
            usize::try_from(profile(c.context, field, &mut scratch, max)).map_err(|_| invalid())?;
        if len > max {
            return Err(invalid());
        }
        Ok(scratch[..len].to_vec())
    };
    let serial = read(0, 255)?;
    let sku = read(1, 255)?;
    let root = read(2, 4096)?;
    let revoked = read(3, 32 * 4096)?;
    let ids = read(4, 11)?;
    let serial = std::str::from_utf8(&serial).map_err(|_| invalid())?;
    let sku = std::str::from_utf8(&sku).map_err(|_| invalid())?;
    if sku.is_empty()
        || root.is_empty()
        || !revoked.len().is_multiple_of(32)
        || serial.as_bytes().contains(&0)
        || (serial.is_empty() && !matches!(c.intent, 1 | 8))
    {
        return Err(invalid());
    }
    let &[
        factory_cert,
        bind_begin,
        bind_reveal,
        bind_poll,
        bind_confirm,
        bind_cancel,
        auth_begin,
        auth_finish,
        get_state,
        list,
        catalog_event,
    ] = ids.as_slice()
    else {
        return Err(invalid());
    };
    let commands = Commands {
        factory_cert,
        bind_begin,
        bind_reveal,
        bind_poll,
        bind_confirm,
        bind_cancel,
        auth_begin,
        auth_finish,
        get_state,
        list,
        catalog_event,
    };
    let revoked: Vec<[u8; 32]> = revoked.as_chunks::<32>().0.to_vec();
    let policy = FactoryPolicy {
        roots: &[root],
        revoked_sha256: &revoked,
        trusted_time_unix_seconds: c.trusted_time,
        expected_sku: sku,
        signing_purpose: DEVICE_IDENTITY_SIGNING_OID,
    };
    // Protected-state diagnostics do not construct an installation store.
    if c.intent == 8 {
        let report = LocalTransport::new(port).inspect_protection(
            &policy,
            commands,
            (!serial.is_empty()).then_some(serial),
        )?;
        port.notify(16, 0, &[report.reason as u8])?;
        return port.notify(14, 0, report.serial.as_bytes());
    }
    // Reject an unconfigured command profile even before authenticating
    // or promoting a pending slot. The core rechecks it against live state.
    if matches!(c.intent, 5..=7)
        && ((c.submit, c.query, c.capability) != (0x54, 0x55, 0x0010)
            || [c.submit, c.query].iter().any(|id| ids.contains(id)))
    {
        return Err(invalid());
    }
    let mut store = InstallationStore::new(port);
    if matches!(c.intent, 5..=7) {
        let ops = RetirementCommands {
            submit: c.submit,
            query: c.query,
            capability: c.capability,
        };
        // The authenticated snapshot shown at confirmation determines the
        // target. Never select a replacement binding from current discovery.
        let binding: [u8; 16] = read(5, 16)?.try_into().map_err(|_| invalid())?;
        if binding == [0; 16] {
            return Err(invalid());
        }
        let action = match c.intent {
            5 => RetirementAction::RevokeOnly,
            6 => RetirementAction::FactoryReset,
            7 => match read(6, 1)?.as_slice() {
                [1] => RetirementAction::RevokeOnly,
                [2] => RetirementAction::FactoryReset,
                _ => return Err(invalid()),
            },
            _ => return Err(invalid()),
        };
        let mut transport = LocalTransport::new(port);
        let code = match action {
            RetirementAction::FactoryReset => {
                let target = Local {
                    link: &mut transport,
                    store: &mut store,
                    policy: &policy,
                    commands,
                    receipts: ops,
                    serial,
                    binding,
                };
                let progress = if c.intent == 7 {
                    target.recover_factory_reset()?
                } else {
                    target.factory_reset(LocalConfirmation::Erase)?
                };
                if !matches!(progress, ResetProgress::Erased) {
                    return Err(invalid());
                }
                2
            }
            RetirementAction::RevokeOnly => {
                let status = if c.intent == 7 {
                    transport.recover_revoke(&mut store, &policy, commands, ops, serial, binding)?
                } else {
                    let owner = transport
                        .connect_for_retirement(&mut store, &policy, commands, serial, binding)?;
                    owner.retire(&mut store, ops, RetirementAction::RevokeOnly)?
                };
                if status != RetirementStatus::Protected {
                    return Err(invalid());
                }
                1
            }
        };
        port.notify(15, 0, &[code])?;
        return port.notify(14, 0, serial.as_bytes());
    }
    let intent = match c.intent {
        1 => Intent::Bind {
            expected_serial: (!serial.is_empty()).then_some(serial),
        },
        2 | 4 => Intent::Reconnect { serial },
        3 => Intent::RetryPendingBind { serial },
        _ => return Err(invalid()),
    };
    let mut transport = LocalTransport::new(port);
    let mut owner = transport.connect(&mut store, &policy, commands, intent)?;
    if c.intent == 4 {
        let catalog = owner.list_recordings()?;
        for item in catalog.entries {
            let mut data = [0; 20];
            data[..16].copy_from_slice(&item.recording_uuid);
            data[16..].copy_from_slice(&item.recording_generation.to_le_bytes());
            port.notify(13, 0, &data)?;
        }
    }
    let mut snapshot = [0; 18];
    snapshot[..16].copy_from_slice(&owner.binding_id());
    snapshot[16..].copy_from_slice(&owner.features().to_le_bytes());
    port.notify(17, 0, &snapshot)?;
    port.notify(14, 0, owner.serial().as_bytes())
}

/// The native caller lends a complete, immutable call until return.
/// Callbacks are synchronous, must not unwind, retain pointers or reenter the
/// adapter. No call may share its connection or context with another call.
// SAFETY: this private, feature-gated symbol has one definition per build.
// Its matching C header requires synchronous callbacks and a live call record.
#[unsafe(export_name = "bota_local_qualify_retirement")]
pub extern "C" fn run(input: Option<&NativeCall>) -> u32 {
    let Some(input) = input else {
        return error_code(ErrorCode::InvalidInput);
    };
    match catch_unwind(|| drive(input)) {
        Ok(Ok(())) => 0,
        Ok(Err(e)) => error_code(e.code),
        Err(_) => error_code(ErrorCode::ConnectionFailed),
    }
}
