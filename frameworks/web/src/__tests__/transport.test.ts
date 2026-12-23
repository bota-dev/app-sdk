import assert from 'node:assert/strict'
import test from 'node:test'

import {
  detectBrowserCapabilities,
  detectBrowserStorageSupport,
} from '../capabilities.ts'
import {
  BOTA_CONTROL_SERVICE,
  DEVICE_INFORMATION_SERVICE,
  DEVICE_STATUS_CHARACTERISTIC,
  FOREGROUND_GATT_SERVICES,
  BOTA_UPLOAD_EXTENSIONS_SERVICE, BOTA_STORAGE_SERVICE, readUploadCapability,
} from '../gatt.ts'
import {
  BrowserTransportError, orderedGattTransport,
  type BrowserBluetoothTransport,
  type BrowserSubscription,
} from '../transport.ts'
import { FakeBrowserBluetoothTransport } from './fakeBluetooth.ts'
import { deferred } from './fakeProviders.ts'
import { WebBluetoothTransport } from '../webBluetoothTransport.ts'

test('a queued GATT write cannot overtake a read or execute on a replacement connection', async () => {
  const raw = new FakeBrowserBluetoothTransport()
  const port = orderedGattTransport(raw)
  await port.connect(raw.device)
  const unsubscribe = port.onDisconnected(raw.device, () => undefined)
  const held = deferred<void>()
  const entered = deferred<void>()
  raw.readGate = held.promise
  raw.onRead = () => entered.resolve(undefined)
  raw.setRead(BOTA_CONTROL_SERVICE, DEVICE_STATUS_CHARACTERISTIC, Uint8Array.of(1))
  const reading = port.read(raw.device, BOTA_CONTROL_SERVICE, DEVICE_STATUS_CHARACTERISTIC)
  await entered.promise
  const writing = port.write(raw.device, BOTA_CONTROL_SERVICE, DEVICE_STATUS_CHARACTERISTIC, Uint8Array.of(2), true)
  assert.equal(raw.writes.length, 0)
  raw.emitDisconnected()
  const refused = assert.rejects(writing, (e: unknown) => e instanceof BrowserTransportError && e.code === 'disconnected')
  const reconnect = port.connect(raw.device)
  held.resolve(undefined)
  await Promise.all([reading, refused, reconnect])
  assert.equal(raw.writes.length, 0)
  unsubscribe()
  await port.write(raw.device, BOTA_CONTROL_SERVICE, DEVICE_STATUS_CHARACTERISTIC, Uint8Array.of(3), true)
  assert.equal(raw.writes.length, 1)
})

test('missing Web Bluetooth disables only Bluetooth-dependent capabilities', () => {
  const restore = installNavigator({ storage: { getDirectory: async () => ({}) } })
  try {
    const capabilities = detectBrowserCapabilities(
      new WebBluetoothTransport(),
      { indexedDB: true, opfs: true },
    )

    assert.deepEqual(capabilities, {
      bluetooth: false,
      authorizedDeviceReconnect: false,
      durableStorage: true,
      largeRecordingSync: false,
      firmwareUpdate: false,
    })
    assert.equal(Object.isFrozen(capabilities), true)
  } finally {
    restore()
  }
})

test('picker support does not imply authorized-device reconnect support', () => {
  const restore = installNavigator({
    bluetooth: { requestDevice: async () => new FakeDevice('picker') },
  })
  try {
    const transport = new WebBluetoothTransport()
    assert.deepEqual(
      detectBrowserCapabilities(transport, { indexedDB: true, opfs: true }),
      {
        bluetooth: true,
        authorizedDeviceReconnect: false,
        durableStorage: true,
        largeRecordingSync: true,
        firmwareUpdate: false,
      },
    )
  } finally {
    restore()
  }
})

