use bota_device_sdk_core::{generated::protocol as p, protocol::*};
use sha2::{Digest, Sha256};

fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
fn config() -> LocalWifiTransferConfig {
    LocalWifiTransferConfig {
        prepare: LocalWifiPrepare {
            transport_session_id: 7,
            upload_session_uuid: [1; 16],
            recording_uuid: [2; 16],
            recording_generation: 3,
            authorization_sha256: [4; 32],
            owner_revision: 5,
        },
        ciphertext_length: 330,
        ciphertext_sha256: digest(&[9; 330]),
    }
}
fn evidence(kind: u8) -> Vec<u8> {
    let mut b = vec![0; 128];
    b[0] = kind;
    b[1] = 2;
    b[4..12].copy_from_slice(&7u64.to_le_bytes());
    b[12..28].fill(1);
    b[28..44].fill(2);
    b[44..48].copy_from_slice(&3u32.to_le_bytes());
    b[48..52].copy_from_slice(&5u32.to_le_bytes());
    b[52..60].copy_from_slice(&330u64.to_le_bytes());
    b[60..92].copy_from_slice(&digest(&[9; 330]));
    b[92..124].copy_from_slice(&digest(&[6; 580]));
    b[124..128].copy_from_slice(&1u32.to_le_bytes());
    b
}
fn ready() -> LocalWifiTransferReceiver {
    with_manifest(LocalWifiTransferReceiver::new(config()).unwrap())
}
fn with_manifest(mut r: LocalWifiTransferReceiver) -> LocalWifiTransferReceiver {
    r.prepared(&evidence(p::LOCAL_WIFI_PREPARED)).unwrap();
    for (i, chunk) in [6; 580].chunks(130).enumerate() {
        let frame = encode_encrypted_upload_v2_transfer(&EncryptedUploadV2Transfer::ManifestChunk(
            ManifestChunkV2 {
                common: CommonHeaderV2 {
                    message_type: p::ENCRYPTED_UPLOAD_V2_MANIFEST_CHUNK,
                    flags: 0,
                    transport_session_id: 7,
                },
                total_manifest_length: 580,
                chunk_offset: (i * 130) as u16,
                manifest_sha256: digest(&[6; 580]),
                chunk,
            },
        ))
        .unwrap();
        r.manifest(&frame).unwrap();
    }
    r
}
fn proof(length: u64, bytes: &[u8]) -> LocalWifiFileProof {
    LocalWifiFileProof {
        byte_length: length,
        prefix_sha256: digest(bytes),
    }
}
fn headers(start: u64) -> LocalWifiHttpResponse {
    LocalWifiHttpResponse {
        status: if start == 0 { 200 } else { 206 },
        content_length: 330 - start,
        content_range: if start == 0 {
            None
        } else {
            Some(format!("bytes {start}-329/330"))
        },
        etag: format!(
            "\"{}\"",
            digest(&[9; 330])
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        ),
        content_encoding: None,
    }
}
#[test]
fn fresh_download_is_durable_before_finish_and_reuses_original_completion_evidence() {
    let mut r = ready();
    let plan = r.resume(None, proof(12, &[])).unwrap();
    assert_eq!(plan.offset, 0);
    assert_eq!(plan.truncate_to, Some(0));
    assert!(plan.download);
    assert!(r.finish().is_err());
    r.response(headers(0)).unwrap();
    r.chunk(330).unwrap();
    let checkpoint = r.flushed(proof(330, &[9; 330])).unwrap();
    assert!(r.finish().is_err()); // fsync is insufficient until journal commit.
    r.saved(&checkpoint).unwrap();
    assert!(r.finish().is_err()); // must join/close HTTP reader first.
    r.reader_closed().unwrap();
    assert_eq!(r.finish().unwrap().len(), 124);
    let completed = r.eof(&evidence(p::LOCAL_WIFI_EOF)).unwrap();
    assert_eq!(completed.ciphertext_length, 330);
    assert_eq!(completed.manifest_length, 580);
}
#[test]
fn complete_retained_file_never_requests_http_or_resets_to_ble() {
    let mut first = ready();
    first.resume(None, proof(0, &[])).unwrap();
    first.response(headers(0)).unwrap();
    first.chunk(330).unwrap();
    let cp = first.flushed(proof(330, &[9; 330])).unwrap();
    first.saved(&cp).unwrap();
    let mut resumed = ready();
    let plan = resumed.resume(Some(cp), proof(330, &[9; 330])).unwrap();
    assert!(!plan.download);
    assert_eq!(plan.truncate_to, None);
    assert_eq!(resumed.finish().unwrap().len(), 124);
}
#[test]
fn partial_resume_requires_exact_owner_prefix_and_strong_range_response() {
    let mut first = ready();
    first.resume(None, proof(0, &[])).unwrap();
    first.response(headers(0)).unwrap();
    first.chunk(100).unwrap();
    let cp = first.flushed(proof(100, &[9; 100])).unwrap();
    first.saved(&cp).unwrap();
    let mut resumed = ready();
    let plan = resumed
        .resume(Some(cp.clone()), proof(130, &[9; 100]))
        .unwrap();
    assert_eq!(plan.offset, 100);
    assert_eq!(plan.truncate_to, Some(100));
    assert!(resumed.response(headers(0)).is_err());
    let mut resumed = ready();
    resumed
        .resume(Some(cp.clone()), proof(100, &[9; 100]))
        .unwrap();
    resumed.response(headers(100)).unwrap();
    assert!(resumed.chunk(231).is_err());
    let mut corrupt = ready();
    assert!(
        corrupt
            .resume(Some(cp.clone()), proof(100, &[8; 100]))
            .is_err()
    );
    let mut wrong = cp;
    wrong.owner_revision += 1;
    assert!(ready().resume(Some(wrong), proof(100, &[9; 100])).is_err());
}
#[test]
fn cancel_stale_evidence_and_uncommitted_chunks_cannot_complete() {
    let mut r = ready();
    r.resume(None, proof(0, &[])).unwrap();
    r.response(headers(0)).unwrap();
    r.chunk(100).unwrap();
    assert!(r.chunk(100).is_err());
    r.cancel();
    assert!(r.flushed(proof(100, &[9; 100])).is_err());
    assert!(r.finish().is_err());
    let mut r = LocalWifiTransferReceiver::new(config()).unwrap();
    let mut stale = evidence(p::LOCAL_WIFI_PREPARED);
    stale[4] = 8;
    assert!(r.prepared(&stale).is_err());
}
#[test]
fn invalid_http_and_manifest_never_authorize_writes() {
    for mutate in [0, 1, 2] {
        let mut r = ready();
        r.resume(None, proof(0, &[])).unwrap();
        let mut h = headers(0);
        match mutate {
            0 => h.etag = format!("W/{}", h.etag),
            1 => h.content_encoding = Some("gzip".into()),
            _ => h.content_length = 331,
        }
        assert!(r.response(h).is_err());
        assert!(r.chunk(10).is_err());
    }
    let mut r = LocalWifiTransferReceiver::new(config()).unwrap();
    r.prepared(&evidence(p::LOCAL_WIFI_PREPARED)).unwrap();
    assert!(r.resume(None, proof(0, &[])).is_err());
}

