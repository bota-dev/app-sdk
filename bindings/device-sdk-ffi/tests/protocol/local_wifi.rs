//! The same public FFI and synthetic device drive each route through its
//! distinct durability, authority and shutdown gates.
use super::{BotaDeviceSdkPacketV1, encode, field_id as f, hex, packet_kind, with_engine};
use bota_device_sdk_core::{generated::protocol as wire, protocol::*};

#[derive(Clone, Copy, PartialEq)]
enum Route {
    Preflight,
    Ordinary,
    Marked,
    Handover,
    LostFinish,
    Stop,
    History,
    UnknownHistory,
}

#[test]
fn accepts_one_active_session_and_rejects_reused_grants() {
    exercise(Route::Preflight)
}
#[test]
fn ordinary_keeps_ble_through_eof() {
    exercise(Route::Ordinary)
}
#[test]
fn marker_readback_gates_hotspot_and_audio() {
    exercise(Route::Marked)
}
#[test]
fn lost_takeover_then_cloud_writer_recovery() {
    exercise(Route::Handover)
}
#[test]
fn status_recovers_lost_finish_and_delivers_original_eof() {
    exercise(Route::LostFinish)
}
#[test]
fn lost_stop_only_retries_same_request_after_active() {
    exercise(Route::Stop)
}
#[test]
fn fresh_control_session_can_read_terminal_history() {
    exercise(Route::History)
}
#[test]
fn missing_history_never_synthesizes_evidence() {
    exercise(Route::UnknownHistory)
}

