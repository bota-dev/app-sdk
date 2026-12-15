//! Verify each RC1 action against a new owner session. A missing submit reply
//! must fence the exact old credential until a fresh, signed query succeeds.
use super::*;
use bota_device_sdk_core::protocol::local_mode::{
    RetirementAction, RetirementCommands, RetirementStatus,
};

const RECEIPTS: &str = include_str!("../../../../protocol/vectors/local-mode-v1/retirement.json");
const OPS: RetirementCommands = RetirementCommands {
    submit: 0x54,
    query: 0x55,
    capability: 0x10,
};

fn message(queue: &mut VecDeque<Step>, value: &Value, step: fn(Vec<u8>) -> Step) {
    let wire = bytes(value);
    for (index, chunk) in wire.chunks(16).enumerate() {
        let mut att = ((index * 16) as u16).to_le_bytes().to_vec();
        att.extend((wire.len() as u16).to_le_bytes());
        att.extend(chunk);
        queue.push_back(step(att));
    }
}

enum Request<'a> {
    Submit { lost: bool },
    Recover(&'a Value),
}

fn run(
    slot: &mut Slot,
    case: &Value,
    request: Request<'_>,
) -> Result<RetirementStatus, DeviceSdkError> {
    let mut v: Value = serde_json::from_str(VECTORS).unwrap();
    let signed: Value = serde_json::from_str(SIGNED).unwrap();
    let auth = &case["auth"];
    v["occupied"] = auth["discovery"].clone();
    let serial = v["serial"].as_str().unwrap();
    let policy = FactoryPolicy {
        roots: &[bytes(&signed["rootDer"])],
        revoked_sha256: &[],
        trusted_time_unix_seconds: v["trustedTime"].as_u64().unwrap(),
        expected_sku: v["sku"].as_str().unwrap(),
        signing_purpose: DEVICE_IDENTITY_SIGNING_OID,
    };
    let mut queue = VecDeque::new();
    for frame in ["cert", "certReply"] {
        queue.extend(fragments(&v["frames"][frame]));
    }
    match request {
        Request::Submit { lost } => {
            queue.push_back(Step::Random(bytes(&auth["clientNonce"])));
            for (outgoing, incoming) in [
                ("begin", "deviceProof"),
                ("finish", "success"),
                ("getState", "state"),
                ("refresh", "refreshed"),
            ] {
                message(&mut queue, &auth[outgoing], Step::Write);
                message(&mut queue, &auth[incoming], Step::Indicate);
            }
            if !case["submit"].is_null() {
                queue.push_back(Step::Random(bytes(&case["operation"])));
                queue.push_back(Step::Random(bytes(&case["submitNonce"])));
                message(&mut queue, &case["submit"], Step::Write);
                if lost {
                    queue.push_back(Step::LostReply);
                } else {
                    message(&mut queue, &case["submitReceipt"], Step::Indicate);
                }
            }
        }
        Request::Recover(reply) => {
            queue.push_back(Step::Random(bytes(&case["queryNonce"])));
            message(&mut queue, &case["query"], Step::Write);
            message(&mut queue, reply, Step::Indicate);
        }
    }
    let result = (|| {
        let mut store = InstallationStore::new(slot);
        let mut link = LocalTransport::new(Replay {
            v: &v,
            queue: &mut queue,
            reconnect: true,
            // Even a clean discovery after a lost reply cannot retire a credential.
            occupied: matches!(request, Request::Submit { .. }),
            now: 0,
        });
        match request {
            Request::Submit { .. } => {
                let owner = link.connect(
                    &mut store,
                    &policy,
                    commands(),
                    Intent::Reconnect { serial },
                )?;
                let action = if case["action"] == 1 {
                    RetirementAction::RevokeOnly
                } else {
                    RetirementAction::FactoryReset
                };
                owner.retire(&mut store, OPS, action)
            }
            Request::Recover(_) => {
                link.recover_retirement(&mut store, &policy, commands(), OPS, serial)
            }
        }
    })();
    assert!(
        queue.is_empty(),
        "stopped early at {:?}, result {result:?}",
        queue.front()
    );
    result
}

#[test]
fn marker_capability_cannot_submit_or_fence_the_owner() {
    let cases: Value = serde_json::from_str(RECEIPTS).unwrap();
    let mut slot = Slot::default();
    replay(&mut slot, false, &Value::Null).unwrap();
    let original = slot.0.clone();
    let result = run(
        &mut slot,
        &cases["markerOnly"],
        Request::Submit { lost: false },
    );
    assert_eq!(result.unwrap_err().code, ErrorCode::UnsupportedCapability);
    assert_eq!(slot.0, original);
}

#[test]
fn only_a_signed_receipt_for_the_exact_pending_operation_retires_the_key() {
    let cases: Value = serde_json::from_str(RECEIPTS).unwrap();
    let mut active = Slot::default();
    replay(&mut active, false, &Value::Null).unwrap();
    let old = &active.0.as_ref().unwrap()[50..82];
    for (name, expected) in [
        ("revoke", RetirementStatus::Protected),
        ("reset", RetirementStatus::Erased),
    ] {
        let case = &cases[name];
        let mut direct = Slot(active.0.clone());
        assert_eq!(
            run(&mut direct, case, Request::Submit { lost: false }).unwrap(),
            expected
        );
        let terminal = direct.0.as_ref().unwrap();
        assert_eq!(terminal.len(), 98);
        assert_eq!(terminal[1], if name == "revoke" { 4 } else { 5 });
        assert_eq!(terminal[50..82], bytes(&cases["retiredKeySha256"]));
        assert_eq!(terminal[82..], bytes(&case["operation"]));
        assert!(!terminal.windows(old.len()).any(|w| w == old));

        let mut slot = Slot(active.0.clone());
        let result = run(&mut slot, case, Request::Submit { lost: true });
        assert_eq!(result.unwrap_err().code, ErrorCode::Timeout);
        let pending = slot.0.clone();
        assert_eq!(&pending.as_ref().unwrap()[50..82], old);
        for (fault, reply) in case["failures"].as_object().unwrap() {
            let mut interrupted = Slot(pending.clone());
            assert!(
                run(&mut interrupted, case, Request::Recover(reply)).is_err(),
                "{fault}"
            );
            assert_eq!(interrupted.0, pending, "{fault}");
        }
        assert_eq!(
            run(&mut slot, case, Request::Recover(&case["queryReceipt"])).unwrap(),
            expected
        );
        assert_eq!(slot.0, direct.0);
    }
}
