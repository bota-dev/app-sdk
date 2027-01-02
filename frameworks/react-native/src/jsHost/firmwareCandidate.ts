import { formatAdvertisedMac } from '../deviceModel';
import type { JsHostCandidate } from './contracts';

/** Only narrow a scan. Rust must still read and verify the entire serial over GATT. */
export function classifyFirmwareCandidate(verify: { peripheralId: string; serial: string },
  address: string | undefined, candidate: JsHostCandidate): 'stored_id' | 'bound_address' | 'serial_suffix' | 'rejected' {
  const sameId = candidate.peripheral_id === verify.peripheralId;
  if (address) {
    // A retained OS link lacks an advertisement. Radio callbacks may arrive in
    // fragments, so wait for their address even when the OS ID matches.
    if (candidate.systemConnected && sameId && candidate.advertised_address === null) return 'stored_id';
    return formatAdvertisedMac(candidate.advertised_address) === address ? 'bound_address' : 'rejected';
  }
  if (sameId) return 'stored_id';
  const suffix = candidate.name?.match(/^Bota (?:Note|Pin|Pin Pro|Pin 4G) ([A-Za-z0-9]{4})$/)?.[1];
  return suffix === verify.serial.slice(-4) ? 'serial_suffix' : 'rejected';
}
