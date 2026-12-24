//! Delayed delivery for ordinary recordings. A registration identifies an
//! accepted manifest. Only the authenticated backend may issue a write lease.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

const DORMANT_AFTER_MS: u64 = 7 * 24 * 60 * 60 * 1_000;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWifiDeliveryIdentity {
    pub session_id: String,
    pub owner_revision: u32,
    pub authorization_sha256: String,
    pub manifest_sha256: String,
}

#[derive(Serialize)]
pub struct LocalWifiManifestRequest {
    pub identity: LocalWifiDeliveryIdentity,
    pub manifest_base64: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWifiManifestAcceptance {
    pub identity: LocalWifiDeliveryIdentity,
    pub delivery_id: String,
    pub state: String,
}

/// Persist only in the original account, project, binding and recording scope.
/// The encrypted manifest is retained by the backend at acceptance.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWifiDelivery {
    version: u8,
    config: LocalWifiTransferConfig,
    acceptance: LocalWifiManifestAcceptance,
    manifest_base64: String,
    manifest_sha256: [u8; 32],
    block_count: u32,
    pub eof: Option<Vec<u8>>,
    pub last_progress_ms: u64,
    local_bytes: u64,
    cloud_bytes: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalWifiDeliveryAction {
    Dormant,
    NeedsDevice,
    Reconcile,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|v| format!("{v:02x}")).collect()
}

impl LocalWifiDeliveryIdentity {
    fn new(request: &LocalWifiPrepare, manifest_sha256: &[u8; 32]) -> Self {
        Self {
            session_id: crate::model::RecordingUuid::from_bytes(request.upload_session_uuid)
                .to_string(),
            owner_revision: request.owner_revision,
            authorization_sha256: hex(&request.authorization_sha256),
            manifest_sha256: hex(manifest_sha256),
        }
    }
}

impl LocalWifiTransferReceiver {
    pub fn delivery_request(&self) -> Result<LocalWifiManifestRequest, DeviceSdkError> {
        if self.phase != Phase::Resume
            || self.markers.is_some()
            || self.manifest.len() != p::UPLOAD_MANIFEST_V2_FIXED_LENGTH
        {
            return Err(invalid());
        }
        let evidence = self.evidence.as_ref().ok_or_else(invalid)?;
        Ok(LocalWifiManifestRequest {
            identity: LocalWifiDeliveryIdentity::new(
                &self.config.prepare,
                &evidence.manifest_sha256,
            ),
            manifest_base64: STANDARD.encode(&self.manifest),
        })
    }

    pub fn accept_delivery(
        &self,
        acceptance: LocalWifiManifestAcceptance,
        now_ms: u64,
    ) -> Result<LocalWifiDelivery, DeviceSdkError> {
        let request = self.delivery_request()?;
        if request.identity != acceptance.identity {
            return Err(invalid());
        }
        let e = self.evidence.as_ref().ok_or_else(invalid)?;
        let delivery = LocalWifiDelivery {
            version: 1,
            config: self.config.clone(),
            acceptance,
            manifest_base64: request.manifest_base64,
            manifest_sha256: e.manifest_sha256,
            block_count: e.block_count,
            eof: None,
            last_progress_ms: now_ms,
            local_bytes: 0,
            cloud_bytes: 0,
        };
        delivery.validate()?;
        Ok(delivery)
    }

    pub fn complete_delivery(
        &mut self,
        delivery: &mut LocalWifiDelivery,
        eof: &[u8],
        now_ms: u64,
    ) -> Result<EncryptedUploadV2TransferEvidence, DeviceSdkError> {
        delivery.validate()?;
        let e = self.evidence.as_ref().ok_or_else(invalid)?;
        if delivery.config != self.config
            || self.markers.is_some()
            || delivery.eof.is_some()
            || e.manifest_sha256 != delivery.manifest_sha256
            || e.block_count != delivery.block_count
        {
            return Err(invalid());
        }
        let result = self.eof(eof)?;
        delivery.eof = Some(eof.to_vec());
        delivery.local_bytes = self.config.ciphertext_length;
        delivery.last_progress_ms = delivery.last_progress_ms.max(now_ms);
        Ok(result)
    }
}

