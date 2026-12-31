use super::*;
use bota_device_sdk_core::protocol::{
    LocalWifiDelivery, LocalWifiSnapshot, decode_local_wifi_evidence, local_wifi_result,
    local_wifi_result_query,
};

fn snapshot(output: Packet, s: &LocalWifiSnapshot) -> Packet {
    output
        .with_u64(f::LINK_STATE, s.link.into())
        .with_u64(f::PHASE, s.phase.into())
        .with_u64(f::REASON, s.reason.into())
        .with_u64(f::LOCAL_EXPIRY, s.remaining.into())
}

pub(super) struct Offline {
    key: LocalWifiHandover,
    pub(super) download: bool,
    pub(super) delivery: Option<LocalWifiDelivery>,
    pending: Option<(Zeroizing<Vec<u8>>, Instant)>,
    finish: Option<Vec<u8>>,
    hard_deadline: Instant,
}
impl Offline {
    pub(super) fn new(key: LocalWifiHandover) -> Self {
        let hard_deadline = Instant::now() + Duration::from_secs(key.duration.into());
        Self {
            key,
            download: false,
            delivery: None,
            pending: None,
            finish: None,
            hard_deadline,
        }
    }
}

impl Transfer {
    pub(super) fn https(
        &mut self,
        command: &str,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        use Phase::*;
        let offline = self
            .offline
            .as_mut()
            .ok_or_else(|| invalid("handover not negotiated"))?;
        if command == "post" {
            fields.validate_allowed(&[f::COMMAND, f::WIFI_HANDLE, f::OPERATION_NAME, f::NONCE])?;
            let operation = fields.required_text(f::OPERATION_NAME)?;
            let sent = Instant::now();
            let (id, next) = match (operation.as_str(), self.phase) {
                ("takeover", Takeover | Pending)
                    if sent < self.deadline && sent < offline.hard_deadline =>
                {
                    if fields.optional_bytes(f::NONCE)?.is_some() {
                        return Err(invalid("takeover uses grant id"));
                    }
                    (offline.key.grant_id(), Pending)
                }
                (
                    "status",
                    Pending | Downloading | Complete | Finishing | Verified | Stopping | Closing,
                ) if self.control.is_none() => (fields.required_fixed_bytes(f::NONCE)?, self.phase),
                ("finish", Complete | Finishing) if sent < self.deadline => {
                    (fields.required_fixed_bytes(f::NONCE)?, Finishing)
                }
                ("stop", Downloading | Complete | Finishing | Stopping) => {
                    (fields.required_fixed_bytes(f::NONCE)?, Stopping)
                }
                ("close", Verified) => (fields.required_fixed_bytes(f::NONCE)?, Closing),
                _ => return Err(invalid("invalid handover transition")),
            };
            let finish = if operation == "finish" {
                if id == [0; 16] || id == offline.key.grant_id() {
                    return Err(invalid("invalid finish id"));
                }
                if offline.finish.is_none() {
                    offline.finish = Some(self.receiver.finish()?);
                }
                offline
                    .finish
                    .as_deref()
                    .ok_or_else(|| invalid("missing finish"))?
            } else {
                &[]
            };
            let post = offline
                .key
                .request(&operation, id, &self.prepared, finish)?;
            offline.pending = Some((Zeroizing::new(post.body.clone()), sent));
            self.phase = next;
            // Dispatch is irreversible even when the HTTPS reply is lost.
            self.control = None;
            return Ok(output
                .with_text(f::LOCAL_PATH, post.path)
                .with_bytes(f::PAYLOAD, post.body));
        }
        fields.validate_allowed(&[
            f::COMMAND,
            f::WIFI_HANDLE,
            f::STATUS_CODE,
            f::VALUE,
            f::TIMESTAMP,
        ])?;
        let now = fields.required_u64(f::TIMESTAMP)?;
        let (request, sent) = offline
            .pending
            .as_ref()
            .ok_or_else(|| invalid("no pending POST"))?;
        let s = offline.key.response(
            request,
            to_u16(fields, f::STATUS_CODE)?,
            &fields.required_bytes(f::VALUE)?,
        )?;
        let mut output = snapshot(output, &s);
        match (s.link, s.phase, self.phase) {
            (2, 1, Pending | Downloading | Complete | Finishing) => {
                let limit = offline
                    .hard_deadline
                    .min(*sent + Duration::from_secs(s.remaining.into()));
                if Instant::now() >= limit {
                    return Err(invalid("expired active handover"));
                }
                offline.hard_deadline = limit;
                self.deadline = limit;
                if self.phase == Pending {
                    self.phase = if offline.download {
                        Downloading
                    } else {
                        Complete
                    };
                }
            }
            (2, 0, Pending) => {}
            (_, 2, Finishing | Stopping)
                if offline.finish.is_some()
                    && offline.delivery.as_ref().is_some_and(|d| d.eof.is_none()) =>
            {
                let d = offline
                    .delivery
                    .as_mut()
                    .ok_or_else(|| invalid("no registered delivery"))?;
                let e = self.receiver.complete_delivery(d, &s.evidence, now)?;
                output = delivery::evidence(output, e)
                    .with_bytes(f::PAYLOAD, self.receiver.manifest_bytes().to_vec())
                    .with_bytes(f::DELIVERY, delivery::serialize(d)?);
                self.phase = if s.link == 2 { Verified } else { Closed };
            }
            (2, 2, Verified | Closing) => self.phase = Verified,
            (0 | 3 | 4, 2 | 3, _) => self.phase = Closed,
            (2, 1, Stopping) => {}
            _ => return Err(invalid("unexpected handover snapshot")),
        }
        offline.pending = None;
        Ok(output)
    }
}

