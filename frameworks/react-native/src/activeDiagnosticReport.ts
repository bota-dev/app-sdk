import type { Fields } from './jsHost/activeDiagnosticChannel';
import { diagnosticError, fields } from './jsHost/activeDiagnosticChannel';
import type { JsValue } from './jsHost/contracts';

const groupFields = {
  identity:
    'model sku hw_version firmware_version firmware_build_id bootloader_version config_version calibration_version',
  hardware:
    'storage_nominal_gb mic_channels has_vpu has_display has_wrgb has_motor has_mode_switch has_imu has_lte',
  basic: 'device_state flags battery_percent battery_mv is_charging storage_total_mb storage_used_mb',
  activity: 'streaming_mode pending_recordings upload_channel media_duration_ms',
  links: 'connection_type wifi_status lte_status lte_operator signal_link signal_strength_dbm',
  system: 'reset_reason cpu_permille cpu_window_ms heap_free_bytes heap_min_bytes task_health',
  power: 'temp_centi_c current_ma health_percent charger_present charge_phase protection',
  storage: 'media mounted read_only available_bytes reserved_bytes recovery',
  audio: 'mode channels sample_rate_hz encoder buffer_used_permille phase',
  ble: 'advertising connected rssi_dbm att_mtu subscribed',
  wifi: 'sta ap band channel rssi_dbm ip_ready reachability',
  lte: 'modem sim registration data_ready rssi_dbm policy',
  transfer: 'queue_depth oldest_age_ms transport phase attempt retry_in_ms',
  ota: 'phase target_version last_result rollback_reason',
  clock: 'rtc_valid synchronized source last_sync_utc offset_ms',
  security: 'binding identity certificate key_state secure_boot debug_locked',
  io: 'display led motor keys mode_switch imu',
  events: 'events pending_only',
  counters:
    'window_start_ms window_end_ms recording_failures audio_dropped_frames storage_read_failures storage_write_failures disconnects network_failures upload_retries ota_failures',
  milestones: 'recording_seal sync clock_sync ota',
  retention_stats: 'pending_count lost_count truncated oldest_utc',
  last_test: 'has_result run_id at_ms utc overall failed_checks',
};
export const diagnosticGroups = Object.keys(groupFields);
export const diagnosticChecks = [
  'mic_0',
  'mic_1',
  'mic_2',
  'mic_3',
  'mic_4',
  'vpu',
  'record_path',
  'storage_rw',
  'battery',
  'charging',
  'ble_link',
  'wifi_sta_2g4',
  'wifi_sta_5g',
  'wifi_ap',
  'lte',
  'display',
  'led',
  'motor',
  'key',
  'mode_switch',
  'rtc',
  'imu',
  'identity_check',
  'key_check',
];
const scopeStatuses = ['ok', 'partial', 'not_supported', 'unavailable', 'busy', 'denied', 'failed'];
export const checkStatuses = [
  'pending',
  'running',
  'waiting_user',
  'passed',
  'failed',
  'error',
  'not_supported',
  'busy',
  'skipped',
  'inconclusive',
  'cancelled',
  'interrupted',
];
const nested = new Set(
  (
    'index id channel position kind ready status health phase result reason source event_id event_type reason_code ' +
    'subsystem state_before_event boot_id at_ms utc firmware_version firmware_build_id uploaded pending count check_id duration_ms ' +
    'judge name value unit start_ms end_ms recovered last_error'
  ).split(' ')
);
const identifiers = new Set(['boot_id', 'event_id', 'run_id', 'firmware_build_id']);
export const id32 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
export const integer = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= max;
export function token(v: unknown): v is string {
  return typeof v === 'string' && /^[a-z][a-z0-9_.-]{0,45}$/i.test(v);
}

function filtered(v: JsValue, key: string, removed: Set<string>, depth = 0): JsValue | undefined {
  const drop = () => {
    removed.add(key);
    return undefined;
  };
  if (depth > 4) return drop();
  if (typeof v === 'number')
    return Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER ? v : drop();
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (identifiers.has(key)) return /^[0-9a-f]{8,32}$/.test(v) ? v : drop();
    if (key === 'utc' || key.endsWith('_utc'))
      return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v) ? v : drop();
    return /^[a-z0-9][a-z0-9_. -]{0,47}$/i.test(v) && !/\d{12,}|[0-9a-f]{24}/i.test(v) ? v : drop();
  }
  if (Array.isArray(v))
    return v
      .slice(0, 64)
      .map((item) => filtered(item, key, removed, depth + 1))
      .filter((x): x is JsValue => x !== undefined);
  if (!v || typeof v !== 'object') return drop();
  return select(fields(v), nested, removed, depth + 1);
}
const privateFields = new Set(
  'serial serial_number ssid password key token proof imei imsi iccid device_id recording transcript memory raw_log'.split(
    ' '
  )
);
function removedField(key: string, removed: Set<string>) {
  removed.add(privateFields.has(key) ? key : 'unrecognized_field');
}
function select(object: Fields, allowed: Set<string>, removed: Set<string>, depth = 0): Fields {
  const output: Fields = {};
  for (const [key, value] of Object.entries(object)) {
    if (!allowed.has(key)) {
      removedField(key, removed);
      continue;
    }
    const safe = filtered(value, key, removed, depth);
    if (safe !== undefined) output[key] = safe;
  }
  return output;
}
export function safeSnapshotItem(raw: unknown, removed: Set<string>): Fields {
  const item = fields(raw);
  if (
    typeof item.group !== 'string' ||
    !Object.hasOwn(groupFields, item.group) ||
    !scopeStatuses.includes(String(item.status)) ||
    !integer(item.at_ms)
  )
    throw diagnosticError('invalid_snapshot_item');
  const keys = new Set(
    (groupFields[item.group as keyof typeof groupFields] + ' last_error last_error_at_ms').split(' ')
  );
  const { values, missing, ...metadata } = item;
  const result = select(
    metadata,
    new Set(['group', 'at_ms', 'utc', 'status', 'reason', 'age_ms', 'omitted']),
    removed
  );
  if (values !== undefined && (item.status === 'ok' || item.status === 'partial'))
    result.values = select(fields(values), keys, removed);
  if (missing !== undefined) {
    if (!Array.isArray(missing)) throw diagnosticError('invalid_snapshot_item');
    result.missing = missing
      .slice(0, 64)
      .map((entry) => select(fields(entry), new Set(['field', 'reason']), removed));
  }
  return result;
}
export function safeTestResult(raw: unknown, removed: Set<string>): Fields {
  const entry = fields(raw);
  if (
    !diagnosticChecks.includes(String(entry.check_id)) ||
    !checkStatuses.includes(String(entry.status))
  )
    throw diagnosticError('invalid_test_result');
  return select(
    entry,
    new Set(['check_id', 'status', 'judge', 'duration_ms', 'reason', 'measurements', 'steps']),
    removed
  );
}
