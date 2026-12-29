use super::*;
use bota_device_sdk_core::protocol::{
    EncryptedUploadV2AuthorizationIdentity, decode_encrypted_upload_v2_authorization_identity,
    decode_encrypted_upload_v2_status, decode_marker_document_header,
};

const MARKED_AUTH_BYTES: usize = 864;

fn authorization(
    bytes: &[u8],
) -> Result<(EncryptedUploadV2AuthorizationIdentity, Option<[u8; 32]>), DeviceSdkError> {
    if !matches!(
        bytes.len(),
        MARKED_AUTH_BYTES | wire::UPLOAD_AUTHORIZATION_V2_FIXED_LENGTH
    ) {
        return Err(invalid("expected a managed local authorization"));
    }
    let auth = decode_encrypted_upload_v2_authorization_identity(
        &bytes[..wire::UPLOAD_AUTHORIZATION_V2_FIXED_LENGTH],
    )?;
    if auth.channels != 8
        || auth.profile != wire::UPLOAD_PROFILE_ENCRYPTED_UPLOAD_V2
        || auth.flags & !wire::ENCRYPTED_UPLOAD_V2_AUTH_KNOWN_MASK != 0
        || auth.flags & wire::ENCRYPTED_UPLOAD_V2_AUTH_GENERIC_TARGET != 0
        || auth.flags & 1 == 0
    {
        return Err(invalid("invalid local authorization"));
    }
    if bytes.len() != MARKED_AUTH_BYTES {
        return Ok((auth, None));
    }
    let length = wire::RECORDING_MARKER_AUTHORIZATION_LENGTH;
    let header = decode_marker_document_header(&bytes[bytes.len() - length..], length as u32)?;
    if header.kind != wire::RECORDING_MARKER_AUTHORIZATION || header.context_digest == [0; 32] {
        return Err(invalid("invalid marker authorization"));
    }
    Ok((auth, Some(header.context_digest)))
}

pub(super) fn context(fields: &PacketFields<'_>, output: Packet) -> Result<Packet, DeviceSdkError> {
    fields.validate_allowed(&[f::COMMAND, f::VALUE])?;
    let (_, context) = authorization(&fields.required_bytes(f::VALUE)?)?;
    Ok(output.with_bytes(
        f::MARKER_CONTEXT,
        context
            .ok_or_else(|| invalid("expected marker context"))?
            .to_vec(),
    ))
}

// Match the managed branch of JS admit_receipt before sending any receipt
// fragments. The device independently verifies signatures and authorization.
pub(super) fn receipt(fields: &PacketFields<'_>, output: Packet) -> Result<Packet, DeviceSdkError> {
    fields.validate_allowed(&[f::COMMAND, f::GRANT, f::VALUE])?;
    let (auth, context) = authorization(&Zeroizing::new(fields.required_bytes(f::GRANT)?))?;
    let receipt = fields.required_bytes(f::VALUE)?;
    let length = wire::COMPLETION_RECEIPT_V2_FIXED_LENGTH;
    let marker_len = wire::RECORDING_MARKER_COMPLETION_LENGTH;
    let expected = if context.is_some() {
        length + marker_len
    } else {
        length
    };
    if receipt.len() != expected {
        return Err(invalid("unexpected local completion bundle"));
    }
    let (audio, marker) = receipt.split_at(length);
    let matches = |offset: usize, value: &[u8]| audio[offset..].starts_with(value);
    if !matches(
        wire::COMPLETION_RECEIPT_V2_MAGIC_OFFSET,
        wire::COMPLETION_RECEIPT_V2_MAGIC,
    ) || !matches(
        wire::COMPLETION_RECEIPT_V2_VERSION_OFFSET,
        &u16::from(wire::ENCRYPTED_UPLOAD_V2_DOCUMENT_VERSION).to_le_bytes(),
    ) || !matches(
        wire::COMPLETION_RECEIPT_V2_TOTAL_LENGTH_OFFSET,
        &(length as u16).to_le_bytes(),
    ) || audio[wire::COMPLETION_RECEIPT_V2_RESULT_OFFSET] != 1
        || audio[wire::COMPLETION_RECEIPT_V2_TRANSPORT_PROFILE_OFFSET] != auth.profile
        || audio[wire::COMPLETION_RECEIPT_V2_STORAGE_FORMAT_OFFSET] != auth.storage_format
        || !matches(
            wire::COMPLETION_RECEIPT_V2_UPLOAD_OWNER_REVISION_OFFSET,
            &auth.owner_revision.to_le_bytes(),
        )
        || !matches(
            wire::COMPLETION_RECEIPT_V2_RECORDING_GENERATION_OFFSET,
            &auth.recording_generation.to_le_bytes(),
        )
        || !matches(
            wire::COMPLETION_RECEIPT_V2_UPLOAD_SESSION_UUID_OFFSET,
            &auth.upload_session_uuid,
        )
        || !matches(
            wire::COMPLETION_RECEIPT_V2_RECORDING_UUID_OFFSET,
            &auth.recording_uuid,
        )
        || !matches(
            wire::COMPLETION_RECEIPT_V2_CIPHERTEXT_SHA256_OFFSET,
            &auth.ciphertext_sha256,
        )
    {
        return Err(invalid("receipt does not match local authorization"));
    }
    if let Some(digest) = context {
        let header = decode_marker_document_header(marker, marker_len as u32)?;
        if header.kind != wire::RECORDING_MARKER_COMPLETION || header.context_digest != digest {
            return Err(invalid("receipt does not match local markers"));
        }
    }
    Ok(output)
}

