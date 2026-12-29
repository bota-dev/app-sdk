use bota_device_sdk_core::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol,
    model::{
        DeviceSerialNumber, HostMaterialId, RecordingSinkId, RecordingUploadProfile, RecordingUuid,
        UploadProfileSelection, UploadSecurityPolicy,
    },
    protocol::{EncryptedUploadV2Capabilities, decode_encrypted_upload_v2_capabilities},
    workflow::{
        EncryptedUploadV2Action, EncryptedUploadV2BatchCoordinator, EncryptedUploadV2BatchEvent,
        EncryptedUploadV2BatchRequest, EncryptedUploadV2BatchStatus, EncryptedUploadV2Checkpoint,
        EncryptedUploadV2TransferEvidence,
    },
};

fn capabilities() -> EncryptedUploadV2Capabilities {
    decode_encrypted_upload_v2_capabilities(&[
        0x01, 0x02, 0x18, 0x00, 0x7f, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x04, 0xf4, 0x00, 0x10,
        0x00, 0x08, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00,
    ])
    .unwrap()
}

fn request() -> EncryptedUploadV2BatchRequest {
    EncryptedUploadV2BatchRequest {
        local_wifi: false,
        device: DeviceSerialNumber::new("EVFXXW67KP").unwrap(),
        recording: RecordingUuid::from_bytes([0x22; 16]),
        recording_generation: 9,
        storage_format: protocol::STORAGE_FORMAT_BOTA_ENC_V2,
        upload_session_uuid: [0x11; 16],
        owner_revision: 3,
        transport_session_id: 0x1122_3344_5566,
        material_id: HostMaterialId::new("v2-material-1").unwrap(),
        sink_id: RecordingSinkId::new("v2-sink-1").unwrap(),
        selection: UploadProfileSelection {
            policy: UploadSecurityPolicy::V2Preferred,
            profile: RecordingUploadProfile::EncryptedUploadV2,
        },
        capabilities: capabilities(),
        window_packets: 16,
        data_payload_bytes: 244,
        ciphertext_length: 330,
        ciphertext_sha256: [0x33; 32],
    }
}

fn checkpoint() -> EncryptedUploadV2Checkpoint {
    let request = request();
    EncryptedUploadV2Checkpoint {
        device: request.device,
        recording: request.recording,
        recording_generation: request.recording_generation,
        upload_session_uuid: request.upload_session_uuid,
        owner_revision: request.owner_revision,
        transport_session_id: request.transport_session_id,
        checkpoint_revision: 4,
        next_ciphertext_offset: 128,
        prefix_sha256: [0x44; 32],
        window_packets: request.window_packets,
        data_payload_bytes: request.data_payload_bytes,
    }
}

fn transfer_evidence() -> EncryptedUploadV2TransferEvidence {
    EncryptedUploadV2TransferEvidence {
        ciphertext_length: 330,
        ciphertext_sha256: [0x33; 32],
        manifest_length: 580,
        manifest_sha256: [0x55; 32],
        block_count: 1,
    }
}

fn start_fresh(coordinator: &mut EncryptedUploadV2BatchCoordinator) {
    assert_eq!(
        coordinator.start().unwrap(),
        vec![EncryptedUploadV2Action::LoadCheckpoint]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CheckpointLoaded(None))
            .unwrap(),
        vec![EncryptedUploadV2Action::TruncateSink {
            next_ciphertext_offset: 0,
        }]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::SinkTruncated)
            .unwrap(),
        vec![EncryptedUploadV2Action::PrepareSession]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::SessionPrepared {
                authorization_sha256: [0x66; 32],
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::StartTransfer {
            checkpoint: None,
            authorization_sha256: [0x66; 32],
        }]
    );
    assert!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::TransferStarted)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn constructor_rejects_policy_capability_and_parameter_mismatch_before_actions() {
    let mut legacy = request();
    legacy.selection.profile = RecordingUploadProfile::LegacyPlainV1;
    let error = EncryptedUploadV2BatchCoordinator::new(legacy).unwrap_err();
    assert_eq!(
        error.detail.as_deref(),
        Some("encrypted_upload_v2_required_selection")
    );

    let mut unsupported = request();
    unsupported.capabilities.flags &= !protocol::ENCRYPTED_UPLOAD_V2_CAP_BATCH;
    let error = EncryptedUploadV2BatchCoordinator::new(unsupported).unwrap_err();
    assert_eq!(
        error.detail.as_deref(),
        Some("encrypted_upload_v2_unsupported")
    );

    let mut oversized = request();
    oversized.window_packets = oversized.capabilities.maximum_window_packets + 1;
    let error = EncryptedUploadV2BatchCoordinator::new(oversized).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidInput);

    let mut impossible_length = request();
    impossible_length.ciphertext_length = 271;
    let error = EncryptedUploadV2BatchCoordinator::new(impossible_length).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidInput);
}