fn exercise(route: Route) {
    let request = |name: &str| {
        BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_LOCAL_WIFI).with_text(f::COMMAND, name)
    };
    let capability = || vec![2, 2, 16, 0, 31, 0, 0, 0, 1, 0, 185, 0, 182, 0, 182, 0];
    let probe = |mtu| {
        request("preflight")
            .with_bytes(f::VALUE, capability())
            .with_u64(f::MTU, mtu)
    };

    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../core/device-sdk-core/tests/fixtures/local-wifi-handover.json"
    ))
    .unwrap();

    // Digest fixtures for [9; 330], [6; 580] and the empty prefix.
    let ciphertext = hex("a9cfeb279c9f2e3a0cf66c768ee03a585af1b427779b6c841169056cd0a1bef2");
    let manifest = hex("6f77ebbab723313b68e226955fb15037ebc73f1cc504a0b8092cfc8c3d7fbc88");
    let scope = |packet: BotaDeviceSdkPacketV1, session, owner| {
        packet
            .with_u64(f::TRANSPORT_SESSION_ID, session)
            .with_bytes(f::UPLOAD_SESSION_UUID, vec![1; 16])
            .with_bytes(f::RECORDING_UUID, vec![2; 16])
            .with_u64(f::RECORDING_GENERATION, 1)
            .with_u64(f::OWNER_REVISION, owner)
            .with_u64(f::CIPHERTEXT_LENGTH, 330)
            .with_u64(f::MANIFEST_LENGTH, 580)
            .with_bytes(f::AUTHORIZATION_SHA256, vec![3; 32])
            .with_bytes(f::CIPHERTEXT_SHA256, ciphertext.clone())
    };
    let begin = |session| {
        scope(
            request("begin")
                .with_bytes(f::VALUE, capability())
                .with_u64(f::MTU, 185)
                .with_text(f::GRANT, fixture["grant_response"]["control"].to_string()),
            session,
            1,
        )
    };
    if route == Route::Preflight {
        return with_engine(|engine, rejected| {
            rejected(probe(184));
            assert_eq!(encode(engine, &probe(185)).field_count, 0);
            assert_eq!(encode(engine, &begin(9)).field_count, 3);
            rejected(begin(9));
            let command = |name| request(name).with_u64(f::WIFI_HANDLE, 1);
            rejected(command("open"));
            rejected(request("query").with_u64(f::WIFI_HANDLE, 2));
            assert_eq!(encode(engine, &command("query")).field_count, 1);
            rejected(command("prepare"));
            rejected(command("off").with_bytes(f::VALUE, vec![0; 16]));
            assert_eq!(encode(engine, &command("close")).field_count, 1);
            encode(engine, &command("cancel"));
            rejected(command("query"));

            rejected(begin(10));
        });
    }
    with_engine(|engine, rejected| {
        // Peer for the public control vector above. Never reuse its key on a device.
        let mut peer = LocalWifiControl::new(
            hex("94f388d06d1e1a123b07d23dbc3441127d25fbb26d4354ccbf1ec62c6308e6c0")
                .try_into()
                .unwrap(),
            hex("a68926b80982f51f18f8c934e5b0c9196173446dae759c9b3312fc3bf99a716b")
                .try_into()
                .unwrap(),
            10,
            true,
        )
        .unwrap();
        let offline = matches!(route, Route::Handover | Route::LostFinish | Route::Stop);
        let ops = &fixture["operations"];
        let grant_id = hex(fixture["grant_response"]["grant_id"].as_str().unwrap());
        let prepared = hex(fixture["prepared_hex"].as_str().unwrap());
        let start = match route {
            Route::History | Route::UnknownHistory => request("history")
                .with_u64(f::TRANSPORT_SESSION_ID, 10)
                .with_text(f::GRANT, fixture["grant_response"]["control"].to_string())
                .with_bytes(f::VALUE, prepared.clone())
                .with_bytes(f::GRANT_ID, grant_id.clone()),
            Route::Marked => begin(10)
                .with_bytes(f::MARKER_CAPABILITY, vec![1])
                .with_bytes(f::MARKER_CONTEXT, vec![7; 32]),
            _ if offline => scope(
                request("begin")
                    .with_u64(f::MTU, 185)
                    .with_bytes(f::VALUE, capability())
                    .with_text(f::GRANT, fixture["grant_response"].to_string())
                    .with_bytes(f::HANDOVER_CAPABILITY, vec![1]),
                10,
                1,
            ),
            _ => begin(10),
        };
        encode(engine, &start);
        let command = |name| request(name).with_u64(f::WIFI_HANDLE, 1);
        let reply = |name, bytes| command(name).with_bytes(f::VALUE, bytes);
        let link = |state, command| {
            vec![
                wire::LOCAL_WIFI_LINK_STATE,
                2,
                0,
                0,
                10,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                state,
                command,
            ]
        };
        encode(engine, &command("query"));
        let off = peer.seal(&link(0, wire::LOCAL_WIFI_LINK_QUERY)).unwrap();
        encode(engine, &reply("off", off.clone()));
        if matches!(route, Route::History | Route::UnknownHistory) {
            rejected(command("prepare"));
            encode(engine, &command("history_query"));
            let mut result = hex(fixture["ble_history_result_hex"].as_str().unwrap());
            result[4..12].copy_from_slice(&10u64.to_le_bytes());
            if route == Route::UnknownHistory {
                result[12..16].copy_from_slice(&[1, 0, 0, 0]);
                result[32..].fill(0);
            }
            assert_eq!(
                encode(
                    engine,
                    &reply("history_result", peer.seal(&result).unwrap())
                )
                .field_count,
                if route == Route::UnknownHistory { 0 } else { 5 }
            );
            rejected(command("history_query"));
            encode(engine, &command("cancel"));
            return;
        }
        encode(engine, &command("prepare"));
        rejected(reply("prepared", off));
        let evidence = |kind| {
            let mut frame = vec![kind, 2, 0, 0, 10, 0, 0, 0, 0, 0, 0, 0];
            frame.extend([1; 16]);
            frame.extend([2; 16]);
            frame.extend(1u32.to_le_bytes());
            frame.extend(1u32.to_le_bytes());
            frame.extend(330u64.to_le_bytes());
            frame.extend(&ciphertext);
            frame.extend(&manifest);
            frame.extend(1u32.to_le_bytes());
            frame
        };
        encode(
            engine,
            &reply(
                "prepared",
                peer.seal(&evidence(wire::LOCAL_WIFI_PREPARED)).unwrap(),
            ),
        );
        for (i, chunk) in [6; 580].chunks(130).enumerate() {
            let frame = encode_encrypted_upload_v2_transfer(
                &EncryptedUploadV2Transfer::ManifestChunk(ManifestChunkV2 {
                    common: CommonHeaderV2 {
                        message_type: wire::ENCRYPTED_UPLOAD_V2_MANIFEST_CHUNK,
                        flags: 0,
                        transport_session_id: 10,
                    },
                    total_manifest_length: 580,
                    chunk_offset: (i * 130) as u16,
                    manifest_sha256: manifest.clone().try_into().unwrap(),
                    chunk,
                }),
            )
            .unwrap();
            encode(engine, &reply("manifest", frame));
        }

        if route == Route::Marked {
            verify_markers(engine, rejected);
        }
        let mut acceptance = serde_json::Value::Null;
        if offline {
            rejected(command("prefix"));
            let register = encode(engine, &command("register"));
            let request: serde_json::Value =
                serde_json::from_slice(&register.data(f::PAYLOAD)).unwrap();
            assert_eq!(register.data(f::VALUE), evidence(wire::LOCAL_WIFI_PREPARED));
            acceptance = serde_json::json!({"identity":request["identity"],"delivery_id":"a".repeat(32),"state":"accepted"});
            let journal = encode(
                engine,
                &reply("accepted", acceptance.to_string().into_bytes()).with_u64(f::TIMESTAMP, 100),
            )
            .data(f::DELIVERY);
            rejected(command("registered").with_bytes(f::DELIVERY, vec![1]));
            rejected(command("prefix"));
            encode(
                engine,
                &command("registered").with_bytes(f::DELIVERY, journal),
            );
        }
        rejected(command("prefix").with_bytes(f::CHECKPOINT, vec![0; 100]));
        encode(engine, &command("prefix"));
        encode(
            engine,
            &command("plan").with_u64(f::OFFSET, 0).with_bytes(
                f::PREFIX_SHA256,
                hex("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            ),
        );
        encode(engine, &command("open"));
        let mut ready = link(2, wire::LOCAL_WIFI_LINK_OPEN);
        ready.extend([2, 36, 0, 192, 168, 4, 1, 187, 1, 60, 0, 0, 0, 4]);
        ready.extend(b"Test");
        ready.push(32);
        ready.extend([b'a'; 32]);
        ready.extend([1; 32]);
        ready.extend([2; 32]);
        assert_eq!(
            encode(engine, &reply("ready", peer.seal(&ready).unwrap())).field_count,
            8
        );
        let response = |status| {
            command("response")
                .with_u64(f::STATUS_CODE, status)
                .with_u64(f::BODY_LENGTH, 330)
                .with_text(
                    f::LOCAL_ETAG,
                    "\"a9cfeb279c9f2e3a0cf66c768ee03a585af1b427779b6c841169056cd0a1bef2\"",
                )
        };

        let post = |name: &str, id: u8| {
            command("post")
                .with_text(f::OPERATION_NAME, name)
                .with_bytes(f::NONCE, vec![id; 16])
        };
        let posted = |name: &str, kind, status| {
            let op = &ops[name];
            let mut frame = hex(op["response_hex"].as_str().unwrap());
            frame[4..12].copy_from_slice(&10u64.to_le_bytes());
            frame[12..16].copy_from_slice(&1u32.to_le_bytes());
            frame[56..].copy_from_slice(&evidence(kind));
            reply("posted", frame)
                .with_u64(f::STATUS_CODE, status)
                .with_u64(f::TIMESTAMP, 150)
        };
        if offline {
            let dispatch = || command("post").with_text(f::OPERATION_NAME, "takeover");
            rejected(response(200));
            let takeover = encode(engine, &dispatch()).data(f::PAYLOAD);
            assert_eq!(takeover, encode(engine, &dispatch()).data(f::PAYLOAD));
            rejected(command("close"));
            rejected(response(200));
            rejected(post("finish", 3));
            encode(engine, &post("status", 2));
            rejected(posted("takeover", wire::LOCAL_WIFI_PREPARED, 200));
            encode(engine, &posted("status", wire::LOCAL_WIFI_PREPARED, 200));
            rejected(dispatch());
            if route == Route::Stop {
                let body = encode(engine, &post("stop", 4)).data(f::PAYLOAD);
                // Lost STOP, then confirmed ACTIVE. Only retry the identical mutation.
                encode(engine, &post("status", 2));
                encode(engine, &posted("status", wire::LOCAL_WIFI_PREPARED, 200));
                rejected(post("stop", 9));
                assert_eq!(encode(engine, &post("stop", 4)).data(f::PAYLOAD), body);
                let stop = encode(engine, &posted("stop", wire::LOCAL_WIFI_PREPARED, 202));
                assert_eq!(stop.field_count, 4);
                rejected(response(200));
                encode(engine, &command("cancel"));
                return;
            }
        }
        rejected(response(302));
        encode(engine, &response(200));
        rejected(command("chunk").with_u64(f::BODY_LENGTH, 331));
        encode(engine, &command("chunk").with_u64(f::BODY_LENGTH, 330));
        encode(
            engine,
            &command("flushed")
                .with_u64(f::OFFSET, 330)
                .with_bytes(f::PREFIX_SHA256, ciphertext.clone()),
        );
        rejected(command("finish"));
        let cp = LocalWifiCheckpoint {
            version: 1,
            upload_session_uuid: [1; 16],
            recording_uuid: [2; 16],
            recording_generation: 1,
            owner_revision: 1,
            ciphertext_length: 330,
            ciphertext_sha256: ciphertext.clone().try_into().unwrap(),
            manifest_sha256: manifest.clone().try_into().unwrap(),
            next_ciphertext_offset: 330,
            prefix_sha256: ciphertext.clone().try_into().unwrap(),
        };
        let bytes = serde_json::to_vec(&cp).unwrap();
        rejected(command("saved").with_bytes(f::CHECKPOINT, [bytes.clone(), vec![b' ']].concat()));
        encode(engine, &command("saved").with_bytes(f::CHECKPOINT, bytes));
        rejected(command("finish"));
        encode(engine, &command("reader_closed"));
        if offline {
            rejected(command("finish"));
            encode(engine, &post("finish", 3));
            let finished = if route == Route::LostFinish {
                encode(engine, &post("status", 6));
                let mut frame = hex(ops["finish"]["response_hex"].as_str().unwrap());
                frame[1] = wire::LOCAL_WIFI_HANDOVER_STATUS;
                frame[4..12].copy_from_slice(&10u64.to_le_bytes());
                frame[12..16].copy_from_slice(&1u32.to_le_bytes());
                frame[32..48].fill(6);
                frame[56..].copy_from_slice(&evidence(wire::LOCAL_WIFI_EOF));
                encode(
                    engine,
                    &reply("posted", frame)
                        .with_u64(f::STATUS_CODE, 200)
                        .with_u64(f::TIMESTAMP, 150),
                )
            } else {
                encode(engine, &posted("finish", wire::LOCAL_WIFI_EOF, 200))
            };
            let d = finished.data(f::DELIVERY);
            assert_eq!(finished.data(f::PAYLOAD), vec![6; 580]);
            encode(engine, &post("close", 5));
            assert_eq!(
                encode(engine, &posted("close", wire::LOCAL_WIFI_EOF, 202)).field_count,
                4
            );
            encode(engine, &command("cancel"));
            let scoped = |name| scope(request(name).with_bytes(f::DELIVERY, d.clone()), 10, 1);
            let action = |wake| {
                scoped("delivery_action")
                    .with_u64(f::TIMESTAMP, 700_000_000)
                    .with_bool(f::WAKE, wake)
            };
            assert_eq!(encode(engine, &action(false)).data(f::RESULT), b"dormant");
            assert_eq!(encode(engine, &action(true)).data(f::RESULT), b"reconcile");
            let verify = |owner, hash| {
                scope(
                    request("delivery_verify").with_bytes(f::DELIVERY, d.clone()),
                    10,
                    owner,
                )
                .with_u64(f::OFFSET, 330)
                .with_bytes(f::PREFIX_SHA256, hash)
            };
            rejected(verify(2, ciphertext.clone()));
            rejected(verify(1, vec![0; 32]));
            assert_eq!(
                encode(engine, &verify(1, ciphertext.clone())).data(f::VALUE),
                evidence(wire::LOCAL_WIFI_EOF)
            );
            let mut status = acceptance;
            status["committed_bytes"] = "330".into();
            let writer = |epoch| {
                scoped("writer")
                    .with_bytes(f::VALUE, status.to_string().into_bytes())
                    .with_bytes(
                        f::WRITER,
                        br#"{"writer_epoch":"3","expires_in_seconds":45}"#.to_vec(),
                    )
                    .with_bytes(
                        f::ACK,
                        serde_json::json!({"writer_epoch":epoch,"previous_offset":"0"})
                            .to_string()
                            .into_bytes(),
                    )
            };
            rejected(writer(2));
            assert_eq!(encode(engine, &writer(3)).field_count, 2);
            encode(
                engine,
                &scoped("progress")
                    .with_u64(f::OFFSET, 330)
                    .with_u64(f::TIMESTAMP, 300),
            );
            status["state"] = "published".into();
            let published = encode(
                engine,
                &scoped("reconcile").with_bytes(f::VALUE, status.to_string().into_bytes()),
            );
            assert_eq!(published.data(f::RESULT), b"pending_confirmation");
            assert_eq!(published.data(f::VALUE), evidence(wire::LOCAL_WIFI_EOF));
            return;
        }
        encode(engine, &command("finish"));
        assert_eq!(
            encode(
                engine,
                &reply("eof", peer.seal(&evidence(wire::LOCAL_WIFI_EOF)).unwrap())
            )
            .field_count,
            6
        );
        encode(engine, &command("close"));
        encode(
            engine,
            &reply(
                "closed",
                peer.seal(&link(0, wire::LOCAL_WIFI_LINK_CLOSE)).unwrap(),
            ),
        );
        encode(engine, &command("cancel"));
    });
}

#[test]
fn local_extensions_require_separate_exact_capabilities_and_a_bound_session() {
    with_engine(|engine, rejected| {
        let request = |name: &str| {
            BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_LOCAL_WIFI).with_text(f::COMMAND, name)
        };
        let base = |name| {
            request(name).with_u64(f::MTU, 185).with_bytes(
                f::VALUE,
                vec![2, 2, 16, 0, 31, 0, 0, 0, 1, 0, 185, 0, 182, 0, 182, 0],
            )
        };
        for capability in [f::MARKER_CAPABILITY, f::HANDOVER_CAPABILITY] {
            assert_eq!(
                encode(engine, &base("preflight").with_bytes(capability, vec![1])).field_count,
                0
            );
            for invalid in [vec![], vec![0], vec![2], vec![1, 0]] {
                rejected(base("preflight").with_bytes(capability, invalid));
            }
        }
        rejected(
            base("preflight")
                .with_bytes(f::MARKER_CAPABILITY, vec![1])
                .with_bytes(f::HANDOVER_CAPABILITY, vec![1]),
        );
        rejected(request("marker_context").with_bytes(f::VALUE, vec![0; 864]));
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../core/device-sdk-core/tests/fixtures/local-wifi-handover.json"
        ))
        .unwrap();
        let begin = || {
            base("begin")
                .with_u64(f::TRANSPORT_SESSION_ID, 7)
                .with_bytes(f::UPLOAD_SESSION_UUID, vec![1; 16])
                .with_bytes(f::RECORDING_UUID, vec![2; 16])
                .with_u64(f::RECORDING_GENERATION, 1)
                .with_u64(f::OWNER_REVISION, 2)
                .with_u64(f::CIPHERTEXT_LENGTH, 330)
                .with_u64(f::MANIFEST_LENGTH, 580)
                .with_bytes(f::AUTHORIZATION_SHA256, vec![3; 32])
                .with_bytes(f::CIPHERTEXT_SHA256, vec![4; 32])
        };
        let pair = || fixture["grant_response"].to_string();
        let control = || fixture["grant_response"]["control"].to_string();
        rejected(begin().with_text(f::GRANT, pair()));
        rejected(
            begin()
                .with_text(f::GRANT, control())
                .with_bytes(f::HANDOVER_CAPABILITY, vec![1]),
        );
        rejected(
            begin()
                .with_text(f::GRANT, control())
                .with_bytes(f::MARKER_CAPABILITY, vec![1]),
        );
        rejected(
            begin()
                .with_text(f::GRANT, control())
                .with_bytes(f::MARKER_CONTEXT, vec![7; 32]),
        );
        assert_eq!(
            encode(
                engine,
                &begin()
                    .with_text(f::GRANT, pair())
                    .with_bytes(f::HANDOVER_CAPABILITY, vec![1])
            )
            .field_count,
            5
        );
        let cmd = |name| request(name).with_u64(f::WIFI_HANDLE, 1);
        rejected(cmd("post").with_text(f::OPERATION_NAME, "takeover"));
        rejected(cmd("register"));
        rejected(cmd("open"));
        encode(engine, &cmd("cancel"));
        rejected(begin().with_text(f::GRANT, control()));
    });
}

