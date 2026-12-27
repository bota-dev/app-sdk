use bota_device_sdk_core::{
    engine::{
        BleEffect, BleEvent, CancellationId, Capability, CapabilitySet, Command, Effect,
        EffectRequest, Event, HostEvent, HostEventKind, HostMaterialEffect, RequestId,
        WorkflowEngine, WorkflowStatus,
    },
    error::{ErrorCode, Operation},
    generated::protocol::{CHAR_CREDENTIAL_ENVELOPE, CHAR_DEVICE_TOKEN, CHAR_PROVISIONING_RESULT},
    model::{DeviceSerialNumber, HostMaterialId, ProvisioningMaterial, ProvisioningNonce},
};

fn envelope() -> Vec<u8> {
    let mut bytes = vec![0; 230];
    bytes[..8].copy_from_slice(b"BOTATOK1");
    bytes
}

const CANCELLATION: CancellationId = CancellationId::from_bytes([3; 16]);

fn capabilities() -> CapabilitySet {
    CapabilitySet::from([
        Capability::Ble,
        Capability::Timer,
        Capability::Persistence,
        Capability::HostMaterial,
    ])
}

fn command() -> Command {
    Command::Provision {
        device: DeviceSerialNumber::new("EVFXXW67KP").unwrap(),
        material_id: HostMaterialId::new("bind-attempt-1").unwrap(),
    }
}

fn request_id(effects: &[EffectRequest], predicate: impl Fn(&Effect) -> bool) -> RequestId {
    effects
        .iter()
        .find(|request| predicate(&request.effect))
        .expect("expected effect")
        .request_id
}

fn host(request_id: RequestId, kind: HostEventKind) -> Event {
    Event::Host(HostEvent { request_id, kind })
}

fn reach_material_request(engine: &mut WorkflowEngine) -> (RequestId, Vec<EffectRequest>) {
    let started = engine
        .start(command(), &capabilities(), CANCELLATION)
        .unwrap();
    let nonce_read = request_id(
        &started,
        |effect| matches!(effect, Effect::Ble(BleEffect::Read { characteristic_uuid, .. }) if characteristic_uuid.ends_with("0002-1000-8000-00805F9B34FB")),
    );
    let public_key_read = engine
        .dispatch(host(
            nonce_read,
            HostEventKind::Ble(BleEvent::ReadCompleted {
                value: vec![0x11; 16],
            }),
        ))
        .unwrap();
    let public_key_request = request_id(
        &public_key_read,
        |effect| matches!(effect, Effect::Ble(BleEffect::Read { characteristic_uuid, .. }) if characteristic_uuid.ends_with("0001-1000-8000-00805F9B34FB")),
    );
    let material_request = engine
        .dispatch(host(
            public_key_request,
            HostEventKind::Ble(BleEvent::ReadCompleted {
                value: vec![0x22; 64],
            }),
        ))
        .unwrap();
    let request = request_id(
        &material_request,
        |effect| matches!(effect, Effect::HostMaterial(HostMaterialEffect::PrepareProvisioning { nonce: ProvisioningNonce(bytes), .. }) if bytes == &[0x11; 16]),
    );
    (request, material_request)
}

fn reach_subscription(
    engine: &mut WorkflowEngine,
    material: ProvisioningMaterial,
) -> (RequestId, Vec<EffectRequest>) {
    let (material_request, _) = reach_material_request(engine);
    let subscribing = engine
        .dispatch(host(
            material_request,
            HostEventKind::ProvisioningMaterialPrepared { material },
        ))
        .unwrap();
    let subscribe_request = request_id(
        &subscribing,
        |effect| matches!(effect, Effect::Ble(BleEffect::Subscribe { characteristic_uuid, .. }) if characteristic_uuid == CHAR_PROVISIONING_RESULT),
    );
    (subscribe_request, subscribing)
}