#[test]
fn completion_receipt_is_an_absolute_gate_before_confirm_and_completion() {
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
    start_fresh(&mut coordinator);

    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::TransferCompleted(
                transfer_evidence()
            ))
            .unwrap(),
        vec![EncryptedUploadV2Action::StageArtifacts {
            evidence: transfer_evidence(),
        }]
    );
    let before_receipt = coordinator
        .dispatch(EncryptedUploadV2BatchEvent::ArtifactsStaged)
        .unwrap();
    assert_eq!(
        before_receipt,
        vec![
            EncryptedUploadV2Action::ReportStaged {
                evidence: transfer_evidence(),
            },
            EncryptedUploadV2Action::AwaitCompletionReceipt,
        ]
    );
    assert!(!before_receipt.iter().any(is_confirm));
    assert_eq!(
        coordinator.status(),
        EncryptedUploadV2BatchStatus::WaitingForReceipt
    );

    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CompletionReceiptAccepted {
                receipt_sha256: [0x77; 32],
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::ConfirmWithReceipt {
            receipt_sha256: [0x77; 32],
        }]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::RecordingConfirmed)
            .unwrap(),
        vec![
            EncryptedUploadV2Action::DeleteCheckpoint,
            EncryptedUploadV2Action::Complete,
        ]
    );
    assert_eq!(
        coordinator.status(),
        EncryptedUploadV2BatchStatus::Completed
    );
}

#[test]
fn failure_after_v2_selection_retains_recording_and_has_no_legacy_fallback_action() {
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
    start_fresh(&mut coordinator);
    let failure = DeviceSdkError::new(ErrorCode::PersistenceFailed, Operation::Upload, true)
        .with_detail("staging failed");
    let actions = coordinator
        .dispatch(EncryptedUploadV2BatchEvent::Failed(failure.clone()))
        .unwrap();
    assert_eq!(
        actions,
        vec![
            EncryptedUploadV2Action::AbortV2,
            EncryptedUploadV2Action::RetainRecording,
            EncryptedUploadV2Action::Failed(failure),
        ]
    );
    assert!(!actions.iter().any(is_confirm));
    assert_eq!(coordinator.status(), EncryptedUploadV2BatchStatus::Failed);
}

#[test]
fn matching_checkpoint_truncates_unproved_tail_and_resume_rejection_restarts_only_v2() {
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
    assert_eq!(
        coordinator.start().unwrap(),
        vec![EncryptedUploadV2Action::LoadCheckpoint]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CheckpointLoaded(Some(
                checkpoint()
            )))
            .unwrap(),
        vec![EncryptedUploadV2Action::TruncateSink {
            next_ciphertext_offset: 128,
        }]
    );
    coordinator
        .dispatch(EncryptedUploadV2BatchEvent::SinkTruncated)
        .unwrap();
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::SessionPrepared {
                authorization_sha256: [0x66; 32],
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::StartTransfer {
            checkpoint: Some(checkpoint()),
            authorization_sha256: [0x66; 32],
        }]
    );

    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::ResumeRejected)
            .unwrap(),
        vec![
            EncryptedUploadV2Action::DeleteCheckpoint,
            EncryptedUploadV2Action::TruncateSink {
                next_ciphertext_offset: 0,
            },
        ]
    );
    assert_eq!(coordinator.status(), EncryptedUploadV2BatchStatus::Running);
}

