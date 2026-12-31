//! Opt-in Local pairing on an exclusive BLE connection. Run on a worker.
//! Host calls must obey their absolute deadlines, including queued operations.
//! No online fallback or automatic retry of an ambiguous write.
//! Retirement requires an explicit, separately qualified profile.

use super::{
    BindStart, DeviceSdkError, ErrorCode, LocalSession, Operation, Reconnect,
    identity::{self, FactoryPolicy},
    invalid,
};
use zeroize::Zeroizing;

mod catalog;
mod protection;
pub(super) mod retirement;
pub use protection::{ProtectionReason, ProtectionReport};

#[cfg(test)]
mod tests;

const IO_MS: u64 = 10_000;
// The protected probe may trigger an OS pairing dialog. A chain at MTU 23
// can take hundreds of indications. Keep the 10 s per-fragment idle limit.
const PAIR_MS: u64 = 60_000;
const CHAIN_MS: u64 = 120_000;
const PRESS_MS: u64 = 30_000;
const OFFER_MS: u64 = 30_000;
const POLL_MS: u64 = 500;
const IDLE_MS: u64 = 300_000;

/// Integration supplies the agreed wire assignments. No shipping defaults.
#[derive(Clone, Copy)]
pub struct Commands {
    pub factory_cert: u8,
    pub bind_begin: u8,
    pub bind_reveal: u8,
    pub bind_poll: u8,
    pub bind_confirm: u8,
    pub bind_cancel: u8,
    pub auth_begin: u8,
    pub auth_finish: u8,
    pub get_state: u8,
    pub list: u8,
    pub catalog_event: u8,
}
impl Commands {
    fn ids(self) -> [u8; 11] {
        [
            self.factory_cert,
            self.bind_begin,
            self.bind_reveal,
            self.bind_poll,
            self.bind_confirm,
            self.bind_cancel,
            self.auth_begin,
            self.auth_finish,
            self.get_state,
            self.list,
            self.catalog_event,
        ]
    }
    fn validate(self) -> Result<(), DeviceSdkError> {
        let ids = self.ids();
        if ids
            .iter()
            .enumerate()
            .any(|(i, id)| *id < 2 || ids[..i].contains(id))
        {
            return Err(error(ErrorCode::InvalidInput));
        }
        Ok(())
    }
}

/// Each operation starts on a new exclusive connection generation. Bind never
/// takes over an existing owner. Reconnect also reconciles a pending credential.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Intent<'a> {
    Bind {
        expected_serial: Option<&'a str>,
    },
    Reconnect {
        serial: &'a str,
    },
    /// Explicit recovery only after the previous attempt has expired. Require
    /// a fresh claim, signature and physical offer on the same pinned identity.
    RetryPendingBind {
        serial: &'a str,
    },
}

pub struct Discovery {
    pub serial: String,
    pub legacy: u8,
    pub state: [u8; 6],
}

/// The host pins all I/O to the supplied generation, including queued writes,
/// subscriptions, cancellation and retirement. Never reuse a generation after
/// disconnect, replacement, ownership change or loss of link security.
pub trait Channel {
    fn generation(&self) -> u64;
    /// Monotonic milliseconds including sleep.
    fn now_ms(&self) -> u64;
    /// Require the live encrypted link, the SDK BLE security policy and no
    /// cancellation. Fail closed when any of these cannot be established.
    fn check(&mut self, generation: u64, deadline_ms: u64) -> Result<(), DeviceSdkError>;
    /// Read the exact serial (both characteristics must agree if present),
    /// legacy pairing byte and Local discovery. Reject malformed lengths.
    fn discover(&mut self, generation: u64, deadline_ms: u64) -> Result<Discovery, DeviceSdkError>;
    /// One whole request and response, including all headers. Enforce max_reply
    /// during reassembly. Never replay or follow a replacement connection.
    fn exchange(
        &mut self,
        generation: u64,
        deadline_ms: u64,
        request: &[u8],
        max_reply: usize,
    ) -> Result<Vec<u8>, DeviceSdkError>;
    /// Receive one expected event under the same generation and deadline rules.
    fn receive(
        &mut self,
        generation: u64,
        deadline_ms: u64,
        max_reply: usize,
    ) -> Result<Vec<u8>, DeviceSdkError>;
    fn close(&mut self, generation: u64);
    /// Fill the entire buffer from a ready OS CSPRNG or fail.
    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), DeviceSdkError>;
    /// Display only. The user performs the four presses on the device.
    fn show_presses(&mut self, long: [bool; 4], deadline_ms: u64) -> Result<(), DeviceSdkError>;
    /// Wake on cancellation or link loss with an error.
    fn wait_until(&mut self, at_ms: u64) -> Result<(), DeviceSdkError>;
}

