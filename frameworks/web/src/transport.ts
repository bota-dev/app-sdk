export interface BrowserDeviceHandle {
  readonly id: string
  readonly name: string | null
  readonly nativeValue?: unknown
}

export interface BrowserNotification {
  characteristicUuid: string
  value: Uint8Array
}

export interface BrowserSubscription {
  remove(): Promise<void>
}

export interface BrowserBluetoothTransport {
  readonly isSupported: boolean
  readonly supportsAuthorizedDevices: boolean
  readonly maximumWriteValueLength: number
  requestDevice(): Promise<BrowserDeviceHandle>
  getAuthorizedDevices(): Promise<BrowserDeviceHandle[]>
  connect(device: BrowserDeviceHandle): Promise<void>
  discoverServices(device: BrowserDeviceHandle): Promise<void>
  read(
    device: BrowserDeviceHandle,
    serviceUuid: string,
    characteristicUuid: string,
  ): Promise<Uint8Array>
  write(
    device: BrowserDeviceHandle,
    serviceUuid: string,
    characteristicUuid: string,
    value: Uint8Array,
    withResponse: boolean,
    signal?: AbortSignal,
  ): Promise<void>
  subscribe(
    device: BrowserDeviceHandle,
    serviceUuid: string,
    characteristicUuid: string,
    listener: (notification: BrowserNotification) => void,
  ): Promise<BrowserSubscription>
  disconnect(device: BrowserDeviceHandle): Promise<void>
  onDisconnected(device: BrowserDeviceHandle, listener: () => void): () => void
}

/** Serialize physical ATT procedures, while notification listeners continue to run. */
export function orderedGattTransport(port: BrowserBluetoothTransport): BrowserBluetoothTransport {
  let generation = 0
  let tail = Promise.resolve()
  function enqueue<T>(body: () => Promise<T>): Promise<T> {
    const next = tail.then(body)
    tail = next.then(() => undefined, () => undefined)
    return next
  }
  function connected<T>(body: () => Promise<T>): Promise<T> {
    const expected = generation
    return enqueue(() => {
      if (expected !== generation) throw new BrowserTransportError('disconnected')
      return body()
    })
  }

  return {
    get isSupported() { return port.isSupported },
    get supportsAuthorizedDevices() { return port.supportsAuthorizedDevices },
    get maximumWriteValueLength() { return port.maximumWriteValueLength },
    requestDevice: () => port.requestDevice(),
    getAuthorizedDevices: () => port.getAuthorizedDevices(),
    connect: device => {
      generation++
      return enqueue(() => port.connect(device))
    },
    disconnect: device => {
      generation++
      return port.disconnect(device)
    },
    onDisconnected: (device, listener) => {
      const observed = generation
      return port.onDisconnected(device, () => {
        if (observed === generation) generation++
        listener()
      })
    },
    discoverServices: device => connected(() => port.discoverServices(device)),
    read: (device, service, characteristic) => connected(() => port.read(device, service, characteristic)),
    write: (device, service, characteristic, bytes, withResponse, signal) =>
      connected(() => {
        signal?.throwIfAborted()
        return port.write(device, service, characteristic, bytes, withResponse, signal)
      }),
    subscribe: (device, service, characteristic, listener) => connected(async () => {
      const subscription = await port.subscribe(device, service, characteristic, listener)
      let removal: Promise<void> | undefined
      return { remove: () => removal ??= enqueue(() => subscription.remove()) }
    }),
  }
}

export type BrowserTransportErrorCode =
  | 'characteristic_not_found'
  | 'disconnected'
  | 'permission_denied'
  | 'picker_cancelled'
  | 'unavailable'

export class BrowserTransportError extends Error {
  readonly code: BrowserTransportErrorCode

  constructor(code: BrowserTransportErrorCode, options: { cause?: unknown } = {}) {
    super(code, { cause: options.cause })
    this.name = 'BrowserTransportError'
    this.code = code
  }
}
