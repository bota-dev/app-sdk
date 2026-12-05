//! Blocking Local control channel. Run on a dedicated worker, with independent
//! delivery of OS callbacks. A transport belongs to exactly one connection.
//! The workflow validates the logical reply, including status or authentication.

use super::{
    invalid,
    workflow::{Channel, Discovery},
};
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol as wire,
    protocol::validate_ble_link_security,
};

#[cfg(test)]
mod tests;

/// Resolve Discovery and the control characteristic from the agreed board
/// profile. No provisional UUID is enabled in the shipping discovery table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    Security,
    Serial,
    VendorSerial,
    Pairing,
    Discovery,
}
impl Field {
    pub fn uuid(self, discovery: &str) -> &str {
        match self {
            Self::Security => wire::CHAR_LINK_SECURITY,
            Self::Serial => wire::CHAR_SERIAL_NUMBER,
            Self::VendorSerial => wire::CHAR_BOTA_SERIAL_NUMBER,
            Self::Pairing => wire::CHAR_PAIRING_STATE,
            Self::Discovery => discovery,
        }
    }
}

/// Native host boundary for a single physical link. Scope every operation and
/// queued callback to that link. Never retarget a handle on reconnect. Reject
/// stale, unsolicited or overlapping indications. Wake blocked calls on link
/// loss or cancellation. Deadlines are absolute on the same monotonic clock.
pub trait Gatt {
    fn generation(&self) -> u64;
    fn now_ms(&self) -> u64;
    /// Reject a changed generation, ownership loss, cancellation, or loss of
    /// the negotiated bonded and encrypted link. Firmware also gates each ATT access.
    fn check_link(&mut self, generation: u64) -> Result<(), DeviceSdkError>;
    /// Smaller of negotiated ATT MTU minus three and the platform value limit.
    fn value_limit(&self) -> usize;
    /// None means absent. Propagate all read failures, even on optional fields.
    /// Security is the first operation. On Android await bonding, on iOS let
    /// the encrypted read trigger pairing. Respect cancellation and the link
    /// generation during the system prompt. Never remove a bond silently.
    fn read(&mut self, field: Field, deadline_ms: u64) -> Result<Option<Vec<u8>>, DeviceSdkError>;
    /// Enable indications and await descriptor acknowledgement.
    fn subscribe(&mut self, deadline_ms: u64) -> Result<(), DeviceSdkError>;
    /// Use write with response and await completion.
    fn write(&mut self, value: &[u8], deadline_ms: u64) -> Result<(), DeviceSdkError>;
    fn indicate(&mut self, deadline_ms: u64) -> Result<Vec<u8>, DeviceSdkError>;
    /// Cancel queued work and release this generation only. Keep the OS bond.
    fn disconnect(&mut self, generation: u64);
    /// Fill the entire output with fresh OS cryptographic randomness or fail.
    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), DeviceSdkError>;
    fn show_presses(&mut self, long: [bool; 4], deadline_ms: u64) -> Result<(), DeviceSdkError>;
    fn wait_until(&mut self, at_ms: u64) -> Result<(), DeviceSdkError>;
}

pub struct LocalTransport<G: Gatt> {
    gatt: G,
    generation: u64,
    verified: bool,
    subscribed: bool,
    closed: bool,
}

impl<G: Gatt> LocalTransport<G> {
    pub fn new(gatt: G) -> Self {
        Self {
            generation: gatt.generation(),
            gatt,
            verified: false,
            subscribed: false,
            closed: false,
        }
    }