fn retained_checkpoint(length: usize) -> LocalWifiCheckpoint {
    let mut first = ready();
    first.resume(None, proof(0, &[])).unwrap();
    first.response(headers(0)).unwrap();
    first.chunk(length).unwrap();
    first
        .flushed(proof(length as u64, &vec![9; length]))
        .unwrap()
}
fn successor() -> (LocalWifiTransferReceiver, LocalWifiRecovery) {
    let mut c = config();
    c.prepare.upload_session_uuid = [3; 16];
    c.prepare.owner_revision = 6;
    let mut r = LocalWifiTransferReceiver::new(c).unwrap();
    let mut e = evidence(p::LOCAL_WIFI_PREPARED);
    e[12..28].fill(3);
    e[48..52].copy_from_slice(&6u32.to_le_bytes());
    e[92..124].copy_from_slice(&digest(&[8; 580]));
    r.prepared(&e).unwrap();
    for (i, chunk) in [8; 580].chunks(130).enumerate() {
        r.manifest(
            &encode_encrypted_upload_v2_transfer(&EncryptedUploadV2Transfer::ManifestChunk(
                ManifestChunkV2 {
                    common: CommonHeaderV2 {
                        message_type: p::ENCRYPTED_UPLOAD_V2_MANIFEST_CHUNK,
                        flags: 0,
                        transport_session_id: 7,
                    },
                    total_manifest_length: 580,
                    chunk_offset: (i * 130) as u16,
                    manifest_sha256: digest(&[8; 580]),
                    chunk,
                },
            ))
            .unwrap(),
        )
        .unwrap();
    }
    (
        r,
        LocalWifiRecovery {
            previous_upload_session_uuid: [1; 16],
            previous_owner_revision: 5,
            upload_session_uuid: [3; 16],
            owner_revision: 6,
        },
    )
}
#[test]
fn authorized_successor_rebases_full_and_partial_files_without_weakening_normal_resume() {
    for length in [150, 330] {
        let cp = retained_checkpoint(length);
        let (mut next, recovery) = successor();
        assert!(next.resume_prefix(Some(&cp)).is_err());
        let rebased = next.rebase_checkpoint(&cp, &recovery).unwrap();
        assert_eq!(rebased.manifest_sha256, digest(&[8; 580]));
        assert_eq!(rebased.prefix_sha256, cp.prefix_sha256);
        assert_eq!(next.resume_prefix(Some(&rebased)).unwrap(), length as u64);
        let plan = next
            .resume(Some(rebased), proof(length as u64, &vec![9; length]))
            .unwrap();
        assert_eq!(plan.offset, length as u64);
        assert_eq!(plan.download, length < 330);
        assert_eq!(plan.truncate_to, None);
    }
}
#[test]
fn recovery_refuses_foreign_object_authority_and_corrupt_bytes() {
    let cp = retained_checkpoint(330);
    let (next, recovery) = successor();
    for changed in 0..8 {
        let mut c = cp.clone();
        let mut authority = recovery.clone();
        match changed {
            0 => c.recording_uuid[0] ^= 1,
            1 => c.recording_generation += 1,
            2 => c.ciphertext_length += 1,
            3 => c.ciphertext_sha256[0] ^= 1,
            4 => c.next_ciphertext_offset += 1,
            5 => authority.previous_upload_session_uuid[0] ^= 1,
            6 => authority.owner_revision += 1,
            _ => authority.previous_owner_revision = authority.owner_revision,
        }
        assert!(
            next.rebase_checkpoint(&c, &authority).is_err(),
            "case {changed}"
        );
    }
    let rebased = next.rebase_checkpoint(&cp, &recovery).unwrap();
    let (mut next, _) = successor();
    assert!(next.resume(Some(rebased), proof(330, &[8; 330])).is_err());
}