test('IndexedDB and OPFS are each required for durable workflows', () => {
  const transport = capabilityTransport()

  for (const storage of [
    { indexedDB: false, opfs: true },
    { indexedDB: true, opfs: false },
  ]) {
    assert.deepEqual(detectBrowserCapabilities(transport, storage), {
      bluetooth: true,
      authorizedDeviceReconnect: true,
      durableStorage: false,
      largeRecordingSync: false,
      firmwareUpdate: false,
    })
  }
})

test('browser storage detection requires both IndexedDB and OPFS', () => {
  const indexedDBDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  const restoreNavigator = installNavigator({ storage: {} })
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {},
  })

  try {
    assert.deepEqual(detectBrowserStorageSupport(), {
      indexedDB: true,
      opfs: false,
    })
  } finally {
    restoreProperty(globalThis, 'indexedDB', indexedDBDescriptor)
    restoreNavigator()
  }
})

test('picker requests every service used by foreground managers', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })

  try {
    await new WebBluetoothTransport().requestDevice()

    assert.equal(fixture.requestDeviceCalls, 1)
    assert.deepEqual(fixture.requestedOptions, {
      filters: [{ namePrefix: 'Bota' }],
      optionalServices: [...FOREGROUND_GATT_SERVICES],
    })
    assert.equal(FOREGROUND_GATT_SERVICES.includes(DEVICE_INFORMATION_SERVICE), true)
    assert.ok(fixture.requestedOptions?.optionalServices?.includes('b07a0008-0000-1000-8000-00805f9b34fb'))
  } finally {
    restore()
  }
})

test('authorized-device enumeration never opens the picker', async () => {
  const fixture = createBluetoothFixture()
  const secondDevice = new FakeDevice('authorized-2')
  fixture.authorizedDevices = [fixture.device, secondDevice]
  const restore = installNavigator({ bluetooth: fixture.bluetooth })

  try {
    const transport = new WebBluetoothTransport()
    const devices = await transport.getAuthorizedDevices()

    assert.equal(fixture.requestDeviceCalls, 0)
    assert.equal(fixture.getDevicesCalls, 1)
    assert.deepEqual(
      devices.map(({ id, name }) => ({ id, name })),
      [
        { id: 'browser-peripheral-1', name: 'Bota Pin' },
        { id: 'authorized-2', name: 'Bota Pin' },
      ],
    )
  } finally {
    restore()
  }
})

test('cancellation during service discovery prevents a pending browser write', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const port = orderedGattTransport(new WebBluetoothTransport())
  const handle = await port.requestDevice()
  const controller = new AbortController()
  try {
    await port.connect(handle)
    const gatt = fixture.device.gatt
    const discover = gatt.getPrimaryService.bind(gatt)
    gatt.getPrimaryService = async uuid => {
      const service = await discover(uuid)
      controller.abort()
      return service
    }
    await assert.rejects(port.write(handle, BOTA_CONTROL_SERVICE, DEVICE_STATUS_CHARACTERISTIC,
      Uint8Array.of(0x10), true, controller.signal))
    assert.equal(controller.signal.aborted, true)
    assert.equal(fixture.characteristic.writesWithResponse.length, 0)
  } finally {
    await port.disconnect(handle)
    restore()
  }
})

test('read and both write modes use the connected characteristic', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()

  try {
    assert.equal(transport.maximumWriteValueLength, 128)
    await transport.connect(handle)
    await transport.discoverServices(handle)

    fixture.characteristic.readBytes = Uint8Array.of(0xaa, 0xbb, 0xcc)
    const value = await transport.read(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
    )
    fixture.characteristic.readBytes[0] = 0

    const responseValue = Uint8Array.of(1, 2)
    const withoutResponseValue = Uint8Array.of(3, 4)
    await transport.write(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      responseValue,
      true,
    )
    await transport.write(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      withoutResponseValue,
      false,
    )

    assert.deepEqual(value, Uint8Array.of(0xaa, 0xbb, 0xcc))
    assert.notEqual(value.buffer, fixture.characteristic.lastReadView?.buffer)
    assert.deepEqual(fixture.characteristic.writesWithResponse, [Uint8Array.of(1, 2)])
    assert.deepEqual(fixture.characteristic.writesWithoutResponse, [Uint8Array.of(3, 4)])
    assert.deepEqual(responseValue, Uint8Array.of(1, 2))
    assert.deepEqual(withoutResponseValue, Uint8Array.of(3, 4))
    assert.equal(fixture.characteristic.writeReferences.length, 2)
    assert.ok(fixture.characteristic.writeReferences.every((reference) =>
      reference.every((byte) => byte === 0)
    ))
  } finally {
    await transport.disconnect(handle)
    restore()
  }
})

