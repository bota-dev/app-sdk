//! Trial HTTPS marker framing. This receiver cannot authorize a download, publish
//! a recording, or advance the audio receiver. The caller checks the authenticated
//! admission and scope again before each I/O and submits only durable readbacks.

use super::{LocalWifiHttpResponse, LocalWifiPrepare, invalid, p};
use crate::{
    error::DeviceSdkError,
    model::RecordingUuid,
    protocol::{decode_marker_document_header, encode_local_wifi_prepare},
};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const MAX_PAGE: usize = 402;
const MIN_PAGE: usize = p::RECORDING_MARKER_PAGE_OVERHEAD + 1;

/// Encode the explicitly negotiated variant without changing legacy PREPARE.
pub fn encode_local_wifi_marker_prepare(
    prepare: &LocalWifiPrepare,
) -> Result<Vec<u8>, DeviceSdkError> {
    let mut bytes = encode_local_wifi_prepare(prepare)?;
    bytes[0] = p::LOCAL_WIFI_PREPARE_MARKER_HTTPS;
    Ok(bytes)
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct LocalWifiMarkerRequest {
    pub path: String,
    pub offset: u64,
    pub length: u64,
    pub etag: String,
}

impl LocalWifiMarkerRequest {
    fn check(&self, response: &LocalWifiHttpResponse) -> Result<(), DeviceSdkError> {
        let range = (self.offset != 0).then(|| {
            let total = self.offset + self.length;
            format!("bytes {}-{}/{total}", self.offset, total - 1)
        });
        if response.status != if self.offset == 0 { 200 } else { 206 }
            || response.content_length != self.length
            || response.content_range != range
            || response.etag != self.etag
            || response
                .content_encoding
                .as_deref()
                .is_some_and(|s| s != "identity")
        {
            return Err(invalid());
        }
        Ok(())
    }
}

fn etag(hash: &[u8; 32]) -> String {
    format!(
        "\"{}\"",
        hash.iter().map(|b| format!("{b:02x}")).collect::<String>()
    )
}

struct Entry {
    length: usize,
    digest: [u8; 32],
}

fn validate_length(i: usize, length: usize) -> Result<(), DeviceSdkError> {
    if (i == 0 && length != p::RECORDING_MARKER_SEAL_LENGTH)
        || (i != 0 && !(MIN_PAGE..=MAX_PAGE).contains(&length))
    {
        return Err(invalid());
    }
    Ok(())
}

/// One attempt scoped to an authenticated marker descriptor. Rebuild from the
/// accepted descriptor and replay local files after any reader interruption.
pub struct LocalWifiMarkerDownload {
    path: String,
    context: [u8; 32],
    count: usize,
    length: usize,
    index_hash: [u8; 32],
    bundle_hash: [u8; 32],
    entries: Vec<Entry>,
    requests: BTreeSet<[u8; 16]>,
    prefix: usize,
    aggregate: Sha256,
    reading: bool,
}

impl LocalWifiMarkerDownload {
    /// The caller has authenticated both the control event and its registration
    /// against the same kind 5, binding, upload, owner and immutable manifest.
    pub fn new(
        prepare: &LocalWifiPrepare,
        authorized_context: [u8; 32],
        descriptor: &[u8],
    ) -> Result<Self, DeviceSdkError> {
        encode_local_wifi_prepare(prepare)?;
        if descriptor.len() != p::LOCAL_WIFI_MARKER_DESCRIPTOR_BYTES
            || descriptor[..4] != [p::LOCAL_WIFI_MARKER_DESCRIPTOR, p::LOCAL_WIFI_VERSION, 0, 0]
            || descriptor[4..12] != prepare.transport_session_id.to_le_bytes()
            || descriptor[20..52] != authorized_context
            || authorized_context == [0; 32]
        {
            return Err(invalid());
        }
        let count =
            u32::from_le_bytes(descriptor[12..16].try_into().map_err(|_| invalid())?) as usize;
        let length =
            u32::from_le_bytes(descriptor[16..20].try_into().map_err(|_| invalid())?) as usize;
        if !(2..=4097).contains(&count)
            || length < p::RECORDING_MARKER_SEAL_LENGTH + (count - 1) * MIN_PAGE
            || length > p::RECORDING_MARKER_SEAL_LENGTH + (count - 1) * MAX_PAGE
        {
            return Err(invalid());
        }
        let uuid = RecordingUuid::from_bytes(prepare.recording_uuid);
        Ok(Self {
            path: format!(
                "/recordings/{uuid}/{}/markers",
                prepare.recording_generation
            ),
            context: authorized_context,
            count,
            length,
            index_hash: descriptor[52..84].try_into().map_err(|_| invalid())?,
            bundle_hash: descriptor[84..116].try_into().map_err(|_| invalid())?,
            entries: Vec::new(),
            requests: BTreeSet::new(),
            prefix: 0,
            aggregate: Sha256::new(),
            reading: false,
        })
    }

    pub fn index_request(&self) -> LocalWifiMarkerRequest {
        LocalWifiMarkerRequest {
            path: format!("{}/index", self.path),
            offset: 0,
            length: (self.count * p::LOCAL_WIFI_MARKER_INDEX_ENTRY_BYTES) as u64,
            etag: etag(&self.index_hash),
        }
    }

    pub fn index(
        &mut self,
        response: &LocalWifiHttpResponse,
        bytes: &[u8],
    ) -> Result<(), DeviceSdkError> {
        let req = self.index_request();
        req.check(response)?;
        if !self.entries.is_empty()
            || bytes.len() != req.length as usize
            || <[u8; 32]>::from(Sha256::digest(bytes)) != self.index_hash
        {
            return Err(invalid());
        }
        let mut entries = Vec::with_capacity(self.count);
        let mut total = 0;
        let (rows, _) = bytes.as_chunks::<{ p::LOCAL_WIFI_MARKER_INDEX_ENTRY_BYTES }>();
        for (i, row) in rows.iter().enumerate() {
            let length = u32::from_le_bytes(row[..4].try_into().map_err(|_| invalid())?) as usize;
            validate_length(i, length)?;
            total += length;
            entries.push(Entry {
                length,
                digest: row[4..].try_into().map_err(|_| invalid())?,
            });
        }
        if total != self.length {
            return Err(invalid());
        }
        self.entries = entries;
        Ok(())
    }

    pub fn next_request(&self) -> Option<LocalWifiMarkerRequest> {
        if self.entries.is_empty() || self.reading || self.prefix == self.length {
            return None;
        }
        Some(LocalWifiMarkerRequest {
            path: self.path.clone(),
            offset: self.prefix as u64,
            length: (self.length - self.prefix) as u64,
            etag: etag(&self.bundle_hash),
        })
    }

    pub fn response(&mut self, response: &LocalWifiHttpResponse) -> Result<(), DeviceSdkError> {
        self.next_request().ok_or_else(invalid)?.check(response)?;
        self.reading = true;
        Ok(())
    }

    /// Read exactly this many bytes for the next complete document.
    pub fn next_document(&self) -> Option<(usize, usize)> {
        let i = self.requests.len();
        self.entries.get(i).map(|e| (i, e.length))
    }

    /// Replay stored documents in order before opening a new data reader.
    pub fn restore(&mut self, readback: &[u8]) -> Result<(), DeviceSdkError> {
        if self.reading {
            return Err(invalid());
        }
        self.commit_document(readback)
    }

    /// Supply one flushed, read-back document. A failed check never advances M.
    pub fn saved(&mut self, readback: &[u8]) -> Result<(), DeviceSdkError> {
        if !self.reading {
            return Err(invalid());
        }
        self.commit_document(readback)
    }

    /// Verify received bytes before allowing a host to store them.
    pub fn verify_document(&self, bytes: &[u8]) -> Result<[u8; 16], DeviceSdkError> {
        let i = self.requests.len();
        let entry = self.entries.get(i).ok_or_else(invalid)?;
        if bytes.len() != entry.length || <[u8; 32]>::from(Sha256::digest(bytes)) != entry.digest {
            return Err(invalid());
        }
        let header = decode_marker_document_header(bytes, MAX_PAGE as u32)?;
        let expected = if i == 0 {
            p::RECORDING_MARKER_SEAL
        } else {
            p::RECORDING_MARKER_PAGE
        };
        if header.kind != expected
            || header.context_digest != self.context
            || self.requests.contains(&header.request_uuid)
        {
            return Err(invalid());
        }
        Ok(header.request_uuid)
    }

    fn commit_document(&mut self, bytes: &[u8]) -> Result<(), DeviceSdkError> {
        let id = self.verify_document(bytes)?;
        self.requests.insert(id);
        self.aggregate.update(bytes);
        self.prefix += bytes.len();
        Ok(())
    }

    /// Call after the HTTP reader has proven exact EOF. This checks local
    /// evidence only. Device deletion still requires both receipts and CONFIRM.
    pub fn finish(&self) -> Result<(), DeviceSdkError> {
        if self.requests.len() != self.count
            || self.prefix != self.length
            || <[u8; 32]>::from(self.aggregate.clone().finalize()) != self.bundle_hash
        {
            return Err(invalid());
        }
        Ok(())
    }
}

/// Verify a durable snapshot without retaining a separate copy of the HTTPS
/// index. Reconstruct it in order and pin both hashes before cloud delivery.
pub struct LocalWifiMarkerSnapshot {
    reader: LocalWifiMarkerDownload,
    index: Sha256,
}

impl LocalWifiMarkerSnapshot {
    pub fn new(
        prepare: &LocalWifiPrepare,
        authorized_context: [u8; 32],
        descriptor: &[u8],
    ) -> Result<Self, DeviceSdkError> {
        Ok(Self {
            reader: LocalWifiMarkerDownload::new(prepare, authorized_context, descriptor)?,
            index: Sha256::new(),
        })
    }

    pub fn document_limits(&self) -> (usize, usize) {
        (self.reader.count, MAX_PAGE)
    }

    pub fn readback(&mut self, bytes: &[u8]) -> Result<(), DeviceSdkError> {
        let i = self.reader.entries.len();
        if i >= self.reader.count {
            return Err(invalid());
        }
        validate_length(i, bytes.len())?;
        let digest = Sha256::digest(bytes).into();
        self.reader.entries.push(Entry {
            length: bytes.len(),
            digest,
        });
        if let Err(error) = self.reader.restore(bytes) {
            self.reader.entries.pop();
            return Err(error);
        }
        self.index.update((bytes.len() as u32).to_le_bytes());
        self.index.update(digest);
        Ok(())
    }

    pub fn finish(&self) -> Result<(), DeviceSdkError> {
        if <[u8; 32]>::from(self.index.clone().finalize()) != self.reader.index_hash {
            return Err(invalid());
        }
        self.reader.finish()
    }
}
