//! Read-only access probe for the authenticated owner. Reuse the v2 catalog
//! decoder without starting any upload, transfer, receipt or deletion worker.
use super::*;
use crate::{
    generated::protocol as wire,
    protocol::{
        CommonHeaderV2, EncryptedUploadV2Catalog, EncryptedUploadV2CatalogDecoder,
        EncryptedUploadV2Transfer, encode_encrypted_upload_v2_transfer,
    },
};

impl<C: Channel> Authenticated<'_, C> {
    /// Return one complete, authenticated snapshot. No partial entries escape
    /// on timeout, disconnect, bad ordering or a missing or inconsistent END.
    pub fn list_recordings(&mut self) -> Result<EncryptedUploadV2Catalog, DeviceSdkError> {
        let (mut link, mut session) = self.active.take().ok_or_else(invalid)?;
        let list = link.commands.list;
        let event = link.commands.catalog_event;
        let end = self.expires.min(link.after(IO_MS));
        link.check(end)?;
        let mut bytes = [0; 8];
        link.io.fill_random(&mut bytes)?;
        let sid = u64::from_le_bytes(bytes);
        let mut catalog = EncryptedUploadV2CatalogDecoder::default();
        catalog.push(sid, &[])?;
        let body = encode_encrypted_upload_v2_transfer(&EncryptedUploadV2Transfer::MarkedList(
            CommonHeaderV2 {
                message_type: wire::ENCRYPTED_UPLOAD_V2_LIST,
                flags: 0,
                transport_session_id: sid,
            },
        ))?;
        let request = session.seal(list, &body)?;
        let reply = link.raw(&request, 31, end)?;
        match session.open(list, &reply)?.as_slice() {
            [0] => {}
            [status] => return Err(rejected(*status)),
            _ => return Err(invalid()),
        }
        loop {
            let end = link.after(IO_MS);
            link.check(end)?;
            let frame = link.io.receive(
                link.generation,
                end,
                30 + wire::ENCRYPTED_UPLOAD_V2_RECORDING_ENTRY_FIXED_LENGTH,
            )?;
            link.check(end)?;
            let packet = session.open(event, &frame)?;
            // An empty input resets the shared decoder. It is never a wire event.
            if packet.is_empty() {
                return Err(invalid());
            }
            if let Some(result) = catalog.push(sid, &packet)? {
                self.expires = link.after(IDLE_MS);
                self.active = Some((link, session));
                return Ok(result);
            }
        }
    }
}