for (const discoverFirst of [false, true]) {
  for (const [serviceUuid, characteristicUuid] of [
    ['180A', '2A25'],
    ['0000180A', '00002A25'],
    ['0000180a-0000-1000-8000-00805f9b34fb', '00002a25-0000-1000-8000-00805f9b34fb'],
  ] as const) {
    test(`serial reads use the custom identity endpoint for ${characteristicUuid} (discovered=${discoverFirst})`, async () => {
      const fixture = createBluetoothFixture()
      const characteristic = new FakeCharacteristic('b07a0008-0001-1000-8000-00805f9b34fb')
      characteristic.readBytes = new TextEncoder().encode('TEST123456')
      fixture.device.replaceServer(new FakeServer(
        new FakeService('b07a0008-0000-1000-8000-00805f9b34fb', characteristic),
      ))
      const restore = installNavigator({ bluetooth: fixture.bluetooth })
      const transport = new WebBluetoothTransport()
      const handle = await transport.requestDevice()

      try {
        await transport.connect(handle)
        if (discoverFirst) await transport.discoverServices(handle)
        const value = await transport.read(handle, serviceUuid, characteristicUuid)
        assert.equal(new TextDecoder().decode(value), 'TEST123456')
        assert.equal(characteristic.readCalls, 1)
      } finally {
        await transport.disconnect(handle)
        restore()
      }
    })
  }
}

test('old firmware without the identity alias fails rather than fabricating a serial', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  try {
    await transport.connect(handle)
    await assert.rejects(transport.read(handle, '180A', '2A25'), { code: 'characteristic_not_found' })
  } finally {
    await transport.disconnect(handle)
    restore()
  }
})

test('non-serial standard reads still use their canonical standard UUIDs', async () => {
  const fixture = createBluetoothFixture()
  const characteristic = new FakeCharacteristic('00002a24-0000-1000-8000-00805f9b34fb')
  characteristic.readBytes = new TextEncoder().encode('Bota Note')
  fixture.device.replaceServer(new FakeServer(new FakeService(DEVICE_INFORMATION_SERVICE, characteristic)))
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  try {
    await transport.connect(handle)
    assert.equal(new TextDecoder().decode(await transport.read(handle, '180A', '2A24')), 'Bota Note')
  } finally {
    await transport.disconnect(handle)
    restore()
  }
})

test('notifications are copied and removal is exact and idempotent', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  const notifications: Array<{ characteristicUuid: string; value: Uint8Array }> = []

  try {
    await transport.connect(handle)
    const subscription = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      (notification) => notifications.push(notification),
    )

    const source = Uint8Array.of(5, 6, 7)
    fixture.characteristic.emitValue(source)
    const emittedView = fixture.characteristic.value
    assert.ok(emittedView)
    new Uint8Array(emittedView.buffer, emittedView.byteOffset, emittedView.byteLength)[0] = 0

    await subscription.remove()
    await subscription.remove()
    fixture.characteristic.emitValue(Uint8Array.of(8))

    assert.deepEqual(notifications, [
      {
        characteristicUuid: DEVICE_STATUS_CHARACTERISTIC,
        value: Uint8Array.of(5, 6, 7),
      },
    ])
    assert.notEqual(notifications[0]?.value.buffer, emittedView.buffer)
    assert.equal(fixture.characteristic.startNotificationsCalls, 1)
    assert.equal(fixture.characteristic.stopNotificationsCalls, 1)
    assert.equal(fixture.characteristic.listenerCount, 0)
  } finally {
    await transport.disconnect(handle)
    restore()
  }
})