#[test]
fn provisioning_reads_nonce_and_key_then_writes_bounded_chunks_after_subscribing() {
    let mut engine = WorkflowEngine::default();
    let (subscribe_request, _) = reach_subscription(
        &mut engine,
        ProvisioningMaterial {
            credential_envelope: Some(envelope()),
            api_endpoint: vec![2],
            device_token: vec![],
            mtu: 185,
        },
    );

    let first_chunk = engine
        .dispatch(host(
            subscribe_request,
            HostEventKind::Ble(BleEvent::Subscribed {
                characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
            }),
        ))
        .unwrap();
    let first_chunk_request = request_id(
        &first_chunk,
        |effect| matches!(effect, Effect::Ble(BleEffect::Write { characteristic_uuid, payload, .. }) if characteristic_uuid == CHAR_CREDENTIAL_ENVELOPE && payload[..2] == [0, 2] && payload[2..] == envelope()[..178]),
    );
    let second_chunk = engine
        .dispatch(host(
            first_chunk_request,
            HostEventKind::Ble(BleEvent::WriteCompleted),
        ))
        .unwrap();
    let second_chunk_request = request_id(
        &second_chunk,
        |effect| matches!(effect, Effect::Ble(BleEffect::Write { characteristic_uuid, payload, .. }) if characteristic_uuid == CHAR_CREDENTIAL_ENVELOPE && payload[..2] == [1, 2] && payload[2..] == envelope()[178..]),
    );
    let waiting = engine
        .dispatch(host(
            second_chunk_request,
            HostEventKind::Ble(BleEvent::WriteCompleted),
        ))
        .unwrap();
    assert!(waiting.is_empty());

    let completed = engine
        .dispatch(host(
            subscribe_request,
            HostEventKind::Ble(BleEvent::Notification {
                characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
                value: vec![0],
            }),
        ))
        .unwrap();
    assert!(completed.iter().any(|request| matches!(
        request.effect,
        Effect::Notify(
            bota_device_sdk_core::engine::WorkflowNotification::Completed {
                operation: Operation::Provision
            }
        )
    )));
    assert_eq!(
        engine.status(),
        &WorkflowStatus::Completed {
            operation: Operation::Provision
        }
    );
}

#[test]
fn provisioning_rejects_oversized_plaintext_before_any_material_write() {
    let mut engine = WorkflowEngine::default();
    let (material_request, _) = reach_material_request(&mut engine);
    let failed = engine
        .dispatch(host(
            material_request,
            HostEventKind::ProvisioningMaterialPrepared {
                material: ProvisioningMaterial {
                    credential_envelope: None,
                    api_endpoint: vec![2],
                    device_token: vec![0x55; 256],
                    mtu: 8,
                },
            },
        ))
        .unwrap();

    assert!(
        !failed
            .iter()
            .any(|request| matches!(request.effect, Effect::Ble(BleEffect::Write { .. })))
    );
    assert!(matches!(
        engine.status(),
        WorkflowStatus::Failed { error } if error.code == ErrorCode::InvalidInput
    ));
}