impl LocalWifiDelivery {
    pub fn matches(&self, expected: &LocalWifiTransferConfig) -> bool {
        &self.config == expected
    }

    fn validate(&self) -> Result<(), DeviceSdkError> {
        LocalWifiTransferReceiver::new(self.config.clone())?;
        let manifest = STANDARD
            .decode(&self.manifest_base64)
            .map_err(|_| invalid())?;
        if manifest.len() != p::UPLOAD_MANIFEST_V2_FIXED_LENGTH
            || STANDARD.encode(&manifest) != self.manifest_base64
            || <[u8; 32]>::from(Sha256::digest(&manifest)) != self.manifest_sha256
        {
            return Err(invalid());
        }
        let id = &self.acceptance.delivery_id;
        if self.version != 1
            || self.block_count == 0
            || self.acceptance.state != "accepted"
            || id.len() != 32
            || !id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || id.bytes().all(|b| b == b'0')
            || self.acceptance.identity
                != LocalWifiDeliveryIdentity::new(&self.config.prepare, &self.manifest_sha256)
            || self.local_bytes > self.config.ciphertext_length
            || self.cloud_bytes > self.config.ciphertext_length
            || (self.eof.is_some() && self.local_bytes != self.config.ciphertext_length)
            || (self.eof.is_none() && self.cloud_bytes != 0)
        {
            return Err(invalid());
        }
        Ok(())
    }

    /// The expected config comes from the current trusted owner and capture.
    /// A full checkpoint alone never proves that the device returned EOF.
    pub fn verify(
        &self,
        expected: &LocalWifiTransferConfig,
        proof: &LocalWifiFileProof,
    ) -> Result<EncryptedUploadV2TransferEvidence, DeviceSdkError> {
        self.validate()?;
        if &self.config != expected
            || proof.byte_length != expected.ciphertext_length
            || proof.prefix_sha256 != expected.ciphertext_sha256
        {
            return Err(invalid());
        }
        let e = decode_local_wifi_evidence(self.eof.as_deref().ok_or_else(invalid)?)?;
        let prepare = &expected.prepare;
        if e.common.message_type != p::LOCAL_WIFI_EOF
            || e.common.transport_session_id != prepare.transport_session_id
            || e.upload_session_uuid != prepare.upload_session_uuid
            || e.recording_uuid != prepare.recording_uuid
            || e.recording_generation != prepare.recording_generation
            || e.owner_revision != prepare.owner_revision
            || e.ciphertext_length != proof.byte_length
            || e.ciphertext_sha256 != proof.prefix_sha256
            || e.manifest_sha256 != self.manifest_sha256
            || e.block_count != self.block_count
        {
            return Err(invalid());
        }
        Ok(EncryptedUploadV2TransferEvidence {
            ciphertext_length: e.ciphertext_length,
            ciphertext_sha256: e.ciphertext_sha256,
            manifest_length: p::UPLOAD_MANIFEST_V2_FIXED_LENGTH as u16,
            manifest_sha256: e.manifest_sha256,
            block_count: e.block_count,
        })
    }

    /// Time is a scheduling hint only. A backwards jump suspends periodic work.
    pub fn action(
        &self,
        now_ms: u64,
        wake: bool,
    ) -> Result<LocalWifiDeliveryAction, DeviceSdkError> {
        self.validate()?;
        Ok(
            if !wake
                && now_ms
                    .checked_sub(self.last_progress_ms)
                    .is_none_or(|age| age >= DORMANT_AFTER_MS)
            {
                LocalWifiDeliveryAction::Dormant
            } else if self.eof.is_none() {
                LocalWifiDeliveryAction::NeedsDevice
            } else {
                LocalWifiDeliveryAction::Reconcile
            },
        )
    }

    /// Before EOF only verified local bytes count. After EOF only independently
    /// acknowledged cloud offsets count. Polls and replays never extend activity.
    pub fn progress(&mut self, bytes: u64, now_ms: u64) -> Result<bool, DeviceSdkError> {
        self.validate()?;
        let previous = if self.eof.is_some() {
            &mut self.cloud_bytes
        } else {
            &mut self.local_bytes
        };
        if bytes < *previous || bytes > self.config.ciphertext_length {
            return Err(invalid());
        }
        if *previous == bytes {
            return Ok(false);
        }
        *previous = bytes;
        self.last_progress_ms = self.last_progress_ms.max(now_ms);
        Ok(true)
    }
}

