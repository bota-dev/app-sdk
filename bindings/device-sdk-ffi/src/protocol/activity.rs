//! Native recording reads and command results share the core codecs with JS.
use super::{PacketFields, invalid, to_usize};
use crate::{BotaDeviceSdkPacketV1 as Packet, field_id as f, packet_kind};
use bota_device_sdk_core::{
    error::DeviceSdkError,
    generated::protocol as wire,
    protocol::{
        RecordingFormat, decode_atomic_recording_activity,
        match_recording_activity_with_capability, parse_recording_control_result,
        parse_recording_state, recording_format, recording_format_selection,
        recording_pause_capability,
    },
};
use zeroize::Zeroizing;

pub(super) fn process(fields: &PacketFields<'_>) -> Result<Packet, DeviceSdkError> {
    fields.validate_max_data_len(512)?;
    let mut output = Packet::new(packet_kind::PROTOCOL_RECORDING_ACTIVITY);
    let command = fields.optional_u64(f::COMMAND)?;
    let length = usize::from(wire::RECORDING_GRANT_LENGTH);
    if let Some(grant) = fields.optional_bytes(f::GRANT)? {
        let grant = Zeroizing::new(grant);
        fields.validate_allowed(&[f::GRANT, f::CAPACITY, f::COMMAND])?;
        // A dedicated OTA v4 grant cannot be used as a recording grant.
        let valid = match command {
            None => grant.len() == length,
            Some(6) => grant.len() == 207 && grant[0] == 4,
            _ => false,
        };
        if !valid || to_usize(fields, f::CAPACITY)? < grant.len() {
            return Err(invalid("invalid grant or insufficient write capacity"));
        }
        return Ok(output);
    }
    if let Some(action) = command {
        fields.validate_allowed(&[f::COMMAND, f::VALUE])?;
        if action == 5 {
            output = output
                .with_u64(f::CAPACITY, wire::RECORDING_FORMAT_MIN_MTU.into())
                .with_bytes(f::PAYLOAD, recording_format_selection(true).to_vec());
            if let Some(format) = fields
                .optional_bytes(f::VALUE)?
                .as_deref()
                .and_then(recording_format)
            {
                output = output.with_text(
                    f::RECORDING_PHASE,
                    match format {
                        RecordingFormat::Legacy => "legacy",
                        RecordingFormat::Selectable => "selectable",
                        RecordingFormat::Selected => "selected",
                    },
                );
            }
            return Ok(output);
        }
        return notification(output, action, &fields.required_bytes(f::VALUE)?);
    }
    let Some(before) = fields.optional_bytes(f::VALUE)? else {
        fields.validate_allowed(&[])?;
        return Ok(output.with_u64(f::CAPACITY, length as u64));
    };
    fields.validate_allowed(&[
        f::VALUE,
        f::RECORDING_CAPABILITIES,
        f::CAPACITY,
        f::RECORDING_STATUS,
        f::RECORDING_AFTER,
    ])?;
    let pause = to_usize(fields, f::CAPACITY)? >= length
        && recording_pause_capability(&fields.required_bytes(f::RECORDING_CAPABILITIES)?)
            == Some(true);
    let activity = match (
        fields.optional_bytes(f::RECORDING_STATUS)?,
        fields.optional_bytes(f::RECORDING_AFTER)?,
    ) {
        (Some(status), Some(after)) => {
            match_recording_activity_with_capability(&before, &status, &after, pause)?
        }
        (None, None) => decode_atomic_recording_activity(&before, pause),
        _ => return Err(invalid("incomplete recording read")),
    };
    output = output.with_bool(
        f::PAUSE_SUPPORTED,
        activity.as_ref().is_some_and(|a| a.pause_supported),
    );
    if let Some(activity) = activity {
        output = output.with_text(f::RECORDING_PHASE, activity.state);
        if let Some(id) = activity.recording_uuid {
            output = output.with_text(f::RECORDING_UUID, id);
        }
        if let Some(ms) = activity.media_duration_ms {
            output = output.with_u64(f::DURATION_MS, ms.into());
        }
    }
    Ok(output)
}

fn notification(output: Packet, action: u64, value: &[u8]) -> Result<Packet, DeviceSdkError> {
    match action {
        3 | 4 => {
            let [active @ (0 | 1), 0, 0, 0, 0, code] = value else {
                return Ok(output);
            };
            if *code == 0 && *active != 1 {
                return Err(invalid("inactive recording transition result"));
            }
        }
        1 | 2 => {
            if matches!(value.len(), 22 | 23) {
                return Ok(output);
            }
            if value.len() == 6 {
                // These results have no command ID. Ignore a stale success for
                // the opposite transition, but surface an explicit rejection.
                let [active @ (0 | 1), 0, 0, 0, 0, code] = value else {
                    return Ok(output);
                };
                if *code == 0 && (*active == 1) != (action == 1) {
                    return Ok(output);
                }
            }
            if value.len() == 18 {
                let state = parse_recording_state(value)?;
                if value[0] <= 1 && state.active != (action == 1) {
                    return Ok(output);
                }
            }
        }
        _ => return Err(invalid("unknown recording action")),
    }
    let result = parse_recording_control_result(value)?;
    let output = output.with_bool(f::RECORDING_SUCCESS, result.success);
    Ok(match result.error {
        Some(error) => output.with_text(f::ERROR_DETAIL, error.as_str()),
        None => output,
    })
}
