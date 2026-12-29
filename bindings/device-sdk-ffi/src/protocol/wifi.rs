//! Native hosts transport signed documents and encrypted frames. Keep the reply
//! key in one engine until the matching operation completes or is cancelled.
use super::{PacketFields, invalid, to_u8, to_usize, unknown_packet};
use crate::{BotaDeviceSdkPacketV1 as Packet, field_id as f, packet_kind as kind};
use bota_device_sdk_core::{
    error::DeviceSdkError,
    generated::protocol as wire,
    protocol::{
        CountryConfigurationDocument, SavedWifiTarget, WifiProvisioning, WifiProvisioningReply,
        saved_wifi_capabilities, saved_wifi_probe, validate_ble_link_security,
        validate_wifi_provisioning_capability, wifi_provisioning_grant_chunks,
        wifi_provisioning_version,
    },
};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

#[derive(Default)]
pub(crate) struct Session {
    pub(super) local: super::local_wifi::Session,
    handle: u64,
    active: Option<WifiProvisioning>,
    consumed: VecDeque<(Instant, u64)>,
}

impl Session {
    pub(crate) fn process(
        &mut self,
        kind: u32,
        fields: &PacketFields<'_>,
    ) -> Result<Packet, DeviceSdkError> {
        // The largest supported value is the 541-byte v3 grant. Cap all
        // borrowed text and binary fields before making any owned copies.
        fields.validate_max_data_len(1024)?;
        let output = Packet::new(kind);
        match kind {
            kind::PROTOCOL_SAVED_WIFI_CAPABILITIES => {
                fields.validate_allowed(&[f::VALUE, f::CAPACITY])?;
                let Some(value) = fields.optional_bytes(f::VALUE)? else {
                    fields.validate_allowed(&[])?;
                    return Ok(output.with_bytes(f::PAYLOAD, saved_wifi_probe().to_vec()));
                };
                Ok(
                    match saved_wifi_capabilities(&value, to_usize(fields, f::CAPACITY)?) {
                        None => output,
                        Some(caps) => output
                            .with_bool(f::WIFI_LIST_SUPPORTED, caps.list)
                            .with_bool(f::WIFI_FORGET_SUPPORTED, caps.forget)
                            .with_u64(f::WIFI_MAX_SSID_BYTES, caps.max_forget_ssid_bytes as u64),
                    },
                )
            }
            kind::PROTOCOL_VALIDATE_LINK_SECURITY => {
                fields.validate_allowed(&[f::VALUE])?;
                validate_ble_link_security(&fields.required_bytes(f::VALUE)?)?;
                Ok(output)
            }
            kind::PROTOCOL_PREPARE_COUNTRY => country(fields, output),
            kind::PROTOCOL_VALIDATE_WIFI_CAPABILITY => {
                fields.validate_allowed(&[f::VALUE])?;
                let version =
                    validate_wifi_provisioning_capability(&fields.required_bytes(f::VALUE)?)?;
                Ok(output.with_u64(f::SUPPORTED_VERSION, version.into()))
            }
            kind::PROTOCOL_BEGIN_SECURE_WIFI => self.begin(fields, output),
            kind::PROTOCOL_FINISH_SECURE_WIFI => {
                fields.validate_allowed(&[f::WIFI_HANDLE, f::VALUE])?;
                if fields.required_u64(f::WIFI_HANDLE)? != self.handle || self.active.is_none() {
                    return Err(invalid("inactive WiFi operation"));
                }
                let bytes = fields.required_bytes(f::VALUE)?;
                // Radio notifications share this characteristic. Only a protected
                // receipt may complete the operation.
                if matches!(
                    bytes.first(),
                    Some(
                        &wire::WIFI_STATUS_IDLE
                            | &wire::WIFI_STATUS_CONNECTING
                            | &wire::WIFI_STATUS_CONNECTED
                            | &wire::WIFI_STATUS_FAILED
                            | &wire::WIFI_STATUS_DISCONNECTED
                    )
                ) {
                    return Ok(output);
                }
                let mut session = self
                    .active
                    .take()
                    .ok_or_else(|| invalid("inactive WiFi operation"))?;
                match session.accept_result(&bytes)? {
                    None => {
                        self.active = Some(session);
                        Ok(output)
                    }
                    Some(WifiProvisioningReply::Status(code)) => {
                        Ok(output.with_u64(f::WIFI_RESULT, code.into()))
                    }
                    Some(WifiProvisioningReply::Saved(list)) => {
                        let mut output = output
                            .with_u64(f::WIFI_RESULT, 0)
                            .with_text(f::WIFI_SNAPSHOT_ID, list.snapshot_id);
                        for network in list.networks {
                            output = output
                                .with_u64(f::WIFI_REFERENCE, network.reference.into())
                                .with_text(f::WIFI_SOURCE, network.source)
                                .with_bool(f::WIFI_IS_CURRENT, network.is_current)
                                .with_bool(f::WIFI_CAN_FORGET, network.can_forget)
                                .with_text(f::WIFI_SSID, network.ssid);
                        }
                        Ok(output)
                    }
                }
            }
            kind::PROTOCOL_CANCEL_SECURE_WIFI => {
                fields.validate_allowed(&[f::WIFI_HANDLE])?;
                if fields.required_u64(f::WIFI_HANDLE)? == self.handle {
                    self.active = None;
                }
                Ok(output)
            }
            _ => Err(unknown_packet(kind)),
        }
    }

