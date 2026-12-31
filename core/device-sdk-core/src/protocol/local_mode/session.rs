use super::*;

const HEADER: usize = 14;
const TAG: usize = 16;
const MAX_BODY: usize = 4096;

/// Single-use proof challenge for a pending or previously committed credential.
pub struct Reconnect {
    key: Secret,
    binding: [u8; 16],
    nonce: [u8; 16],
    hash: Sha256,
}

impl Reconnect {
    pub fn new(
        serial: &str,
        binding: [u8; 16],
        key: Zeroizing<[u8; 32]>,
        fill_random: impl FnOnce(&mut [u8]) -> Result<(), DeviceSdkError>,
    ) -> Result<Self, DeviceSdkError> {
        check_credential(&binding, &key)?;
        let mut nonce = [0; 16];
        fill_random(&mut nonce)?;
        if nonce == [0; 16] {
            return Err(invalid());
        }
        let hash = transcript(b"bota/local/auth/v1", serial)?
            .chain_update(binding)
            .chain_update(nonce);
        Ok(Self {
            key,
            binding,
            nonce,
            hash,
        })
    }

    pub fn challenge(&self) -> [u8; 32] {
        let mut out = [0; 32];
        out[..16].copy_from_slice(&self.binding);
        out[16..].copy_from_slice(&self.nonce);
        out
    }

    pub fn verify(self, reply: [u8; 48]) -> Result<(PendingSession, [u8; 32]), DeviceSdkError> {
        let r: [u8; 32] = self.hash.chain_update(&reply[..16]).finalize().into();
        mac(&self.key, &[b"device", &r])?
            .verify_slice(&reply[16..])
            .map_err(|_| invalid())?;
        let proof = mac(&self.key, &[b"client", &r])?
            .finalize()
            .into_bytes()
            .into();
        let channel = Channel {
            tx: derive(&*self.key, &r, b"bota/local/v1/c2d")?,
            rx: derive(&*self.key, &r, b"bota/local/v1/d2c")?,
            sent: 0,
            received: 0,
            r,
        };
        Ok((
            PendingSession {
                channel,
                binding: self.binding,
            },
            proof,
        ))
    }
}

pub struct PendingSession {
    channel: Channel,
    binding: [u8; 16],
}

impl PendingSession {
    /// The eventual BLE dispatcher supplies its negotiated command IDs.
    /// Only a protected success for this binding permits the state read.
    pub fn read_state(
        mut self,
        finish_type: u8,
        state_type: u8,
        finish: &[u8],
    ) -> Result<(StateRead, Vec<u8>), DeviceSdkError> {
        let reply = self.channel.open(finish_type, finish)?;
        if finish_type == state_type
            || reply.len() != 18
            || reply[..2] != [0, 2]
            || reply[2..] != self.binding
        {
            return Err(invalid());
        }
        let request = self.channel.seal(state_type, &[])?;
        Ok((
            StateRead {
                channel: self.channel,
                state_type,
            },
            request,
        ))
    }
}

pub struct StateRead {
    channel: Channel,
    state_type: u8,
}

impl StateRead {
    pub fn verify(mut self, wire: &[u8]) -> Result<LocalSession, DeviceSdkError> {
        let reply = self.channel.open(self.state_type, wire)?;
        let features = state_features(&reply)?;
        Ok(LocalSession {
            channel: Some(self.channel),
            features,
        })
    }
}

fn state_features(reply: &[u8]) -> Result<u16, DeviceSdkError> {
    // Success, Local v1, Local owner, occupied, no protection reason.
    let [0, 1, 2, 2, 0, lo, hi] = reply else {
        return Err(invalid());
    };
    let features = u16::from_le_bytes([*lo, *hi]);
    if features & 3 != 3 {
        return Err(invalid());
    }
    // Ignore future bits. Only Local flags from authenticated GET_STATE apply.
    Ok(features & 0x001f)
}

/// Authenticated control framing only. The caller owns operation permissions,
/// link lifetime and expiry. Any framing or authentication error retires both
/// directions immediately. Dropping the session also drops its traffic keys.
pub struct LocalSession {
    channel: Option<Channel>,
    features: u16,
}

impl LocalSession {
    pub fn features(&self) -> Option<u16> {
        self.channel.as_ref().map(|_| self.features)
    }

    pub(super) fn refresh(&mut self, kind: u8, wire: &[u8]) -> Result<u16, DeviceSdkError> {
        let mut channel = self.channel.take().ok_or_else(invalid)?;
        let features = state_features(&channel.open(kind, wire)?)?;
        self.features = features;
        self.channel = Some(channel);
        Ok(features)
    }

    pub fn seal(&mut self, kind: u8, body: &[u8]) -> Result<Vec<u8>, DeviceSdkError> {
        let mut channel = self.channel.take().ok_or_else(invalid)?;
        let wire = channel.seal(kind, body)?;
        self.channel = Some(channel);
        Ok(wire)
    }

