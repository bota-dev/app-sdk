//! Private host RPCs over the shared local transfer receiver. Secrets are only
//! returned by the explicit ephemeral link operation, never receiver journals.
use crate::{
    codecs::{input, output, public_output},
    engine::invalid,
    v2,
};
use bota_device_sdk_core::{
    error::DeviceSdkError,
    generated::protocol as p,
    protocol::*,
    workflow::{EncryptedUploadV2BatchRequest, EncryptedUploadV2Checkpoint},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
#[derive(Default)]
pub(crate) struct LocalWifiCodecs {
    next: u32,
    receivers: BTreeMap<u32, LocalWifiTransferReceiver>,
    handovers: BTreeMap<u32, LocalWifiHandover>,
    marker_snapshots: BTreeMap<u32, LocalWifiMarkerSnapshot>,
    marker_downloads: BTreeMap<u32, LocalWifiMarkerDownload>,
    controls: BTreeMap<u32, LocalWifiControl>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
enum Request {
    ControlCreate {
        session_id: u64,
        response_json: String,
    },
    RadioStatus {
        bytes: [u8; 12],
    },
    BatchCapability {
        bytes: Vec<u8>,
    },
    BatchSequence {
        bytes: Vec<u8>,
        nonce: [u8; 16],
        total: u16,
    },
    BatchEnvelope {
        bytes: Vec<u8>,
        count: u8,
    },
    BatchInstall {
        batch_id: [u8; 16],
        count: u8,
        bytes: Vec<u8>,
        maximum_write_bytes: u16,
    },
    HandoverCapability {
        bytes: Vec<u8>,
    },
    MarkerHttpsCapability {
        bytes: Vec<u8>,
    },
    MarkedHandoverCreate {
        session_id: u64,
        owner_revision: u32,
        response_json: String,
    },
    HandoverCreate {
        session_id: u64,
        owner_revision: u32,
        response_json: String,
    },
    HandoverPost {
        id: u32,
        name: String,
        request_id: [u8; 16],
        prepared: Vec<u8>,
        finish: Vec<u8>,
    },
    HandoverResponse {
        id: u32,
        request: Vec<u8>,
        status: u16,
        bytes: Vec<u8>,
    },
    HandoverFree {
        id: u32,
    },
    ResultQuery {
        session_id: u64,
        old_session_id: u64,
        grant_id: [u8; 16],
    },
    ResultRead {
        session_id: u64,
        grant_id: [u8; 16],
        prepared: Vec<u8>,
        bytes: Vec<u8>,
    },
    ControlSeal {
        id: u32,
        bytes: Vec<u8>,
    },
    ControlOpen {
        id: u32,
        bytes: Vec<u8>,
    },
    ControlFree {
        id: u32,
    },
    MarkerCapability {
        bytes: Vec<u8>,
    },
    ConfirmStatus {
        bytes: Vec<u8>,
        session_id: u64,
        ciphertext_length: u64,
    },
    Capabilities {
        bytes: Vec<u8>,
        att_mtu: u16,
    },
    Create {
        #[serde(default)]
        markers_required: bool,
        marker_context_digest: Option<[u8; 32]>,
        manifest_length: Option<usize>,
        request: EncryptedUploadV2BatchRequest,
        authorization_sha256: [u8; 32],
    },
    Prepared {
        id: u32,
        bytes: Vec<u8>,
    },
    Manifest {
        id: u32,
        bytes: Vec<u8>,
    },
    OfferDelivery {
        id: u32,
    },
    AcceptDelivery {
        id: u32,
        acceptance: LocalWifiManifestAcceptance,
        previous: Option<Box<LocalWifiDelivery>>,
        now_ms: u64,
    },
    DeliveryProgress {
        delivery: Box<LocalWifiDelivery>,
        bytes: u64,
        now_ms: u64,
    },
    CompleteDelivery {
        id: u32,
        delivery: Box<LocalWifiDelivery>,
        bytes: Vec<u8>,
        now_ms: u64,
    },
    DeliveryAction {
        delivery: Box<LocalWifiDelivery>,
        expected: LocalWifiTransferConfig,
        now_ms: u64,
        wake: bool,
    },
    ReconcileDelivery {
        delivery: Box<LocalWifiDelivery>,
        expected: LocalWifiTransferConfig,
        status: LocalWifiCloudStatus,
    },
    PlanDeliveryPart {
        delivery: Box<LocalWifiDelivery>,
        status: LocalWifiCloudStatus,
        writer: LocalWifiCloudWriter,
        ack: Option<LocalWifiCloudAck>,
    },
    VerifyDelivery {
        delivery: Box<LocalWifiDelivery>,
        expected: LocalWifiTransferConfig,
        proof: LocalWifiFileProof,
    },
    Marker {
        id: u32,
        bytes: Vec<u8>,
    },
    MarkerHttpsPrepare {
        prepare: LocalWifiPrepare,
    },
    MarkerHttpsCreate {
        prepare: LocalWifiPrepare,
        context_digest: [u8; 32],
        descriptor: Vec<u8>,
    },
    MarkerSnapshotCreate {
        prepare: LocalWifiPrepare,
        context_digest: [u8; 32],
        descriptor: Vec<u8>,
    },
    MarkerSnapshotReadback {
        id: u32,
        bytes: Vec<u8>,
    },
    MarkerSnapshotFinish {
        id: u32,
    },
    MarkerSnapshotFree {
        id: u32,
    },
    MarkerHttpsIndex {
        id: u32,
        response: LocalWifiHttpResponse,
        bytes: Vec<u8>,
    },
    MarkerHttpsNext {
        id: u32,
    },
    MarkerHttpsResponse {
        id: u32,
        response: LocalWifiHttpResponse,
    },
    MarkerHttpsVerify {
        id: u32,
        bytes: Vec<u8>,
    },
    MarkerHttpsReadback {
        id: u32,
        bytes: Vec<u8>,
        restore: bool,
    },
    MarkerHttpsFinish {
        id: u32,
    },
    MarkerHttpsFree {
        id: u32,
    },
    MarkerSaved {
        id: u32,
        index: u32,
    },
    Prefix {
        id: u32,
        checkpoint: Option<LocalWifiCheckpoint>,
    },
    Rebase {
        id: u32,
        checkpoint: LocalWifiCheckpoint,
        recovery: LocalWifiRecovery,
    },
    ImportBle {
        id: u32,
        checkpoint: EncryptedUploadV2Checkpoint,
        recovery: LocalWifiRecovery,
    },
    ValidateBleRestart {
        request: EncryptedUploadV2BatchRequest,
        checkpoint: LocalWifiCheckpoint,
        recovery: LocalWifiRecovery,
    },
    Resume {
        id: u32,
        checkpoint: Option<LocalWifiCheckpoint>,
        proof: LocalWifiFileProof,
    },
    Response {
        id: u32,
        response: LocalWifiHttpResponse,
    },
    Chunk {
        id: u32,
        length: usize,
    },
    Flushed {
        id: u32,
        proof: LocalWifiFileProof,
    },
    Saved {
        id: u32,
        checkpoint: LocalWifiCheckpoint,
    },
    ReaderClosed {
        id: u32,
    },
    Finish {
        id: u32,
    },
    Eof {
        id: u32,
        bytes: Vec<u8>,
    },
    Cancel {
        id: u32,
    },
    Free {
        id: u32,
    },
    Link {
        command: u8,
        session_id: u64,
    },
    LinkState {
        bytes: Vec<u8>,
        session_id: u64,
        command: u8,
    },
    Event {
        bytes: Vec<u8>,
        session_id: u64,
    },
}
// A staged member owns one receiver/control pair. Replacement on resume
// or conversion to a marked handover briefly needs one more slot.
const MAX_STAGED_HANDLES: usize = MAX_LOCAL_WIFI_SEQUENCE_MEMBERS as usize + 1;

impl LocalWifiCodecs {
    pub(crate) fn staged_receivers(&self) -> usize {
        self.receivers.len()
    }

    fn admit(
        &mut self,
        control: LocalWifiControl,
        envelope: Vec<u8>,
        handover: Option<LocalWifiHandover>,
    ) -> Result<Vec<u8>, DeviceSdkError> {
        if self.controls.len() >= MAX_STAGED_HANDLES
            || (handover.is_some() && self.handovers.len() >= MAX_STAGED_HANDLES)
        {
            return Err(invalid("control handles exhausted"));
        }
        self.next = self
            .next
            .checked_add(1)
            .ok_or_else(|| invalid("control handles exhausted"))?;
        let mut value = json!({"id":self.next,"envelope":envelope,"blobKind":p::ENCRYPTED_UPLOAD_V2_BLOB_KIND_LOCAL_WIFI_CONTROL});
        if let Some(h) = handover {
            value["grantId"] = json!(h.grant_id());
            value["duration"] = json!(h.duration);
            self.handovers.insert(self.next, h);
        }
        self.controls.insert(self.next, control);
        public_output(value)
    }
    pub(crate) fn call(&mut self, value: Value) -> Result<Vec<u8>, DeviceSdkError> {
        let mut fields = value
            .as_object()
            .cloned()
            .ok_or_else(|| invalid("invalid local WiFi request"))?;
        let op = fields
            .remove("op")
            .and_then(|v| v.as_str().map(str::to_owned))
            .ok_or_else(|| invalid("missing local WiFi operation"))?;
        match input(json!({op:fields}))? {
            Request::ControlCreate {
                session_id,
                response_json,
            } => {
                let (control, envelope) = local_wifi_control_grant(&response_json, session_id)?;
                self.admit(control, envelope, None)
            }
            Request::RadioStatus { bytes } => {
                let [
                    version,
                    supported,
                    available,
                    transfer,
                    constraint,
                    sta,
                    route,
                    reserved,
                    a,
                    b,
                    c,
                    d,
                ] = bytes;
                let sequence = u32::from_le_bytes([a, b, c, d]);
                if version != 1
                    || supported & !0x3f != 0
                    || available & !supported != 0
                    || transfer > 6
                    || constraint > 5
                    || sta > 4
                    || route > 2
                    || (route != 0 && sta != 2)
                    || (available & 0x20 != 0 && route != 2)
                    || reserved != 0
                    || sequence == 0
                {
                    return Err(invalid("invalid radio status"));
                }
                public_output(json!({
                    "supported": supported, "available": available, "transfer": transfer,
                    "constraint": constraint, "sta": sta, "route": route, "sequence": sequence,
                }))
            }
            Request::BatchCapability { bytes } => {
                output(&decode_local_wifi_batch_capability(&bytes)?)
            }
            Request::BatchSequence {
                bytes,
                nonce,
                total,
            } => output(&plan_local_wifi_sequence(&bytes, nonce, total)?),
            Request::BatchEnvelope { bytes, count } => {
                validate_local_wifi_batch_envelope(&bytes, count)?;
                output(&true)
            }
            Request::BatchInstall {
                batch_id,
                count,
                bytes,
                maximum_write_bytes,
            } => output(&encode_local_wifi_batch_install(
                batch_id,
                count,
                &bytes,
                maximum_write_bytes,
            )?),
            Request::HandoverCapability { bytes } => match bytes.as_slice() {
                [p::LOCAL_WIFI_HANDOVER_LEGACY_CAPABILITY] => output(&false),
                [p::LOCAL_WIFI_HANDOVER_CAPABILITY] => output(&true),
                _ => Err(invalid("unknown handover capability")),
            },
            Request::MarkerHttpsCapability { bytes } => {
                if bytes != [p::LOCAL_WIFI_MARKER_HTTPS_CAPABILITY] {
                    return Err(invalid("unknown marker HTTPS capability"));
                }
                output(&true)
            }
            Request::MarkedHandoverCreate {
                session_id,
                owner_revision,
                response_json,
            } => {
                let (h, control, envelope) =
                    LocalWifiHandover::parse_marked(&response_json, session_id, owner_revision)?;
                self.admit(control, envelope, Some(h))
            }
            Request::HandoverCreate {
                session_id,
                owner_revision,
                response_json,
            } => {
                let (h, control, envelope) =
                    LocalWifiHandover::parse(&response_json, session_id, owner_revision)?;
                self.admit(control, envelope, Some(h))
            }
            Request::HandoverPost {
                id,
                name,
                request_id,
                prepared,
                finish,
            } => output(
                &self
                    .handovers
                    .get_mut(&id)
                    .ok_or_else(|| invalid("unknown handover"))?
                    .request(&name, request_id, &prepared, &finish)?,
            ),
            Request::HandoverResponse {
                id,
                request,
                status,
                bytes,
            } => output(
                &self
                    .handovers
                    .get(&id)
                    .ok_or_else(|| invalid("unknown handover"))?
                    .response(&request, status, &bytes)?,
            ),
            Request::HandoverFree { id } => {
                self.handovers.remove(&id);
                output(&())
            }
            Request::ResultQuery {
                session_id,
                old_session_id,
                grant_id,
            } => output(&local_wifi_result_query(
                session_id,
                old_session_id,
                grant_id,
            )?),
            Request::ResultRead {
                session_id,
                grant_id,
                prepared,
                bytes,
            } => output(&local_wifi_result(session_id, grant_id, &prepared, &bytes)?),
            Request::ControlSeal { id, bytes } => output(
                &self
                    .controls
                    .get_mut(&id)
                    .ok_or_else(|| invalid("unknown control session"))?
                    .seal(&bytes)?,
            ),
            Request::ControlOpen { id, bytes } => {
                let result = self
                    .controls
                    .get_mut(&id)
                    .ok_or_else(|| invalid("unknown control session"))?
                    .open(&bytes);
                if result.is_err() {
                    self.controls.remove(&id);
                }
                output(&result?)
            }
            Request::ControlFree { id } => {
                self.controls.remove(&id);
                output(&())
            }
            Request::MarkerCapability { bytes } => output(&(bytes == [1]).then_some(1u8)),
            Request::ConfirmStatus {
                bytes,
                session_id,
                ciphertext_length,
            } => {
                let status = decode_encrypted_upload_v2_status(&bytes)?;
                if session_id == 0
                    || status.transport_session_id != session_id
                    || status.result != 0
                    || status.phase == p::ENCRYPTED_UPLOAD_V2_PHASE_ERROR
                {
                    return Err(invalid(
                        "marked local confirmation session or result mismatch",
                    ));
                }
                let complete = status.phase == p::ENCRYPTED_UPLOAD_V2_PHASE_COMPLETE;
                if complete
                    && (status.progress_percent != 100
                        || status.durable_ciphertext_bytes != ciphertext_length)
                {
                    return Err(invalid("incomplete local confirmation evidence"));
                }
                output(&complete)
            }
            Request::Capabilities { bytes, att_mtu } => {
                let c = decode_local_wifi_capabilities(&bytes, att_mtu)?;
                public_output(json!({"bandMask":c.band_mask}))
            }
            Request::Create {
                markers_required,
                marker_context_digest,
                manifest_length,
                request,
                authorization_sha256,
            } => {
                v2::validate_request(&request)?;
                if !request.local_wifi || self.receivers.len() >= MAX_STAGED_HANDLES {
                    return Err(invalid("local WiFi receiver unavailable"));
                }
                let prepare = LocalWifiPrepare {
                    transport_session_id: request.transport_session_id,
                    upload_session_uuid: request.upload_session_uuid,
                    recording_uuid: *request.recording.as_bytes(),
                    recording_generation: request.recording_generation,
                    owner_revision: request.owner_revision,
                    authorization_sha256,
                };
                let frame = encode_local_wifi_prepare(&prepare)?;
                let length = manifest_length.unwrap_or(p::UPLOAD_MANIFEST_V2_FIXED_LENGTH);
                if !OrdinaryRecipientProfile::for_manifest_length(length)
                    .is_some_and(|p| p.supported_by(request.capabilities))
                {
                    return Err(invalid("unsupported local WiFi manifest length"));
                }
                let config = LocalWifiTransferConfig {
                    prepare,
                    ciphertext_length: request.ciphertext_length,
                    ciphertext_sha256: request.ciphertext_sha256,
                };
                if markers_required != marker_context_digest.is_some() {
                    return Err(invalid(
                        "local marker context required only for marked transfers",
                    ));
                }
                let receiver = if let Some(digest) = marker_context_digest {
                    if length != p::UPLOAD_MANIFEST_V2_FIXED_LENGTH {
                        return Err(invalid("marked WiFi requires a managed recipient"));
                    }
                    LocalWifiTransferReceiver::new_marked(config, digest)?
                } else {
                    LocalWifiTransferReceiver::new_with_manifest_length(config, length)?
                };
                self.next = self
                    .next
                    .checked_add(1)
                    .ok_or_else(|| invalid("local WiFi handle exhausted"))?;
                self.receivers.insert(self.next, receiver);
                public_output(json!({"id":self.next,"frame":frame}))
            }
            Request::Prepared { id, bytes } => {
                self.get(id)?.prepared(&bytes)?;
                output(&())
            }
            Request::Manifest { id, bytes } => output(&self.get(id)?.manifest(&bytes)?),
            Request::OfferDelivery { id } => output(&self.get(id)?.delivery_request()?),
            Request::AcceptDelivery {
                id,
                acceptance,
                previous,
                now_ms,
            } => {
                let mut delivery = self.get(id)?.accept_delivery(acceptance, now_ms)?;
                if let Some(prior) = previous {
                    delivery.restore(&prior)?;
                }
                output(&delivery)
            }
            Request::DeliveryProgress {
                mut delivery,
                bytes,
                now_ms,
            } => {
                delivery.progress(bytes, now_ms)?;
                output(&delivery)
            }
            Request::DeliveryAction {
                delivery,
                expected,
                now_ms,
                wake,
            } => {
                if !delivery.matches(&expected) {
                    return Err(invalid("stale delivery scope"));
                }
                output(&delivery.action(now_ms, wake)?)
            }
            Request::ReconcileDelivery {
                delivery,
                expected,
                status,
            } => output(&delivery.reconcile(&expected, &status)?),
            Request::PlanDeliveryPart {
                delivery,
                status,
                writer,
                ack,
            } => output(&delivery.writer_plan(&status, &writer, ack.as_ref())?),
            Request::VerifyDelivery {
                delivery,
                expected,
                proof,
            } => output(&delivery.verify(&expected, &proof)?),
            Request::CompleteDelivery {
                id,
                mut delivery,
                bytes,
                now_ms,
            } => {
                #[derive(Serialize)]
                struct Completed<'a> {
                    evidence: bota_device_sdk_core::workflow::EncryptedUploadV2TransferEvidence,
                    manifest: &'a [u8],
                    delivery: Box<LocalWifiDelivery>,
                }
                let r = self.get(id)?;
                let evidence = r.complete_delivery(&mut delivery, &bytes, now_ms)?;
                output(&Completed {
                    evidence,
                    manifest: r.manifest_bytes(),
                    delivery,
                })
            }
            Request::MarkerHttpsPrepare { prepare } => {
                output(&encode_local_wifi_marker_prepare(&prepare)?)
            }
            Request::MarkerHttpsCreate {
                prepare,
                context_digest,
                descriptor,
            } => {
                if !self.marker_downloads.is_empty() {
                    return Err(invalid("marker reader already active"));
                }
                let reader = LocalWifiMarkerDownload::new(&prepare, context_digest, &descriptor)?;
                self.next = self
                    .next
                    .checked_add(1)
                    .ok_or_else(|| invalid("marker handles exhausted"))?;
                let plan = output(&(self.next, reader.index_request()))?;
                self.marker_downloads.insert(self.next, reader);
                Ok(plan)
            }
            Request::MarkerSnapshotCreate {
                prepare,
                context_digest,
                descriptor,
            } => {
                if self.marker_snapshots.len() >= 8 {
                    return Err(invalid("too many marker snapshots"));
                }
                let snapshot = LocalWifiMarkerSnapshot::new(&prepare, context_digest, &descriptor)?;
                self.next = self
                    .next
                    .checked_add(1)
                    .ok_or_else(|| invalid("marker handles exhausted"))?;
                let (count, maximum) = snapshot.document_limits();
                let result = output(&json!({"id": self.next, "count": count, "maximum": maximum}))?;
                self.marker_snapshots.insert(self.next, snapshot);
                Ok(result)
            }
            Request::MarkerSnapshotReadback { id, bytes } => {
                self.marker_snapshots
                    .get_mut(&id)
                    .ok_or_else(|| invalid("invalid marker snapshot"))?
                    .readback(&bytes)?;
                output(&true)
            }
            Request::MarkerSnapshotFinish { id } => {
                self.marker_snapshots
                    .get(&id)
                    .ok_or_else(|| invalid("invalid marker snapshot"))?
                    .finish()?;
                output(&true)
            }
            Request::MarkerSnapshotFree { id } => {
                self.marker_snapshots.remove(&id);
                output(&true)
            }
            Request::MarkerHttpsIndex {
                id,
                response,
                bytes,
            } => {
                let reader = self.marker_reader(id)?;
                reader.index(&response, &bytes)?;
                output(&reader.next_document())
            }
            Request::MarkerHttpsNext { id } => output(&self.marker_reader(id)?.next_request()),
            Request::MarkerHttpsResponse { id, response } => {
                self.marker_reader(id)?.response(&response)?;
                output(&true)
            }
            Request::MarkerHttpsVerify { id, bytes } => {
                self.marker_reader(id)?.verify_document(&bytes)?;
                output(&true)
            }
            Request::MarkerHttpsReadback { id, bytes, restore } => {
                let reader = self.marker_reader(id)?;
                if restore {
                    reader.restore(&bytes)?;
                } else {
                    reader.saved(&bytes)?;
                }
                output(&reader.next_document())
            }
            Request::MarkerHttpsFinish { id } => {
                self.marker_reader(id)?.finish()?;
                output(&true)
            }
            Request::MarkerHttpsFree { id } => {
                self.marker_downloads.remove(&id);
                output(&true)
            }
            Request::Marker { id, bytes } => output(&self.get(id)?.marker(&bytes)?),
            Request::MarkerSaved { id, index } => output(&self.get(id)?.marker_saved(index)?),
            Request::Prefix { id, checkpoint } => {
                output(&self.get(id)?.resume_prefix(checkpoint.as_ref())?)
            }
            Request::ImportBle {
                id,
                checkpoint,
                recovery,
            } => output(&self.get(id)?.import_ble_prefix(&checkpoint, &recovery)?),
            Request::ValidateBleRestart {
                request,
                checkpoint,
                recovery,
            } => {
                v2::validate_request(&request)?;
                checkpoint.validate_ble_restart(&request, &recovery)?;
                output(&())
            }
            Request::Rebase {
                id,
                checkpoint,
                recovery,
            } => output(&self.get(id)?.rebase_checkpoint(&checkpoint, &recovery)?),
            Request::Resume {
                id,
                checkpoint,
                proof,
            } => output(&self.get(id)?.resume(checkpoint, proof)?),
            Request::Response { id, response } => {
                self.get(id)?.response(response)?;
                output(&())
            }
            Request::Chunk { id, length } => output(&self.get(id)?.chunk(length)?),
            Request::Flushed { id, proof } => output(&self.get(id)?.flushed(proof)?),
            Request::Saved { id, checkpoint } => {
                self.get(id)?.saved(&checkpoint)?;
                output(&())
            }
            Request::ReaderClosed { id } => {
                self.get(id)?.reader_closed()?;
                output(&())
            }
            Request::Finish { id } => output(&self.get(id)?.finish()?),
            Request::Eof { id, bytes } => {
                #[derive(Serialize)]
                struct Completed<'a> {
                    evidence: bota_device_sdk_core::workflow::EncryptedUploadV2TransferEvidence,
                    manifest: &'a [u8],
                }
                let r = self.get(id)?;
                let evidence = r.eof(&bytes)?;
                output(&Completed {
                    evidence,
                    manifest: r.manifest_bytes(),
                })
            }
            Request::Cancel { id } => {
                self.get(id)?.cancel();
                output(&())
            }
            Request::Free { id } => {
                self.receivers
                    .remove(&id)
                    .ok_or_else(|| invalid("unknown local WiFi receiver"))?;
                output(&())
            }
            Request::Link {
                command,
                session_id,
            } => output(&encode_local_wifi_link(command, session_id)?),
            Request::LinkState {
                bytes,
                session_id,
                command,
            } => {
                let link = decode_local_wifi_link_state(&bytes)?;
                if link.common.transport_session_id != session_id
                    || link.request_message_type != command
                    || link.result != 0
                {
                    return Err(invalid("local WiFi link rejected or stale"));
                }
                if let Some(m) = link.material {
                    // Explicit ephemeral delivery to the platform port; not a public notification.
                    public_output(
                        json!({"state":link.link_state,"material":{"ssid":m.ssid,"password":m.password,
                        "ipv4":m.ipv4,"port":m.port,"expiresInSeconds":m.expires_in_seconds,
                        "tlsSpkiSha256":m.tls_spki_sha256,"downloadToken":m.download_token}}),
                    )
                } else {
                    public_output(json!({"state":link.link_state}))
                }
            }
            Request::Event { bytes, session_id } => {
                let kind = match bytes.first() {
                    Some(&p::LOCAL_WIFI_PREPARED) | Some(&p::LOCAL_WIFI_EOF) => {
                        let e = decode_local_wifi_evidence(&bytes)?;
                        if e.common.transport_session_id != session_id {
                            return Err(invalid("stale local WiFi event"));
                        }
                        if e.common.message_type == p::LOCAL_WIFI_PREPARED {
                            "prepared"
                        } else {
                            "eof"
                        }
                    }
                    Some(&p::LOCAL_WIFI_LINK_STATE) => {
                        let l = decode_local_wifi_link_state(&bytes)?;
                        if l.common.transport_session_id != session_id {
                            return Err(invalid("stale local WiFi link"));
                        }
                        "link"
                    }
                    _ => match decode_encrypted_upload_v2_transfer(&bytes)? {
                        EncryptedUploadV2Transfer::MarkerChunk(c)
                            if c.common.transport_session_id == session_id =>
                        {
                            "marker"
                        }
                        EncryptedUploadV2Transfer::ManifestChunk(c)
                            if c.common.transport_session_id == session_id =>
                        {
                            "manifest"
                        }
                        EncryptedUploadV2Transfer::Error { common, result, .. }
                            if common.transport_session_id == session_id =>
                        {
                            return Err(bota_device_sdk_core::error::DeviceSdkError::new(
                                bota_device_sdk_core::error::ErrorCode::ProtocolRejected,
                                bota_device_sdk_core::error::Operation::TransferRecording,
                                false,
                            )
                            .with_protocol_status(result));
                        }
                        _ => return Err(invalid("unexpected local WiFi event")),
                    },
                };
                output(&kind)
            }
        }
    }
    fn marker_reader(&mut self, id: u32) -> Result<&mut LocalWifiMarkerDownload, DeviceSdkError> {
        self.marker_downloads
            .get_mut(&id)
            .ok_or_else(|| invalid("unknown marker reader"))
    }

    fn get(&mut self, id: u32) -> Result<&mut LocalWifiTransferReceiver, DeviceSdkError> {
        self.receivers
            .get_mut(&id)
            .ok_or_else(|| invalid("unknown local WiFi receiver"))
    }
}