/// Never serialize this value to application settings, logs or sync storage.
pub struct Credential {
    pub binding_id: [u8; 16],
    pub key: Zeroizing<[u8; 32]>,
    pub pending: bool,
}

/// Installation-scoped, non-syncing secure storage. Operations must be durable
/// and serialized per device. Reject a changed leaf for the same serial.
/// Preserve pending on ambiguous outcomes. No discovery byte proves erasure.
pub trait SecureStore {
    fn load(&mut self, serial: &str, leaf: [u8; 32]) -> Result<Option<Credential>, DeviceSdkError>;
    /// Atomic insert only when absent, including across racing clients.
    fn insert_pending(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
        binding_id: [u8; 16],
        key: &[u8; 32],
    ) -> Result<(), DeviceSdkError>;
    /// Compare and replace only the exact pending record. Reject reused IDs
    /// and keys. Stores without this atomic operation must refuse recovery.
    fn replace_pending(
        &mut self,
        _serial: &str,
        _leaf: [u8; 32],
        _previous: &Credential,
        _binding_id: [u8; 16],
        _key: &[u8; 32],
    ) -> Result<(), DeviceSdkError> {
        Err(persistence())
    }
    /// Atomically mark only the matching immutable credential committed.
    fn promote(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
        binding_id: [u8; 16],
    ) -> Result<(), DeviceSdkError>;
}

fn error(code: ErrorCode) -> DeviceSdkError {
    DeviceSdkError::new(code, Operation::Connect, false)
}
fn persistence() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::PersistenceFailed, Operation::Provision, false)
}
fn rejected(status: u8) -> DeviceSdkError {
    error(ErrorCode::ProtocolRejected).with_protocol_status(status.into())
}

fn plain_result(op: u8, reply: &[u8]) -> Result<&[u8], DeviceSdkError> {
    match reply {
        [kind, 0, data @ ..] if *kind == op => Ok(data),
        [kind, status] if *kind == op => Err(rejected(*status)),
        _ => Err(invalid()),
    }
}

fn check_state(d: &Discovery, intent: Intent<'_>) -> Result<(), DeviceSdkError> {
    let [version, owner, phase, reason, lo, _] = d.state;
    if version != 1 || lo & 3 != 3 {
        return Err(error(ErrorCode::UnsupportedCapability));
    }
    let (expected, serial) = match intent {
        Intent::Bind { expected_serial } => (0, expected_serial),
        Intent::RetryPendingBind { serial } => (0, Some(serial)),
        Intent::Reconnect { serial } => (2, Some(serial)),
    };
    if serial.is_some_and(|s| s != d.serial) {
        return Err(error(ErrorCode::IdentityMismatch));
    }
    if [owner, phase, reason, d.legacy] != [expected, expected, 0, expected] {
        return Err(error(ErrorCode::ProtocolRejected));
    }
    Ok(())
}

fn chain(mut wire: &[u8]) -> Result<Vec<&[u8]>, DeviceSdkError> {
    let count = *wire.first().ok_or_else(invalid)?;
    if !(1..=4).contains(&count) || wire.len() > 8192 {
        return Err(invalid());
    }
    wire = &wire[1..];
    let mut out = Vec::with_capacity(count.into());
    for _ in 0..count {
        let [lo, hi, rest @ ..] = wire else {
            return Err(invalid());
        };
        let n = u16::from_le_bytes([*lo, *hi]) as usize;
        if !(1..=4096).contains(&n) || n > rest.len() {
            return Err(invalid());
        }
        out.push(&rest[..n]);
        wire = &rest[n..];
    }
    if !wire.is_empty() {
        return Err(invalid());
    }
    Ok(out)
}