fn start_with_checkpoint(value: EncryptedUploadV2Checkpoint) -> EncryptedUploadV2BatchCoordinator {
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
    coordinator.start().unwrap();
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CheckpointLoaded(Some(
                value.clone()
            )))
            .unwrap(),
        vec![EncryptedUploadV2Action::TruncateSink {
            next_ciphertext_offset: value.next_ciphertext_offset
        }]
    );
    coordinator
        .dispatch(EncryptedUploadV2BatchEvent::SinkTruncated)
        .unwrap();
    let fresh = value.next_ciphertext_offset == 0;
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::SessionPrepared {
                authorization_sha256: [0x66; 32]
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::StartTransfer {
            checkpoint: (!fresh).then_some(value),
            authorization_sha256: [0x66; 32]
        }]
    );
    coordinator
}

#[test]
fn wifi_proposal_can_retry_one_proven_device_point_before_any_save_or_truncate() {
    for (offset, revision, accept) in [
        (64, 2185, true),
        (128, 2185, true),
        (128, 1, false),
        (129, 2, false),
        (0, 0, false),
        (0, 0, true),
        (0, 1, false),
        (64, 0, false),
    ] {
        let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
        coordinator.start().unwrap();
        let mut prefix = checkpoint();
        prefix.checkpoint_revision = 1;
        assert_eq!(
            coordinator
                .dispatch(EncryptedUploadV2BatchEvent::WifiPrefixProposed(
                    prefix.clone()
                ))
                .unwrap(),
            vec![EncryptedUploadV2Action::PrepareSession]
        );
        let prepared = EncryptedUploadV2BatchEvent::SessionPrepared {
            authorization_sha256: [0x66; 32],
        };
        assert_eq!(
            coordinator.dispatch(prepared).unwrap(),
            vec![EncryptedUploadV2Action::StartTransfer {
                checkpoint: Some(prefix.clone()),
                authorization_sha256: [0x66; 32]
            }]
        );
        let mut point = prefix;
        point.next_ciphertext_offset = offset;
        point.checkpoint_revision = revision;
        if offset == 0 && accept {
            point.prefix_sha256 =
                bota_device_sdk_core::protocol::EncryptedUploadV2ReceiverCheckpoint::initial()
                    .prefix_sha256;
        }
        let offer = EncryptedUploadV2BatchEvent::ResumeReconciled {
            checkpoint: point.clone(),
        };
        let actions = coordinator.dispatch(offer.clone()).unwrap();
        if accept {
            assert_eq!(
                actions,
                vec![EncryptedUploadV2Action::StartTransfer {
                    checkpoint: (offset != 0).then_some(point),
                    authorization_sha256: [0x66; 32]
                }]
            );
            coordinator.dispatch(offer).unwrap();
        }
        assert_eq!(coordinator.status(), EncryptedUploadV2BatchStatus::Failed);
    }
}

#[test]
fn proved_lower_checkpoint_is_saved_then_truncated_and_retried_once() {
    let mut lower = checkpoint();
    lower.checkpoint_revision = 2;
    lower.next_ciphertext_offset = 64;
    let mut empty = lower.clone();
    empty.checkpoint_revision = 0;
    empty.next_ciphertext_offset = 0;
    empty.prefix_sha256 =
        bota_device_sdk_core::protocol::EncryptedUploadV2ReceiverCheckpoint::initial()
            .prefix_sha256;
    for point in [lower, empty] {
        let mut coordinator = start_with_checkpoint(checkpoint());
        assert_eq!(
            coordinator
                .dispatch(EncryptedUploadV2BatchEvent::ResumeReconciled {
                    checkpoint: point.clone()
                })
                .unwrap(),
            vec![EncryptedUploadV2Action::SaveCheckpoint {
                checkpoint: point.clone()
            }]
        );
        assert_eq!(
            coordinator
                .dispatch(EncryptedUploadV2BatchEvent::CheckpointSaved)
                .unwrap(),
            vec![EncryptedUploadV2Action::TruncateSink {
                next_ciphertext_offset: point.next_ciphertext_offset
            }]
        );
        assert_eq!(
            coordinator
                .dispatch(EncryptedUploadV2BatchEvent::SinkTruncated)
                .unwrap(),
            vec![EncryptedUploadV2Action::StartTransfer {
                checkpoint: (point.next_ciphertext_offset > 0).then_some(point.clone()),
                authorization_sha256: [0x66; 32]
            }]
        );
        // A process restart between durable save, truncation and opening uses the
        // saved lower point. The proved empty journal opens at zero with START.
        start_with_checkpoint(point.clone());
        let actions = coordinator
            .dispatch(EncryptedUploadV2BatchEvent::ResumeReconciled { checkpoint: point })
            .unwrap();
        assert!(matches!(
            actions.as_slice(),
            [
                EncryptedUploadV2Action::AbortV2,
                EncryptedUploadV2Action::RetainRecording,
                EncryptedUploadV2Action::Failed(_)
            ]
        ));
    }
}

