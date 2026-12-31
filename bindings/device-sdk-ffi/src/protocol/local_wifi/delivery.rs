use super::*;
use bota_device_sdk_core::{
    protocol::{
        LocalWifiCloudAction, LocalWifiCloudStatus, LocalWifiDelivery, LocalWifiDeliveryAction,
    },
    workflow::EncryptedUploadV2TransferEvidence,
};
use serde_json::Value;

pub(super) fn evidence(output: Packet, e: EncryptedUploadV2TransferEvidence) -> Packet {
    output
        .with_u64(f::CIPHERTEXT_LENGTH, e.ciphertext_length)
        .with_bytes(f::CIPHERTEXT_SHA256, e.ciphertext_sha256.to_vec())
        .with_u64(f::MANIFEST_LENGTH, e.manifest_length.into())
        .with_bytes(f::MANIFEST_SHA256, e.manifest_sha256.to_vec())
        .with_u64(f::BLOCK_COUNT, e.block_count.into())
}
pub(super) fn serialize(d: &LocalWifiDelivery) -> Result<Vec<u8>, DeviceSdkError> {
    serde_json::to_vec(d).map_err(|_| invalid("invalid delivery journal"))
}
fn parse(bytes: &[u8]) -> Result<LocalWifiDelivery, DeviceSdkError> {
    let d = serde_json::from_slice(bytes).map_err(|_| invalid("invalid delivery journal"))?;
    if serialize(&d)? != bytes {
        return Err(invalid("noncanonical delivery journal"));
    }
    Ok(d)
}
impl Transfer {
    pub(super) fn register(
        &mut self,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        let offline = self
            .offline
            .as_mut()
            .ok_or_else(|| invalid("handover required"))?;
        match self.phase {
            Phase::Register => {
                let request = serde_json::to_vec(&self.receiver.delivery_request()?)
                    .map_err(|_| invalid("invalid registration"))?;
                self.phase = Phase::Registering;
                Ok(output
                    .with_bytes(f::PAYLOAD, request)
                    .with_bytes(f::VALUE, self.prepared.clone()))
            }
            Phase::Registering => {
                let acceptance = serde_json::from_slice(&fields.required_bytes(f::VALUE)?)
                    .map_err(|_| invalid("invalid acceptance"))?;
                let mut d = self
                    .receiver
                    .accept_delivery(acceptance, fields.required_u64(f::TIMESTAMP)?)?;
                if let Some(old) = fields.optional_bytes(f::DELIVERY)? {
                    d.restore(&parse(&old)?)?;
                }
                let bytes = serialize(&d)?;
                offline.delivery = Some(d);
                self.phase = Phase::Readback;
                Ok(output.with_bytes(f::DELIVERY, bytes))
            }
            Phase::Readback => {
                let d = offline
                    .delivery
                    .as_ref()
                    .ok_or_else(|| invalid("missing registration"))?;
                if serialize(d)? != fields.required_bytes(f::DELIVERY)? {
                    return Err(invalid("registration readback mismatch"));
                }
                self.phase = Phase::Planning;
                Ok(output)
            }
            _ => Err(invalid("registration out of order")),
        }
    }
}