    fn begin(
        &mut self,
        fields: &PacketFields<'_>,
        output: Packet,
    ) -> Result<Packet, DeviceSdkError> {
        fields.validate_allowed(&[
            f::GRANT,
            f::KEY,
            f::WIFI_REQUEST_ID,
            f::SUPPORTED_VERSION,
            f::COMMAND,
            f::NONCE,
            f::WIFI_GRANT_NONCE,
            f::SERIAL_NUMBER,
            f::WIFI_GRANT_SERIAL,
            f::BINDING_GENERATION,
            f::WIFI_SSID,
            f::WIFI_PASSWORD,
            f::WIFI_USE_SAVED,
            f::WIFI_REFERENCE,
            f::WIFI_SNAPSHOT_ID,
            f::CAPACITY,
        ])?;
        if self.active.is_some() {
            return Err(invalid("WiFi operation already active"));
        }
        let grant = fields.required_bytes(f::GRANT)?;
        let nonce = fields.required_fixed_bytes::<16>(f::NONCE)?;
        let serial = fields.required_text(f::SERIAL_NUMBER)?;
        let request = fields.required_text(f::WIFI_REQUEST_ID)?;
        let request_id = request
            .parse::<u64>()
            .map_err(|_| invalid("invalid WiFi request ID"))?;
        if request_id.to_string() != request
            || serial.is_empty()
            || serial != fields.required_text(f::WIFI_GRANT_SERIAL)?
            || !(1..=9_007_199_254_740_991).contains(&fields.required_u64(f::BINDING_GENERATION)?)
            || nonce == [0; 16]
            || format!("{:032x}", u128::from_be_bytes(nonce))
                != fields.required_text(f::WIFI_GRANT_NONCE)?
            || wifi_provisioning_version(&grant)? != to_u8(fields, f::SUPPORTED_VERSION)?
        {
            return Err(invalid("WiFi grant does not match this connection"));
        }
        let action = match fields.required_text(f::COMMAND)?.as_str() {
            "set" => wire::WIFI_ACTION_SET,
            "list_saved" => wire::WIFI_ACTION_LIST_SAVED,
            "forget" => wire::WIFI_ACTION_FORGET,
            "disconnect" => wire::WIFI_ACTION_DISCONNECT,
            _ => return Err(invalid("unsupported WiFi action")),
        };
        let capacity = to_usize(fields, f::CAPACITY)?;
        let chunks = wifi_provisioning_grant_chunks(&grant, capacity)?;
        let key = Zeroizing::new(fields.required_bytes(f::KEY)?);
        // An adapter may reconstruct a grant (for example through a Dart channel).
        // Keep only request IDs through the server's 60-second lifetime. Reject
        // excess submissions rather than evicting a still-live ID.
        let now = Instant::now();
        while self
            .consumed
            .front()
            .is_some_and(|(at, _)| now.duration_since(*at) >= Duration::from_secs(60))
        {
            self.consumed.pop_front();
        }
        if self.consumed.len() >= 128 || self.consumed.iter().any(|(_, id)| *id == request_id) {
            return Err(invalid("WiFi requires a fresh grant"));
        }
        let mut session = WifiProvisioning::new(
            key.as_slice()
                .try_into()
                .map_err(|_| invalid("invalid WiFi key length"))?,
            &grant,
            request_id,
            action,
        )?;
        let ssid = Zeroizing::new(fields.required_text(f::WIFI_SSID)?);
        let password = Zeroizing::new(fields.required_text(f::WIFI_PASSWORD)?);
        self.consumed.push_back((now, request_id));
        let saved = fields.required_bool(f::WIFI_USE_SAVED)?;
        if action != wire::WIFI_ACTION_FORGET
            && (fields.optional_text(f::WIFI_SNAPSHOT_ID)?.is_some()
                || fields.optional_u64(f::WIFI_REFERENCE)?.is_some())
        {
            return Err(invalid("unexpected WiFi snapshot"));
        }
        let credentials = if matches!(
            action,
            wire::WIFI_ACTION_FORGET | wire::WIFI_ACTION_LIST_SAVED
        ) {
            if saved || !password.is_empty() {
                return Err(invalid("unexpected WiFi credentials"));
            }
            if action == wire::WIFI_ACTION_FORGET {
                session.seal_management(Some(&SavedWifiTarget {
                    snapshot_id: fields.required_text(f::WIFI_SNAPSHOT_ID)?,
                    reference: to_u8(fields, f::WIFI_REFERENCE)?,
                    ssid: ssid.to_string(),
                }))?
            } else {
                if !ssid.is_empty() {
                    return Err(invalid("unexpected WiFi target"));
                }
                session.seal_management(None)?
            }
        } else if saved {
            if !password.is_empty() {
                return Err(invalid("saved WiFi does not accept a password"));
            }
            session.seal_saved_network(&ssid)?
        } else {
            session.seal_credentials(&ssid, &password)?
        };
        if credentials.len() > capacity {
            return Err(invalid("insufficient WiFi write or receipt capacity"));
        }
        self.handle = self
            .handle
            .checked_add(1)
            .ok_or_else(|| invalid("WiFi handle exhausted"))?;
        self.active = Some(session);
        let mut output = output
            .with_u64(f::WIFI_HANDLE, self.handle)
            .with_bytes(f::PAYLOAD, credentials);
        for chunk in chunks {
            output = output.with_bytes(f::CHUNK, chunk);
        }
        Ok(output)
    }
}

