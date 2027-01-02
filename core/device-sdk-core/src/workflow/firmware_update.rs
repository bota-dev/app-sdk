use std::collections::BTreeSet;

use crate::{
    engine::{
        BleEffect, BleEvent, CancellationId, CheckpointPhase, Effect, EffectRequest,
        FirmwareBlobEffect, HostEvent, HostEventKind, NetworkEffect, NetworkEvent,
        PersistenceEffect, RequestId, TimerEffect, WorkflowCheckpoint, WorkflowKind,
        WorkflowNotification, WorkflowStatus,
    },
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol::{
        CHAR_FIRMWARE_REVISION, CHAR_RECORDING_TRANSFER, CHAR_SERIAL_NUMBER, CHAR_TRANSFER_CONTROL,
        CHAR_TRANSFER_STATUS, FIRMWARE_ACK, FIRMWARE_ACK_WINDOW, FIRMWARE_CHUNK_SIZE,
        FIRMWARE_UPLOAD_START, FIRMWARE_UPLOAD_VERIFY, FIRMWARE_WINDOW_NACK, SERVICE_BOTA_STORAGE,
        SERVICE_DEVICE_INFO,
    },
    model::{
        DeviceSerialNumber, FirmwareImage, FirmwareUpdatePhase, FirmwareUpdateProgress,
        ReconnectHint,
    },
    protocol::{
        FirmwareWindowOffer, FirmwareWindowReply, encode_firmware_data,
        encode_firmware_upload_start, encode_firmware_upload_verify, encode_window_data,
        firmware_window_end, firmware_window_offer, firmware_window_reply, parse_ota_status,
    },
    workflow::{ConnectionWorkflow, WorkflowContext, WorkflowReducer},
};

const ACK_WINDOW: u16 = FIRMWARE_ACK_WINDOW as u16;
const MAX_WINDOW_RETRIES: u8 = 3;
const ACK_TIMEOUT_ID: u64 = 101;
const ACK_TIMEOUT_MS: u64 = 5_000;
const VERSION_POLL_ID: u64 = 102;
const VERSION_POLL_MS: u64 = 2_000;
const RECONNECT_TIMEOUT_ID: u64 = 103;
pub const RECONNECT_TIMEOUT_MS: u64 = 300_000;
const RECONNECT_RETRY_ID: u64 = 104;
const RECONNECT_RETRY_MS: u64 = 1_000;
const RESPONSE_TIMEOUT_ID: u64 = 105;
const RESPONSE_TIMEOUT_MS: u64 = 30_000;
// Apple and Android report a rejected protected link check through the
// existing BLE_FAILED platform code on the version read after reconnect.
const LINK_SECURITY_REJECTED_PLATFORM_CODE: i64 = -5306;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    LoadingCheckpoint,
    Downloading,
    Subscribing,
    Starting,
    AwaitingReady,
    ReadingChunk,
    WritingChunk,
    WritingWindowEnd,
    RepairingWindow,
    WaitingAck,
    Verifying,
    AwaitingVerify,
    WaitingVersionPoll,
    Reconnecting,
    WaitingReconnectRetry,
    ReadingVersion,
    CheckingSerial,
    Completed,
    Failed,
}

// One window of encoded frames is retained until peer commit. Retransmission
// never reopens the blob, re-hashes a byte, or advances the progress counter.
struct TransferWindow {
    offer: FirmwareWindowOffer,
    limit: u8,
    base: u16,
    frames: Vec<Vec<u8>>,
    missing: u32,
    retries: u8,
    early_reply: Option<FirmwareWindowReply>,
}

impl TransferWindow {
    fn new(offer: FirmwareWindowOffer) -> Self {
        Self {
            limit: offer.max_window.min(16),
            offer,
            base: 0,
            frames: Vec::with_capacity(usize::from(offer.max_window)),
            missing: 0,
            retries: 0,
            early_reply: None,
        }
    }

    fn committed(&mut self, next_max: u8, next_sequence: u16) {
        self.limit = if self.retries == 0 {
            self.limit * 2
        } else {
            (self.limit / 2).max(8)
        }
        .min(next_max);
        self.frames.clear();
        self.base = next_sequence;
        self.retries = 0;
        self.missing = 0;
        self.early_reply = None;
    }
}

pub(crate) struct FirmwareUpdateWorkflow {
    device: DeviceSerialNumber,
    image: FirmwareImage,
    download_id: u64,
    reconnect_hint: ReconnectHint,
    cancellation_id: CancellationId,
    phase: Phase,
    offset: u64,
    next_sequence: u16,
    pending_chunk_units: u64,
    latest_ack: Option<u16>,
    window: Option<TransferWindow>,
    waiting_ack: Option<u16>,
    ready_result: Option<u8>,
    pending_verify_write: Option<RequestId>,
    retry_count: u16,
    reconnect_delay_ms: u64,
    attempted_reconnect: bool,
    load_request_id: Option<RequestId>,
    download_request_id: Option<RequestId>,
    blob_request_id: Option<RequestId>,
    subscription_request_id: Option<RequestId>,
    write_request_id: Option<RequestId>,
    timer_request_id: Option<RequestId>,
    timer_id: Option<u64>,
    reconnect_timer_request_id: Option<RequestId>,
    retired_read: Option<RequestId>,
    checkpoint_request_ids: BTreeSet<RequestId>,
    connection: Option<Box<ConnectionWorkflow>>,
    terminal_error: Option<DeviceSdkError>,
}

