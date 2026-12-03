/** Stable reasons shared by link admission and diagnostic exporters. */
export const bleSecurityCodes = [
  'ble_security_required', 'ble_security_unavailable', 'ble_security_firmware_required',
  'ble_security_timeout', 'ble_security_failed', 'ble_security_cleanup_failed',
  'ble_pairing_busy', 'ble_pairing_failed', 'ble_pairing_rejected', 'ble_permission_required', 'cancelled',
] as const;

export type BleSecurityCode = typeof bleSecurityCodes[number];

export type BleSecurityStep = 'bond' | 'probe_read' | 'proof_validation';