#[path = "support/recipient.rs"]
mod recipient;

#[test]
fn ordinary_recipient_wifi_binds_exact_manifest_before_download_and_eof() {
    for document in recipient::manifests() {
        let mut r =
            LocalWifiTransferReceiver::new_with_manifest_length(config(), document.len()).unwrap();
        let bound = |kind| {
            let mut bytes = evidence(kind);
            bytes[92..124].copy_from_slice(&digest(&document));
            bytes
        };
        r.prepared(&bound(p::LOCAL_WIFI_PREPARED)).unwrap();
        for (i, chunk) in document.chunks(130).enumerate() {
            let frame = encode_encrypted_upload_v2_transfer(
                &EncryptedUploadV2Transfer::ManifestChunk(ManifestChunkV2 {
                    common: CommonHeaderV2 {
                        message_type: p::ENCRYPTED_UPLOAD_V2_MANIFEST_CHUNK,
                        flags: 0,
                        transport_session_id: 7,
                    },
                    total_manifest_length: document.len() as u16,
                    chunk_offset: (i * 130) as u16,
                    manifest_sha256: digest(&document),
                    chunk,
                }),
            )
            .unwrap();
            assert_eq!(
                r.manifest(&frame).unwrap(),
                i * 130 + chunk.len() == document.len()
            );
        }
        assert_eq!(r.manifest_bytes(), document);
        r.resume(None, proof(0, &[])).unwrap();
        r.response(headers(0)).unwrap();
        r.chunk(330).unwrap();
        let checkpoint = r.flushed(proof(330, &[9; 330])).unwrap();
        r.saved(&checkpoint).unwrap();
        r.reader_closed().unwrap();
        r.finish().unwrap();
        let completed = r.eof(&bound(p::LOCAL_WIFI_EOF)).unwrap();
        assert_eq!(usize::from(completed.manifest_length), document.len());
        assert_eq!(completed.manifest_sha256, digest(&document));
    }
}