test('subscriptions on one characteristic share native notification ownership', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  const firstValues: number[] = []
  const secondValues: number[] = []

  try {
    await transport.connect(handle)
    const first = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      ({ value }) => firstValues.push(value[0] ?? -1),
    )
    const second = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      ({ value }) => secondValues.push(value[0] ?? -1),
    )

    fixture.characteristic.emitValue(Uint8Array.of(1))
    await first.remove()
    fixture.characteristic.emitValue(Uint8Array.of(2))

    assert.equal(fixture.characteristic.startNotificationsCalls, 1)
    assert.equal(fixture.characteristic.stopNotificationsCalls, 0)
    assert.deepEqual(firstValues, [1])
    assert.deepEqual(secondValues, [1, 2])

    await second.remove()
    assert.equal(fixture.characteristic.stopNotificationsCalls, 1)
    assert.equal(fixture.characteristic.listenerCount, 0)
  } finally {
    await transport.disconnect(handle).catch(() => undefined)
    restore()
  }
})

test('concurrent subscribers share one replacement after a gated stop', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  const firstValues: number[] = []
  const secondValues: number[] = []
  let initial: BrowserSubscription | null = null
  let first: BrowserSubscription | null = null
  let second: BrowserSubscription | null = null
  let releaseStop!: () => void
  fixture.characteristic.stopGate = new Promise<void>((resolve) => {
    releaseStop = resolve
  })

  try {
    await transport.connect(handle)
    initial = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      () => undefined,
    )
    const initialRemoval = initial.remove()
    await fixture.characteristic.stopEntered

    const firstSubscribing = transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      ({ value }) => firstValues.push(value[0] ?? -1),
    )
    const secondSubscribing = transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      ({ value }) => secondValues.push(value[0] ?? -1),
    )
    await Promise.resolve()
    assert.equal(fixture.characteristic.startNotificationsCalls, 1)

    releaseStop()
    await initialRemoval
    const [firstReplacement, secondReplacement] = await Promise.all([
      firstSubscribing,
      secondSubscribing,
    ])
    first = firstReplacement
    second = secondReplacement

    assert.equal(fixture.characteristic.startNotificationsCalls, 2)
    assert.equal(fixture.characteristic.stopNotificationsCalls, 1)
    assert.equal(fixture.characteristic.listenerCount, 1)

    fixture.characteristic.emitValue(Uint8Array.of(1))
    await first.remove()
    fixture.characteristic.emitValue(Uint8Array.of(2))

    assert.equal(fixture.characteristic.stopNotificationsCalls, 1)
    assert.deepEqual(firstValues, [1])
    assert.deepEqual(secondValues, [1, 2])

    await second.remove()
    assert.equal(fixture.characteristic.stopNotificationsCalls, 2)
    assert.equal(fixture.characteristic.listenerCount, 0)
  } finally {
    releaseStop()
    await initial?.remove().catch(() => undefined)
    await first?.remove().catch(() => undefined)
    await second?.remove().catch(() => undefined)
    await transport.disconnect(handle).catch(() => undefined)
    restore()
  }
})

test('listener failures do not block later notification subscribers', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  const received: Uint8Array[] = []
  let throwingCalls = 0
  let first: BrowserSubscription | null = null
  let second: BrowserSubscription | null = null

  try {
    await transport.connect(handle)
    first = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      () => {
        throwingCalls += 1
        throw new Error('private listener failure')
      },
    )
    second = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      ({ value }) => received.push(value),
    )

    assert.doesNotThrow(() => fixture.characteristic.emitValue(Uint8Array.of(3, 4)))
    const emittedView = fixture.characteristic.value
    assert.ok(emittedView)
    new Uint8Array(emittedView.buffer, emittedView.byteOffset, emittedView.byteLength)[0] = 0

    assert.equal(throwingCalls, 1)
    assert.deepEqual(received, [Uint8Array.of(3, 4)])
    assert.notEqual(received[0]?.buffer, emittedView.buffer)
  } finally {
    await first?.remove().catch(() => undefined)
    await second?.remove().catch(() => undefined)
    await transport.disconnect(handle).catch(() => undefined)
    restore()
  }
})