#[test]
fn reconciliation_storage_failure_aborts_without_delete_or_restart() {
    for saved in [false, true] {
        let mut coordinator = start_with_checkpoint(checkpoint());
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::ResumeReconciled {
                checkpoint: EncryptedUploadV2Checkpoint {
                    checkpoint_revision: 2,
                    next_ciphertext_offset: 64,
                    ..checkpoint()
                },
            })
            .unwrap();
        if saved {
            coordinator
                .dispatch(EncryptedUploadV2BatchEvent::CheckpointSaved)
                .unwrap();
        }
        // Either the checkpoint commit/readback or the subsequent truncate failed.
        let failure = DeviceSdkError::new(
            ErrorCode::PersistenceFailed,
            Operation::TransferRecording,
            true,
        );
        let actions = coordinator
            .dispatch(EncryptedUploadV2BatchEvent::Failed(failure.clone()))
            .unwrap();
        assert_eq!(
            actions,
            vec![
                EncryptedUploadV2Action::AbortV2,
                EncryptedUploadV2Action::RetainRecording,
                EncryptedUploadV2Action::Failed(failure)
            ]
        );
    }
}

#[test]
fn contradictory_or_foreign_reconciliation_never_mutates_durable_state() {
    let prior = checkpoint();
    let lower = EncryptedUploadV2Checkpoint {
        checkpoint_revision: 2,
        next_ciphertext_offset: 64,
        ..prior.clone()
    };
    let cases = [
        prior.clone(),
        EncryptedUploadV2Checkpoint {
            owner_revision: prior.owner_revision + 1,
            ..lower.clone()
        },
        EncryptedUploadV2Checkpoint {
            transport_session_id: prior.transport_session_id + 1,
            ..lower.clone()
        },
        EncryptedUploadV2Checkpoint {
            next_ciphertext_offset: prior.next_ciphertext_offset,
            ..lower.clone()
        },
        EncryptedUploadV2Checkpoint {
            checkpoint_revision: prior.checkpoint_revision,
            ..lower.clone()
        },
        EncryptedUploadV2Checkpoint {
            next_ciphertext_offset: 0,
            ..lower.clone()
        },
        EncryptedUploadV2Checkpoint {
            checkpoint_revision: 0,
            ..lower.clone()
        },
        EncryptedUploadV2Checkpoint {
            checkpoint_revision: 0,
            next_ciphertext_offset: 0,
            ..lower
        },
    ];
    for candidate in cases {
        let mut coordinator = start_with_checkpoint(prior.clone());
        let actions = coordinator
            .dispatch(EncryptedUploadV2BatchEvent::ResumeReconciled {
                checkpoint: candidate,
            })
            .unwrap();
        assert!(matches!(
            actions.as_slice(),
            [
                EncryptedUploadV2Action::AbortV2,
                EncryptedUploadV2Action::RetainRecording,
                EncryptedUploadV2Action::Failed(_)
            ]
        ));
    }
}

#[test]
fn complete_windows_are_persisted_before_ack_and_missing_sequences_request_repair() {
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
    start_fresh(&mut coordinator);
    let current = checkpoint();

    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::WindowStaged {
                checkpoint: current.clone(),
                missing_sequences: vec![7, 11],
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::RepairWindow {
            missing_sequences: vec![7, 11],
        }]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::WindowStaged {
                checkpoint: current.clone(),
                missing_sequences: Vec::new(),
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::SaveCheckpoint {
            checkpoint: current.clone(),
        }]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CheckpointSaved)
            .unwrap(),
        vec![EncryptedUploadV2Action::AcknowledgeWindow {
            checkpoint: current.clone(),
        }]
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::WindowAcknowledged {
                checkpoint: current,
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::Progress {
            completed_units: 128,
            total_units: 330,
        }]
    );
}

