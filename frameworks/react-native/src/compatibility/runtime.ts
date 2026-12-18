import type { ConnectedDevice } from '../models/Device';
import type { BotaDeviceSDKClient } from '../client';

/** Only an approved transient recovery lost its native backoff service. */
export class BackgroundRetryUnavailable extends Error {}

/** The generated mobile runtime alone supplies same-manager system reconnection. */
export interface BackgroundBleOwner {
  connect(serial: string, id: string, signal: AbortSignal): Promise<ConnectedDevice>;
  setActive(active: boolean): void;
  canRecover?(): boolean;
  canScan?(): boolean;
  waitForRetry?(error: unknown, attempt: number, signal: AbortSignal, status?: boolean): Promise<void>;
}
export const backgroundBleOwners = new WeakMap<BotaDeviceSDKClient, BackgroundBleOwner>();

export const statusInterruptions = new WeakMap<BotaDeviceSDKClient, Set<(id: string, error: unknown) => void>>();

let defaultClient: BotaDeviceSDKClient | null = null;
let testClient: BotaDeviceSDKClient | null = null;
let constructionClient: BotaDeviceSDKClient | null = null;

type CompatibilityDisconnectionListener = (error?: Error) => void;

const disconnectionListeners = new WeakMap<
  BotaDeviceSDKClient,
  Set<CompatibilityDisconnectionListener>
>();

export const setDefaultCompatibilityClient = (
  client: BotaDeviceSDKClient
): void => {
  defaultClient = client;
};

export const getCompatibilityClient = (): BotaDeviceSDKClient => {
  const client = constructionClient ?? testClient ?? defaultClient;
  if (!client) {
    throw new Error('BotaDeviceSDK compatibility runtime is not initialized');
  }
  return client;
};

/** Constructor-only scope: every manager captures its own client before this returns. */
export const withCompatibilityClient = <T>(client: BotaDeviceSDKClient, construct: () => T): T => {
  const previous = constructionClient;
  constructionClient = client;
  try { return construct(); } finally { constructionClient = previous; }
};

export const setCompatibilityClientForTesting = (
  client: BotaDeviceSDKClient | null
): void => {
  testClient = client;
};

export const subscribeToCompatibilityDisconnections = (
  client: BotaDeviceSDKClient,
  listener: CompatibilityDisconnectionListener
): { remove: () => void } => {
  const listeners = disconnectionListeners.get(client) ?? new Set();
  listeners.add(listener);
  disconnectionListeners.set(client, listeners);
  return {
    remove: () => {
      listeners.delete(listener);
      if (listeners.size === 0) disconnectionListeners.delete(client);
    },
  };
};

export const reportCompatibilityDisconnection = (
  client: BotaDeviceSDKClient,
  error?: Error
): void => {
  for (const listener of disconnectionListeners.get(client) ?? []) {
    listener(error);
  }
};