test('concurrent removal and disconnect share one memoized teardown outcome', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  const privateError = new DOMException('private stop detail', 'OperationError')
  let releaseStop!: () => void
  fixture.characteristic.stopGate = new Promise<void>((resolve) => {
    releaseStop = resolve
  })
  fixture.characteristic.stopError = privateError

  try {
    await transport.connect(handle)
    const subscription = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      () => undefined,
    )

    const firstRemoval = subscription.remove()
    const repeatedRemoval = subscription.remove()
    await fixture.characteristic.stopEntered
    const disconnecting = transport.disconnect(handle)
    const racingDisconnect = transport.disconnect(handle)
    const outcomes = Promise.allSettled([
      firstRemoval,
      repeatedRemoval,
      disconnecting,
      racingDisconnect,
    ])
    releaseStop()

    const [first, repeated, disconnect, racing] = await outcomes
    assert.equal(firstRemoval, repeatedRemoval)
    const firstError = rejectionReason(first)
    assert.equal(rejectionReason(repeated), firstError)
    assert.equal(rejectionReason(disconnect), firstError)
    assert.equal(rejectionReason(racing), firstError)
    assert.ok(firstError instanceof BrowserTransportError)
    assert.equal(firstError.code, 'unavailable')
    assert.equal(firstError.message, 'unavailable')
    assert.equal(firstError.cause, privateError)
    assert.doesNotMatch(String(firstError), /private stop detail/)
    assert.equal(fixture.characteristic.stopNotificationsCalls, 1)
  } finally {
    releaseStop()
    await transport.disconnect(handle).catch(() => undefined)
    restore()
  }
})

test('disconnect invalidates cached characteristics and rejects late callbacks', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  const received: Uint8Array[] = []

  try {
    await transport.connect(handle)
    const subscription = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      ({ value }) => received.push(value),
    )
    const staleCharacteristic = fixture.characteristic

    await transport.disconnect(handle)
    staleCharacteristic.emitValue(Uint8Array.of(1))
    await subscription.remove()

    const replacement = new FakeCharacteristic(DEVICE_STATUS_CHARACTERISTIC)
    replacement.readBytes = Uint8Array.of(9)
    fixture.device.replaceServer(
      new FakeServer(
        new FakeService(BOTA_CONTROL_SERVICE, replacement),
      ),
    )
    await transport.connect(handle)
    const value = await transport.read(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
    )

    assert.deepEqual(received, [])
    assert.equal(staleCharacteristic.listenerCount, 0)
    assert.equal(staleCharacteristic.stopNotificationsCalls, 1)
    assert.deepEqual(value, Uint8Array.of(9))
    assert.equal(replacement.readCalls, 1)
  } finally {
    await transport.disconnect(handle)
    restore()
  }
})

test('reconnect waits for prior notification teardown before installing a new session', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  let releaseStop!: () => void

  try {
    await transport.connect(handle)
    await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      () => undefined,
    )
    const staleCharacteristic = fixture.characteristic
    staleCharacteristic.stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })

    const replacement = new FakeCharacteristic(DEVICE_STATUS_CHARACTERISTIC)
    const replacementServer = new FakeServer(
      new FakeService(BOTA_CONTROL_SERVICE, replacement),
    )
    fixture.device.replaceServer(replacementServer)

    const reconnecting = transport.connect(handle)
    await staleCharacteristic.stopEntered

    assert.equal(await promiseSettled(reconnecting), false)
    assert.equal(replacementServer.connected, false)

    releaseStop()
    await reconnecting
    const subscription = await transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      () => undefined,
    )

    assert.equal(staleCharacteristic.stopNotificationsCalls, 1)
    assert.equal(replacement.startNotificationsCalls, 1)
    await subscription.remove()
  } finally {
    releaseStop?.()
    await transport.disconnect(handle).catch(() => undefined)
    restore()
  }
})