#[test]
fn provisioning_disconnect_fails_without_exposing_material_in_notifications() {
    let mut engine = WorkflowEngine::default();
    let mut secret = envelope();
    secret[8..25].copy_from_slice(b"dtok_secret_value");
    let (subscribe_request, effects) = reach_subscription(
        &mut engine,
        ProvisioningMaterial {
            credential_envelope: Some(secret.clone()),
            api_endpoint: vec![1],
            device_token: vec![],
            mtu: 185,
        },
    );
    let serialized_notifications = serde_json::to_string(
        &effects
            .iter()
            .filter(|request| matches!(request.effect, Effect::Notify(_)))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    assert!(!serialized_notifications.contains("dtok_secret_value"));
    assert!(!serialized_notifications.contains("bind-attempt-1"));

    let failed = engine
        .dispatch(host(
            subscribe_request,
            HostEventKind::Ble(BleEvent::Disconnected {
                peripheral_id: "connected-device".into(),
                reason_code: None,
            }),
        ))
        .unwrap();
    assert!(failed.iter().any(|request| matches!(
        &request.effect,
        Effect::Notify(bota_device_sdk_core::engine::WorkflowNotification::Failed { error })
            if error.code == ErrorCode::NotConnected
    )));
}

#[test]
fn provisioning_disconnect_releases_owner_for_a_fresh_retry() {
    let mut engine = WorkflowEngine::default();
    let started = engine
        .start(command(), &capabilities(), CANCELLATION)
        .unwrap();
    let nonce_request = request_id(&started, |effect| {
        matches!(effect, Effect::Ble(BleEffect::Read { .. }))
    });
    engine
        .dispatch(host(
            nonce_request,
            HostEventKind::Ble(BleEvent::Disconnected {
                peripheral_id: "connected-device".into(),
                reason_code: None,
            }),
        ))
        .unwrap();

    let retry = engine
        .start(command(), &capabilities(), CANCELLATION)
        .unwrap();
    assert!(
        retry
            .iter()
            .any(|request| matches!(request.effect, Effect::Ble(BleEffect::Read { .. })))
    );
    assert!(matches!(engine.status(), WorkflowStatus::Running { .. }));
}

#[test]
fn encrypted_token_uses_dedicated_characteristic_without_plaintext_fallback() {
    use bota_device_sdk_core::generated::protocol::{
        CHAR_CREDENTIAL_ENVELOPE, SERVICE_BOTA_CREDENTIAL,
    };
    let mut envelope = vec![0; 230];
    envelope[..8].copy_from_slice(b"BOTATOK1");
    let mut engine = WorkflowEngine::default();
    let (subscription, _) = reach_subscription(
        &mut engine,
        ProvisioningMaterial {
            api_endpoint: vec![0],
            device_token: vec![],
            credential_envelope: Some(envelope),
            mtu: 23,
        },
    );
    let effects = engine
        .dispatch(host(
            subscription,
            HostEventKind::Ble(BleEvent::Subscribed {
                characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
            }),
        ))
        .unwrap();
    assert!(effects.iter().any(|e| matches!(&e.effect, Effect::Ble(BleEffect::Write {service_uuid, characteristic_uuid, payload, ..})
        if service_uuid == SERVICE_BOTA_CREDENTIAL && characteristic_uuid == CHAR_CREDENTIAL_ENVELOPE && payload[0] == 0 && payload[1] == 15)));
    assert!(!effects.iter().any(|e| matches!(&e.effect, Effect::Ble(BleEffect::Write {characteristic_uuid, ..}) if characteristic_uuid == CHAR_DEVICE_TOKEN)));
}

#[test]
fn mixed_material_is_rejected_before_subscribing_or_writing() {
    let mut engine = WorkflowEngine::default();
    let (request, _) = reach_material_request(&mut engine);
    let effects = engine
        .dispatch(host(
            request,
            HostEventKind::ProvisioningMaterialPrepared {
                material: ProvisioningMaterial {
                    api_endpoint: vec![0],
                    device_token: b"dtok_legacy".to_vec(),
                    credential_envelope: Some(envelope()),
                    mtu: 185,
                },
            },
        ))
        .unwrap();
    assert!(
        matches!(engine.status(), WorkflowStatus::Failed { error } if error.code == ErrorCode::InvalidInput)
    );
    assert!(!effects.iter().any(|e| matches!(
        e.effect,
        Effect::Ble(BleEffect::Write { .. } | BleEffect::Subscribe { .. })
    )));
}

#[test]
fn plaintext_token_is_rejected_before_any_credential_write() {
    let mut engine = WorkflowEngine::default();
    let (request, _) = reach_material_request(&mut engine);
    let effects = engine
        .dispatch(host(
            request,
            HostEventKind::ProvisioningMaterialPrepared {
                material: ProvisioningMaterial {
                    api_endpoint: vec![0],
                    device_token: b"dtok_legacy".to_vec(),
                    credential_envelope: None,
                    mtu: 23,
                },
            },
        ))
        .unwrap();
    assert!(
        !effects
            .iter()
            .any(|e| matches!(&e.effect, Effect::Ble(BleEffect::Write { .. })))
    );
    assert!(matches!(engine.status(), WorkflowStatus::Failed { .. }));
}

#[test]
fn encrypted_binding_never_writes_the_legacy_selector_or_oversized_values() {
    for mtu in [23, 185, 247, 512, 517] {
        let mut engine = WorkflowEngine::default();
        let mut bytes = envelope();
        bytes.resize(383, 7);
        let (subscription, _) = reach_subscription(
            &mut engine,
            ProvisioningMaterial {
                api_endpoint: vec![1],
                device_token: vec![],
                credential_envelope: Some(bytes.clone()),
                mtu,
            },
        );
        let mut effects = engine
            .dispatch(host(
                subscription,
                HostEventKind::Ble(BleEvent::Subscribed {
                    characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
                }),
            ))
            .unwrap();
        let mut received = Vec::new();
        let capacity = (mtu - 7).min(178);
        let total = bytes.len().div_ceil(capacity);
        for index in 0..total {
            let mut writes = effects.iter().filter_map(|r| match &r.effect {
                Effect::Ble(BleEffect::Write {
                    characteristic_uuid,
                    payload,
                    with_response,
                    ..
                }) => {
                    assert_eq!(characteristic_uuid, CHAR_CREDENTIAL_ENVELOPE);
                    assert!(*with_response);
                    assert!(payload.len() <= capacity + 2);
                    assert_eq!(payload[..2], [index as u8, total as u8]);
                    received.extend_from_slice(&payload[2..]);
                    Some(r.request_id)
                }
                _ => None,
            });
            let id = writes.next().unwrap();
            assert!(writes.next().is_none());
            effects = engine
                .dispatch(host(id, HostEventKind::Ble(BleEvent::WriteCompleted)))
                .unwrap();
        }
        assert_eq!(received, bytes);
        assert!(effects.is_empty());
        let result = |value| {
            host(
                subscription,
                HostEventKind::Ble(BleEvent::Notification {
                    characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
                    value,
                }),
            )
        };
        // A replay of the previous reset receipt on the shared result UUID is not a bind.
        assert!(engine.dispatch(result(vec![0, 10, 0])).unwrap().is_empty());
        assert!(matches!(engine.status(), WorkflowStatus::Running { .. }));
        let done = engine.dispatch(result(vec![0])).unwrap();
        assert!(
            !done
                .iter()
                .any(|r| matches!(&r.effect, Effect::Ble(BleEffect::Write { .. })))
        );
        assert!(matches!(engine.status(), WorkflowStatus::Completed { .. }));
    }
}

#[test]
fn early_success_still_requires_the_last_credential_write_to_succeed() {
    for fail_write in [false, true] {
        let mut engine = WorkflowEngine::default();
        let (subscription, _) = reach_subscription(
            &mut engine,
            ProvisioningMaterial {
                api_endpoint: vec![1],
                device_token: vec![],
                credential_envelope: Some(envelope()),
                mtu: 512,
            },
        );
        let write = |effects: &[EffectRequest]| {
            request_id(effects, |e| {
                matches!(e,
            Effect::Ble(BleEffect::Write {characteristic_uuid, ..}) if characteristic_uuid == CHAR_CREDENTIAL_ENVELOPE)
            })
        };
        let send = |event| host(subscription, HostEventKind::Ble(event));
        let first = engine
            .dispatch(send(BleEvent::Subscribed {
                characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
            }))
            .unwrap();
        let last = engine
            .dispatch(host(
                write(&first),
                HostEventKind::Ble(BleEvent::WriteCompleted),
            ))
            .unwrap();
        engine
            .dispatch(send(BleEvent::Notification {
                characteristic_uuid: CHAR_PROVISIONING_RESULT.into(),
                value: vec![0],
            }))
            .unwrap();
        assert!(matches!(engine.status(), WorkflowStatus::Running { .. }));
        let event = if fail_write {
            BleEvent::Failed {
                platform_code: Some(3),
            }
        } else {
            BleEvent::WriteCompleted
        };
        engine
            .dispatch(host(write(&last), HostEventKind::Ble(event)))
            .unwrap();
        if fail_write {
            assert!(
                matches!(engine.status(), WorkflowStatus::Failed {error} if error.code == ErrorCode::ConnectionFailed)
            );
        } else {
            assert!(matches!(engine.status(), WorkflowStatus::Completed { .. }));
        }
    }
}