/// An authenticated read of the original delivery. Unknown states fail closed.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalWifiCloudState {
    Accepted,
    Ready,
    Processing,
    Published,
    Revoked,
    Cancelled,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWifiCloudStatus {
    pub identity: LocalWifiDeliveryIdentity,
    pub delivery_id: String,
    pub state: LocalWifiCloudState,
    pub committed_bytes: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalWifiCloudAction {
    NeedsDevice,
    VerifyFile,
    AwaitPublication,
    PendingConfirmation,
    Stopped,
}

impl LocalWifiDelivery {
    /// Restore the authenticated registration across retries of the same OPEN.
    /// Replaying a registration never resets its activity timer or retires EOF.
    pub fn restore(&mut self, previous: &Self) -> Result<(), DeviceSdkError> {
        previous.validate()?;
        let mut prior = previous.config.clone();
        prior.prepare.transport_session_id = self.config.prepare.transport_session_id;
        if previous.acceptance != self.acceptance
            || previous.eof.is_some()
            || self.config != prior
            || self.block_count != previous.block_count
        {
            return Err(invalid());
        }
        self.last_progress_ms = previous.last_progress_ms;
        self.local_bytes = previous.local_bytes;
        Ok(())
    }

    /// Resolve server-side success even when the local file has disappeared.
    /// A client checkpoint cannot determine the next cloud write offset.
    pub fn reconcile(
        &self,
        expected: &LocalWifiTransferConfig,
        status: &LocalWifiCloudStatus,
    ) -> Result<LocalWifiCloudAction, DeviceSdkError> {
        self.validate()?;
        if &self.config != expected
            || self.acceptance.identity != status.identity
            || self.acceptance.delivery_id != status.delivery_id
            || status.committed_bytes > expected.ciphertext_length
        {
            return Err(invalid());
        }
        use LocalWifiCloudAction::*;
        use LocalWifiCloudState::*;
        let complete = status.committed_bytes == expected.ciphertext_length;
        Ok(match status.state {
            Cancelled | Revoked => Stopped,
            Published if complete => PendingConfirmation,
            Ready | Processing if complete => AwaitPublication,
            Accepted if self.eof.is_none() => NeedsDevice,
            Accepted => VerifyFile,
            _ => return Err(invalid()),
        })
    }
}

/// Ephemeral write authority. The server separately fences every request.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWifiCloudWriter {
    pub writer_epoch: u64,
    pub expires_in_seconds: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWifiCloudAck {
    pub writer_epoch: u64,
    pub previous_offset: u64,
}

#[derive(Serialize)]
pub struct LocalWifiCloudPart {
    pub offset: u64,
    /// A zero length requests submission after the last exact acknowledgment.
    pub length: u32,
}

impl LocalWifiDelivery {
    /// The first snapshot comes directly from the new writer, independently of
    /// earlier staging. Only an exact acknowledgment may advance this attempt.
    pub fn writer_plan(
        &self,
        status: &LocalWifiCloudStatus,
        writer: &LocalWifiCloudWriter,
        ack: Option<&LocalWifiCloudAck>,
    ) -> Result<LocalWifiCloudPart, DeviceSdkError> {
        if self.reconcile(&self.config, status)? != LocalWifiCloudAction::VerifyFile
            || writer.writer_epoch == 0
            || !(1..=900).contains(&writer.expires_in_seconds)
        {
            return Err(invalid());
        }
        let size = self.config.ciphertext_length;
        let count = |offset: u64| (size - offset).min(1024 * 1024);
        if let Some(ack) = ack
            && (ack.writer_epoch != writer.writer_epoch
                || ack.previous_offset >= size
                || ack.previous_offset + count(ack.previous_offset) != status.committed_bytes)
        {
            return Err(invalid());
        }
        Ok(LocalWifiCloudPart {
            offset: status.committed_bytes,
            length: count(status.committed_bytes) as u32,
        })
    }
}