test('disconnect stops notifications that finish starting after teardown', async () => {
  const fixture = createBluetoothFixture()
  const restore = installNavigator({ bluetooth: fixture.bluetooth })
  const transport = new WebBluetoothTransport()
  const handle = await transport.requestDevice()
  let releaseStart!: () => void
  fixture.characteristic.startGate = new Promise<void>((resolve) => {
    releaseStart = resolve
  })

  try {
    await transport.connect(handle)
    const subscribing = transport.subscribe(
      handle,
      BOTA_CONTROL_SERVICE,
      DEVICE_STATUS_CHARACTERISTIC,
      () => undefined,
    )
    await fixture.characteristic.startEntered

    const rejection = assert.rejects(
      subscribing,
      (error: unknown) => {
        assert.ok(error instanceof BrowserTransportError)
        assert.equal(error.code, 'disconnected')
        return true
      },
    )
    const disconnecting = transport.disconnect(handle)
    releaseStart()

    await disconnecting
    await rejection
    assert.equal(fixture.characteristic.listenerCount, 0)
    assert.equal(fixture.characteristic.stopNotificationsCalls, 1)
  } finally {
    releaseStart()
    await transport.disconnect(handle)
    restore()
  }
})

test('known picker DOM failures are sanitized with the original private cause', async () => {
  const privateError = new DOMException('private browser detail', 'NotAllowedError')
  const restore = installNavigator({
    bluetooth: {
      requestDevice: async () => {
        throw privateError
      },
    },
  })

  try {
    await assert.rejects(
      new WebBluetoothTransport().requestDevice(),
      (error: unknown) => {
        assert.ok(error instanceof BrowserTransportError)
        assert.equal(error.code, 'permission_denied')
        assert.equal(error.message, 'permission_denied')
        assert.equal(error.cause, privateError)
        assert.doesNotMatch(error.message, /private browser detail/)
        return true
      },
    )
  } finally {
    restore()
  }
})

test('unknown browser failures use fixed transport text and a private cause', async () => {
  const privateError = new DOMException('private unknown detail', 'OperationError')
  const restore = installNavigator({
    bluetooth: {
      requestDevice: async () => {
        throw privateError
      },
    },
  })

  try {
    await assert.rejects(
      new WebBluetoothTransport().requestDevice(),
      (error: unknown) => {
        assert.ok(error instanceof BrowserTransportError)
        assert.equal(error.code, 'unavailable')
        assert.equal(error.message, 'unavailable')
        assert.equal(error.cause, privateError)
        assert.doesNotMatch(String(error), /private unknown detail/)
        return true
      },
    )
  } finally {
    restore()
  }
})

function capabilityTransport(): BrowserBluetoothTransport {
  return {
    isSupported: true,
    supportsAuthorizedDevices: true,
    maximumWriteValueLength: 128,
  } as BrowserBluetoothTransport
}

function createBluetoothFixture(): BluetoothFixture {
  const characteristic = new FakeCharacteristic(DEVICE_STATUS_CHARACTERISTIC)
  const service = new FakeService(BOTA_CONTROL_SERVICE, characteristic)
  const device = new FakeDevice('browser-peripheral-1', new FakeServer(service))
  let requestedOptions: RequestDeviceOptions | undefined
  let requestDeviceCalls = 0
  let getDevicesCalls = 0

  const fixture: BluetoothFixture = {
    device,
    characteristic,
    authorizedDevices: [device],
    get requestDeviceCalls() {
      return requestDeviceCalls
    },
    get getDevicesCalls() {
      return getDevicesCalls
    },
    get requestedOptions() {
      return requestedOptions
    },
    bluetooth: {
      requestDevice: async (options?: RequestDeviceOptions) => {
        requestDeviceCalls += 1
        requestedOptions = options
        return device as unknown as BluetoothDevice
      },
      getDevices: async () => {
        getDevicesCalls += 1
        return fixture.authorizedDevices as unknown as BluetoothDevice[]
      },
    },
  }
  return fixture
}

