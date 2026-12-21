//! Personal network management on the existing secure provisioning service.
use super::{cursor::Cursor, wifi_provisioning::invalid};
use crate::{error::DeviceSdkError, generated::protocol as p};
use serde::{Deserialize, Serialize};

pub fn saved_wifi_probe() -> [u8; 2] {
    [p::WIFI_SAVED_PROBE, p::WIFI_SAVED_VERSION]
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWifiCapabilities {
    pub list: bool,
    pub forget: bool,
    pub max_forget_ssid_bytes: usize,
}

/// Non-probe scan traffic can arrive while the request is pending.
pub fn saved_wifi_capabilities(bytes: &[u8], capacity: usize) -> Option<SavedWifiCapabilities> {
    if bytes.first() != Some(&p::WIFI_SAVED_CAPABILITY) {
        return None;
    }
    let flags = match bytes {
        [_, p::WIFI_SAVED_VERSION, flags] => *flags,
        _ => 0,
    };
    let list = flags & p::WIFI_SAVED_LIST_FLAG != 0 && capacity >= 30;
    let forget = list && flags & p::WIFI_SAVED_FORGET_FLAG != 0 && capacity >= 40;
    Some(SavedWifiCapabilities {
        list,
        forget,
        max_forget_ssid_bytes: if forget { (capacity - 39).min(32) } else { 0 },
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedWifiTarget {
    pub snapshot_id: String,
    #[serde(rename = "ref")]
    pub reference: u8,
    pub ssid: String,
}

impl SavedWifiTarget {
    pub(super) fn encode(&self) -> Result<Vec<u8>, DeviceSdkError> {
        let id = self.snapshot_id.parse::<u64>().map_err(|_| invalid())?;
        if id == 0
            || id.to_string() != self.snapshot_id
            || self.reference == 0
            || !(1..=32).contains(&self.ssid.len())
            || self.ssid.contains('\0')
        {
            return Err(invalid());
        }
        let mut body = vec![p::WIFI_SAVED_VERSION];
        body.extend_from_slice(&id.to_le_bytes());
        body.extend_from_slice(&[self.reference, self.ssid.len() as u8]);
        body.extend_from_slice(self.ssid.as_bytes());
        Ok(body)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWifiList {
    pub snapshot_id: String,
    pub networks: Vec<SavedWifiNetwork>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWifiNetwork {
    #[serde(rename = "ref")]
    pub reference: u8,
    pub source: &'static str,
    pub is_current: bool,
    pub can_forget: bool,
    pub ssid: String,
}

impl SavedWifiList {
    pub(super) fn decode(bytes: &[u8]) -> Result<Self, DeviceSdkError> {
        let c = Cursor::new(bytes);
        c.require(11)?;
        let snapshot_id = c.u64_le(2)?;
        let count = c.u8(10)? as usize;
        if bytes[0] != 0
            || bytes[1] != p::WIFI_SAVED_VERSION
            || snapshot_id == 0
            || count > p::WIFI_SAVED_MAX_ENTRIES
        {
            return Err(invalid());
        }
        let mut networks = Vec::with_capacity(count);
        let mut seen = [false; 256];
        let mut current = false;
        let mut pos = 11;
        for _ in 0..count {
            let reference = c.u8(pos)?;
            let source = match c.u8(pos + 1)? {
                p::WIFI_SAVED_LOCAL => "personal",
                p::WIFI_SAVED_MANAGED => "managed",
                _ => return Err(invalid()),
            };
            let flags = c.u8(pos + 2)?;
            let length = c.u8(pos + 3)? as usize;
            let is_current = flags & p::WIFI_SAVED_CURRENT != 0;
            if reference == 0
                || seen[reference as usize]
                || (current && is_current)
                || !(1..=32).contains(&length)
                || flags & !(p::WIFI_SAVED_CURRENT | p::WIFI_SAVED_CAN_FORGET) != 0
            {
                return Err(invalid());
            }
            let ssid = std::str::from_utf8(c.slice(pos + 4, length)?).map_err(|_| invalid())?;
            if ssid.contains('\0') {
                return Err(invalid());
            }
            seen[reference as usize] = true;
            current |= is_current;
            networks.push(SavedWifiNetwork {
                reference,
                source,
                is_current,
                can_forget: source == "personal" && flags & p::WIFI_SAVED_CAN_FORGET != 0,
                ssid: ssid.to_owned(),
            });
            pos += 4 + length;
        }
        c.require_exact(pos)?;
        Ok(Self {
            snapshot_id: snapshot_id.to_string(),
            networks,
        })
    }
}

/// Reassemble ciphertext only. Authentication and parsing happen once on completion.
#[derive(Default)]
pub(super) struct SavedWifiFragments {
    data: Vec<u8>,
    total: usize,
}

impl SavedWifiFragments {
    pub(super) fn collect<'a>(
        &'a mut self,
        wire: &'a [u8],
        header: [u8; 12],
    ) -> Result<Option<&'a [u8]>, DeviceSdkError> {
        if !wire.starts_with(&header) {
            if self.total != 0 {
                return Err(invalid());
            }
            return Ok(Some(wire));
        }
        let c = Cursor::new(wire);
        let offset = c.u16_le(12)? as usize;
        let total = c.u16_le(14)? as usize;
        let chunk = c.tail(16)?;
        if !(39..=p::WIFI_SAVED_MAX_FRAME_BYTES).contains(&total)
            || chunk.is_empty()
            || (self.total != 0 && self.total != total)
            || offset != self.data.len()
            || offset + chunk.len() > total
        {
            return Err(invalid());
        }
        self.total = total;
        self.data.extend_from_slice(chunk);
        Ok((self.data.len() == total).then_some(self.data.as_slice()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_names_remain_distinct_and_managed_entries_are_read_only() {
        let mut body = vec![
            0, 1, 1, 2, 3, 4, 5, 6, 7, 8, 2, 1, 1, 3, 1, b'A', 2, 2, 2, 1, b'A',
        ];
        let list = SavedWifiList::decode(&body).unwrap();
        assert_eq!(list.snapshot_id, "578437695752307201");
        assert!(list.networks[0].can_forget);
        assert!(!list.networks[1].can_forget);
        for n in 0..body.len() {
            assert!(SavedWifiList::decode(&body[..n]).is_err());
        }
        for (index, value) in [
            (1, 2),
            (10, 65),
            (11, 0),
            (16, 1),
            (17, 3),
            (18, 3),
            (19, 0),
            (20, 0),
            (20, 255),
        ] {
            let mut bad = body.clone();
            bad[index] = value;
            assert!(SavedWifiList::decode(&bad).is_err());
        }
        body.push(0);
        assert!(SavedWifiList::decode(&body).is_err());
    }

    #[test]
    fn snapshot_and_ssid_round_trip_without_normalization() {
        let mut target = SavedWifiTarget {
            snapshot_id: "578437695752307201".into(),
            reference: 2,
            ssid: "Office".into(),
        };
        assert_eq!(
            target.encode().unwrap(),
            [1, 1, 2, 3, 4, 5, 6, 7, 8, 2, 6, 79, 102, 102, 105, 99, 101]
        );
        target.ssid = " 站 ".into();
        assert_eq!(&target.encode().unwrap()[10..], &[5, 32, 231, 171, 153, 32]);
        for bad in ["0", "01", "18446744073709551616"] {
            target.snapshot_id = bad.into();
            assert!(target.encode().is_err());
        }
    }

    #[test]
    fn probe_is_independent_of_scan_and_mtu_limits_deletion() {
        assert_eq!(saved_wifi_probe(), [2, 1]);
        assert!(saved_wifi_capabilities(&[2, 1, 3], 182).is_none());
        assert!(!saved_wifi_capabilities(&[4, 2, 3], 182).unwrap().list);
        assert!(!saved_wifi_capabilities(&[4, 1, 2], 182).unwrap().forget);
        assert!(!saved_wifi_capabilities(&[4, 1, 3], 39).unwrap().forget);
        assert_eq!(
            saved_wifi_capabilities(&[4, 1, 3], 71)
                .unwrap()
                .max_forget_ssid_bytes,
            32
        );
    }
}