pub(super) fn terminal(
    fields: &PacketFields<'_>,
    output: Packet,
) -> Result<Packet, DeviceSdkError> {
    fields.validate_allowed(&[
        f::COMMAND,
        f::VALUE,
        f::TRANSPORT_SESSION_ID,
        f::CIPHERTEXT_LENGTH,
    ])?;
    let s = decode_encrypted_upload_v2_status(&fields.required_bytes(f::VALUE)?)?;
    let length = fields.required_u64(f::CIPHERTEXT_LENGTH)?;
    let complete = s.phase == wire::ENCRYPTED_UPLOAD_V2_PHASE_COMPLETE;
    if length == 0
        || s.transport_session_id == 0
        || s.transport_session_id != fields.required_u64(f::TRANSPORT_SESSION_ID)?
        || s.result != 0
        || s.transport_profile != wire::UPLOAD_PROFILE_ENCRYPTED_UPLOAD_V2
        || s.phase == wire::ENCRYPTED_UPLOAD_V2_PHASE_ERROR
        || s.durable_ciphertext_bytes > length
        || (complete && (s.durable_ciphertext_bytes != length || s.progress_percent != 100))
    {
        return Err(invalid("invalid local WiFi completion status"));
    }
    Ok(output.with_bool(f::RESULT, complete))
}

impl Transfer {
    pub(super) fn marker(
        &mut self,
        command: &str,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        let value = fields.required_bytes(f::VALUE)?;
        if command == "marker_saved" {
            let index = to_u32(fields, f::MARKER_INDEX)?;
            let pending = self
                .pending_marker
                .as_ref()
                .ok_or_else(|| invalid("no pending marker"))?;
            if index != pending.document_index || pending.document != value {
                return Err(invalid("marker readback mismatch"));
            }
            let done = self.receiver.marker_saved(index)?;
            self.pending_marker = None;
            if done {
                self.phase = Phase::Planning;
            }
            return Ok(output.with_bool(f::RESULT, done));
        }
        let Some(doc) = self.receiver.marker(&value)? else {
            return Ok(output);
        };
        let output = output
            .with_u64(f::MARKER_INDEX, doc.document_index.into())
            .with_u64(f::MARKER_COUNT, doc.document_count.into())
            .with_bytes(f::MARKER_SHA256, doc.document_sha256.to_vec())
            .with_bytes(f::PAYLOAD, doc.document.clone());
        self.pending_marker = Some(doc);
        Ok(output)
    }
}
