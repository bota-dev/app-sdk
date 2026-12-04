use super::cursor::Cursor;
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    model::RecordingUuid,
};
use serde::Serialize;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingActivity {
    pub version: u8,
    pub state: &'static str,
    pub recording_uuid: Option<String>,
    pub media_duration_ms: u32,
    pub pause_supported: bool,
    pub binding_generation: u32,
    pub revision: u32,
}

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::InvalidInput, Operation::Decode, false)
        .with_detail("invalid recording activity snapshot")
}

/// An unknown version is optional. A malformed negotiated v1 snapshot is an error.
pub fn parse_recording_activity(bytes: &[u8]) -> Result<Option<RecordingActivity>, DeviceSdkError> {
    let cursor = Cursor::new(bytes);
    let version = cursor.u8(0)?;
    if version != 1 {
        return Ok(None);
    }
    cursor.require_exact(32)?;
    let pause_supported = match cursor.u8(1)? {
        0 => false,
        1 => true,
        _ => return Err(invalid()),
    };
    let state = match cursor.u8(2)? {
        0 => "idle",
        1 => "recording",
        2 if pause_supported => "paused",
        _ => return Err(invalid()),
    };
    let id: [u8; 16] = cursor.slice(4, 16)?.try_into().map_err(|_| invalid())?;
    let media_duration_ms = cursor.u32_le(20)?;
    let binding_generation = cursor.u32_le(24)?;
    if cursor.u8(3)? != 0
        || binding_generation == 0
        || (state == "idle") != (id == [0; 16])
        || (state == "idle" && media_duration_ms != 0)
    {
        return Err(invalid());
    }
    Ok(Some(RecordingActivity {
        version,
        state,
        recording_uuid: (state != "idle")
            .then(|| RecordingUuid::from_bytes(id).to_string().replace('-', "")),
        media_duration_ms,
        pause_supported,
        binding_generation,
        revision: cursor.u32_le(28)?,
    }))
}

/// A command result, stale UUID or racing transition cannot confirm activity.
pub fn match_recording_activity(
    bytes: &[u8],
    legacy: &[u8],
) -> Result<Option<RecordingActivity>, DeviceSdkError> {
    let Some(activity) = parse_recording_activity(bytes)? else {
        return Ok(None);
    };
    if legacy.len() != 18 || legacy[0] > 1 || legacy[1] > 1 {
        return Ok(None);
    }
    let snapshot = super::parse_recording_state(legacy)?;
    let uuid = snapshot
        .recording_uuid
        .map(|id| id.to_string().replace('-', ""));
    Ok(
        (snapshot.active == (activity.state != "idle") && uuid == activity.recording_uuid)
            .then_some(activity),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activity_requires_the_current_legacy_session() {
        let mut frame = [0; 32];
        frame[0] = 1;
        frame[1] = 1;
        frame[24] = 9;
        let mut legacy = [0; 18];
        let matched =
            |frame: &[u8], old: &[u8]| match_recording_activity(frame, old).unwrap().is_some();
        assert!(matched(&frame, &legacy));
        assert!(!matched(&frame, &[0; 6]));
        legacy[0] = 2;
        assert!(!matched(&frame, &legacy));
        frame[2] = 2;
        frame[4] = 1;
        assert!(!matched(&frame, &legacy));
        legacy[0] = 1;
        legacy[2] = 1;
        assert!(matched(&frame, &legacy));
        legacy[2] = 2;
        assert!(!matched(&frame, &legacy));
        legacy[0] = 0;
        assert!(!matched(&frame, &legacy));
    }
}