impl FirmwareUpdateWorkflow {
    pub(crate) fn new(
        device: DeviceSerialNumber,
        image: FirmwareImage,
        download_id: u64,
        reconnect_hint: ReconnectHint,
        cancellation_id: CancellationId,
    ) -> Self {
        Self {
            device,
            image,
            download_id,
            reconnect_hint,
            cancellation_id,
            phase: Phase::LoadingCheckpoint,
            offset: 0,
            next_sequence: 0,
            pending_chunk_units: 0,
            latest_ack: None,
            window: None,
            waiting_ack: None,
            ready_result: None,
            pending_verify_write: None,
            retry_count: 0,
            reconnect_delay_ms: RECONNECT_RETRY_MS,
            attempted_reconnect: false,
            load_request_id: None,
            download_request_id: None,
            blob_request_id: None,
            subscription_request_id: None,
            write_request_id: None,
            timer_request_id: None,
            timer_id: None,
            reconnect_timer_request_id: None,
            retired_read: None,
            checkpoint_request_ids: BTreeSet::new(),
            connection: None,
            terminal_error: None,
        }
    }

    fn checkpoint_matches(&self, checkpoint: &WorkflowCheckpoint) -> bool {
        checkpoint.workflow == WorkflowKind::FirmwareUpdate
            && checkpoint.operation == Operation::UpdateFirmware
            && checkpoint.device == self.device
            && checkpoint.firmware_version.as_deref() == Some(self.image.version.as_str())
    }

    fn checkpoint(
        &mut self,
        phase: CheckpointPhase,
        context: &mut WorkflowContext<'_>,
    ) -> EffectRequest {
        let request = context.request(Effect::Persistence(PersistenceEffect::SaveCheckpoint {
            checkpoint: WorkflowCheckpoint {
                workflow: WorkflowKind::FirmwareUpdate,
                operation: Operation::UpdateFirmware,
                device: self.device.clone(),
                recording: None,
                phase,
                completed_units: self.offset,
                retry_count: self.retry_count,
                last_sequence: self.next_sequence.checked_sub(1),
                firmware_version: Some(self.image.version.clone()),
            },
        }));
        self.checkpoint_request_ids.insert(request.request_id);
        request
    }

    fn progress(
        &mut self,
        phase: FirmwareUpdatePhase,
        completed_bytes: u64,
        total_bytes: u64,
        context: &mut WorkflowContext<'_>,
    ) -> EffectRequest {
        context.request(Effect::Notify(WorkflowNotification::FirmwareProgress {
            progress: FirmwareUpdateProgress {
                phase,
                completed_bytes,
                total_bytes,
            },
        }))
    }

    fn begin_download(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.phase = Phase::Downloading;
        let request = context.request(Effect::Network(NetworkEffect::Download {
            download_id: self.download_id,
        }));
        self.download_request_id = Some(request.request_id);
        vec![
            self.progress(
                FirmwareUpdatePhase::Downloading,
                0,
                u64::from(self.image.size_bytes),
                context,
            ),
            request,
        ]
    }

    fn subscribe(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.phase = Phase::Subscribing;
        let request = context.request(Effect::Ble(BleEffect::Subscribe {
            service_uuid: SERVICE_BOTA_STORAGE.into(),
            characteristic_uuid: CHAR_TRANSFER_STATUS.into(),
        }));
        self.subscription_request_id = Some(request.request_id);
        vec![
            self.progress(
                FirmwareUpdatePhase::AwaitingDevice,
                0,
                u64::from(self.image.size_bytes),
                context,
            ),
            request,
        ]
    }

    fn write_start(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.phase = Phase::Starting;
        self.ready_result = None;
        self.window = None;
        let request = context.request(Effect::Ble(BleEffect::Write {
            service_uuid: SERVICE_BOTA_STORAGE.into(),
            characteristic_uuid: CHAR_TRANSFER_CONTROL.into(),
            payload: encode_firmware_upload_start(self.image.size_bytes)
                .expect("firmware size has a fixed-width wire representation"),
            with_response: true,
        }));
        self.write_request_id = Some(request.request_id);
        vec![request]
    }

    fn begin_transfer(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        if let Some(w) = &self.window
            && self.image.size_bytes.div_ceil(u32::from(w.offer.payload)) > u32::from(u16::MAX)
        {
            return self.fail(
                DeviceSdkError::new(ErrorCode::InvalidInput, Operation::UpdateFirmware, false)
                    .with_detail("firmware exceeds the negotiated sequence space"),
                context,
            );
        }
        // Firmware recreates update.ufw on every UPLOAD_START.
        self.offset = 0;
        self.next_sequence = 0;
        self.pending_chunk_units = 0;
        self.latest_ack = None;
        self.waiting_ack = None;
        let mut effects = self.cancel_timer(context);
        effects.extend(self.read_next_or_verify(context));
        effects
    }

    fn read_next_or_verify(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        if self.offset >= u64::from(self.image.size_bytes) {
            return self.write_verify(context);
        }
        self.phase = Phase::ReadingChunk;
        let remaining = u64::from(self.image.size_bytes).saturating_sub(self.offset);
        let max_length = remaining.min(self.payload_limit()) as u16;
        let request = context.request(Effect::FirmwareBlob(FirmwareBlobEffect::ReadChunk {
            download_id: self.download_id,
            offset: self.offset,
            max_length,
        }));
        self.blob_request_id = Some(request.request_id);
        vec![request]
    }

    fn payload_limit(&self) -> u64 {
        self.window
            .as_ref()
            .map_or(FIRMWARE_CHUNK_SIZE as u64, |w| u64::from(w.offer.payload))
    }

