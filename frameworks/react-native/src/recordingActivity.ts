import type { NativeConnectedDevice } from './specs/NativeBotaDeviceSDK';

/** A fresh, session-matched report. Each control still requires its own recording grant. */
export type RecordingActivity = {
  state: 'idle' | 'recording' | 'paused';
  recordingUuid: string | null;
  /** Null on 18-byte snapshots. Zero is a valid measured duration. */
  mediaDurationMs: number | null;
  /** This connection supports manual controls and can carry the recording grant. */
  pauseSupported: boolean;
};

export type RecordingTransitionResult =
  | { success: true; activity: RecordingActivity; error?: never }
  | { success: false; error: string; activity?: never };

export type RecordingActivityListener = (activity: RecordingActivity | null) => void;
export type RecordingActivitySubscription = { remove(): Promise<void> };

export interface RecordingActivityAdapter {
  readRecordingActivity(device: NativeConnectedDevice): Promise<RecordingActivity | null>;
  subscribeToRecordingActivity(device: NativeConnectedDevice, listener: RecordingActivityListener, shouldRefresh?: () => boolean):
    Promise<RecordingActivitySubscription | null>;
}