fn bad_json(_: serde_json::Error) -> DeviceSdkError {
    invalid("invalid cloud delivery snapshot")
}
// The backend can encode u64 fields as decimal strings to preserve precision.
fn cloud(bytes: &[u8]) -> Result<Value, DeviceSdkError> {
    let mut value: Value = serde_json::from_slice(bytes).map_err(bad_json)?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| invalid("expected cloud object"))?;
    for key in ["writer_epoch", "committed_bytes", "previous_offset"] {
        if let Some(slot @ Value::String(_)) = object.get_mut(key) {
            let n = slot
                .as_str()
                .and_then(|s| s.parse::<u64>().ok().filter(|v| v.to_string() == s))
                .ok_or_else(|| invalid("invalid decimal counter"))?;
            *slot = Value::from(n);
        }
    }
    Ok(value)
}
pub(super) fn process(
    command: &str,
    fields: &PacketFields<'_>,
    output: Packet,
) -> Result<Packet, DeviceSdkError> {
    let mut allowed = vec![
        f::COMMAND,
        f::DELIVERY,
        f::TRANSPORT_SESSION_ID,
        f::UPLOAD_SESSION_UUID,
        f::RECORDING_UUID,
        f::RECORDING_GENERATION,
        f::AUTHORIZATION_SHA256,
        f::OWNER_REVISION,
        f::CIPHERTEXT_LENGTH,
        f::CIPHERTEXT_SHA256,
        f::MANIFEST_LENGTH,
    ];
    let extra: &[u32] = match command {
        "delivery_action" => &[f::TIMESTAMP, f::WAKE],
        "delivery_verify" => &[f::OFFSET, f::PREFIX_SHA256],
        "reconcile" => &[f::VALUE],
        "writer" => &[f::VALUE, f::WRITER, f::ACK],
        "progress" => &[f::TIMESTAMP, f::OFFSET],
        _ => return Err(invalid("unknown delivery operation")),
    };
    allowed.extend_from_slice(extra);
    fields.validate_allowed(&allowed)?;
    let config = config(fields)?;
    let mut d = parse(&fields.required_bytes(f::DELIVERY)?)?;
    if !d.matches(&config)
        || fields
            .optional_u64(f::MANIFEST_LENGTH)?
            .is_some_and(|v| v != wire::UPLOAD_MANIFEST_V2_FIXED_LENGTH as u64)
    {
        return Err(invalid("wrong delivery scope"));
    }
    let status = || -> Result<LocalWifiCloudStatus, DeviceSdkError> {
        serde_json::from_value(cloud(&fields.required_bytes(f::VALUE)?)?).map_err(bad_json)
    };
    match command {
        "delivery_action" => {
            use LocalWifiDeliveryAction::*;
            let result = match d.action(
                fields.required_u64(f::TIMESTAMP)?,
                fields.required_bool(f::WAKE)?,
            )? {
                Dormant => "dormant",
                NeedsDevice => "needs_device",
                Reconcile => "reconcile",
            };
            Ok(output.with_text(f::RESULT, result))
        }
        "delivery_verify" => {
            let e = d.verify(&config, &proof(fields)?)?;
            Ok(evidence(output, e)
                .with_bytes(f::VALUE, d.eof.ok_or_else(|| invalid("missing EOF"))?))
        }
        "reconcile" => {
            use LocalWifiCloudAction::*;
            let result = match d.reconcile(&config, &status()?)? {
                NeedsDevice => "needs_device",
                VerifyFile => "verify_file",
                AwaitPublication => "await_publication",
                Stopped => "stopped",
                PendingConfirmation => {
                    let output = output.with_text(f::RESULT, "pending_confirmation");
                    if let Some(eof) = d.eof.as_ref() {
                        // Check recorded EOF against the trusted capture after publication.
                        // No local file is required here. New writes require delivery_verify.
                        let e = d.verify(
                            &config,
                            &LocalWifiFileProof {
                                byte_length: config.ciphertext_length,
                                prefix_sha256: config.ciphertext_sha256,
                            },
                        )?;
                        return Ok(evidence(output, e).with_bytes(f::VALUE, eof.clone()));
                    }
                    return Ok(output);
                }
            };
            Ok(output.with_text(f::RESULT, result))
        }
        "writer" => {
            let writer = serde_json::from_value(cloud(&fields.required_bytes(f::WRITER)?)?)
                .map_err(bad_json)?;
            let ack = fields
                .optional_bytes(f::ACK)?
                .as_deref()
                .map(cloud)
                .transpose()?
                .map(serde_json::from_value)
                .transpose()
                .map_err(bad_json)?;
            let part = d.writer_plan(&status()?, &writer, ack.as_ref())?;
            Ok(output
                .with_u64(f::OFFSET, part.offset)
                .with_u64(f::BODY_LENGTH, part.length.into()))
        }
        "progress" => {
            d.progress(
                fields.required_u64(f::OFFSET)?,
                fields.required_u64(f::TIMESTAMP)?,
            )?;
            Ok(output.with_bytes(f::DELIVERY, serialize(&d)?))
        }
        _ => Err(invalid("invalid delivery operation")),
    }
}