// One owner for the original physical link throughout admission and use.
struct Link<'a, C: Channel> {
    io: &'a mut C,
    generation: u64,
    commands: Commands,
}
impl<C: Channel> Drop for Link<'_, C> {
    fn drop(&mut self) {
        self.io.close(self.generation);
    }
}
impl<C: Channel> Link<'_, C> {
    fn after(&self, ms: u64) -> u64 {
        self.io.now_ms().saturating_add(ms)
    }
    fn check(&mut self, end: u64) -> Result<(), DeviceSdkError> {
        if self.io.now_ms() >= end {
            return Err(error(ErrorCode::Timeout));
        }
        self.io.check(self.generation, end)?;
        if self.io.generation() != self.generation {
            return Err(error(ErrorCode::NotConnected));
        }
        if self.io.now_ms() >= end {
            return Err(error(ErrorCode::Timeout));
        }
        Ok(())
    }
    fn discovery(&mut self) -> Result<Discovery, DeviceSdkError> {
        let end = self.after(IO_MS);
        self.check(end)?;
        let d = self.io.discover(self.generation, end)?;
        self.check(end)?;
        Ok(d)
    }
    fn discover(&mut self, intent: Intent<'_>) -> Result<Discovery, DeviceSdkError> {
        let d = self.discovery()?;
        check_state(&d, intent)?;
        Ok(d)
    }
    fn identity(
        &mut self,
        serial: &str,
        policy: &FactoryPolicy<'_>,
    ) -> Result<identity::VerifiedIdentity, DeviceSdkError> {
        let kind = self.commands.factory_cert;
        let reply = self.raw(&[kind], 8194, self.after(CHAIN_MS))?;
        identity::verify(serial, &chain(plain_result(kind, &reply)?)?, policy)
    }
    fn raw(&mut self, msg: &[u8], max: usize, end: u64) -> Result<Vec<u8>, DeviceSdkError> {
        self.check(end)?;
        let reply = self.io.exchange(self.generation, end, msg, max)?;
        self.check(end)?;
        if reply.len() > max {
            return Err(invalid());
        }
        Ok(reply)
    }
    fn exact<const N: usize>(
        &mut self,
        op: u8,
        body: &[u8],
        end: u64,
    ) -> Result<[u8; N], DeviceSdkError> {
        let reply = self.raw(&[&[op][..], body].concat(), N + 2, end)?;
        plain_result(op, &reply)?.try_into().map_err(|_| invalid())
    }
    // Only between completed requests, before CONFIRM. If cancellation or
    // expiry also prevents this write, closing the original link aborts it.
    fn cancel(&mut self) {
        let _ = self.exact::<0>(self.commands.bind_cancel, &[], self.after(IO_MS));
    }
    fn poll(&mut self, presses: [bool; 4], end: u64) -> Result<([u8; 76], u64), DeviceSdkError> {
        self.check(end)?;
        if let Err(e) = self.io.show_presses(presses, end) {
            self.cancel();
            return Err(e);
        }
        loop {
            // The device enforces the input deadline. Allow one last read of
            // an offer already accepted between the last poll and expiry.
            let final_read = self.io.now_ms() >= end;
            let read_end = end.saturating_add(IO_MS);
            let confirm_end = self.after(OFFER_MS);
            let op = self.commands.bind_poll;
            let reply = self.raw(&[op], 78, read_end)?;
            if reply != [op, 0x11] {
                let offer = plain_result(op, &reply)?
                    .try_into()
                    .map_err(|_| invalid())?;
                return Ok((offer, confirm_end));
            }
            if final_read {
                return Err(error(ErrorCode::Timeout));
            }
            let next = self.after(POLL_MS).min(end);
            if let Err(e) = self.io.wait_until(next) {
                self.cancel();
                return Err(e);
            }
            if self.io.now_ms() < next {
                return Err(error(ErrorCode::Timeout));
            }
        }
    }
    fn bind(
        &mut self,
        identity: &identity::VerifiedIdentity,
        store: &mut impl SecureStore,
        previous: Option<&Credential>,
    ) -> Result<[u8; 16], DeviceSdkError> {
        let serial = identity.serial();
        let leaf = identity.leaf_hash();
        let c = self.commands;
        let start = BindStart::new(serial, leaf, identity.public_key(), |b| {
            self.io.fill_random(b)
        })?;
        let end = self.after(PRESS_MS);
        let body = [&[1][..], &start.commitment()].concat();
        let challenge = self.exact(c.bind_begin, &body, end)?;
        if challenge[..16] == [0; 16] {
            return Err(invalid());
        }
        let (proof, reveal) = start.reveal(challenge)?;
        let offer = proof.verify(self.exact(c.bind_reveal, &reveal, end)?)?;
        let (wire, confirm_end) = self.poll(offer.long_presses(), end)?;
        let confirm = offer
            .save_and_confirm(&wire, |id, key| {
                self.check(confirm_end)?;
                if let Some(old) = previous {
                    store.replace_pending(serial, leaf, old, id, key)?;
                } else {
                    store.insert_pending(serial, leaf, id, key)?;
                }
                let saved = store.load(serial, leaf)?.ok_or_else(persistence)?;
                if !saved.pending || saved.binding_id != id {
                    return Err(persistence());
                }
                Ok(saved.key)
            })
            .inspect_err(|_| self.cancel())?;
        // After this write the owner may already be durable even if we see
        // an error. Never cancel, repeat CONFIRM or erase the pending record.
        self.exact::<0>(c.bind_confirm, &confirm, confirm_end)?;
        self.discover(Intent::Reconnect { serial })?;
        confirm[..16].try_into().map_err(|_| invalid())
    }
    fn authenticate(
        &mut self,
        serial: &str,
        saved: Credential,
    ) -> Result<LocalSession, DeviceSdkError> {
        let c = self.commands;
        let start = Reconnect::new(serial, saved.binding_id, saved.key, |b| {
            self.io.fill_random(b)
        })?;
        let end = self.after(IO_MS);
        let reply = self.exact(c.auth_begin, &start.challenge(), end)?;
        if reply[..16] == [0; 16] {
            return Err(invalid());
        }
        let (pending, proof) = start.verify(reply)?;
        let finish = self.raw(&[&[c.auth_finish][..], &proof].concat(), 48, end)?;
        if let [op, status] = finish.as_slice()
            && *op == c.auth_finish
            && *status != 0
        {
            return Err(rejected(*status));
        }
        let (read, request) = pending.read_state(c.auth_finish, c.get_state, &finish)?;
        read.verify(&self.raw(&request, 37, self.after(IO_MS))?)
    }
}

