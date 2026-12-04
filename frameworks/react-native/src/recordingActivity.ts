import type { NativeConnectedDevice } from './specs/NativeBotaDeviceSDK';

/** A fresh, session-matched report. Pause reporting grants no control authority. */
export type RecordingActivity = {
  version: 1;
  state: 'idle' | 'recording' | 'paused';
  recordingUuid: string | null;
  mediaDurationMs: number;
  pauseSupported: boolean;
  bindingGeneration: number;
  revision: number;
};

export type RecordingActivityListener = (activity: RecordingActivity | null) => void;
export type RecordingActivitySubscription = { remove(): Promise<void> };

export interface RecordingActivityAdapter {
  readRecordingActivity(device: NativeConnectedDevice): Promise<RecordingActivity | null>;
  subscribeToRecordingActivity(device: NativeConnectedDevice, listener: RecordingActivityListener, shouldRefresh?: () => boolean):
    Promise<RecordingActivitySubscription | null>;
}
