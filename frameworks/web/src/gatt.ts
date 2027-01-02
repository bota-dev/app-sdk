import { BrowserTransportError } from './transport.ts'
import * as protocol from './protocolIdentifiers.ts'

const BLUETOOTH_BASE_UUID_SUFFIX = '-0000-1000-8000-00805f9b34fb'

export const DEVICE_INFORMATION_SERVICE =
  canonicalGattUuid(protocol.SERVICE_DEVICE_INFO)
export const SERIAL_NUMBER_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_SERIAL_NUMBER)
export const MODEL_NUMBER_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_MODEL_NUMBER)
export const HARDWARE_REVISION_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_HARDWARE_REVISION)
export const FIRMWARE_REVISION_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_FIRMWARE_REVISION)

export const BOTA_CONTROL_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_CONTROL)
export const DEVICE_STATUS_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_DEVICE_STATUS)
export const DEVICE_COMMAND_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_DEVICE_COMMAND)
export const RECORDING_CONTROL_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_RECORDING_CONTROL)
export const RECORDING_STATUS_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_RECORDING_STATUS)
export const BOTA_PROVISIONING_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_PROVISIONING)
export const DEVICE_TOKEN_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_DEVICE_TOKEN)
export const API_ENDPOINT_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_API_ENDPOINT)
export const PROVISIONING_RESULT_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_PROVISIONING_RESULT)
export const DEVICE_SETTINGS_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_DEVICE_SETTINGS)
export const RECORDING_ACCESS_CHALLENGE =
  canonicalGattUuid(protocol.CHAR_RECORDING_ACCESS_CHALLENGE)
export const BOTA_UPLOAD_EXTENSIONS_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_UPLOAD_EXTENSIONS)
export const EXTENDED_UPLOAD_CAPABILITY_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT)
export const BOTA_STORAGE_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_STORAGE)
export const RECORDING_LIST_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_RECORDING_LIST)
export const RECORDING_TRANSFER_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_RECORDING_TRANSFER)
export const TRANSFER_CONTROL_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_TRANSFER_CONTROL)
export const STORAGE_TRANSFER_CAPABILITIES_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2)
export const ENCRYPTED_UPLOAD_V2_CAPABILITY_CHARACTERISTIC =
  STORAGE_TRANSFER_CAPABILITIES_V2_CHARACTERISTIC
export const TRANSFER_SIGNED_BLOB_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_TRANSFER_SIGNED_BLOB_V2)
export const TRANSFER_CONTROL_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_TRANSFER_CONTROL_V2)
export const RECORDING_TRANSFER_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_RECORDING_TRANSFER_V2)
export const TRANSFER_STATUS_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_TRANSFER_STATUS_V2)
export const RECORDING_LIST_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_RECORDING_LIST_V2)
// Released upload-context characteristic, owned by protocol/manifest.
export const UPLOAD_CONTEXT_V2_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_UPLOAD_CONTEXT_V2)
export const BOTA_AUTH_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_AUTH)
export const DEVICE_PUBLIC_KEY_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_PK_D)
export const AUTH_NONCE_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_AUTH_NONCE)
export const BOTA_WIFI_CONFIG_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_WIFI_CONFIG)
export const WIFI_GRANT_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_WIFI_GRANT)
export const WIFI_CREDENTIAL_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_WIFI_CREDENTIAL)
export const WIFI_STATUS_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_WIFI_STATUS)
export const WIFI_SCAN_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_WIFI_SCAN)
export const BOTA_DIAGNOSTICS_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_DIAGNOSTICS)
export const DEVICE_LOG_CONTROL_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_DEVICE_LOG_CONTROL)
export const DEVICE_LOG_DATA_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_DEVICE_LOG_DATA)
// Read-only identity alias from protocol/manifest/device-protocol.yaml.
export const BOTA_IDENTITY_SERVICE =
  canonicalGattUuid(protocol.SERVICE_BOTA_IDENTITY)
export const BOTA_SERIAL_NUMBER_CHARACTERISTIC =
  canonicalGattUuid(protocol.CHAR_BOTA_SERIAL_NUMBER)

export const FOREGROUND_GATT_SERVICES = Object.freeze([
  DEVICE_INFORMATION_SERVICE,
  BOTA_CONTROL_SERVICE,
  BOTA_PROVISIONING_SERVICE,
  canonicalGattUuid(protocol.SERVICE_BOTA_CREDENTIAL),
  BOTA_STORAGE_SERVICE,
  BOTA_UPLOAD_EXTENSIONS_SERVICE,
  BOTA_AUTH_SERVICE,
  BOTA_WIFI_CONFIG_SERVICE,
  BOTA_DIAGNOSTICS_SERVICE,
  BOTA_IDENTITY_SERVICE,
] as const)

export function canonicalGattUuid(uuid: string): string {
  const normalized = uuid.toLowerCase()
  if (/^[0-9a-f]{4}$/.test(normalized)) {
    return `0000${normalized}${BLUETOOTH_BASE_UUID_SUFFIX}`
  }
  if (/^[0-9a-f]{8}$/.test(normalized)) {
    return `${normalized}${BLUETOOTH_BASE_UUID_SUFFIX}`
  }
  return normalized
}

/** Fall back only when the optional extension is absent. Decode the chosen
 * snapshot unchanged so the provider and device bind the same capability hash. */
export async function readUploadCapability(
  read: (service: string, characteristic: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  try {
    return await read(BOTA_UPLOAD_EXTENSIONS_SERVICE, EXTENDED_UPLOAD_CAPABILITY_CHARACTERISTIC)
  } catch (error) {
    if (!(error instanceof BrowserTransportError && error.code === 'characteristic_not_found')) throw error
  }
  return read(BOTA_STORAGE_SERVICE, ENCRYPTED_UPLOAD_V2_CAPABILITY_CHARACTERISTIC)
}