#[test]
fn ble_prefix_moves_only_to_the_authorized_wifi_successor_and_requires_real_bytes() {
    use bota_device_sdk_core::{
        model::{DeviceSerialNumber, RecordingUuid},
        workflow::EncryptedUploadV2Checkpoint,
    };
    for length in [150, 330] {
        let point = EncryptedUploadV2Checkpoint {
            device: DeviceSerialNumber::new("EVFXXW67KP").unwrap(),
            recording: RecordingUuid::from_bytes([2; 16]),
            recording_generation: 3,
            upload_session_uuid: [1; 16],
            owner_revision: 5,
            transport_session_id: 19,
            checkpoint_revision: 2,
            next_ciphertext_offset: length as u64,
            prefix_sha256: digest(&vec![9; length]),
            window_packets: 8,
            data_payload_bytes: 120,
        };
        let (mut receiver, lineage) = successor();
        let mut wrong = point.clone();
        wrong.recording_generation += 1;
        assert!(receiver.import_ble_prefix(&wrong, &lineage).is_err());
        wrong = point.clone();
        wrong.upload_session_uuid = [4; 16];
        assert!(receiver.import_ble_prefix(&wrong, &lineage).is_err());
        let migrated = receiver.import_ble_prefix(&point, &lineage).unwrap();
        assert_eq!(migrated.manifest_sha256, digest(&[8; 580]));
        assert!(
            receiver
                .resume(
                    Some(migrated.clone()),
                    proof(length as u64, &vec![0; length])
                )
                .is_err()
        );
        let plan = receiver
            .resume(Some(migrated), proof(length as u64, &vec![9; length]))
            .unwrap();
        assert_eq!(plan.offset, length as u64);
        assert_eq!(plan.download, length != 330);
    }
}

fn marker_frames(index: u32, count: u32, context: u8) -> Vec<Vec<u8>> {
    let (kind, length) = if index == 0 {
        (p::RECORDING_MARKER_SEAL, p::RECORDING_MARKER_SEAL_LENGTH)
    } else {
        (p::RECORDING_MARKER_PAGE, 402)
    };
    let mut document = vec![7; length];
    document[..8].copy_from_slice(p::RECORDING_MARKER_MAGIC);
    document[8..10].copy_from_slice(&1u16.to_le_bytes());
    document[10..12].copy_from_slice(&kind.to_le_bytes());
    document[12..16].copy_from_slice(&(length as u32).to_le_bytes());
    document[16..20].copy_from_slice(&(index + 1).to_le_bytes());
    document[32..64].fill(context);
    document
        .chunks(122)
        .enumerate()
        .map(|(i, chunk)| {
            encode_encrypted_upload_v2_transfer(&EncryptedUploadV2Transfer::MarkerChunk(
                MarkerChunkV2 {
                    common: CommonHeaderV2 {
                        message_type: p::ENCRYPTED_UPLOAD_V2_MARKER_CHUNK,
                        flags: 0,
                        transport_session_id: 7,
                    },
                    document_index: index,
                    document_count: count,
                    chunk_offset: (122 * i) as u16,
                    document_length: length as u16,
                    document_sha256: digest(&document),
                    chunk,
                },
            ))
            .unwrap()
        })
        .collect()
}

#[test]
fn marked_wifi_requires_every_saved_document_before_even_a_complete_audio_resume() {
    let mut raw = LocalWifiTransferReceiver::new_marked(config(), [7; 32]).unwrap();
    let seal = marker_frames(0, 2, 7);
    assert!(raw.marker(&seal[0]).is_err());
    assert!(ready().marker(&seal[0]).is_err());
    let mut r = with_manifest(raw);
    for i in 0..2 {
        assert!(r.resume_prefix(None).is_err());
        for frame in marker_frames(i, 2, 7) {
            if let Some(doc) = r.marker(&frame).unwrap() {
                assert_eq!(doc.document_index, i);
                assert_eq!(doc.document_sha256, digest(&doc.document));
                assert!(r.marker_saved(i + 1).is_err());
                assert!(r.marker(&frame).is_err());
            }
        }
        assert!(r.finish().is_err());
        assert_eq!(r.marker_saved(i).unwrap(), i == 1);
    }
    assert_eq!(r.resume_prefix(None).unwrap(), 0);
    assert!(r.marker(&seal[0]).is_err());
}

