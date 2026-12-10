use super::{parse_device_status, parse_recording_state};
use crate::{error::DeviceSdkError, generated::protocol, model::DeviceState};
use serde::Serialize;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingActivity {
    pub state: &'static str,
    pub recording_uuid: Option<String>,
    pub media_duration_ms: Option<u32>,
    pub pause_supported: bool,
}

/// Decode the optional read-only recording capabilities characteristic.
pub fn recording_pause_capability(bytes: &[u8]) -> Option<bool> {
    match bytes {
        [protocol::RECORDING_CAPABILITIES_VERSION, flags, ..] => {
            Some(flags & protocol::RECORDING_CAP_PAUSE_RESUME != 0)
        }
        _ => None,
    }
}

pub fn decode_atomic_recording_activity(
    bytes: &[u8],
    pause_supported: bool,
) -> Option<RecordingActivity> {
    if bytes.len() != 23 {
        return None;
    }
    let snapshot = parse_recording_state(bytes).ok()?;
    let state = if !snapshot.active {
        "idle"
    } else if bytes[22] == 1 {
        "paused"
    } else {
        "recording"
    };
    Some(RecordingActivity {
        state,
        recording_uuid: snapshot
            .recording_uuid
            .map(|uuid| uuid.to_string().replace('-', "")),
        media_duration_ms: snapshot.media_duration_ms,
        pause_supported,
    })
}

/// Bracket DEVICE_STATUS with two fresh RECORDING_STATUS reads. A session
/// transition, malformed snapshot or command result is never pause evidence.
pub fn match_recording_activity(
    before: &[u8],
    status: &[u8],
    after: &[u8],
) -> Result<Option<RecordingActivity>, DeviceSdkError> {
    match_recording_activity_with_capability(before, status, after, false)
}

/// Include control support discovered on the same physical connection.
pub fn match_recording_activity_with_capability(
    before: &[u8],
    status: &[u8],
    after: &[u8],
    pause_supported: bool,
) -> Result<Option<RecordingActivity>, DeviceSdkError> {
    if !matches!(before.len(), 18 | 22)
        || before.len() != after.len()
        || before[..18] != after[..18]
        || after[0] > 1
        || after[1] > 1
    {
        return Ok(None);
    }
    let first = parse_recording_state(before)?;
    let last = parse_recording_state(after)?;
    let state = match parse_device_status(status)?.state {
        DeviceState::Paused if last.active && first.media_duration_ms == last.media_duration_ms => {
            "paused"
        }
        DeviceState::Recording if last.active => "recording",
        DeviceState::Paused | DeviceState::Recording | DeviceState::Unknown(_) => return Ok(None),
        _ if !last.active
            && after[2..18] == [0; 16]
            && last.media_duration_ms.unwrap_or(0) == 0 =>
        {
            "idle"
        }
        _ => return Ok(None),
    };
    if last.active != last.recording_uuid.is_some()
        || last.media_duration_ms < first.media_duration_ms
    {
        return Ok(None);
    }
    Ok(Some(RecordingActivity {
        state,
        recording_uuid: last
            .recording_uuid
            .map(|id| id.to_string().replace('-', "")),
        media_duration_ms: last.media_duration_ms,
        pause_supported: after.len() == 22 && pause_supported,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_snapshot_binds_phase_identity_and_duration() {
        let mut frame = [0_u8; 23];
        let idle = decode_atomic_recording_activity(&frame, false).unwrap();
        assert_eq!(idle.state, "idle");
        assert_eq!(idle.recording_uuid, None);
        assert!(!idle.pause_supported);
        for (offset, value) in [(0, 2), (1, 2), (2, 1), (18, 1), (22, 1), (22, 2), (0, 1)] {
            let mut invalid = frame;
            invalid[offset] = value;
            assert!(decode_atomic_recording_activity(&invalid, true).is_none());
        }
        frame[0] = 1;
        frame[1] = 1;
        frame[17] = 0xab;
        frame[18..22].copy_from_slice(&0x12345678_u32.to_le_bytes());
        for (paused, phase) in [(0, "recording"), (1, "paused")] {
            frame[22] = paused;
            let snapshot = decode_atomic_recording_activity(&frame, true).unwrap();
            assert_eq!(snapshot.state, phase);
            assert_eq!(
                snapshot.recording_uuid.as_deref(),
                Some("000000000000000000000000000000ab")
            );
            assert_eq!(snapshot.media_duration_ms, Some(0x12345678));
            assert!(snapshot.pause_supported);
        }
        for len in [6, 18, 22] {
            assert!(decode_atomic_recording_activity(&frame[..len], true).is_none());
        }
    }

    #[test]
    fn direct_upload_and_recording_capabilities_are_independent() {
        for flags in [0, 0x80, 0x90, 0xff] {
            let mut status = [0; 14];
            status[8] = flags;
            let snapshot = [0; 22];
            assert!(
                !match_recording_activity(&snapshot, &status, &snapshot)
                    .unwrap()
                    .unwrap()
                    .pause_supported
            );
            for (wire, expected) in [
                (&[][..], None),
                (&[1][..], None),
                (&[2, 1][..], None),
                (&[1, 0][..], Some(false)),
                (&[1, 2][..], Some(false)),
                (&[1, 1][..], Some(true)),
                (&[1, 3, 0][..], Some(true)),
            ] {
                let capability = recording_pause_capability(wire);
                assert_eq!(capability, expected);
                let activity = match_recording_activity_with_capability(
                    &snapshot,
                    &status,
                    &snapshot,
                    capability.unwrap_or(false),
                )
                .unwrap()
                .unwrap();
                assert_eq!(activity.pause_supported, expected == Some(true));
            }
        }
    }

    #[test]
    fn pause_requires_a_stable_session_and_accepts_unknown_duration() {
        let mut status = [0; 14];
        status[2] = 8;
        let mut frame = [0; 22];
        frame[0] = 1;
        frame[2] = 7;
        frame[18..].copy_from_slice(&1234_u32.to_le_bytes());
        let matched = |a: &[u8], b: &[u8]| match_recording_activity(a, &status, b).unwrap();
        let activity = matched(&frame, &frame).unwrap();
        assert_eq!(activity.state, "paused");
        assert_eq!(activity.media_duration_ms, Some(1234));
        assert_eq!(
            matched(&frame[..18], &frame[..18])
                .unwrap()
                .media_duration_ms,
            None
        );
        for size in [6, 17, 19, 20, 21] {
            assert!(matched(&frame[..size], &frame[..size]).is_none());
        }
        for index in [0, 2, 18] {
            let mut changed = frame;
            changed[index] ^= 1;
            assert!(matched(&frame, &changed).is_none());
        }
        assert!(!activity.pause_supported);
        status[8] = 0xff;
        let supported = |snapshot: &[u8]| {
            match_recording_activity_with_capability(snapshot, &status, snapshot, true)
                .unwrap()
                .unwrap()
                .pause_supported
        };
        assert!(supported(&frame));
        assert!(!supported(&frame[..18]));
        status[2] = 1;
        assert_eq!(
            match_recording_activity(&frame, &status, &frame)
                .unwrap()
                .unwrap()
                .state,
            "recording"
        );
        status[2] = 0;
        assert!(
            match_recording_activity(&frame, &status, &frame)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            match_recording_activity(&[0; 22], &status, &[0; 22])
                .unwrap()
                .unwrap()
                .state,
            "idle"
        );
    }
}