    fn write_chunk(
        &mut self,
        bytes: Vec<u8>,
        context: &mut WorkflowContext<'_>,
    ) -> Result<Vec<EffectRequest>, DeviceSdkError> {
        self.phase = Phase::WritingChunk;
        self.pending_chunk_units = bytes.len() as u64;
        let payload = if let Some(w) = &mut self.window {
            let packet = encode_window_data(self.next_sequence, &bytes)?;
            w.frames.push(packet.clone());
            packet
        } else {
            encode_firmware_data(self.next_sequence, &bytes)?
        };
        Ok(self.write_transfer(payload, context))
    }

    fn write_transfer(
        &mut self,
        payload: Vec<u8>,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        let request = context.request(Effect::Ble(BleEffect::Write {
            service_uuid: SERVICE_BOTA_STORAGE.into(),
            characteristic_uuid: CHAR_RECORDING_TRANSFER.into(),
            payload,
            with_response: false,
        }));
        self.write_request_id = Some(request.request_id);
        vec![request]
    }

    fn repair_or_end(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        let w = self.window.as_mut().expect("negotiated window");
        let packet = if w.missing != 0 {
            self.phase = Phase::RepairingWindow;
            let index = w.missing.trailing_zeros() as usize;
            w.missing &= w.missing - 1;
            w.frames[index].clone()
        } else {
            self.phase = Phase::WritingWindowEnd;
            firmware_window_end(w.base, w.frames.len() as u8)
        };
        self.write_transfer(packet, context)
    }

    fn window_result(
        &mut self,
        reply: Option<FirmwareWindowReply>,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        let mut effects = self.cancel_timer(context);
        self.waiting_ack = None;
        let w = self.window.as_mut().expect("negotiated window");
        if let Some(FirmwareWindowReply::Committed(next_max)) = reply {
            w.committed(next_max, self.next_sequence);
            effects.push(self.checkpoint(CheckpointPhase::Transferring, context));
            effects.push(self.progress(
                FirmwareUpdatePhase::Transferring,
                self.offset,
                self.image.size_bytes.into(),
                context,
            ));
            effects.extend(self.read_next_or_verify(context));
        } else if w.retries == MAX_WINDOW_RETRIES {
            effects.extend(
                self.fail(
                    DeviceSdkError::new(
                        if reply.is_some() {
                            ErrorCode::ProtocolRejected
                        } else {
                            ErrorCode::Timeout
                        },
                        Operation::UpdateFirmware,
                        true,
                    )
                    .with_detail("firmware window retry limit reached"),
                    context,
                ),
            );
        } else {
            w.retries += 1;
            // On timeout the ACK itself may have been lost. Probe with END
            // alone and let the receiver name the frames that need repair.
            if let Some(FirmwareWindowReply::Missing(bits)) = reply {
                w.missing = bits;
            }
            effects.extend(self.repair_or_end(context));
        }
        effects
    }

    fn wait_for_ack(
        &mut self,
        sequence: u16,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        self.phase = Phase::WaitingAck;
        self.waiting_ack = Some(sequence);
        self.schedule_timer(ACK_TIMEOUT_ID, ACK_TIMEOUT_MS, context)
    }

    fn write_verify(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.phase = Phase::Verifying;
        let request = context.request(Effect::Ble(BleEffect::Write {
            service_uuid: SERVICE_BOTA_STORAGE.into(),
            characteristic_uuid: CHAR_TRANSFER_CONTROL.into(),
            payload: encode_firmware_upload_verify(self.image.crc32)
                .expect("CRC32 has a fixed-width wire representation"),
            with_response: true,
        }));
        self.write_request_id = Some(request.request_id);
        vec![
            self.progress(
                FirmwareUpdatePhase::Verifying,
                u64::from(self.image.size_bytes),
                u64::from(self.image.size_bytes),
                context,
            ),
            request,
        ]
    }

    fn begin_version_confirmation(
        &mut self,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        self.phase = Phase::WaitingVersionPoll;
        let mut effects = self.cancel_timer(context);
        effects.push(self.progress(
            FirmwareUpdatePhase::Rebooting,
            u64::from(self.image.size_bytes),
            u64::from(self.image.size_bytes),
            context,
        ));
        effects.push(self.start_recovery_deadline(RECONNECT_TIMEOUT_MS, context));
        effects.push(self.checkpoint(CheckpointPhase::Reconnecting, context));
        effects.extend(self.schedule_timer(VERSION_POLL_ID, VERSION_POLL_MS, context));
        effects
    }

    fn begin_reconnect(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        let mut effects = vec![self.progress(
            FirmwareUpdatePhase::Reconnecting,
            u64::from(self.image.size_bytes),
            u64::from(self.image.size_bytes),
            context,
        )];
        if self.attempted_reconnect {
            effects.extend(self.schedule_reconnect_retry(context));
        } else {
            effects.extend(self.start_reconnect_attempt(context));
        }
        effects
    }

    fn schedule_reconnect_retry(
        &mut self,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        self.phase = Phase::WaitingReconnectRetry;
        let delay = self.reconnect_delay_ms;
        self.reconnect_delay_ms = (delay * 2).min(30_000);
        self.schedule_timer(RECONNECT_RETRY_ID, delay, context)
    }

    fn start_recovery_deadline(
        &mut self,
        delay_ms: u64,
        context: &mut WorkflowContext<'_>,
    ) -> EffectRequest {
        let timer = context.request(Effect::Timer(TimerEffect::Schedule {
            timer_id: RECONNECT_TIMEOUT_ID,
            delay_ms,
        }));
        self.reconnect_timer_request_id = Some(timer.request_id);
        timer
    }

