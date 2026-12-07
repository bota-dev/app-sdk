// Synthetic relay frames. Device verification and recipient decryption use
// the separate cryptographic vectors in protocol/vectors.
pub fn manifests() -> impl Iterator<Item = Vec<u8>> {
    [
        (613u16, [16u16, 1, 3, 2]),
        (645, [17, 2, 3, 2]),
        (692, [0, 0, 0, 3]),
    ]
    .into_iter()
    .map(|(length, suite)| {
        let mut bytes = vec![0; usize::from(length)];
        bytes[..8].copy_from_slice(b"BOTAMNF2");
        bytes[8] = 2;
        bytes[10..12].copy_from_slice(&length.to_le_bytes());
        for (offset, id) in [18, 20, 22, 26].into_iter().zip(suite) {
            bytes[offset..offset + 2].copy_from_slice(&id.to_le_bytes());
        }
        bytes
    })
}