/// Run an explicit bind or reconnect. Use a trusted SDK policy selected for
/// the intended hardware. Retry uncertain confirmation via Reconnect on a
/// fresh link. If still unresolved, retain the record for explicit recovery.
pub fn connect<'a, C: Channel>(
    io: &'a mut C,
    store: &mut impl SecureStore,
    policy: &FactoryPolicy<'_>,
    commands: Commands,
    intent: Intent<'_>,
) -> Result<Authenticated<'a, C>, DeviceSdkError> {
    connect_matching(io, store, policy, commands, intent, None)
}

fn connect_matching<'a, C: Channel>(
    io: &'a mut C,
    store: &mut impl SecureStore,
    policy: &FactoryPolicy<'_>,
    commands: Commands,
    intent: Intent<'_>,
    expected_owner: Option<[u8; 16]>,
) -> Result<Authenticated<'a, C>, DeviceSdkError> {
    let mut link = Link {
        generation: io.generation(),
        io,
        commands,
    };
    commands.validate()?;
    link.check(link.after(PAIR_MS))?;
    let discovery = link.discover(intent)?;
    let identity = link.identity(&discovery.serial, policy)?;
    let serial = identity.serial();
    let leaf = identity.leaf_hash();
    let previous = store.load(serial, leaf)?;
    let saved = match (intent, previous) {
        (Intent::Reconnect { .. }, Some(value)) => value,
        (Intent::Bind { .. }, old @ None)
        | (Intent::RetryPendingBind { .. }, old @ Some(Credential { pending: true, .. })) => {
            let id = link.bind(&identity, store, old.as_ref())?;
            let value = store.load(serial, leaf)?.ok_or_else(persistence)?;
            if !value.pending || value.binding_id != id {
                return Err(persistence());
            }
            value
        }
        _ => return Err(error(ErrorCode::IdentityMismatch)),
    };
    // A delayed confirmation must never authenticate or promote a later
    // binding. Pending credentials may only be resolved by normal reconnect.
    if let Some(expected) = expected_owner
        && (saved.pending || saved.binding_id != expected)
    {
        return Err(error(ErrorCode::IdentityMismatch));
    }
    let pending = saved.pending;
    let binding_id = saved.binding_id;
    let session = link.authenticate(serial, saved)?;
    let expires = link.after(IDLE_MS);
    if pending {
        link.check(expires)?;
        store.promote(serial, leaf, binding_id)?;
    }
    link.check(expires)?;
    Ok(Authenticated {
        identity,
        active: Some((link, session)),
        expires,
        binding_id,
    })
}

/// Owns the live authenticated channel. Drop closes this exact generation.
/// Use the typed operations on this handle. Traffic keys stay inside the SDK.
pub struct Authenticated<'a, C: Channel> {
    identity: identity::VerifiedIdentity,
    active: Option<(Link<'a, C>, LocalSession)>,
    expires: u64,
    binding_id: [u8; 16],
}
impl<C: Channel> Authenticated<'_, C> {
    pub fn binding_id(&self) -> [u8; 16] {
        self.binding_id
    }
    pub fn serial(&self) -> &str {
        self.identity.serial()
    }
    /// Last authenticated capabilities. Zero once the handle is retired.
    pub fn features(&self) -> u16 {
        self.active
            .as_ref()
            .and_then(|(_, session)| session.features())
            .unwrap_or_default()
    }
    /// Retire on any ambiguous exchange, invalid state, link loss or expiry.
    pub fn refresh_state(&mut self) -> Result<u16, DeviceSdkError> {
        let (mut link, mut session) = self.active.take().ok_or_else(invalid)?;
        let kind = link.commands.get_state;
        let request = session.seal(kind, &[])?;
        let reply = link.raw(&request, 37, self.expires.min(link.after(IO_MS)))?;
        let features = session.refresh(kind, &reply)?;
        self.expires = link.after(IDLE_MS);
        self.active = Some((link, session));
        Ok(features)
    }
}