    fn start_reconnect_attempt(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.attempted_reconnect = true;
        self.phase = Phase::Reconnecting;
        self.connection = Some(Box::new(ConnectionWorkflow::reconnect(
            self.device.clone(),
            self.reconnect_hint.clone(),
            self.cancellation_id,
        )));
        let connection_effects = self
            .connection
            .as_mut()
            .expect("connection was assigned above")
            .start(context);
        Self::filter_connection_effects(connection_effects)
    }

    fn read_version(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.phase = Phase::ReadingVersion;
        let request = context.request(Effect::Ble(BleEffect::Read {
            service_uuid: SERVICE_DEVICE_INFO.into(),
            characteristic_uuid: CHAR_FIRMWARE_REVISION.into(),
        }));
        self.write_request_id = Some(request.request_id);
        vec![request]
    }

    fn schedule_timer(
        &mut self,
        timer_id: u64,
        delay_ms: u64,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        self.timer_id = Some(timer_id);
        let request = context.request(Effect::Timer(TimerEffect::Schedule { timer_id, delay_ms }));
        self.timer_request_id = Some(request.request_id);
        vec![request]
    }

    fn cancel_timer(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.timer_request_id = None;
        let Some(timer_id) = self.timer_id.take() else {
            return Vec::new();
        };
        vec![context.request(Effect::Timer(TimerEffect::Cancel { timer_id }))]
    }

    fn cancel_reconnect_timer(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        if self.reconnect_timer_request_id.take().is_none() {
            return Vec::new();
        }
        vec![context.request(Effect::Timer(TimerEffect::Cancel {
            timer_id: RECONNECT_TIMEOUT_ID,
        }))]
    }

    fn unsubscribe(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        if self.subscription_request_id.take().is_none() {
            return Vec::new();
        }
        vec![context.request(Effect::Ble(BleEffect::Unsubscribe {
            service_uuid: SERVICE_BOTA_STORAGE.into(),
            characteristic_uuid: CHAR_TRANSFER_STATUS.into(),
        }))]
    }

    fn complete(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        self.finish_confirmation(true, context)
    }

    fn finish_confirmation(
        &mut self,
        clear_checkpoint: bool,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        self.phase = Phase::Completed;
        let mut effects = self.cancel_timer(context);
        effects.extend(self.cancel_reconnect_timer(context));
        effects.extend(self.unsubscribe(context));
        if clear_checkpoint {
            effects.push(context.request(Effect::Persistence(PersistenceEffect::DeleteCheckpoint)));
        }
        effects.push(self.progress(
            FirmwareUpdatePhase::Complete,
            u64::from(self.image.size_bytes),
            u64::from(self.image.size_bytes),
            context,
        ));
        effects.push(
            context.request(Effect::Notify(WorkflowNotification::Completed {
                operation: Operation::UpdateFirmware,
            })),
        );
        effects
    }

    fn fail(
        &mut self,
        error: DeviceSdkError,
        context: &mut WorkflowContext<'_>,
    ) -> Vec<EffectRequest> {
        self.phase = Phase::Failed;
        self.terminal_error = Some(error.clone());
        let mut effects = self.cancel_timer(context);
        effects.extend(self.cancel_reconnect_timer(context));
        effects.extend(self.unsubscribe(context));
        effects.push(context.request(Effect::Notify(WorkflowNotification::Failed { error })));
        effects
    }

    fn filter_connection_effects(effects: Vec<EffectRequest>) -> Vec<EffectRequest> {
        effects
            .into_iter()
            .filter(|request| {
                !matches!(
                    request.effect,
                    Effect::Persistence(
                        PersistenceEffect::SaveCheckpoint { .. }
                            | PersistenceEffect::DeleteCheckpoint
                    ) | Effect::Notify(WorkflowNotification::Started {
                        operation: Operation::Reconnect,
                    }) | Effect::Notify(WorkflowNotification::Completed {
                        operation: Operation::Reconnect,
                    }) | Effect::Notify(WorkflowNotification::Failed { .. })
                )
            })
            .collect()
    }

    fn handle_status_notification(
        &mut self,
        value: &[u8],
        context: &mut WorkflowContext<'_>,
    ) -> Result<Vec<EffectRequest>, DeviceSdkError> {
        if let Some(w) = &mut self.window
            && matches!(value.first(), Some(&FIRMWARE_ACK | &FIRMWARE_WINDOW_NACK))
        {
            let Some(reply) =
                firmware_window_reply(value, w.base, w.frames.len() as u8, w.offer.max_window)
            else {
                return Ok(Vec::new());
            };
            if self.phase == Phase::WritingWindowEnd {
                w.early_reply.get_or_insert(reply);
            } else if self.phase == Phase::WaitingAck {
                return Ok(self.window_result(Some(reply), context));
            }
            return Ok(Vec::new());
        }
        let status = parse_ota_status(value)?;
        match status.command {
            FIRMWARE_UPLOAD_START => {
                if status.result != 0 {
                    return Ok(self.fail(
                        DeviceSdkError::new(
                            ErrorCode::ProtocolRejected,
                            Operation::UpdateFirmware,
                            true,
                        )
                        .with_protocol_status(u16::from(status.result))
                        .with_detail("device rejected firmware upload or failed storage write"),
                        context,
                    ));
                }
                match self.phase {
                    Phase::Starting if self.ready_result.is_none() => {
                        self.window = firmware_window_offer(value).map(TransferWindow::new);
                        self.ready_result = Some(status.result);
                        Ok(Vec::new())
                    }
                    Phase::AwaitingReady => {
                        self.window = firmware_window_offer(value).map(TransferWindow::new);
                        Ok(self.begin_transfer(context))
                    }
                    _ => Ok(Vec::new()),
                }
            }
            FIRMWARE_ACK => {
                let Some(sequence) = status.sequence else {
                    return Ok(Vec::new());
                };
                if self.phase == Phase::WritingChunk && sequence == self.next_sequence {
                    self.latest_ack = Some(sequence);
                }
                if self.phase == Phase::WaitingAck && self.waiting_ack == Some(sequence) {
                    self.waiting_ack = None;
                    let mut effects = self.cancel_timer(context);
                    effects.extend(self.read_next_or_verify(context));
                    Ok(effects)
                } else {
                    Ok(Vec::new())
                }
            }
            FIRMWARE_UPLOAD_VERIFY => {
                if status.result != 0 {
                    return Ok(self.fail(
                        DeviceSdkError::new(
                            ErrorCode::IntegrityFailed,
                            Operation::UpdateFirmware,
                            true,
                        )
                        .with_protocol_status(u16::from(status.result))
                        .with_detail("device rejected the firmware CRC32"),
                        context,
                    ));
                }
                match self.phase {
                    Phase::Verifying | Phase::AwaitingVerify => {
                        // A peer can confirm verification before the OS finishes its write.
                        self.pending_verify_write = self.write_request_id.take();
                        Ok(self.begin_version_confirmation(context))
                    }
                    _ => Ok(Vec::new()),
                }
            }
            _ => Ok(Vec::new()),
        }
    }