fn verify_markers(
    engine: *mut bota_device_sdk_ffi::BotaDeviceSdkEngineV1,
    rejected: &dyn Fn(BotaDeviceSdkPacketV1),
) {
    let command = |name: &str| {
        BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_LOCAL_WIFI)
            .with_text(f::COMMAND, name)
            .with_u64(f::WIFI_HANDLE, 1)
    };
    let reply = |name: &str, bytes| command(name).with_bytes(f::VALUE, bytes);
    for (i, (kind, len, sha)) in [
        (
            wire::RECORDING_MARKER_SEAL,
            200,
            "00c7ba28cc2b84aa9e247dded190e293576b1f81ca413f1cafdfea82f90f858e",
        ),
        (
            wire::RECORDING_MARKER_PAGE,
            402,
            "1418958673bf5ccd851f3a74dafb294b6bbd3bc1682cf6de03d2c31890a9c992",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        rejected(command("prefix"));
        let mut doc = vec![7; len];
        doc[..8].copy_from_slice(wire::RECORDING_MARKER_MAGIC);
        doc[8..10].copy_from_slice(&1u16.to_le_bytes());
        doc[10..12].copy_from_slice(&kind.to_le_bytes());
        doc[12..16].copy_from_slice(&(len as u32).to_le_bytes());
        doc[16..20].copy_from_slice(&(i as u32 + 1).to_le_bytes());
        for (j, chunk) in doc.chunks(122).enumerate() {
            let frame = encode_encrypted_upload_v2_transfer(
                &EncryptedUploadV2Transfer::MarkerChunk(MarkerChunkV2 {
                    common: CommonHeaderV2 {
                        message_type: wire::ENCRYPTED_UPLOAD_V2_MARKER_CHUNK,
                        flags: 0,
                        transport_session_id: 10,
                    },
                    document_index: i as u32,
                    document_count: 2,
                    chunk_offset: (122 * j) as u16,
                    document_length: len as u16,
                    document_sha256: hex(sha).try_into().unwrap(),
                    chunk,
                }),
            )
            .unwrap();
            let output = encode(engine, &reply("marker", frame));
            if (j + 1) * 122 >= len {
                assert_eq!(output.data(f::PAYLOAD), doc);
            } else {
                assert_eq!(output.field_count, 0);
            }
        }
        let save = |data| reply("marker_saved", data).with_u64(f::MARKER_INDEX, i as u64);
        rejected(save(vec![7; len]));
        rejected(command("prefix"));
        encode(engine, &save(doc));
    }
}