#[test]
fn local_marker_stream_fences_identity_order_and_cancellation() {
    let mut old = with_manifest(LocalWifiTransferReceiver::new_marked(config(), [9; 32]).unwrap());
    let mut stale_seal = marker_frames(0, 2, 7);
    let last = stale_seal.pop().unwrap();
    for frame in stale_seal {
        assert!(old.marker(&frame).unwrap().is_none());
    }
    assert!(old.marker(&last).is_err());
    assert!(old.marker_saved(0).is_err());
    assert!(old.resume_prefix(None).is_err());
    let mut r = with_manifest(LocalWifiTransferReceiver::new_marked(config(), [7; 32]).unwrap());
    let mut seal = marker_frames(0, 2, 7);
    let mut stale = seal[0].clone();
    stale[4] ^= 1;
    assert!(r.marker(&stale).is_err());
    assert!(r.marker(&marker_frames(1, 2, 7)[0]).is_err());
    assert!(r.marker_saved(0).is_err());
    assert!(r.marker(&seal[0]).unwrap().is_none());
    assert!(r.marker(&seal[0]).unwrap().is_none());
    assert!(r.marker(&seal[1]).unwrap().is_some());
    assert!(!r.marker_saved(0).unwrap());
    assert!(r.marker(&marker_frames(1, 3, 7)[0]).is_err());
    let mut pages = marker_frames(1, 2, 8);
    let last = pages.pop().unwrap();
    for page in pages {
        assert!(r.marker(&page).unwrap().is_none());
    }
    assert!(r.marker(&last).is_err());
    assert!(r.resume_prefix(None).is_err());
    let mut r = with_manifest(LocalWifiTransferReceiver::new_marked(config(), [7; 32]).unwrap());
    seal[1][62] ^= 1;
    assert!(r.marker(&seal[0]).unwrap().is_none());
    assert!(r.marker(&seal[1]).is_err());
    assert!(r.marker_saved(0).is_err());
    r.cancel();
    assert!(r.marker_saved(0).is_err());
    assert!(r.resume_prefix(None).is_err());
}

fn acceptance(r: &LocalWifiTransferReceiver) -> LocalWifiManifestAcceptance {
    let request = r.delivery_request().unwrap();
    LocalWifiManifestAcceptance {
        identity: request.identity,
        delivery_id: "a".repeat(32),
        state: "accepted".into(),
    }
}

#[test]
fn offline_delivery_requires_matched_acceptance_complete_file_and_eof() {
    let mut r = LocalWifiTransferReceiver::new(config()).unwrap();
    assert!(r.delivery_request().is_err());
    r = with_manifest(r);
    let mut ack = acceptance(&r);
    ack.identity.owner_revision += 1;
    assert!(r.accept_delivery(ack, 1).is_err());
    let mut bad = acceptance(&r);
    bad.identity.manifest_sha256 = "0".repeat(64);
    assert!(r.accept_delivery(bad, 1).is_err());
    let mut early = acceptance(&r);
    early.state = "published".into();
    assert!(r.accept_delivery(early, 1).is_err());
    let mut pending = r.accept_delivery(acceptance(&r), 1).unwrap();
    let file = proof(330, &[9; 330]);
    let eof = evidence(p::LOCAL_WIFI_EOF);
    assert!(pending.verify(&config(), &file).is_err());
    assert!(r.complete_delivery(&mut pending, &eof, 2).is_err());
    r.resume(None, proof(0, &[])).unwrap();
    r.response(headers(0)).unwrap();
    r.chunk(330).unwrap();
    let cp = r.flushed(file.clone()).unwrap();
    r.saved(&cp).unwrap();
    r.reader_closed().unwrap();
    r.finish().unwrap();
    let mut stale = eof.clone();
    stale[48] ^= 1;
    assert!(r.complete_delivery(&mut pending, &stale, 2).is_err());
    r.complete_delivery(&mut pending, &eof, 2).unwrap();
    let day = 86_400_000;
    assert_eq!(
        pending.action(2 + 7 * day - 1, false).unwrap(),
        LocalWifiDeliveryAction::Reconcile
    );
    assert_eq!(
        pending.action(2 + 7 * day, false).unwrap(),
        LocalWifiDeliveryAction::Dormant
    );
    assert_eq!(
        pending.action(2 + 8 * day, true).unwrap(),
        LocalWifiDeliveryAction::Reconcile
    );
    let stored = serde_json::to_vec(&pending).unwrap();
    let mut restored: LocalWifiDelivery = serde_json::from_slice(&stored).unwrap();
    assert_eq!(restored.verify(&config(), &file).unwrap().block_count, 1);
    assert!(restored.verify(&config(), &proof(331, &[9; 330])).is_err());
    assert!(restored.verify(&config(), &proof(330, &[8; 330])).is_err());
    let mut wrong = config();
    wrong.prepare.owner_revision += 1;
    assert!(restored.verify(&wrong, &file).is_err());
    restored.eof.as_mut().unwrap()[124] ^= 1;
    assert!(restored.verify(&config(), &file).is_err());
}