    pub fn open(
        &mut self,
        expected: u8,
        wire: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, DeviceSdkError> {
        let mut channel = self.channel.take().ok_or_else(invalid)?;
        let body = channel.open(expected, wire)?;
        self.channel = Some(channel);
        Ok(body)
    }
}

struct Channel {
    tx: Secret,
    rx: Secret,
    sent: u64,
    received: u64,
    r: [u8; 32],
}

fn nonce(seq: u64) -> [u8; 12] {
    // Each direction has its own session key. Its checked counter supplies
    // all eight variable bytes after the four-byte wire prefix.
    let counter = seq.to_le_bytes();
    std::array::from_fn(|i| if i < 4 { 0 } else { counter[i - 4] })
}

impl Channel {
    fn seal(&mut self, kind: u8, body: &[u8]) -> Result<Vec<u8>, DeviceSdkError> {
        if body.len() > MAX_BODY {
            return Err(invalid());
        }
        let seq = self.sent;
        self.sent = seq.checked_add(1).ok_or_else(invalid)?;
        let mut wire = Vec::with_capacity(HEADER + body.len() + TAG);
        wire.extend_from_slice(&[1, kind]);
        wire.extend_from_slice(&seq.to_le_bytes());
        wire.extend_from_slice(&(body.len() as u32).to_le_bytes());
        let aad = [self.r.as_slice(), wire.as_slice()].concat();
        let cipher = ChaCha20Poly1305::new((&*self.tx).into());
        wire.extend(
            cipher
                .encrypt(
                    (&nonce(seq)).into(),
                    Payload {
                        msg: body,
                        aad: &aad,
                    },
                )
                .map_err(|_| invalid())?,
        );
        Ok(wire)
    }

    fn open(&mut self, expected: u8, wire: &[u8]) -> Result<Zeroizing<Vec<u8>>, DeviceSdkError> {
        let seq = self.received;
        if !(HEADER + TAG..=HEADER + TAG + MAX_BODY).contains(&wire.len())
            || wire[..2] != [1, expected]
            || wire[2..10] != seq.to_le_bytes()
            || wire[10..HEADER] != ((wire.len() - HEADER - TAG) as u32).to_le_bytes()
        {
            return Err(invalid());
        }
        let aad = [self.r.as_slice(), &wire[..HEADER]].concat();
        let cipher = ChaCha20Poly1305::new((&*self.rx).into());
        let body = Zeroizing::new(
            cipher
                .decrypt(
                    (&nonce(seq)).into(),
                    Payload {
                        msg: &wire[HEADER..],
                        aad: &aad,
                    },
                )
                .map_err(|_| invalid())?,
        );
        self.received = seq.checked_add(1).ok_or_else(invalid)?;
        Ok(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_flags_do_not_grant_capabilities_or_replace_mandatory_bits() {
        assert_eq!(state_features(&[0, 1, 2, 2, 0, 0xe3, 0xff]).unwrap(), 3);
        for missing in [0xfc, 0xfd, 0xfe] {
            assert!(state_features(&[0, 1, 2, 2, 0, missing, 0xff]).is_err());
        }
    }

    #[test]
    fn nonce_encodes_the_full_direction_counter_without_truncation() {
        for seq in [0, 1, 255, 256, 0x0807_0605_0403_0201, u64::MAX] {
            let encoded = nonce(seq);
            assert_eq!(&encoded[..4], &[0; 4]);
            assert_eq!(&encoded[4..], &seq.to_le_bytes());
        }
    }

    // Use a different pair of synthetic direction keys in every malformed exchange.
    fn pair(case: u8) -> (PendingSession, Channel) {
        let client = Channel {
            tx: Zeroizing::new([case; 32]),
            rx: Zeroizing::new([case + 100; 32]),
            sent: 0,
            received: 0,
            r: [0; 32],
        };
        let peer = Channel {
            tx: client.rx.clone(),
            rx: client.tx.clone(),
            sent: 0,
            received: 0,
            r: client.r,
        };
        (
            PendingSession {
                channel: client,
                binding: [7; 16],
            },
            peer,
        )
    }

    fn state_read(case: u8) -> (StateRead, Channel) {
        let (client, mut peer) = pair(case);
        let mut body = vec![0, 2];
        body.extend([7; 16]);
        let finish = peer.seal(0x12, &body).unwrap();
        let (read, request) = client.read_state(0x12, 0x13, &finish).unwrap();
        assert!(peer.open(0x13, &request).unwrap().is_empty());
        (read, peer)
    }

    #[test]
    fn authenticated_reply_must_match_owner_and_mode() {
        for (i, (status, mode, id)) in [(1, 2, 7), (0, 1, 7), (0, 2, 8)].into_iter().enumerate() {
            let (client, mut peer) = pair(i as u8 + 1);
            let mut body = vec![status, mode];
            body.extend([id; 16]);
            let finish = peer.seal(0x12, &body).unwrap();
            assert!(client.read_state(0x12, 0x13, &finish).is_err());
        }
        for (i, (index, value)) in [(0, 1), (1, 2), (2, 1), (3, 3), (4, 1), (5, 1), (5, 2)]
            .into_iter()
            .enumerate()
        {
            let (read, mut peer) = state_read(i as u8 + 10);
            let mut state = [0, 1, 2, 2, 0, 3, 0];
            state[index] = value;
            assert!(read.verify(&peer.seal(0x13, &state).unwrap()).is_err());
        }
    }

    #[test]
    fn sessions_enforce_limits_direction_and_retirement() {
        let (read, mut peer) = state_read(30);
        let mut client = read
            .verify(&peer.seal(0x13, &[0, 1, 2, 2, 0, 3, 0]).unwrap())
            .unwrap();
        let body = vec![1; MAX_BODY];
        let request = client.seal(0x30, &body).unwrap();
        assert_eq!(*peer.open(0x30, &request).unwrap(), body);
        let reply = peer.seal(0x30, &[0]).unwrap();
        assert_eq!(client.open(0x30, &reply).unwrap().as_slice(), &[0]);
        let reflection = client.seal(0x30, &[]).unwrap();
        assert!(client.open(0x30, &reflection).is_err());
        assert_eq!(client.features(), None);
        assert!(client.open(0x30, &peer.seal(0x30, &[]).unwrap()).is_err());
        let (_, mut peer) = pair(31);
        assert!(peer.seal(0x30, &vec![0; MAX_BODY + 1]).is_err());
        peer.sent = u64::MAX;
        assert!(peer.seal(0x30, &[]).is_err());
    }
}
