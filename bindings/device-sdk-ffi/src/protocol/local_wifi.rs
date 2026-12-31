//! Engine-owned encrypted-v2 transport. Only the control envelope,
//! sealed messages, scoped checkpoints and OS connection material leave Rust.
mod delivery;
mod handover;
mod marked;
use super::{PacketFields, invalid, to_u16, to_u32, to_usize};
use crate::{BotaDeviceSdkPacketV1 as Packet, field_id as f, packet_kind};
use bota_device_sdk_core::protocol::{LocalWifiHandover, PendingMarkerDocument};
use bota_device_sdk_core::{
    error::DeviceSdkError,
    generated::protocol as wire,
    protocol::{
        LocalWifiCheckpoint, LocalWifiControl, LocalWifiFileProof, LocalWifiHttpResponse,
        LocalWifiPrepare, LocalWifiTransferConfig, LocalWifiTransferReceiver,
        decode_local_wifi_capabilities, decode_local_wifi_link_state, encode_local_wifi_link,
        encode_local_wifi_prepare, local_wifi_control_grant,
    },
};
use std::{
    collections::VecDeque,
    hash::{BuildHasher, RandomState},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Session {
    handle: u64,
    active: Option<Box<Transfer>>,
    recovery: Option<handover::History>,
    history: VecDeque<(Instant, u64)>,
    index: RandomState,
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Granted,
    Querying,
    Off,
    Preparing,
    Manifest,
    Markers,
    Register,
    Registering,
    Readback,
    Takeover,
    Pending,
    Planning,
    Planned,
    Opening,
    Downloading,
    Complete,
    Finishing,
    Verified,
    Stopping,
    Closing,
    Closed,
}

struct Transfer {
    control: Option<LocalWifiControl>,
    prepared: Vec<u8>,
    marked: bool,
    pending_marker: Option<PendingMarkerDocument>,
    offline: Option<Box<handover::Offline>>,
    receiver: LocalWifiTransferReceiver,
    session: u64,
    prepare: Vec<u8>,
    deadline: Instant,
    phase: Phase,
}

impl Session {
    pub(super) fn process(&mut self, fields: &PacketFields<'_>) -> Result<Packet, DeviceSdkError> {
        fields.validate_max_data_len(8192)?;
        let command = fields.required_text(f::COMMAND)?;
        let output = Packet::new(packet_kind::PROTOCOL_LOCAL_WIFI);
        match command.as_str() {
            "preflight" => {
                fields.validate_allowed(&[
                    f::COMMAND,
                    f::VALUE,
                    f::MTU,
                    f::MARKER_CAPABILITY,
                    f::HANDOVER_CAPABILITY,
                ])?;
                capability(fields)?;
                return Ok(output);
            }
            "begin" => return self.begin(fields, output),
            "marker_context" => return marked::context(fields, output),
            "receipt" => return marked::receipt(fields, output),
            "terminal" => return marked::terminal(fields, output),
            "delivery_action" | "delivery_verify" | "writer" | "progress" | "reconcile" => {
                return delivery::process(&command, fields, output);
            }
            "history" => return self.begin_history(fields, output),
            _ => {}
        }
        if fields.required_u64(f::WIFI_HANDLE)? != self.handle {
            return Err(invalid("stale local WiFi session"));
        }
        if command == "cancel" {
            fields.validate_allowed(&[f::COMMAND, f::WIFI_HANDLE])?;
            self.active = None;
            self.recovery = None;
            return Ok(output);
        }
        if let Some(recovery) = self.recovery.as_mut() {
            return recovery.process(&command, fields, output);
        }
        self.active
            .as_mut()
            .ok_or_else(|| invalid("inactive local WiFi session"))?
            .process(&command, fields, output)
    }

    fn begin(
        &mut self,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        fields.validate_allowed(&[
            f::COMMAND,
            f::VALUE,
            f::MTU,
            f::GRANT,
            f::TRANSPORT_SESSION_ID,
            f::UPLOAD_SESSION_UUID,
            f::RECORDING_UUID,
            f::RECORDING_GENERATION,
            f::AUTHORIZATION_SHA256,
            f::OWNER_REVISION,
            f::CIPHERTEXT_LENGTH,
            f::CIPHERTEXT_SHA256,
            f::MANIFEST_LENGTH,
            f::HANDOVER_CAPABILITY,
            f::MARKER_CAPABILITY,
            f::MARKER_CONTEXT,
        ])?;
        if self.active.is_some() || self.recovery.is_some() {
            return Err(invalid("local WiFi busy"));
        }
        let (marked, handover) = capability(fields)?;
        let config = config(fields)?;
        let session = config.prepare.transport_session_id;
        let owner = config.prepare.owner_revision;
        let prepare = encode_local_wifi_prepare(&config.prepare)?;
        let length = to_usize(fields, f::MANIFEST_LENGTH)?;
        if (marked || handover) && length != wire::UPLOAD_MANIFEST_V2_FIXED_LENGTH {
            return Err(invalid("local extension requires managed manifest"));
        }
        let receiver = if marked {
            let context = fields.required_fixed_bytes(f::MARKER_CONTEXT)?;
            if context == [0; 32] {
                return Err(invalid("empty marker context"));
            }
            LocalWifiTransferReceiver::new_marked(config, context)?
        } else {
            if fields.optional_bytes(f::MARKER_CONTEXT)?.is_some() {
                return Err(invalid("unexpected marker context"));
            }
            LocalWifiTransferReceiver::new_with_manifest_length(config, length)?
        };
        let grant = Zeroizing::new(fields.required_text(f::GRANT)?);
        let (offline, control, envelope, output) = if handover {
            let (key, control, envelope) = LocalWifiHandover::parse(&grant, session, owner)?;
            let output = output
                .with_bytes(f::GRANT_ID, key.grant_id().to_vec())
                .with_u64(f::LOCAL_EXPIRY, key.duration.into());
            (
                Some(Box::new(handover::Offline::new(key))),
                control,
                envelope,
                output,
            )
        } else {
            let (control, envelope) = local_wifi_control_grant(&grant, session)?;
            (None, control, envelope, output)
        };
        let output = self.install(envelope, output)?;
        self.active = Some(Box::new(Transfer {
            control: Some(control),
            receiver,
            session,
            prepare,
            marked,
            offline,
            pending_marker: None,
            prepared: Vec::new(),
            deadline: Instant::now() + Duration::from_secs(270),
            phase: Phase::Granted,
        }));
        Ok(output)
    }

    fn install(&mut self, envelope: Vec<u8>, output: Packet) -> Result<Packet, DeviceSdkError> {
        // Never restart control counters with a previously installed envelope.
        // Keep a per-engine deduplication index for the five-minute grant TTL.
        // A collision fails closed. Only the device can authorize the envelope.
        let now = Instant::now();
        let id = self.index.hash_one(&envelope);
        while self
            .history
            .front()
            .is_some_and(|(at, _)| now.duration_since(*at) >= Duration::from_secs(300))
        {
            self.history.pop_front();
        }
        if self.history.len() >= 128 || self.history.iter().any(|(_, seen)| *seen == id) {
            return Err(invalid("local WiFi requires a fresh control grant"));
        }
        self.history.push_back((now, id));
        self.handle = self
            .handle
            .checked_add(1)
            .ok_or_else(|| invalid("local WiFi handle exhausted"))?;
        Ok(output
            .with_u64(f::WIFI_HANDLE, self.handle)
            .with_u64(
                f::BLOB_KIND,
                wire::ENCRYPTED_UPLOAD_V2_BLOB_KIND_LOCAL_WIFI_CONTROL.into(),
            )
            .with_bytes(f::PAYLOAD, envelope))
    }
}

fn capability(fields: &PacketFields<'_>) -> Result<(bool, bool), DeviceSdkError> {
    decode_local_wifi_capabilities(&fields.required_bytes(f::VALUE)?, to_u16(fields, f::MTU)?)?;
    match (
        fields.optional_bytes(f::MARKER_CAPABILITY)?.as_deref(),
        fields.optional_bytes(f::HANDOVER_CAPABILITY)?.as_deref(),
    ) {
        (None, None) => Ok((false, false)),
        (Some([1]), None) => Ok((true, false)),
        (None, Some([wire::LOCAL_WIFI_HANDOVER_VERSION])) => Ok((false, true)),
        _ => Err(invalid("unsupported local WiFi capability combination")),
    }
}
fn config(fields: &PacketFields<'_>) -> Result<LocalWifiTransferConfig, DeviceSdkError> {
    Ok(LocalWifiTransferConfig {
        prepare: LocalWifiPrepare {
            transport_session_id: fields.required_u64(f::TRANSPORT_SESSION_ID)?,
            upload_session_uuid: fields.required_fixed_bytes(f::UPLOAD_SESSION_UUID)?,
            recording_uuid: fields.required_fixed_bytes(f::RECORDING_UUID)?,
            recording_generation: to_u32(fields, f::RECORDING_GENERATION)?,
            authorization_sha256: fields.required_fixed_bytes(f::AUTHORIZATION_SHA256)?,
            owner_revision: to_u32(fields, f::OWNER_REVISION)?,
        },
        ciphertext_length: fields.required_u64(f::CIPHERTEXT_LENGTH)?,
        ciphertext_sha256: fields.required_fixed_bytes(f::CIPHERTEXT_SHA256)?,
    })
}

fn proof(fields: &PacketFields<'_>) -> Result<LocalWifiFileProof, DeviceSdkError> {
    Ok(LocalWifiFileProof {
        byte_length: fields.required_u64(f::OFFSET)?,
        prefix_sha256: fields.required_fixed_bytes(f::PREFIX_SHA256)?,
    })
}

// The native file is opaque to the adapters. Use the core's serialization and
// require byte-for-byte canonical readback before advancing the durable cursor.
fn serialize(cp: &LocalWifiCheckpoint) -> Result<Vec<u8>, DeviceSdkError> {
    serde_json::to_vec(cp).map_err(|_| invalid("cannot serialize local WiFi checkpoint"))
}
fn checkpoint(fields: &PacketFields<'_>) -> Result<Option<LocalWifiCheckpoint>, DeviceSdkError> {
    let Some(bytes) = fields.optional_bytes(f::CHECKPOINT)? else {
        return Ok(None);
    };
    let cp =
        serde_json::from_slice(&bytes).map_err(|_| invalid("invalid local WiFi checkpoint"))?;
    if serialize(&cp)? != bytes {
        return Err(invalid("noncanonical local WiFi checkpoint"));
    }
    Ok(Some(cp))
}

impl Transfer {
    fn control(&mut self) -> Result<&mut LocalWifiControl, DeviceSdkError> {
        self.control
            .as_mut()
            .ok_or_else(|| invalid("BLE control retired"))
    }
    fn process(
        &mut self,
        command: &str,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        use Phase::*;
        if matches!(command, "post" | "posted") {
            return self.https(command, fields, output);
        }
        if !matches!(command, "close" | "closed") && Instant::now() >= self.deadline {
            return Err(invalid("local WiFi expired"));
        }
        let allowed: &[u32] = match command {
            "off" | "prepared" | "manifest" | "ready" | "eof" | "closed" => {
                &[f::COMMAND, f::WIFI_HANDLE, f::VALUE]
            }
            "marker" => &[f::COMMAND, f::WIFI_HANDLE, f::VALUE],
            "marker_saved" => &[f::COMMAND, f::WIFI_HANDLE, f::MARKER_INDEX, f::VALUE],
            "accepted" => &[
                f::COMMAND,
                f::WIFI_HANDLE,
                f::VALUE,
                f::TIMESTAMP,
                f::DELIVERY,
            ],
            "registered" => &[f::COMMAND, f::WIFI_HANDLE, f::DELIVERY],
            "prefix" | "saved" => &[f::COMMAND, f::WIFI_HANDLE, f::CHECKPOINT],
            "plan" => &[
                f::COMMAND,
                f::WIFI_HANDLE,
                f::OFFSET,
                f::PREFIX_SHA256,
                f::CHECKPOINT,
            ],
            "response" => &[
                f::COMMAND,
                f::WIFI_HANDLE,
                f::STATUS_CODE,
                f::BODY_LENGTH,
                f::LOCAL_ETAG,
                f::LOCAL_RANGE,
                f::LOCAL_ENCODING,
            ],
            "chunk" => &[f::COMMAND, f::WIFI_HANDLE, f::BODY_LENGTH],
            "flushed" => &[f::COMMAND, f::WIFI_HANDLE, f::OFFSET, f::PREFIX_SHA256],
            _ => &[f::COMMAND, f::WIFI_HANDLE],
        };
        fields.validate_allowed(allowed)?;
        let value = || fields.required_bytes(f::VALUE);
        match (command, self.phase) {
            ("query", Granted) => self.link(output, wire::LOCAL_WIFI_LINK_QUERY, Querying),
            ("off", Querying) | ("ready", Opening) | ("closed", Closing) => {
                self.receive_link(output, &value()?)
            }
            ("prepare", Off) => {
                let sealed = self
                    .control
                    .as_mut()
                    .ok_or_else(|| invalid("BLE control retired"))?
                    .seal(&self.prepare)?;
                self.phase = Preparing;
                Ok(output.with_bytes(f::PAYLOAD, sealed))
            }
            ("prepared", Preparing) => {
                let frame = self.control()?.open(&value()?)?;
                self.receiver.prepared(&frame)?;
                self.prepared = frame;
                self.phase = Manifest;
                Ok(output)
            }
            ("manifest", Manifest) => {
                let done = self.receiver.manifest(&value()?)?;
                if done {
                    self.phase = if self.marked {
                        Markers
                    } else if self.offline.is_some() {
                        Register
                    } else {
                        Planning
                    };
                }
                Ok(output.with_bool(f::RESULT, done))
            }
            ("marker" | "marker_saved", Markers) => self.marker(command, fields, output),
            ("register", Register) | ("accepted", Registering) | ("registered", Readback) => {
                self.register(fields, output)
            }
            ("prefix", Planning) => Ok(output.with_u64(
                f::OFFSET,
                self.receiver.resume_prefix(checkpoint(fields)?.as_ref())?,
            )),
            ("plan", Planning) => {
                let plan = self.receiver.resume(checkpoint(fields)?, proof(fields)?)?;
                if let Some(offline) = self.offline.as_mut() {
                    offline.download = plan.download;
                }
                self.phase = if plan.download || self.offline.is_some() {
                    Planned
                } else {
                    Complete
                };
                Ok(output
                    .with_u64(f::OFFSET, plan.offset)
                    .with_text(f::LOCAL_PATH, plan.path)
                    .with_text(f::LOCAL_ETAG, plan.etag)
                    .with_bool(f::RESULT, plan.download))
            }
            ("open", Planned) => self.link(output, wire::LOCAL_WIFI_LINK_OPEN, Opening),
            ("response", Downloading) => {
                self.receiver.response(LocalWifiHttpResponse {
                    status: to_u16(fields, f::STATUS_CODE)?,
                    content_length: fields.required_u64(f::BODY_LENGTH)?,
                    content_range: fields.optional_text(f::LOCAL_RANGE)?,
                    etag: fields.required_text(f::LOCAL_ETAG)?,
                    content_encoding: fields.optional_text(f::LOCAL_ENCODING)?,
                })?;
                Ok(output)
            }
            ("chunk", Downloading) => Ok(output.with_u64(
                f::OFFSET,
                self.receiver.chunk(to_usize(fields, f::BODY_LENGTH)?)?,
            )),
            ("flushed", Downloading) => {
                let cp = self.receiver.flushed(proof(fields)?)?;
                Ok(output.with_bytes(f::CHECKPOINT, serialize(&cp)?))
            }
            ("saved", Downloading) => {
                self.receiver.saved(
                    &checkpoint(fields)?.ok_or_else(|| invalid("missing local WiFi checkpoint"))?,
                )?;
                Ok(output)
            }
            ("reader_closed", Downloading) => {
                self.receiver.reader_closed()?;
                self.phase = Complete;
                Ok(output)
            }
            ("finish", Complete) if self.offline.is_none() => {
                let finish = self.receiver.finish()?;
                let sealed = self.control()?.seal(&finish)?;
                self.phase = Finishing;
                Ok(output.with_bytes(f::PAYLOAD, sealed))
            }
            ("eof", Finishing) if self.offline.is_none() => {
                let frame = self.control()?.open(&value()?)?;
                let evidence = self.receiver.eof(&frame)?;
                self.phase = Verified;
                Ok(delivery::evidence(
                    output.with_bytes(f::PAYLOAD, self.receiver.manifest_bytes().to_vec()),
                    evidence,
                ))
            }
            ("close", phase) if !matches!(phase, Closing | Closed) => {
                self.link(output, wire::LOCAL_WIFI_LINK_CLOSE, Closing)
            }
            _ => Err(invalid("invalid local WiFi operation or phase")),
        }
    }

    fn link(&mut self, output: Packet, command: u8, next: Phase) -> Result<Packet, DeviceSdkError> {
        let frame = encode_local_wifi_link(command, self.session)?;
        let sealed = self.control()?.seal(&frame)?;
        self.phase = next;
        Ok(output.with_bytes(f::PAYLOAD, sealed))
    }
    fn receive_link(&mut self, output: Packet, value: &[u8]) -> Result<Packet, DeviceSdkError> {
        use Phase::*;
        let frame = Zeroizing::new(self.control()?.open(value)?);
        let reply = decode_local_wifi_link_state(&frame)?;
        if reply.common.transport_session_id != self.session || reply.result != 0 {
            return Err(invalid("local WiFi request failed"));
        }
        match (self.phase, reply.request_message_type, reply.link_state) {
            (Querying, wire::LOCAL_WIFI_LINK_QUERY, 0) => {
                self.phase = Off;
                Ok(output)
            }
            (Opening, wire::LOCAL_WIFI_LINK_OPEN, 1)
            | (Closing, wire::LOCAL_WIFI_LINK_CLOSE, 3) => Ok(output.with_bool(f::RESULT, false)),
            (Opening, wire::LOCAL_WIFI_LINK_OPEN, 2) => {
                let material = reply
                    .material
                    .ok_or_else(|| invalid("missing network material"))?;
                self.deadline = self
                    .deadline
                    .min(Instant::now() + Duration::from_secs(material.expires_in_seconds.into()));
                self.phase = if self.offline.is_some() {
                    Takeover
                } else {
                    Downloading
                };
                Ok(output
                    .with_bool(f::RESULT, true)
                    .with_text(f::WIFI_SSID, material.ssid.clone())
                    .with_bytes(f::WIFI_PASSWORD, material.password.to_vec())
                    .with_bytes(f::LOCAL_IPV4, material.ipv4.to_vec())
                    .with_u64(f::LOCAL_PORT, material.port.into())
                    .with_u64(f::LOCAL_EXPIRY, material.expires_in_seconds.into())
                    .with_bytes(f::LOCAL_PIN, material.tls_spki_sha256.to_vec())
                    .with_bytes(f::LOCAL_TOKEN, material.download_token.to_vec()))
            }
            (Closing, wire::LOCAL_WIFI_LINK_CLOSE, 0) => {
                self.phase = Closed;
                Ok(output.with_bool(f::RESULT, true))
            }
            _ => Err(invalid("unexpected local WiFi link reply")),
        }
    }
}