#[test]
fn offline_and_paired_receipts_must_match_the_admitted_capture() {
    // Structural fixtures. Only the device verifies signatures.
    let document = |kind: u16, len: usize| {
        let mut doc = vec![7; len];
        doc[..8].copy_from_slice(wire::RECORDING_MARKER_MAGIC);
        doc[8..10].copy_from_slice(&1u16.to_le_bytes());
        doc[10..12].copy_from_slice(&kind.to_le_bytes());
        doc[12..16].copy_from_slice(&(len as u32).to_le_bytes());
        doc
    };
    let mut auth = vec![0; 408];
    auth[..8].copy_from_slice(b"BOTAAUT2");
    auth[8..17].copy_from_slice(&[2, 0, 152, 1, 0, 3, 3, 2, 8]);
    auth[20..31].copy_from_slice(&[32, 0, 1, 0, 3, 0, 1, 0, 1, 0, 1]);
    auth[32] = 1;
    auth[40] = 2;
    auth[88..104].fill(3);
    auth[120..136].fill(4);
    auth[312..344].fill(5);
    let mut receipt = vec![0; 336];
    receipt[..8].copy_from_slice(b"BOTARCPT");
    receipt[8..17].copy_from_slice(&[2, 0, 80, 1, 0, 1, 3, 3, 1]);
    receipt[24] = 2;
    receipt[48..64].fill(3);
    receipt[64..80].fill(4);
    receipt[144..176].fill(5);
    let check = |a: &[u8], r: &[u8]| {
        BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_LOCAL_WIFI)
            .with_text(f::COMMAND, "receipt")
            .with_bytes(f::GRANT, a.to_vec())
            .with_bytes(f::VALUE, r.to_vec())
    };
    with_engine(|engine, rejected| {
        encode(engine, &check(&auth, &receipt));
        auth.resize(584, 0);
        auth.extend(document(wire::RECORDING_MARKER_AUTHORIZATION, 280));
        rejected(check(&auth, &receipt));
        receipt.extend(document(wire::RECORDING_MARKER_COMPLETION, 296));
        rejected(check(&auth[..408], &receipt));
        encode(engine, &check(&auth, &receipt));
        for offset in [0, 8, 10, 13, 14, 15, 16, 24, 48, 64, 144, 346, 368] {
            let mut wrong = receipt.clone();
            wrong[offset] ^= 1;
            rejected(check(&auth, &wrong));
        }
    });
}