interface BluetoothFixture {
  readonly bluetooth: Partial<Bluetooth>
  readonly device: FakeDevice
  readonly characteristic: FakeCharacteristic
  authorizedDevices: FakeDevice[]
  readonly requestDeviceCalls: number
  readonly getDevicesCalls: number
  readonly requestedOptions: RequestDeviceOptions | undefined
}

class FakeDevice extends EventTarget {
  readonly id: string
  readonly name = 'Bota Pin'
  readonly gatt: BluetoothRemoteGATTServer
  private server: FakeServer

  constructor(
    id: string,
    server = new FakeServer(
      new FakeService(
        BOTA_CONTROL_SERVICE,
        new FakeCharacteristic(DEVICE_STATUS_CHARACTERISTIC),
      ),
    ),
  ) {
    super()
    this.id = id
    this.server = server
    const device = this
    this.gatt = {
      get connected() {
        return device.server.connected
      },
      device: this as unknown as BluetoothDevice,
      connect: async () => {
        device.server.connected = true
        return this.gatt
      },
      disconnect: () => {
        device.server.connected = false
      },
      getPrimaryService: async (uuid: BluetoothServiceUUID) =>
        device.server.getPrimaryService(uuid),
      getPrimaryServices: async (uuid?: BluetoothServiceUUID) =>
        device.server.getPrimaryServices(uuid),
    }
  }

  replaceServer(server: FakeServer): void {
    this.server = server
  }
}

class FakeServer {
  connected = false
  private readonly service: FakeService

  constructor(service: FakeService) {
    this.service = service
  }

  async getPrimaryService(uuid: BluetoothServiceUUID): Promise<BluetoothRemoteGATTService> {
    if (String(uuid).toLowerCase() !== this.service.uuid.toLowerCase()) {
      throw new DOMException('missing service', 'NotFoundError')
    }
    return this.service as unknown as BluetoothRemoteGATTService
  }

  async getPrimaryServices(
    uuid?: BluetoothServiceUUID,
  ): Promise<BluetoothRemoteGATTService[]> {
    if (uuid && String(uuid).toLowerCase() !== this.service.uuid.toLowerCase()) {
      return []
    }
    return [this.service as unknown as BluetoothRemoteGATTService]
  }
}

class FakeService {
  readonly uuid: string
  private readonly characteristic: FakeCharacteristic

  constructor(
    uuid: string,
    characteristic: FakeCharacteristic,
  ) {
    this.uuid = uuid
    this.characteristic = characteristic
  }

  async getCharacteristic(
    uuid: BluetoothCharacteristicUUID,
  ): Promise<BluetoothRemoteGATTCharacteristic> {
    if (String(uuid).toLowerCase() === '00002a25-0000-1000-8000-00805f9b34fb') {
      throw new DOMException('blocklisted UUID', 'SecurityError')
    }
    if (String(uuid).toLowerCase() !== this.characteristic.uuid.toLowerCase()) {
      throw new DOMException('missing characteristic', 'NotFoundError')
    }
    return this.characteristic as unknown as BluetoothRemoteGATTCharacteristic
  }
}

class FakeCharacteristic extends EventTarget {
  readonly uuid: string
  readBytes = Uint8Array.of(0)
  lastReadView: DataView | null = null
  readCalls = 0
  startNotificationsCalls = 0
  stopNotificationsCalls = 0
  startGate: Promise<void> | null = null
  stopGate: Promise<void> | null = null
  stopError: unknown = null
  readonly startEntered: Promise<void>
  readonly stopEntered: Promise<void>
  readonly writesWithResponse: Uint8Array[] = []
  readonly writesWithoutResponse: Uint8Array[] = []
  readonly writeReferences: Uint8Array[] = []
  private listeners = new Set<EventListenerOrEventListenerObject>()
  private readonly markStartEntered: () => void
  private readonly markStopEntered: () => void
  private notificationsActive = false
  value?: DataView