    /// Start on a new adapter for every attempt, including recovery. The
    /// authenticated handle owns this link until dropped. Keep the store.
    pub fn connect<H: super::SecureSlots>(
        &mut self,
        store: &mut super::InstallationStore<H>,
        policy: &super::FactoryPolicy<'_>,
        commands: super::Commands,
        intent: super::Intent<'_>,
    ) -> Result<super::Authenticated<'_, Self>, DeviceSdkError> {
        super::workflow::connect(self, store, policy, commands, intent)
    }

    fn retire(&mut self) {
        if !self.closed {
            self.closed = true;
            self.gatt.disconnect(self.generation);
        }
    }

    fn live(&mut self, g: u64, end: u64) -> Result<(), DeviceSdkError> {
        if self.closed || self.generation != g || self.gatt.generation() != g {
            return Err(invalid());
        }
        self.gatt.check_link(g)?;
        if self.gatt.now_ms() >= end {
            return Err(DeviceSdkError::new(
                ErrorCode::Timeout,
                Operation::Connect,
                false,
            ));
        }
        Ok(())
    }

    // Bound each individual native wait as well as the overall operation.
    fn io<T>(
        &mut self,
        end: u64,
        op: impl FnOnce(&mut G, u64) -> Result<T, DeviceSdkError>,
    ) -> Result<T, DeviceSdkError> {
        let deadline = end.min(self.gatt.now_ms().saturating_add(10_000));
        self.live(self.generation, deadline)?;
        let result = op(&mut self.gatt, deadline)?;
        self.live(self.generation, deadline)?;
        Ok(result)
    }
    fn read(&mut self, field: Field, end: u64) -> Result<Option<Vec<u8>>, DeviceSdkError> {
        self.io(end, |g, d| g.read(field, d))
    }
    fn required(&mut self, field: Field, end: u64) -> Result<Vec<u8>, DeviceSdkError> {
        self.read(field, end)?.ok_or_else(|| {
            DeviceSdkError::new(ErrorCode::UnsupportedCapability, Operation::Discover, false)
        })
    }
    fn discovery(&mut self, end: u64) -> Result<Discovery, DeviceSdkError> {
        let first = self.read(Field::Serial, end)?;
        let second = self.read(Field::VendorSerial, end)?;
        if matches!((&first,&second),(Some(a),Some(b)) if a!=b) {
            return Err(DeviceSdkError::new(
                ErrorCode::IdentityMismatch,
                Operation::Discover,
                false,
            ));
        }
        let serial =
            String::from_utf8(first.or(second).ok_or_else(invalid)?).map_err(|_| invalid())?;
        if serial.is_empty() || serial.len() > 255 || serial.contains('\0') {
            return Err(invalid());
        }
        let [legacy] = self
            .required(Field::Pairing, end)?
            .try_into()
            .map_err(|_| invalid())?;
        let state = self
            .required(Field::Discovery, end)?
            .try_into()
            .map_err(|_| invalid())?;
        Ok(Discovery {
            serial,
            legacy,
            state,
        })
    }

    fn transfer(
        &mut self,
        end: u64,
        request: &[u8],
        max_reply: usize,
    ) -> Result<Vec<u8>, DeviceSdkError> {
        let limit = self.gatt.value_limit().min(512);
        if limit <= 4
            || request.is_empty()
            || request.len() > 4126
            || !(1..=8194).contains(&max_reply)
        {
            return Err(invalid());
        }
        if !self.subscribed {
            self.io(end, G::subscribe)?;
            self.subscribed = true;
        }
        let mut offset = 0u16;
        for part in request.chunks(limit - 4) {
            let mut value = Vec::with_capacity(4 + part.len());
            value.extend(offset.to_le_bytes());
            value.extend((request.len() as u16).to_le_bytes());
            value.extend(part);
            self.io(end, |g, d| g.write(&value, d))?;
            offset += part.len() as u16;
        }
        self.read_frame(end, max_reply)
    }

    fn read_frame(&mut self, end: u64, max_reply: usize) -> Result<Vec<u8>, DeviceSdkError> {
        let limit = self.gatt.value_limit().min(512);
        if !self.subscribed || !(1..=8194).contains(&max_reply) {
            return Err(invalid());
        }
        let mut expected = None;
        let mut reply = Vec::new();
        loop {
            let value = self.io(end, G::indicate)?;
            if !(5..=limit).contains(&value.len()) {
                return Err(invalid());
            }
            let pos = u16::from_le_bytes([value[0], value[1]]) as usize;
            let total = u16::from_le_bytes([value[2], value[3]]) as usize;
            if pos != reply.len()
                || total > max_reply
                || *expected.get_or_insert(total) != total
                || pos + value.len() - 4 > total
            {
                return Err(invalid());
            }
            reply.extend_from_slice(&value[4..]);
            if reply.len() == total {
                return Ok(reply);
            }
        }
    }
}
impl<G: Gatt> Drop for LocalTransport<G> {
    fn drop(&mut self) {
        self.retire();
    }
}
impl<G: Gatt> Channel for LocalTransport<G> {
    fn generation(&self) -> u64 {
        self.generation
    }
    fn now_ms(&self) -> u64 {
        self.gatt.now_ms()
    }
    fn check(&mut self, g: u64, end: u64) -> Result<(), DeviceSdkError> {
        let result = (|| {
            if !self.verified {
                if self.closed
                    || self.generation != g
                    || self.gatt.generation() != g
                    || self.gatt.now_ms() >= end
                {
                    return Err(invalid());
                }
                let value = self.gatt.read(Field::Security, end)?.ok_or_else(|| {
                    DeviceSdkError::new(ErrorCode::UnsupportedCapability, Operation::Connect, false)
                })?;
                validate_ble_link_security(&value)?;
                self.verified = true;
            }
            self.live(g, end)
        })();
        if result.is_err() {
            self.retire();
        }
        result
    }
    fn discover(&mut self, g: u64, end: u64) -> Result<Discovery, DeviceSdkError> {
        self.check(g, end)?;
        let result = self.discovery(end);
        if result.is_err() {
            self.retire();
        }
        result
    }
    fn exchange(
        &mut self,
        g: u64,
        end: u64,
        request: &[u8],
        max_reply: usize,
    ) -> Result<Vec<u8>, DeviceSdkError> {
        self.check(g, end)?;
        let result = self.transfer(end, request, max_reply);
        if result.is_err() {
            self.retire();
        }
        result
    }
    fn receive(&mut self, g: u64, end: u64, max_reply: usize) -> Result<Vec<u8>, DeviceSdkError> {
        self.check(g, end)?;
        let result = self.read_frame(end, max_reply);
        if result.is_err() {
            self.retire();
        }
        result
    }
    fn close(&mut self, g: u64) {
        if g == self.generation {
            self.retire();
        }
    }
    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), DeviceSdkError> {
        self.gatt.fill_random(bytes)
    }
    fn show_presses(&mut self, long: [bool; 4], end: u64) -> Result<(), DeviceSdkError> {
        self.gatt.show_presses(long, end)
    }
    fn wait_until(&mut self, at: u64) -> Result<(), DeviceSdkError> {
        self.gatt.wait_until(at)
    }
}