fn country(fields: &PacketFields<'_>, output: Packet) -> Result<Packet, DeviceSdkError> {
    fields.validate_allowed(&[
        f::PAYLOAD,
        f::COUNTRY_DEVICE_ID,
        f::COUNTRY_ALPHA2,
        f::COUNTRY_REVISION,
        f::BINDING_GENERATION,
        f::FIRMWARE_VERSION,
        f::EXPECTED_FIRMWARE_VERSION,
        f::CAPACITY,
    ])?;
    let bytes = fields.required_bytes(f::PAYLOAD)?;
    let document = CountryConfigurationDocument::parse(&bytes)?;
    let firmware = fields.required_text(f::FIRMWARE_VERSION)?;
    if firmware.is_empty()
        || firmware != fields.required_text(f::EXPECTED_FIRMWARE_VERSION)?
        || !(64..=512).contains(&to_usize(fields, f::CAPACITY)?)
        || fields
            .optional_text(f::COUNTRY_DEVICE_ID)?
            .is_some_and(|id| id != document.device_id)
        || document.country_alpha2 != fields.required_text(f::COUNTRY_ALPHA2)?
        || document.country_revision.to_string() != fields.required_text(f::COUNTRY_REVISION)?
        || document.binding_generation != fields.required_u64(f::BINDING_GENERATION)?
    {
        return Err(invalid("country configuration does not match this device"));
    }
    Ok(output.with_bytes(f::VALUE, bytes).with_u64(
        f::BLOB_KIND,
        wire::ENCRYPTED_UPLOAD_V2_BLOB_KIND_COUNTRY_CONFIG.into(),
    ))
}