    fn dispatch_reconnect(
        &mut self,
        event: HostEvent,
        context: &mut WorkflowContext<'_>,
    ) -> Result<Vec<EffectRequest>, DeviceSdkError> {
        if self.phase == Phase::WaitingReconnectRetry {
            if matches!(
                event.kind,
                HostEventKind::TimerFired {
                    timer_id: RECONNECT_RETRY_ID
                }
            ) && Some(event.request_id) == self.timer_request_id
            {
                let mut effects = self.cancel_timer(context);
                effects.extend(self.start_reconnect_attempt(context));
                return Ok(effects);
            }
            return Ok(Vec::new());
        }

        let connection = self
            .connection
            .as_mut()
            .expect("reconnecting phase owns a connection reducer");
        let effects = connection.dispatch(event, context)?;
        let status = connection.terminal_status();
        match status {
            Some(WorkflowStatus::Completed { .. }) => {
                self.connection = None;
                let mut filtered = Self::filter_connection_effects(effects);
                filtered.extend(self.read_version(context));
                Ok(filtered)
            }
            Some(WorkflowStatus::Failed { error }) => {
                self.connection = None;
                if error.retryable
                    && matches!(
                        error.code,
                        ErrorCode::DeviceNotFound
                            | ErrorCode::ConnectionFailed
                            | ErrorCode::NotConnected
                            | ErrorCode::Timeout
                    )
                {
                    self.retry_count = self.retry_count.saturating_add(1);
                    let mut filtered = Self::filter_connection_effects(effects);
                    filtered.extend(self.schedule_reconnect_retry(context));
                    Ok(filtered)
                } else {
                    Ok(self.fail(error, context))
                }
            }
            _ => Ok(Self::filter_connection_effects(effects)),
        }
    }
}

impl WorkflowReducer for FirmwareUpdateWorkflow {
    fn start(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        let started = context.request(Effect::Notify(WorkflowNotification::Started {
            operation: Operation::UpdateFirmware,
        }));
        let load = context.request(Effect::Persistence(PersistenceEffect::LoadCheckpoint));
        self.load_request_id = Some(load.request_id);
        vec![started, load]
    }