#[test]
fn offline_delivery_progress_is_monotonic_and_polls_never_wake_a_sleeping_task() {
    let r = ready();
    let mut pending = r.accept_delivery(acceptance(&r), 100).unwrap();
    assert_eq!(
        pending.action(100, true).unwrap(),
        LocalWifiDeliveryAction::NeedsDevice
    );
    assert!(pending.progress(100, 101).unwrap());
    assert!(!pending.progress(100, 900).unwrap());
    assert_eq!(pending.last_progress_ms, 101);
    assert!(pending.progress(99, 901).is_err());
    assert!(pending.progress(331, 901).is_err());
    assert_eq!(
        pending.action(100, false).unwrap(),
        LocalWifiDeliveryAction::Dormant
    );
    assert_eq!(
        pending.action(u64::MAX, false).unwrap(),
        LocalWifiDeliveryAction::Dormant
    );
}

#[test]
fn offline_delivery_checks_cloud_identity_before_requiring_local_data() {
    use LocalWifiCloudAction::*;
    let r = ready();
    let ack = acceptance(&r);
    let pending = r.accept_delivery(ack.clone(), 1).unwrap();
    let mut state = LocalWifiCloudStatus {
        identity: ack.identity,
        delivery_id: ack.delivery_id,
        state: LocalWifiCloudState::Accepted,
        committed_bytes: 0,
    };
    assert_eq!(pending.reconcile(&config(), &state).unwrap(), NeedsDevice);
    state.state = LocalWifiCloudState::Published;
    assert!(pending.reconcile(&config(), &state).is_err());
    state.committed_bytes = 330;
    assert_eq!(
        pending.reconcile(&config(), &state).unwrap(),
        PendingConfirmation
    );
    state.state = LocalWifiCloudState::Processing;
    assert_eq!(
        pending.reconcile(&config(), &state).unwrap(),
        AwaitPublication
    );
    state.identity.owner_revision += 1;
    assert!(pending.reconcile(&config(), &state).is_err());
    state.identity.owner_revision -= 1;
    state.delivery_id = "b".repeat(32);
    assert!(pending.reconcile(&config(), &state).is_err());
}

#[test]
fn offline_delivery_writer_uses_cloud_offset_and_fences_every_ack() {
    let delivery = ready();
    let registration = acceptance(&delivery);
    let mut pending = delivery.accept_delivery(registration.clone(), 1).unwrap();
    let mut state = LocalWifiCloudStatus {
        identity: registration.identity.clone(),
        delivery_id: registration.delivery_id.clone(),
        state: LocalWifiCloudState::Accepted,
        committed_bytes: 120,
    };
    let mut lease = LocalWifiCloudWriter {
        writer_epoch: 4,
        expires_in_seconds: 900,
    };
    assert!(pending.writer_plan(&state, &lease, None).is_err());
    let mut r = ready();
    let file = proof(330, &[9; 330]);
    r.resume(None, proof(0, &[])).unwrap();
    r.response(headers(0)).unwrap();
    r.chunk(330).unwrap();
    let cp = r.flushed(file).unwrap();
    r.saved(&cp).unwrap();
    r.reader_closed().unwrap();
    r.finish().unwrap();
    r.complete_delivery(&mut pending, &evidence(p::LOCAL_WIFI_EOF), 2)
        .unwrap();
    let part = pending.writer_plan(&state, &lease, None).unwrap();
    assert_eq!((part.offset, part.length), (120, 210));
    let mut ack = LocalWifiCloudAck {
        writer_epoch: 4,
        previous_offset: part.offset,
    };
    assert!(pending.writer_plan(&state, &lease, Some(&ack)).is_err());
    state.committed_bytes = 330;
    assert_eq!(
        pending
            .writer_plan(&state, &lease, Some(&ack))
            .unwrap()
            .length,
        0
    );
    ack.writer_epoch = 3;
    assert!(pending.writer_plan(&state, &lease, Some(&ack)).is_err());
    lease.expires_in_seconds = 901;
    assert!(pending.writer_plan(&state, &lease, None).is_err());
    lease.expires_in_seconds = 0;
    assert!(pending.writer_plan(&state, &lease, None).is_err());
    lease.expires_in_seconds = 900;
    lease.writer_epoch = 0;
    assert!(pending.writer_plan(&state, &lease, None).is_err());
    let mut next = delivery.accept_delivery(registration, 9).unwrap();
    assert!(next.restore(&pending).is_err());
}