  constructor(uuid: string) {
    super()
    this.uuid = uuid
    let markStartEntered!: () => void
    this.startEntered = new Promise<void>((resolve) => {
      markStartEntered = resolve
    })
    this.markStartEntered = markStartEntered
    let markStopEntered!: () => void
    this.stopEntered = new Promise<void>((resolve) => {
      markStopEntered = resolve
    })
    this.markStopEntered = markStopEntered
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  async readValue(): Promise<DataView> {
    this.readCalls += 1
    const padded = new Uint8Array(this.readBytes.length + 2)
    padded.set(this.readBytes, 1)
    this.lastReadView = new DataView(padded.buffer, 1, this.readBytes.length)
    return this.lastReadView
  }

  async writeValueWithResponse(value: BufferSource): Promise<void> {
    assert.ok(value instanceof Uint8Array)
    this.writeReferences.push(value)
    this.writesWithResponse.push(copyBufferSource(value))
  }

  async writeValueWithoutResponse(value: BufferSource): Promise<void> {
    assert.ok(value instanceof Uint8Array)
    this.writeReferences.push(value)
    this.writesWithoutResponse.push(copyBufferSource(value))
  }

  async startNotifications(): Promise<BluetoothRemoteGATTCharacteristic> {
    this.startNotificationsCalls += 1
    this.markStartEntered()
    if (this.startGate) await this.startGate
    this.notificationsActive = true
    return this as unknown as BluetoothRemoteGATTCharacteristic
  }

  async stopNotifications(): Promise<BluetoothRemoteGATTCharacteristic> {
    this.stopNotificationsCalls += 1
    this.markStopEntered()
    if (this.stopGate) await this.stopGate
    if (this.stopError) throw this.stopError
    this.notificationsActive = false
    return this as unknown as BluetoothRemoteGATTCharacteristic
  }

  override addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (type === 'characteristicvaluechanged' && callback) this.listeners.add(callback)
    super.addEventListener(type, callback, options)
  }

  override removeEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    if (type === 'characteristicvaluechanged' && callback) this.listeners.delete(callback)
    super.removeEventListener(type, callback, options)
  }

  emitValue(value: Uint8Array): void {
    if (!this.notificationsActive) return
    const copy = Uint8Array.from(value)
    this.value = new DataView(copy.buffer)
    this.dispatchEvent(new Event('characteristicvaluechanged'))
  }
}

function rejectionReason(result: PromiseSettledResult<void>): unknown {
  if (result.status !== 'rejected') throw new Error('expected rejection')
  return result.reason
}

async function promiseSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false
  void promise.then(
    () => { settled = true },
    () => { settled = true },
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  return settled
}

function copyBufferSource(source: BufferSource): Uint8Array {
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0))
  return Uint8Array.from(
    new Uint8Array(source.buffer, source.byteOffset, source.byteLength),
  )
}

function installNavigator(value: object): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value,
  })
  return () => restoreProperty(globalThis, 'navigator', descriptor)
}

function restoreProperty(
  target: object,
  property: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, property, descriptor)
  } else {
    Reflect.deleteProperty(target, property)
  }
}

test('only discovery absence selects the legacy upload capability', async () => {
  const reads: string[] = []
  const legacy = new Uint8Array([1])
  assert.equal(await readUploadCapability(async service => {
    reads.push(service)
    if (service === BOTA_UPLOAD_EXTENSIONS_SERVICE) throw new BrowserTransportError('characteristic_not_found')
    return legacy
  }), legacy)
  assert.deepEqual(reads, [BOTA_UPLOAD_EXTENSIONS_SERVICE, BOTA_STORAGE_SERVICE])
  for (const code of ['disconnected', 'permission_denied', 'unavailable'] as const) {
    reads.length = 0
    await assert.rejects(readUploadCapability(async service => {
      reads.push(service)
      throw new BrowserTransportError(code)
    }))
    assert.deepEqual(reads, [BOTA_UPLOAD_EXTENSIONS_SERVICE])
  }
})
