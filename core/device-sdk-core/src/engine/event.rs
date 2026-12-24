use crate::engine::{CancellationId, RequestId, WorkflowCheckpoint};
use crate::model::{DeviceCandidate, ProvisioningMaterial};
use crate::workflow::{EncryptedUploadV2Checkpoint, EncryptedUploadV2TransferEvidence};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum Event {
    Host(HostEvent),
    Cancelled { cancellation_id: CancellationId },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct HostEvent {
    pub request_id: RequestId,
    pub kind: HostEventKind,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum HostEventKind {
    Ble(BleEvent),
    TimerFired {
        timer_id: u64,
    },
    CheckpointLoaded {
        checkpoint: Option<WorkflowCheckpoint>,
    },
    /// A host with a fresh device identity and durable image-specific verification evidence.
    FirmwareCheckpointLoaded {
        checkpoint: Option<WorkflowCheckpoint>,
        installed_version: String,
        remaining_ms: u32,
        restart_requested: bool,
    },
    CheckpointSaved,
    ConnectionIdentitySaved,
    FactoryResetResultSaved,
    FactoryResetResultDeleted,
    PersistenceFailed {
        platform_code: Option<i64>,
    },
    ProvisioningMaterialPrepared {
        material: ProvisioningMaterial,
    },
    FactoryResetGrantPrepared {
        grant: Vec<u8>,
    },
    HostMaterialFailed {
        platform_code: Option<i64>,
    },
    RecordingSinkTruncated,
    RecordingSinkAppendCompleted {
        durable_units: u64,
    },
    RecordingSinkFinalized {
        durable_units: u64,
    },
    RecordingSinkIntegrityFailed,
    RecordingSinkFailed {
        platform_code: Option<i64>,
    },
    StreamingSinkAccepted {
        received_units: u64,
    },
    StreamingSinkFinalized {
        uploaded_chunks: u32,
        total_units: u64,
    },
    StreamingSinkFailed {
        platform_code: Option<i64>,
    },
    FirmwareChunkRead {
        download_id: u64,
        offset: u64,
        bytes: Vec<u8>,
    },
    FirmwareBlobFailed {
        platform_code: Option<i64>,
    },
    SecretLoaded {
        key: String,
        value: Option<Vec<u8>>,
    },
    SecretStored {
        key: String,
    },
    Network(NetworkEvent),
    EncryptedUploadV2(EncryptedUploadV2HostEvent),
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum BleEvent {
    ScanResult {
        candidate: DeviceCandidate,
    },
    ScanStopped,
    Connected {
        peripheral_id: String,
    },
    ServicesDiscovered {
        peripheral_id: String,
    },
    Subscribed {
        characteristic_uuid: String,
    },
    Disconnected {
        peripheral_id: String,
        reason_code: Option<u16>,
    },
    ReadCompleted {
        value: Vec<u8>,
    },
    WriteCompleted,
    Notification {
        characteristic_uuid: String,
        value: Vec<u8>,
    },
    Failed {
        platform_code: Option<i64>,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum NetworkEvent {
    DownloadProgress {
        download_id: u64,
        completed_bytes: u64,
        total_bytes: Option<u64>,
    },
    DownloadCompleted {
        download_id: u64,
        crc32: u32,
    },
    UploadProgress {
        upload_id: u64,
        completed_bytes: u64,
        total_bytes: u64,
    },
    UploadCompleted {
        upload_id: u64,
    },
    Failed {
        transfer_id: u64,
        status_code: Option<u16>,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum EncryptedUploadV2HostEvent {
    CheckpointLoaded(Option<EncryptedUploadV2Checkpoint>),
    SinkTruncated,
    SessionPrepared {
        authorization_sha256: [u8; 32],
    },
    TransferStarted,
    ResumeRejected,
    WindowStaged {
        checkpoint: EncryptedUploadV2Checkpoint,
        missing_sequences: Vec<u32>,
    },
    CheckpointSaved,
    WindowAcknowledged {
        checkpoint: EncryptedUploadV2Checkpoint,
    },
    TransferCompleted(EncryptedUploadV2TransferEvidence),
    ArtifactsStaged,
    CompletionReceiptAccepted {
        receipt_sha256: [u8; 32],
    },
    RecordingConfirmed,
    MixedProfile,
    Failed {
        error: crate::error::DeviceSdkError,
    },
    /// Only emitted after the host independently proves the device's reported prefix
    /// against its durable local ciphertext for this transfer.
    ResumeReconciled {
        checkpoint: EncryptedUploadV2Checkpoint,
    },
    /// Verified local Wi-Fi bytes offered for admission, without a BLE ACK.
    WifiPrefixProposed(EncryptedUploadV2Checkpoint),
}