    fn dispatch(
        &mut self,
        event: HostEvent,
        context: &mut WorkflowContext<'_>,
    ) -> Result<Vec<EffectRequest>, DeviceSdkError> {
        if matches!(
            event,
            HostEvent {
                request_id,
                kind: HostEventKind::TimerFired {
                    timer_id: RECONNECT_TIMEOUT_ID,
                },
            } if Some(request_id) == self.reconnect_timer_request_id
        ) {
            let mut effects = self
                .connection
                .as_mut()
                .map(|connection| connection.cancel(context))
                .map(Self::filter_connection_effects)
                .unwrap_or_default();
            effects.extend(
                self.fail(
                    DeviceSdkError::new(ErrorCode::Timeout, Operation::UpdateFirmware, true)
                        .with_detail("timed out confirming the installed firmware version"),
                    context,
                ),
            );
            return Ok(effects);
        }

        if matches!(event.kind, HostEventKind::CheckpointSaved)
            && self.checkpoint_request_ids.remove(&event.request_id)
        {
            return Ok(Vec::new());
        }

        if matches!(
            event.kind,
            HostEventKind::TimerFired {
                timer_id: RESPONSE_TIMEOUT_ID,
            }
        ) {
            let detail = match self.phase {
                Phase::AwaitingReady => "device firmware upload readiness timed out",
                Phase::AwaitingVerify => "device firmware verification result timed out",
                _ => return Ok(Vec::new()),
            };
            if Some(event.request_id) != self.timer_request_id {
                return Ok(Vec::new());
            }
            return Ok(self.fail(
                DeviceSdkError::new(ErrorCode::Timeout, Operation::UpdateFirmware, true)
                    .with_detail(detail),
                context,
            ));
        }

        if matches!(
            event.kind,
            HostEventKind::TimerFired {
                timer_id: VERSION_POLL_ID
            }
        ) {
            if self.phase == Phase::WaitingVersionPoll
                && Some(event.request_id) == self.timer_request_id
            {
                self.timer_id = None;
                self.timer_request_id = None;
                return Ok(self.read_version(context));
            }
            return Ok(Vec::new());
        }
        if Some(event.request_id) == self.pending_verify_write
            && matches!(
                event.kind,
                HostEventKind::Ble(BleEvent::WriteCompleted | BleEvent::Failed { .. })
            )
        {
            self.pending_verify_write = None;
            return Ok(Vec::new());
        }
        if Some(event.request_id) == self.retired_read
            && matches!(
                event.kind,
                HostEventKind::Ble(BleEvent::ReadCompleted { .. } | BleEvent::Failed { .. })
            )
        {
            self.retired_read = None;
            return Ok(Vec::new());
        }

        if matches!(
            self.phase,
            Phase::Reconnecting | Phase::WaitingReconnectRetry
        ) {
            return self.dispatch_reconnect(event, context);
        }

        if let HostEventKind::Ble(BleEvent::Notification {
            characteristic_uuid,
            value,
        }) = &event.kind
            && Some(event.request_id) == self.subscription_request_id
            && characteristic_uuid == CHAR_TRANSFER_STATUS
        {
            if self.reconnect_timer_request_id.is_some() {
                return Ok(Vec::new());
            }
            return self.handle_status_notification(value, context);
        }

        // Retrying a rejected link would reopen pairing on every reconnect.
        if self.phase == Phase::ReadingVersion
            && Some(event.request_id) == self.write_request_id
            && matches!(
                event.kind,
                HostEventKind::Ble(BleEvent::Failed {
                    platform_code: Some(LINK_SECURITY_REJECTED_PLATFORM_CODE),
                })
            )
        {
            return Ok(self.fail(
                DeviceSdkError::new(
                    ErrorCode::ProtocolRejected,
                    Operation::UpdateFirmware,
                    false,
                )
                .with_detail("BLE link security verification failed after firmware reconnect"),
                context,
            ));
        }

        if matches!(
            self.phase,
            Phase::WaitingVersionPoll | Phase::ReadingVersion | Phase::CheckingSerial
        ) && (matches!(
            event.kind,
            HostEventKind::Ble(BleEvent::Disconnected { .. })
        ) || ([self.subscription_request_id, self.write_request_id]
            .contains(&Some(event.request_id))
            && matches!(event.kind, HostEventKind::Ble(BleEvent::Failed { .. }))))
        {
            if let Some(read) = self.write_request_id.take()
                && read != event.request_id
            {
                self.retired_read = Some(read);
            }
            // Android closes the notification stream with a transport error at reboot.
            // Recovery is permitted only after the device accepted image verification.
            let mut effects = self.cancel_timer(context);
            effects.extend(self.unsubscribe(context));
            effects.extend(self.begin_reconnect(context));
            return Ok(effects);
        }

        let request_id = event.request_id;
        match (self.phase, event.kind) {
            (
                Phase::LoadingCheckpoint,
                HostEventKind::FirmwareCheckpointLoaded {
                    checkpoint,
                    installed_version,
                    remaining_ms,
                    restart_requested,
                },
            ) if Some(request_id) == self.load_request_id => {
                self.load_request_id = None;
                let matched = checkpoint.filter(|value| self.checkpoint_matches(value));
                if installed_version == self.image.version {
                    return Ok(self.finish_confirmation(matched.is_some(), context));
                }
                if let Some(saved) = matched
                    && saved.phase == CheckpointPhase::Reconnecting
                {
                    if remaining_ms > 0 {
                        self.phase = Phase::WaitingVersionPoll;
                        let mut effects = vec![
                            self.progress(
                                FirmwareUpdatePhase::Rebooting,
                                self.image.size_bytes.into(),
                                self.image.size_bytes.into(),
                                context,
                            ),
                            self.start_recovery_deadline(
                                u64::from(remaining_ms).min(RECONNECT_TIMEOUT_MS),
                                context,
                            ),
                        ];
                        effects.extend(self.schedule_timer(
                            VERSION_POLL_ID,
                            VERSION_POLL_MS,
                            context,
                        ));
                        return Ok(effects);
                    }
                    if !restart_requested {
                        return Ok(self.fail(
                            DeviceSdkError::new(
                                ErrorCode::Timeout,
                                Operation::UpdateFirmware,
                                true,
                            )
                            .with_detail("firmware restart requires explicit confirmation"),
                            context,
                        ));
                    }
                }
                Ok(self.begin_download(context))
            }
            (Phase::LoadingCheckpoint, HostEventKind::CheckpointLoaded { checkpoint })
                if Some(request_id) == self.load_request_id =>
            {
                self.load_request_id = None;
                if let Some(checkpoint) = checkpoint.filter(|value| self.checkpoint_matches(value))
                {
                    self.retry_count = checkpoint.retry_count.saturating_add(1);
                    return match checkpoint.phase {
                        CheckpointPhase::Reconnecting => {
                            let mut effects =
                                vec![self.start_recovery_deadline(RECONNECT_TIMEOUT_MS, context)];
                            effects.extend(self.begin_reconnect(context));
                            Ok(effects)
                        }
                        // The checkpoint carries no file identity. A new attempt must fetch
                        // its own image and CRC before it can issue UPLOAD_START.
                        _ => Ok(self.begin_download(context)),
                    };
                }
                Ok(self.begin_download(context))
            }
            (
                Phase::Downloading,
                HostEventKind::Network(NetworkEvent::DownloadProgress {
                    download_id,
                    completed_bytes,
                    total_bytes,
                }),
            ) if Some(request_id) == self.download_request_id
                && download_id == self.download_id =>
            {
                Ok(vec![self.progress(
                    FirmwareUpdatePhase::Downloading,
                    completed_bytes,
                    total_bytes.unwrap_or(u64::from(self.image.size_bytes)),
                    context,
                )])
            }
            (
                Phase::Downloading,
                HostEventKind::Network(NetworkEvent::DownloadCompleted { download_id, crc32 }),
            ) if Some(request_id) == self.download_request_id
                && download_id == self.download_id =>
            {
                self.download_request_id = None;
                self.image.crc32 = crc32;
                let mut effects = vec![self.checkpoint(CheckpointPhase::Transferring, context)];
                effects.extend(self.subscribe(context));
                Ok(effects)
            }
            (
                Phase::Downloading,
                HostEventKind::Network(NetworkEvent::Failed {
                    transfer_id,
                    status_code,
                }),
            ) if Some(request_id) == self.download_request_id
                && transfer_id == self.download_id =>
            {
                Ok(self.fail(
                    DeviceSdkError::new(ErrorCode::DownloadFailed, Operation::UpdateFirmware, true)
                        .with_protocol_status(status_code.unwrap_or(0))
                        .with_detail("firmware download failed"),
                    context,
                ))
            }
            (
                Phase::Subscribing,
                HostEventKind::Ble(BleEvent::Subscribed {
                    characteristic_uuid,
                }),
            ) if Some(request_id) == self.subscription_request_id
                && characteristic_uuid == CHAR_TRANSFER_STATUS =>
            {
                Ok(self.write_start(context))
            }
            (Phase::Starting, HostEventKind::Ble(BleEvent::WriteCompleted))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                if self.ready_result == Some(0) {
                    Ok(self.begin_transfer(context))
                } else {
                    self.phase = Phase::AwaitingReady;
                    Ok(self.schedule_timer(RESPONSE_TIMEOUT_ID, RESPONSE_TIMEOUT_MS, context))
                }
            }
            (
                Phase::ReadingChunk,
                HostEventKind::FirmwareChunkRead {
                    download_id,
                    offset,
                    bytes,
                },
            ) if Some(request_id) == self.blob_request_id
                && download_id == self.download_id
                && offset == self.offset =>
            {
                self.blob_request_id = None;
                let remaining = u64::from(self.image.size_bytes).saturating_sub(self.offset);
                if bytes.is_empty()
                    || bytes.len() > FIRMWARE_CHUNK_SIZE
                    || bytes.len() as u64 > remaining
                    || (self.window.is_some()
                        && bytes.len() as u64 != remaining.min(self.payload_limit()))
                {
                    return Ok(self.fail(
                        DeviceSdkError::new(
                            ErrorCode::PersistenceFailed,
                            Operation::UpdateFirmware,
                            true,
                        )
                        .with_detail("firmware blob returned an invalid chunk"),
                        context,
                    ));
                }
                self.write_chunk(bytes, context)
            }
            (Phase::WritingChunk, HostEventKind::Ble(BleEvent::WriteCompleted))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                let sent_sequence = self.next_sequence;
                self.next_sequence = self.next_sequence.wrapping_add(1);
                self.offset = self.offset.saturating_add(self.pending_chunk_units);
                self.pending_chunk_units = 0;
                let last_packet = self.offset == u64::from(self.image.size_bytes);
                if let Some(w) = &self.window {
                    return Ok(if last_packet || w.frames.len() == usize::from(w.limit) {
                        self.repair_or_end(context)
                    } else {
                        self.read_next_or_verify(context)
                    });
                }
                let boundary = self.next_sequence.is_multiple_of(ACK_WINDOW);
                let mut effects = Vec::new();
                if boundary || last_packet {
                    effects.push(self.checkpoint(CheckpointPhase::Transferring, context));
                }
                effects.push(self.progress(
                    FirmwareUpdatePhase::Transferring,
                    self.offset,
                    u64::from(self.image.size_bytes),
                    context,
                ));
                if boundary {
                    if self.latest_ack.take() == Some(sent_sequence) {
                        effects.extend(self.read_next_or_verify(context));
                    } else {
                        effects.extend(self.wait_for_ack(sent_sequence, context));
                    }
                } else {
                    effects.extend(self.read_next_or_verify(context));
                }
                Ok(effects)
            }
            (Phase::RepairingWindow, HostEventKind::Ble(BleEvent::WriteCompleted))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                Ok(self.repair_or_end(context))
            }
            (Phase::WritingWindowEnd, HostEventKind::Ble(BleEvent::WriteCompleted))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                if let Some(reply) = self.window.as_mut().and_then(|w| w.early_reply.take()) {
                    Ok(self.window_result(Some(reply), context))
                } else {
                    Ok(self.wait_for_ack(self.next_sequence - 1, context))
                }
            }
            (
                _,
                HostEventKind::TimerFired {
                    timer_id: ACK_TIMEOUT_ID,
                },
            ) => {
                if self.phase != Phase::WaitingAck || Some(request_id) != self.timer_request_id {
                    return Ok(Vec::new());
                }
                if self.window.is_some() {
                    return Ok(self.window_result(None, context));
                }
                Ok(self.fail(
                    DeviceSdkError::new(ErrorCode::Timeout, Operation::UpdateFirmware, true)
                        .with_detail("firmware flow-control acknowledgement timed out"),
                    context,
                ))
            }
            (Phase::Verifying, HostEventKind::Ble(BleEvent::WriteCompleted))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                self.phase = Phase::AwaitingVerify;
                Ok(self.schedule_timer(RESPONSE_TIMEOUT_ID, RESPONSE_TIMEOUT_MS, context))
            }
            (Phase::ReadingVersion, HostEventKind::Ble(BleEvent::ReadCompleted { value }))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                let version = String::from_utf8(value)
                    .unwrap_or_default()
                    .trim_matches(['\0', ' ', '\r', '\n'])
                    .to_owned();
                if version != self.image.version {
                    self.phase = Phase::WaitingVersionPoll;
                    Ok(self.schedule_timer(VERSION_POLL_ID, VERSION_POLL_MS, context))
                } else if self.subscription_request_id.is_some() {
                    // The original link stayed usable. Verify its serial just as the
                    // reconnect workflow does before accepting the reported version.
                    self.phase = Phase::CheckingSerial;
                    let read = context.request(Effect::Ble(BleEffect::Read {
                        service_uuid: SERVICE_DEVICE_INFO.into(),
                        characteristic_uuid: CHAR_SERIAL_NUMBER.into(),
                    }));
                    self.write_request_id = Some(read.request_id);
                    Ok(vec![read])
                } else {
                    Ok(self.complete(context))
                }
            }
            (Phase::CheckingSerial, HostEventKind::Ble(BleEvent::ReadCompleted { value }))
                if Some(request_id) == self.write_request_id =>
            {
                self.write_request_id = None;
                if std::str::from_utf8(&value).is_ok_and(|serial| {
                    serial.trim_matches(['\0', ' ', '\r', '\n']) == self.device.as_str()
                }) {
                    Ok(self.complete(context))
                } else {
                    Ok(self.fail(
                        DeviceSdkError::new(
                            ErrorCode::IdentityMismatch,
                            Operation::UpdateFirmware,
                            false,
                        )
                        .with_detail("firmware readback device identity mismatch"),
                        context,
                    ))
                }
            }
            (_, HostEventKind::FirmwareBlobFailed { platform_code })
                if Some(request_id) == self.blob_request_id =>
            {
                Ok(self.fail(
                    DeviceSdkError::new(
                        ErrorCode::PersistenceFailed,
                        Operation::UpdateFirmware,
                        true,
                    )
                    .with_detail(format!(
                        "firmware blob read failed with code {platform_code:?}"
                    )),
                    context,
                ))
            }
            (_, HostEventKind::PersistenceFailed { platform_code })
                if self.checkpoint_request_ids.remove(&request_id)
                    || Some(request_id) == self.load_request_id =>
            {
                Ok(self.fail(
                    DeviceSdkError::new(
                        ErrorCode::PersistenceFailed,
                        Operation::UpdateFirmware,
                        true,
                    )
                    .with_detail(format!(
                        "firmware checkpoint failed with code {platform_code:?}"
                    )),
                    context,
                ))
            }
            (_, HostEventKind::Ble(BleEvent::Disconnected { .. })) => Ok(self.fail(
                DeviceSdkError::new(ErrorCode::NotConnected, Operation::UpdateFirmware, true)
                    .with_detail("device disconnected before firmware verification completed"),
                context,
            )),
            (_, HostEventKind::Ble(BleEvent::Failed { platform_code }))
                if [
                    self.subscription_request_id,
                    self.write_request_id,
                    self.blob_request_id,
                ]
                .contains(&Some(request_id)) =>
            {
                Ok(self.fail(
                    DeviceSdkError::new(
                        ErrorCode::ConnectionFailed,
                        Operation::UpdateFirmware,
                        true,
                    )
                    .with_detail(format!(
                        "firmware BLE operation failed with code {platform_code:?}"
                    )),
                    context,
                ))
            }
            _ => Err(DeviceSdkError::new(
                ErrorCode::UnexpectedEvent,
                Operation::UpdateFirmware,
                false,
            )
            .with_detail("event does not belong to the active firmware-update phase")),
        }
    }

    fn cancel(&mut self, context: &mut WorkflowContext<'_>) -> Vec<EffectRequest> {
        let mut effects = self.cancel_timer(context);
        effects.extend(self.cancel_reconnect_timer(context));
        if let Some(connection) = self.connection.as_mut() {
            effects.extend(Self::filter_connection_effects(connection.cancel(context)));
        }
        effects.extend(self.unsubscribe(context));
        effects.push(
            context.request(Effect::Notify(WorkflowNotification::Cancelled {
                operation: Operation::UpdateFirmware,
            })),
        );
        effects
    }

    fn terminal_status(&self) -> Option<WorkflowStatus> {
        match self.phase {
            Phase::Completed => Some(WorkflowStatus::Completed {
                operation: Operation::UpdateFirmware,
            }),
            Phase::Failed => Some(WorkflowStatus::Failed {
                error: self
                    .terminal_error
                    .clone()
                    .expect("failed firmware update records its terminal error"),
            }),
            _ => None,
        }
    }

    fn cancellation_id(&self) -> CancellationId {
        self.cancellation_id
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::assert_phase_cancels;

    #[test]
    fn every_nonterminal_phase_cancels() {
        for phase in [
            Phase::LoadingCheckpoint,
            Phase::Downloading,
            Phase::Subscribing,
            Phase::Starting,
            Phase::AwaitingReady,
            Phase::ReadingChunk,
            Phase::WritingChunk,
            Phase::WaitingAck,
            Phase::Verifying,
            Phase::AwaitingVerify,
            Phase::WaitingVersionPoll,
            Phase::Reconnecting,
            Phase::WaitingReconnectRetry,
            Phase::ReadingVersion,
            Phase::CheckingSerial,
        ] {
            let mut workflow = FirmwareUpdateWorkflow::new(
                DeviceSerialNumber::new("EVFXXW67KP").unwrap(),
                FirmwareImage {
                    version: "1.0.18".into(),
                    size_bytes: 1_024,
                    crc32: 0x1234_5678,
                },
                41,
                ReconnectHint::default(),
                CancellationId::from_bytes([1; 16]),
            );
            workflow.phase = phase;
            assert_phase_cancels(&mut workflow, Operation::UpdateFirmware);
        }
    }
}