pub(super) struct History {
    control: LocalWifiControl,
    session: u64,
    grant: [u8; 16],
    prepared: Vec<u8>,
    query: Vec<u8>,
    phase: Phase,
    deadline: Instant,
}
impl Session {
    pub(super) fn begin_history(
        &mut self,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        fields.validate_allowed(&[
            f::COMMAND,
            f::GRANT,
            f::TRANSPORT_SESSION_ID,
            f::GRANT_ID,
            f::VALUE,
        ])?;
        if self.active.is_some() || self.recovery.is_some() {
            return Err(invalid("local WiFi busy"));
        }
        let session = fields.required_u64(f::TRANSPORT_SESSION_ID)?;
        let grant = fields.required_fixed_bytes(f::GRANT_ID)?;
        let prepared = fields.required_bytes(f::VALUE)?;
        let e = decode_local_wifi_evidence(&prepared)?;
        if e.common.message_type != wire::LOCAL_WIFI_PREPARED {
            return Err(invalid("expected original PREPARED"));
        }
        let query = local_wifi_result_query(session, e.common.transport_session_id, grant)?;
        let (control, envelope) =
            local_wifi_control_grant(&Zeroizing::new(fields.required_text(f::GRANT)?), session)?;
        let output = self.install(envelope, output)?;
        self.recovery = Some(History {
            control,
            session,
            grant,
            prepared,
            query,
            phase: Phase::Granted,
            deadline: Instant::now() + Duration::from_secs(270),
        });
        Ok(output)
    }
}
impl History {
    pub(super) fn process(
        &mut self,
        command: &str,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        use Phase::*;
        if Instant::now() >= self.deadline {
            return Err(invalid("expired history query"));
        }
        if matches!(command, "off" | "history_result") {
            fields.validate_allowed(&[f::COMMAND, f::WIFI_HANDLE, f::VALUE])?;
        } else {
            fields.validate_allowed(&[f::COMMAND, f::WIFI_HANDLE])?;
        }
        match (command, self.phase) {
            ("query", Granted) => {
                let frame = encode_local_wifi_link(wire::LOCAL_WIFI_LINK_QUERY, self.session)?;
                let body = self.control.seal(&frame)?;
                self.phase = Querying;
                Ok(output.with_bytes(f::PAYLOAD, body))
            }
            ("off", Querying) => {
                let frame = Zeroizing::new(self.control.open(&fields.required_bytes(f::VALUE)?)?);
                let s = decode_local_wifi_link_state(&frame)?;
                if s.common.transport_session_id != self.session
                    || s.result != 0
                    || s.request_message_type != wire::LOCAL_WIFI_LINK_QUERY
                    || s.link_state != 0
                {
                    return Err(invalid("link not off"));
                }
                self.phase = Off;
                Ok(output)
            }
            ("history_query", Granted | Off) => {
                let body = self.control.seal(&self.query)?;
                self.phase = Pending;
                Ok(output.with_bytes(f::PAYLOAD, body))
            }
            ("history_result", Pending) => {
                let frame = self.control.open(&fields.required_bytes(f::VALUE)?)?;
                let result = local_wifi_result(self.session, self.grant, &self.prepared, &frame)?;
                self.phase = Closed;
                Ok(match result {
                    Some(s) => snapshot(output, &s).with_bytes(f::VALUE, s.evidence),
                    None => output,
                })
            }
            _ => Err(invalid("invalid history operation")),
        }
    }
}
