use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol,
    model::RecordingUuid,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RecordingState {
    pub active: bool,
    pub initiated_remotely: bool,
    pub recording_uuid: Option<RecordingUuid>,
    pub media_duration_ms: Option<u32>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RecordingControlResult {
    pub success: bool,
    pub error: Option<RecordingControlError>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RecordingControlError {
    AlreadyRecording,
    NotRecording,
    InvalidGrant,
    GrantExpired,
    InvalidState,
    InvalidResponse,
    UnknownError,
    LowBattery,
    StorageFull,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RecordingControlCommand {
    Start,
    Stop,
    Pause,
    Resume,
}

pub const fn encode_recording_control_command(command: RecordingControlCommand) -> [u8; 1] {
    [match command {
        RecordingControlCommand::Start => protocol::RECORDING_CMD_GRANT_START,
        RecordingControlCommand::Stop => protocol::RECORDING_CMD_GRANT_STOP,
        RecordingControlCommand::Pause => protocol::RECORDING_CMD_GRANT_PAUSE,
        RecordingControlCommand::Resume => protocol::RECORDING_CMD_GRANT_RESUME,
    }]
}

impl RecordingControlError {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AlreadyRecording => "already_recording",
            Self::NotRecording => "not_recording",
            Self::InvalidGrant => "invalid_grant",
            Self::GrantExpired => "grant_expired",
            Self::InvalidState => "invalid_state",
            Self::InvalidResponse => "invalid_response",
            Self::UnknownError => "unknown_error",
            Self::LowBattery => "low_battery",
            Self::StorageFull => "storage_full",
        }
    }
}

pub fn parse_recording_state(bytes: &[u8]) -> Result<RecordingState, DeviceSdkError> {
    let active = bytes.first() == Some(&1);
    if bytes.len() == 23
        && (bytes[0] > 1
            || bytes[1] > 1
            || bytes[22] > 1
            || (active && bytes[2..18] == [0; 16])
            || (!active && bytes[2..23] != [0; 21]))
    {
        return Err(
            DeviceSdkError::new(ErrorCode::ProtocolRejected, Operation::Decode, false)
                .with_detail("inconsistent atomic recording snapshot"),
        );
    }
    let initiated_remotely = bytes.get(1) == Some(&1);
    let recording_uuid = if active && bytes.len() >= 18 {
        let mut uuid = [0_u8; 16];
        uuid.copy_from_slice(&bytes[2..18]);
        (uuid != [0; 16]).then(|| RecordingUuid::from_bytes(uuid))
    } else {
        None
    };

    Ok(RecordingState {
        active,
        initiated_remotely,
        recording_uuid,
        media_duration_ms: matches!(bytes.len(), 22 | 23)
            .then(|| u32::from_le_bytes(bytes[18..22].try_into().unwrap())),
    })
}

pub fn parse_recording_control_result(
    bytes: &[u8],
) -> Result<RecordingControlResult, DeviceSdkError> {
    let Some(state) = bytes.first().copied() else {
        return Ok(failure(RecordingControlError::InvalidResponse));
    };
    // The shared characteristic also carries [active, initiator, uuid[16]].
    // Its byte 5 is part of the UUID, never a command-result code.
    if bytes.len() == 18 {
        return Ok(if state <= 1 {
            success()
        } else {
            failure(RecordingControlError::InvalidResponse)
        });
    }
    if bytes.len() > 6 {
        return Ok(failure(RecordingControlError::InvalidResponse));
    }
    // New reasons are only defined in a complete command result, never a legacy state byte.
    let command_result = matches!(bytes, [0 | 1, 0, 0, 0, 0, _]);
    let result = if bytes.len() >= 6 { bytes[5] } else { state };

    Ok(match result {
        protocol::RECORDING_RESULT_SUCCESS => success(),
        protocol::RECORDING_RESULT_ALREADY_RECORDING => {
            failure(RecordingControlError::AlreadyRecording)
        }
        protocol::RECORDING_RESULT_NOT_RECORDING => failure(RecordingControlError::NotRecording),
        protocol::RECORDING_RESULT_INVALID_GRANT => failure(RecordingControlError::InvalidGrant),
        protocol::RECORDING_RESULT_GRANT_EXPIRED => failure(RecordingControlError::GrantExpired),
        protocol::RECORDING_RESULT_INVALID_STATE => failure(RecordingControlError::InvalidState),
        protocol::RECORDING_RESULT_LOW_BATTERY if command_result => {
            failure(RecordingControlError::LowBattery)
        }
        protocol::RECORDING_RESULT_STORAGE_FULL if command_result => {
            failure(RecordingControlError::StorageFull)
        }
        _ if bytes.len() < 6 && state <= 1 => success(),
        _ => failure(RecordingControlError::UnknownError),
    })
}

const fn success() -> RecordingControlResult {
    RecordingControlResult {
        success: true,
        error: None,
    }
}

const fn failure(error: RecordingControlError) -> RecordingControlResult {
    RecordingControlResult {
        success: false,
        error: Some(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_recording_commands_use_the_frozen_firmware_opcodes() {
        assert_eq!(
            encode_recording_control_command(RecordingControlCommand::Start),
            [0x10]
        );
        assert_eq!(
            encode_recording_control_command(RecordingControlCommand::Stop),
            [0x11]
        );
        assert_eq!(
            encode_recording_control_command(RecordingControlCommand::Pause),
            [0x12]
        );
        assert_eq!(
            encode_recording_control_command(RecordingControlCommand::Resume),
            [0x13]
        );
    }

    #[test]
    fn state_uuid_bytes_are_never_interpreted_as_result_codes() {
        for active in [0, 1] {
            for uuid_byte in 0..=255 {
                let mut state = [0x55; 18];
                state[0] = active;
                state[1] = 0;
                state[5] = uuid_byte;
                assert_eq!(parse_recording_control_result(&state).unwrap(), success());
                let mut extended = state.to_vec();
                extended.extend_from_slice(&500_u32.to_le_bytes());
                assert_eq!(
                    parse_recording_control_result(&extended).unwrap(),
                    failure(RecordingControlError::InvalidResponse)
                );
            }
        }
    }

    #[test]
    fn recording_rejections_require_a_six_byte_result() {
        for (code, reason) in [(0x07, "low_battery"), (0x08, "storage_full")] {
            for active in [0, 1] {
                let result = parse_recording_control_result(&[active, 0, 0, 0, 0, code]).unwrap();
                assert!(!result.success);
                assert_eq!(
                    result.error.map(RecordingControlError::as_str),
                    Some(reason)
                );
            }
            for other in [&[code][..], &[2, 0, 0, 0, 0, code], &[0, 1, 0, 0, 0, code]] {
                assert_eq!(
                    parse_recording_control_result(other).unwrap(),
                    failure(RecordingControlError::UnknownError)
                );
            }
        }
    }

    #[test]
    fn result_errors_do_not_fall_back_to_the_activity_flag() {
        for (code, error) in [
            (2, RecordingControlError::AlreadyRecording),
            (3, RecordingControlError::NotRecording),
            (4, RecordingControlError::InvalidGrant),
            (5, RecordingControlError::GrantExpired),
            (6, RecordingControlError::InvalidState),
            (255, RecordingControlError::UnknownError),
        ] {
            assert_eq!(
                parse_recording_control_result(&[0, 0, 0, 0, 0, code]).unwrap(),
                failure(error)
            );
        }
        let mut state = [0; 18];
        state[0] = 2;
        assert_eq!(
            parse_recording_control_result(&state).unwrap(),
            failure(RecordingControlError::InvalidResponse)
        );
    }
}