#[test]
fn mixed_profile_and_cancellation_abort_v2_without_confirming_delete() {
    for event in [
        EncryptedUploadV2BatchEvent::MixedProfile,
        EncryptedUploadV2BatchEvent::Cancelled,
    ] {
        let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
        start_fresh(&mut coordinator);
        let actions = coordinator.dispatch(event).unwrap();
        assert!(actions.contains(&EncryptedUploadV2Action::AbortV2));
        assert!(actions.contains(&EncryptedUploadV2Action::RetainRecording));
        assert!(!actions.iter().any(is_confirm));
    }
}

#[test]
fn stale_phase_event_does_not_advance_or_confirm() {
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request()).unwrap();
    coordinator.start().unwrap();
    let error = coordinator
        .dispatch(EncryptedUploadV2BatchEvent::CompletionReceiptAccepted {
            receipt_sha256: [0x77; 32],
        })
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::UnexpectedEvent);
    assert_eq!(coordinator.status(), EncryptedUploadV2BatchStatus::Running);
}

fn is_confirm(action: &EncryptedUploadV2Action) -> bool {
    matches!(action, EncryptedUploadV2Action::ConfirmWithReceipt { .. })
}

#[test]
fn local_wifi_reuses_staging_without_ble_checkpoint_truncation_or_window_ack() {
    let mut request = request();
    request.local_wifi = true;
    let mut coordinator = EncryptedUploadV2BatchCoordinator::new(request).unwrap();
    assert_eq!(
        coordinator.start().unwrap(),
        vec![EncryptedUploadV2Action::PrepareSession]
    );
    assert!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CheckpointLoaded(Some(
                checkpoint()
            )))
            .is_err()
    );
    coordinator
        .dispatch(EncryptedUploadV2BatchEvent::SessionPrepared {
            authorization_sha256: [6; 32],
        })
        .unwrap();
    coordinator
        .dispatch(EncryptedUploadV2BatchEvent::TransferStarted)
        .unwrap();
    assert!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::WindowStaged {
                checkpoint: checkpoint(),
                missing_sequences: vec![]
            })
            .is_err()
    );
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::TransferCompleted(
                transfer_evidence()
            ))
            .unwrap(),
        vec![EncryptedUploadV2Action::StageArtifacts {
            evidence: transfer_evidence()
        }]
    );
    coordinator
        .dispatch(EncryptedUploadV2BatchEvent::ArtifactsStaged)
        .unwrap();
    assert_eq!(
        coordinator
            .dispatch(EncryptedUploadV2BatchEvent::CompletionReceiptAccepted {
                receipt_sha256: [7; 32]
            })
            .unwrap(),
        vec![EncryptedUploadV2Action::ConfirmWithReceipt {
            receipt_sha256: [7; 32]
        }]
    );
    assert_eq!(coordinator.status(), EncryptedUploadV2BatchStatus::Running);
    coordinator
        .dispatch(EncryptedUploadV2BatchEvent::RecordingConfirmed)
        .unwrap();
    assert_eq!(
        coordinator.status(),
        EncryptedUploadV2BatchStatus::Completed
    );
}

#[test]
fn wifi_to_ble_restart_is_bound_to_source_and_authorized_successor() {
    use bota_device_sdk_core::protocol::{LocalWifiCheckpoint, LocalWifiRecovery};
    let mut target = request();
    let lineage = LocalWifiRecovery {
        previous_upload_session_uuid: [1; 16],
        previous_owner_revision: 2,
        upload_session_uuid: target.upload_session_uuid,
        owner_revision: target.owner_revision,
    };
    let point = LocalWifiCheckpoint {
        version: 1,
        upload_session_uuid: [1; 16],
        recording_uuid: *target.recording.as_bytes(),
        recording_generation: target.recording_generation,
        owner_revision: 2,
        ciphertext_length: target.ciphertext_length,
        ciphertext_sha256: target.ciphertext_sha256,
        manifest_sha256: [5; 32],
        next_ciphertext_offset: 100,
        prefix_sha256: [6; 32],
    };
    point.validate_ble_restart(&target, &lineage).unwrap();
    target.owner_revision += 1;
    assert!(point.validate_ble_restart(&target, &lineage).is_err());
    target.owner_revision -= 1;
    target.ciphertext_sha256 = [9; 32];
    assert!(point.validate_ble_restart(&target, &lineage).is_err());
}
