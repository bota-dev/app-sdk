import 'dart:async';
import 'package:bota_app_sdk/src/sdk_identity.dart';

import 'package:bota_app_sdk/bota_app_sdk.dart';
import 'package:bota_app_sdk/src/generated/bota_api.g.dart';
import 'package:bota_app_sdk/src/pigeon_platform.dart';
import 'package:bota_app_sdk/src/request_ids.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/in_memory_bota_host_api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'device disconnect retires Wi-Fi setup before handing off BLE',
    () async {
      final host = InMemoryBotaHostApi();
      final client = BotaDeviceClient.forTesting(
        PigeonBotaPlatform(hostApi: host),
      );
      await client.configure();
      final session = await client.wifi.setupSession(
        connectedDevice,
        deviceId: 'dev_verified',
        bindingGeneration: 7,
        post: (_, _) async => {},
      );
      await client.devices.disconnect();
      await expectLater(session.status(), throwsA(isA<BotaSdkException>()));
      expect(host.methodNames, [
        'configure',
        'openWifiSetup',
        'closeWifiSetup',
        'disconnect',
      ]);
      await client.destroy();
    },
  );

  test('one native Wi-Fi session owns all app-facing setup calls', () async {
    final host = InMemoryBotaHostApi();
    final platform = PigeonBotaPlatform(hostApi: host);
    final client = BotaDeviceClient.forTesting(platform);
    await client.configure();
    final session = await client.wifi.setupSession(
      connectedDevice,
      deviceId: 'dev_verified',
      bindingGeneration: 7,
      post: (_, _) async => {},
    );
    final id = host.calls.last.id;
    expect(host.calls.last.value, [
      connectedDevice.id,
      connectedDevice.serialNumber,
      'dev_verified',
      7,
    ]);
    await session.onBound({'opaque': 'confirm'});
    expect(host.calls.last.value, [id, '{"opaque":"confirm"}']);
    await session.handleHeartbeat({'opaque': 'heartbeat'});
    expect(host.calls.last.value, [id, '{"opaque":"heartbeat"}']);
    await session.onReconnect();
    expect((await session.scan()).networks, isEmpty);
    expect(
      await session.connect(ssid: ' office ', password: 'private'),
      BotaWifiConfigResult.success,
    );
    expect(host.calls.last.value, [id, ' office ', 'private']);
    await session.connectSaved(ssid: ' office ');
    expect(host.calls.last.value, [id, ' office ']);
    await session.disconnect();
    await session.status();
    await session.close();
    await session.close();
    await expectLater(session.scan(), throwsA(isA<BotaSdkException>()));
    expect(host.methodNames, [
      'configure',
      'openWifiSetup',
      'wifiSetupOnBound',
      'wifiSetupHandleHeartbeat',
      'wifiSetupOnReconnect',
      'wifiSetupScan',
      'wifiSetupConnect',
      'wifiSetupConnectSaved',
      'wifiSetupDisconnect',
      'wifiSetupStatus',
      'closeWifiSetup',
    ]);
    await client.destroy();
  });

  test(
    'Wi-Fi backend callbacks require an active session, operation and one-use request ID',
    () async {
      final host = InMemoryBotaHostApi()..wifiRefresh = Completer();
      final platform = PigeonBotaPlatform(hostApi: host);
      final client = BotaDeviceClient.forTesting(platform);
      await client.configure();
      int requests = 0;
      final lateResponse = Completer<Map<String, dynamic>>();
      final session = await client.wifi.setupSession(
        connectedDevice,
        deviceId: 'dev_verified',
        bindingGeneration: 7,
        post: (path, body) async {
          requests++;
          if (requests == 2) return lateResponse.future;
          return {
            'error': {'code': 'stale_binding'},
          };
        },
      );
      final id = host.calls.last.id;
      final refresh = session.onReconnect();
      final request = BotaWifiPostRequestMessage(
        requestId: RequestId.next(),
        sessionId: id,
        operationId: host.calls.last.id,
        path: '/api/devices/dev_verified/country-sync',
        bodyJson: '{}',
      );
      final reply = await platform.postWifiRequest(request);
      expect(reply.requestId, request.requestId);
      expect(reply.responseJson, '{"error":{"code":"stale_binding"}}');
      await expectLater(
        platform.postWifiRequest(request),
        throwsA(isA<PlatformException>()),
      );
      request.requestId = RequestId.next();
      request.sessionId = RequestId.next();
      await expectLater(
        platform.postWifiRequest(request),
        throwsA(isA<PlatformException>()),
      );
      request.sessionId = id;
      request.path = '/api/devices/dev_other/country-sync';
      await expectLater(
        platform.postWifiRequest(request),
        throwsA(isA<PlatformException>()),
      );
      request.path = '/api/devices/dev_verified/country-sync';
      final rejected = expectLater(
        platform.postWifiRequest(request),
        throwsA(isA<PlatformException>()),
      );
      await expectLater(session.status(), throwsA(isA<BotaSdkException>()));
      await session.close();
      await rejected;
      lateResponse.complete({});
      host.wifiRefresh!.complete();
      await expectLater(refresh, throwsA(isA<BotaSdkException>()));
      await expectLater(
        platform.postWifiRequest(request),
        throwsA(isA<PlatformException>()),
      );
      expect(requests, 2);
      await client.destroy();
    },
  );

  test(
    'presence preserves native session and sequence and is null after destroy',
    () async {
      final host = InMemoryBotaHostApi();
      final client = BotaDeviceClient.forTesting(
        PigeonBotaPlatform(hostApi: host),
      );
      host.clientContext = BotaClientContextMessage(
        schemaVersion: 1,
        sessionId: 'f5dd6f48-1f35-4f67-aac1-7d90888da169',
        sequence: 4,
        platform: 'android',
        sdkPackage: 'native',
        sdkVersion: 'native',
      );
      final report = await client.clientPresence.nextReport('device-1');
      expect(report?.sessionId, host.clientContext?.sessionId);
      expect(report?.sequence, 4);
      expect(report?.sdkPackage, sdkPackage);
      expect(report?.sdkVersion, sdkVersion);
      expect(host.methodNames, ['nextClientPresence']);
      expect(host.calls.single.value, 'device-1');
      await client.destroy();
      final callCount = host.calls.length;
      expect(await client.clientPresence.nextReport('device-1'), isNull);
      expect(host.calls.length, callCount);
    },
  );

  test('request IDs are unique lowercase 128-bit hexadecimal values', () {
    final Set<String> ids = List<String>.generate(
      256,
      (_) => RequestId.next(),
    ).toSet();

    expect(ids, hasLength(256));
    expect(ids, everyElement(matches(RegExp(r'^[0-9a-f]{32}$'))));
    expect(ids.every(RequestId.isValid), isTrue);
    expect(RequestId.isValid('0123456789ABCDEF0123456789ABCDEF'), isFalse);
  });

  test(
    'equivalent configure calls coalesce and conflicts fail locally',
    () async {
      final InMemoryBotaHostApi host = InMemoryBotaHostApi();
      final Completer<void> configureCompleter = Completer<void>();
      host.configureCompleter = configureCompleter;
      final PigeonBotaPlatform platform = PigeonBotaPlatform(hostApi: host);
      final BotaDeviceClient client = BotaDeviceClient.forTesting(platform);
      const BotaConfiguration configuration = BotaConfiguration(
        applicationSupportNamespace: 'test-app',
      );

      final Future<void> first = client.configure(configuration);
      final Future<void> second = client.configure(configuration);

      expect(host.methodNames, <String>['configure']);
      configureCompleter.complete();
      await Future.wait(<Future<void>>[first, second]);
      await client.configure(configuration);
      expect(host.methodNames, <String>['configure']);

      await expectLater(
        client.configure(
          const BotaConfiguration(applicationSupportNamespace: 'other-app'),
        ),
        throwsA(
          isA<BotaSdkException>().having(
            (BotaSdkException error) => error.code,
            'code',
            BotaErrorCode.configurationConflict,
          ),
        ),
      );

      await client.destroy();
    },
  );

  test(
    'queued configure success cannot restore callbacks after destroy',
    () async {
      final InMemoryBotaHostApi host = InMemoryBotaHostApi();
      final Completer<void> configureCompleter = Completer<void>.sync();
      host.configureCompleter = configureCompleter;
      final PigeonBotaPlatform platform = PigeonBotaPlatform(hostApi: host);
      final BotaDeviceClient client = BotaDeviceClient.forTesting(platform);
      var callbackCalls = 0;
      final Future<void> configure = client.configure(
        BotaConfiguration(
          callbacks: BotaApplicationCallbacks(
            provisioningMaterial:
                (BotaProvisioningMaterialRequest request) async {
                  callbackCalls += 1;
                  return BotaProvisioningMaterial(
                    requestId: request.requestId,
                    apiEndpoint: const <int>[1],
                    deviceToken: const <int>[2],
                    mtu: 256,
                  );
                },
          ),
        ),
      );

      configureCompleter.complete();
      final Future<void> destroy = client.destroy();
      await Future.wait(<Future<void>>[configure, destroy]);

      await expectLater(
        platform.requestMaterial(
          BotaProvisioningMaterialRequestMessage(
            requestId: '00000000000000000000000000000001',
            serialNumber: 'BP0001',
            nonce: Uint8List.fromList(const <int>[1, 2]),
            devicePublicKey: Uint8List.fromList(const <int>[3, 4]),
          ),
        ),
        throwsA(
          isA<PlatformException>().having(
            (PlatformException error) => error.code,
            'code',
            'callback_unavailable',
          ),
        ),
      );
      expect(callbackCalls, 0);
    },
  );

  test(
    'destroy rejects pending operations and invokes the host once',
    () async {
      final InMemoryBotaHostApi host = InMemoryBotaHostApi();
      final Completer<BotaConnectedDeviceMessage> connectCompleter =
          Completer<BotaConnectedDeviceMessage>();
      host.connectCompleter = connectCompleter;
      final BotaDeviceClient client = BotaDeviceClient.forTesting(
        PigeonBotaPlatform(hostApi: host),
      );
      await client.configure();

      final Future<BotaConnectedDevice> pending = client.devices.connect(
        discoveredDevice,
      );
      final Future<void> pendingExpectation = expectLater(
        pending,
        throwsA(
          isA<BotaSdkException>()
              .having(
                (BotaSdkException error) => error.code,
                'code',
                BotaErrorCode.clientDestroyed,
              )
              .having(
                (BotaSdkException error) => error.operation,
                'operation',
                BotaOperation.connect,
              ),
        ),
      );

      final Future<void> firstDestroy = client.destroy();
      final Future<void> secondDestroy = client.destroy();
      await Future.wait(<Future<void>>[firstDestroy, secondDestroy]);
      await pendingExpectation;

      connectCompleter.complete(connectedDeviceMessage(id: 'late-device'));
      await Future<void>.delayed(Duration.zero);

      expect(
        host.methodNames.where((String method) => method == 'destroy'),
        hasLength(1),
      );
      await expectLater(
        client.devices.disconnect(),
        throwsA(
          isA<BotaSdkException>().having(
            (BotaSdkException error) => error.code,
            'code',
            BotaErrorCode.clientDestroyed,
          ),
        ),
      );
    },
  );

  test('native structured errors become stable SDK exceptions', () async {
    final InMemoryBotaHostApi host = InMemoryBotaHostApi();
    host.connectError = PlatformException(
      code: 'bota_sdk_error',
      message: 'platform wrapper text',
      details: BotaErrorMessage(
        code: BotaErrorCodeMessage(name: 'timeout'),
        operation: BotaOperationMessage(name: 'connect'),
        retryable: true,
        protocolStatus: 7,
        detail: 'safe diagnostic detail',
      ),
    );
    final BotaDeviceClient client = BotaDeviceClient.forTesting(
      PigeonBotaPlatform(hostApi: host),
    );
    await client.configure();

    final Object error = await _captureError(
      client.devices.connect(discoveredDevice),
    );

    expect(
      error,
      isA<BotaSdkException>()
          .having(
            (BotaSdkException value) => value.code,
            'code',
            BotaErrorCode.timeout,
          )
          .having(
            (BotaSdkException value) => value.operation,
            'operation',
            BotaOperation.connect,
          )
          .having(
            (BotaSdkException value) => value.retryable,
            'retryable',
            isTrue,
          )
          .having(
            (BotaSdkException value) => value.protocolStatus,
            'protocolStatus',
            7,
          )
          .having(
            (BotaSdkException value) => value.detail,
            'detail',
            'safe diagnostic detail',
          ),
    );
    expect(error.toString(), isNot(contains('safe diagnostic detail')));

    await client.destroy();
  });

  test(
    'bridge-only errors preserve stable code and public operation',
    () async {
      final List<
        ({
          String outerCode,
          BotaErrorCode expectedCode,
          BotaOperation expectedOperation,
          bool duringConfigure,
        })
      >
      cases =
          <
            ({
              String outerCode,
              BotaErrorCode expectedCode,
              BotaOperation expectedOperation,
              bool duringConfigure,
            })
          >[
            (
              outerCode: 'configuration_conflict',
              expectedCode: BotaErrorCode.configurationConflict,
              expectedOperation: BotaOperation.validate,
              duringConfigure: true,
            ),
            (
              outerCode: 'operation_not_owned',
              expectedCode: BotaErrorCode.operationNotOwned,
              expectedOperation: BotaOperation.connect,
              duringConfigure: false,
            ),
            (
              outerCode: 'device_not_found',
              expectedCode: BotaErrorCode.deviceNotFound,
              expectedOperation: BotaOperation.connect,
              duringConfigure: false,
            ),
            (
              outerCode: 'engine_detached',
              expectedCode: BotaErrorCode.clientDestroyed,
              expectedOperation: BotaOperation.connect,
              duringConfigure: false,
            ),
          ];

      for (final testCase in cases) {
        final InMemoryBotaHostApi host = InMemoryBotaHostApi();
        final PlatformException bridgeFailure = PlatformException(
          code: testCase.outerCode,
          message: 'native-secret-message-${testCase.outerCode}',
          details: BotaErrorMessage(
            code: BotaErrorCodeMessage(name: 'invalidInput'),
            operation: BotaOperationMessage(name: 'validate'),
            retryable: false,
            detail: 'native-secret-detail-${testCase.outerCode}',
          ),
        );
        if (testCase.duringConfigure) {
          host.configureError = bridgeFailure;
        } else {
          host.connectError = bridgeFailure;
        }
        final BotaDeviceClient client = BotaDeviceClient.forTesting(
          PigeonBotaPlatform(hostApi: host),
        );

        final Object error;
        if (testCase.duringConfigure) {
          error = await _captureError(client.configure());
        } else {
          await client.configure();
          error = await _captureError(client.devices.connect(discoveredDevice));
        }

        expect(
          error,
          isA<BotaSdkException>()
              .having(
                (BotaSdkException value) => value.code,
                'code',
                testCase.expectedCode,
              )
              .having(
                (BotaSdkException value) => value.operation,
                'operation',
                testCase.expectedOperation,
              )
              .having(
                (BotaSdkException value) => value.detail,
                'detail',
                isNot(contains('native-secret')),
              ),
          reason: testCase.outerCode,
        );
        expect(error.toString(), isNot(contains('native-secret')));
        await client.destroy();
      }
    },
  );

  test('malformed and unknown native errors fail closed', () async {
    final List<PlatformException> failures = <PlatformException>[
      PlatformException(
        code: 'bota_sdk_error',
        message: 'native-secret-message-malformed',
        details: BotaErrorMessage(
          code: BotaErrorCodeMessage(name: 'futureErrorWithoutRawValue'),
          operation: BotaOperationMessage(name: 'connect'),
          retryable: false,
          detail: 'native-secret-detail-malformed',
        ),
      ),
      PlatformException(
        code: 'future_bridge_code',
        message: 'native-secret-message-unknown',
        details: BotaErrorMessage(
          code: BotaErrorCodeMessage(name: 'timeout'),
          operation: BotaOperationMessage(name: 'validate'),
          retryable: true,
          detail: 'native-secret-detail-unknown',
        ),
      ),
    ];

    for (final PlatformException failure in failures) {
      final InMemoryBotaHostApi host = InMemoryBotaHostApi()
        ..connectError = failure;
      final BotaDeviceClient client = BotaDeviceClient.forTesting(
        PigeonBotaPlatform(hostApi: host),
      );
      await client.configure();

      final Object error = await _captureError(
        client.devices
            .connect(discoveredDevice)
            .timeout(const Duration(seconds: 1)),
      );

      expect(
        error,
        isA<BotaSdkException>()
            .having(
              (BotaSdkException value) => value.code,
              'code',
              BotaErrorCode.internal,
            )
            .having(
              (BotaSdkException value) => value.operation,
              'operation',
              BotaOperation.connect,
            )
            .having(
              (BotaSdkException value) => value.detail,
              'detail',
              isNot(contains('native-secret')),
            ),
        reason: failure.code,
      );
      expect(error.toString(), isNot(contains('native-secret')));

      await client.destroy();
    }
  });

  for (final operation in [BotaOperation.connect, BotaOperation.reconnect]) {
    test(
      '${operation.name} propagates native link verification failure',
      () async {
        final link = Completer<BotaConnectedDeviceMessage>();
        final host = InMemoryBotaHostApi()..connectCompleter = link;
        final client = BotaDeviceClient.forTesting(
          PigeonBotaPlatform(hostApi: host),
        );
        await client.configure();
        addTearDown(client.destroy);
        final pending = operation == BotaOperation.connect
            ? client.devices.connect(discoveredDevice)
            : client.devices.reconnect(connectedDevice.serialNumber);
        final failure = BotaSdkException(
          code: BotaErrorCode.connectionFailed,
          operation: operation,
          retryable: false,
          detail: 'Link verification failed.',
        );
        final rejected = expectLater(pending, throwsA(failure));
        link.completeError(_nativeFailure(failure));
        await rejected;
        expect(host.methodNames, ['configure', operation.name]);
      },
    );
  }

  test('country application propagates a rejected native RESULT', () async {
    final receipt = Completer<BotaCountryConfigurationResultMessage>();
    final host = InMemoryBotaHostApi()..countryResult = receipt;
    final client = BotaDeviceClient.forTesting(
      PigeonBotaPlatform(hostApi: host),
    );
    await client.configure();
    addTearDown(client.destroy);
    const failure = BotaSdkException(
      code: BotaErrorCode.protocolRejected,
      operation: BotaOperation.provision,
      retryable: false,
      protocolStatus: 5,
      detail: 'Device rejected the signed document.',
    );
    final rejected = expectLater(
      client.wifi.applyCountryConfiguration(connectedDevice, _countryDelivery),
      throwsA(failure),
    );
    receipt.completeError(_nativeFailure(failure));
    await rejected;
    expect(host.methodNames, ['configure', 'applyCountryConfiguration']);
  });

  test('Wi-Fi scan cannot overtake a pending native country refresh', () async {
    final receipt = Completer<void>();
    final host = InMemoryBotaHostApi()..wifiRefresh = receipt;
    final client = BotaDeviceClient.forTesting(
      PigeonBotaPlatform(hostApi: host),
    );
    await client.configure();
    addTearDown(client.destroy);
    final session = await client.wifi.setupSession(
      connectedDevice,
      deviceId: 'dev_verified',
      bindingGeneration: 7,
      post: (_, _) async => {},
    );
    const failure = BotaSdkException(
      code: BotaErrorCode.timeout,
      operation: BotaOperation.provision,
      retryable: true,
      detail: 'Timed out waiting for the signed document result.',
    );
    final rejected = expectLater(session.onReconnect(), throwsA(failure));
    await expectLater(
      session.scan(),
      throwsA(
        isA<BotaSdkException>().having(
          (error) => error.code,
          'code',
          BotaErrorCode.operationInProgress,
        ),
      ),
    );
    receipt.completeError(_nativeFailure(failure));
    await rejected;
    expect(host.methodNames, [
      'configure',
      'openWifiSetup',
      'wifiSetupOnReconnect',
    ]);
    await session.close();
  });

  test(
    'country and secure WiFi preserve the signed fields and one-use grant',
    () async {
      final host = InMemoryBotaHostApi();
      final client = BotaDeviceClient.forTesting(
        PigeonBotaPlatform(hostApi: host),
      );
      await client.configure();
      final result = await client.wifi.applyCountryConfiguration(
        connectedDevice,
        _countryDelivery,
      );
      expect(result.result, 0);
      expect(result.bindingGeneration, 7);
      expect(result.countryAlpha2, 'GB');
      expect(result.countryRevision, '9007199254740993');
      final delivery =
          host.calls.last.value! as BotaCountryConfigurationDeliveryMessage;
      expect(delivery.protocolVersion, 1);
      expect(delivery.document.data, 'document');
      expect(delivery.document.encoding, 'base64url');
      expect(delivery.document.format, 'bota-country-config-v1');
      expect(delivery.expectedFirmwareVersion, '1.2.0');
      expect(await client.wifi.readProvisioningVersion(connectedDevice), 3);
      expect(await client.controls.isProvisioned(connectedDevice), isTrue);
      final nonce = await client.controls.readAuthNonce(connectedDevice);
      expect(nonce, '01' * 16);
      final grant = BotaWifiConfigGrant(
        format: 'bota-wifi-config-v3',
        grantBlob: 'envelope',
        keyBase64: 'ephemeral',
        requestId: '18446744073709551615',
        authNonce: nonce!,
        action: 'set',
        serialNumber: connectedDevice.serialNumber,
        bindingGeneration: 7,
        expiresAt: '2030-01-01T00:00:00Z',
      );
      expect(
        await client.wifi.configureSecure(
          connectedDevice,
          const BotaWifiCredentials(ssid: 'test', password: ''),
          grant: grant,
          useSaved: true,
        ),
        BotaWifiConfigResult.authFailed,
      );
      final args = host.calls.last.value! as List<Object>;
      final sent = args[1] as BotaWifiConfigGrantMessage;
      expect(sent.format, grant.format);
      expect(sent.grantBlob, grant.grantBlob);
      expect(sent.keyBase64, grant.keyBase64);
      expect(sent.requestId, grant.requestId);
      expect(sent.authNonce, nonce);
      expect(sent.action, grant.action);
      expect(sent.serialNumber, grant.serialNumber);
      expect(sent.bindingGeneration, 7);
      expect(sent.expiresAt, grant.expiresAt);
      expect((args.first as BotaWifiCredentialsMessage).ssid, 'test');
      expect(args.last, true);
      // A failed attempt also consumes the grant. Never make a second native
      // grant object from the same authorization.
      await expectLater(
        client.wifi.configureSecure(
          connectedDevice,
          const BotaWifiCredentials(ssid: 'test', password: ''),
          grant: grant,
          useSaved: true,
        ),
        throwsA(
          isA<BotaSdkException>().having(
            (e) => e.code,
            'code',
            BotaErrorCode.invalidInput,
          ),
        ),
      );
      expect(host.methodNames, [
        'configure',
        'applyCountryConfiguration',
        'readWifiProvisioningVersion',
        'isProvisioned',
        'readAuthNonce',
        'configureSecureWifi',
      ]);
      expect(
        host.calls.map((call) => call.id).toSet(),
        hasLength(host.calls.length),
      );
      await client.destroy();
    },
  );

  test(
    'every one-shot manager operation uses its generated host route',
    () async {
      final InMemoryBotaHostApi host = InMemoryBotaHostApi();
      final BotaDeviceClient client = BotaDeviceClient.forTesting(
        PigeonBotaPlatform(hostApi: host),
      );
      await client.configure();

      await client.devices.connect(discoveredDevice, serialNumber: 'BP0001');
      await client.devices.reconnect('BP0001');
      await client.devices.disconnect();
      expect(await client.devices.readStatus(), isA<BotaDeviceStatus>());
      await client.devices.cancelCurrentOperation();
      await client.controls.startRecording(
        connectedDevice,
        grantBlob: 'start-grant',
      );
      await client.controls.stopRecording(
        connectedDevice,
        grantBlob: 'stop-grant',
      );
      expect(
        await client.controls.readRecordingState(connectedDevice),
        isA<BotaRecordingState>(),
      );
      await client.provisioning.provision(connectedDevice);
      final BotaConnectionSettings settings = await client.provisioning
          .readConnectionSettings(connectedDevice);
      await client.provisioning.writeConnectionSettings(
        connectedDevice,
        settings,
      );
      expect(
        await client.provisioning.deprovision(
          connectedDevice,
          grantBlob: 'deprovision-grant',
        ),
        const BotaDeprovisionResult(success: true),
      );
      await client.provisioning.cancelCurrentOperation();
      await client.factoryReset.reset(connectedDevice, resetCommand);
      await client.factoryReset.resumePending(
        connectedDevice,
        currentBindingGeneration: 4,
      );
      await client.factoryReset.resumeUnjournaled(
        connectedDevice,
        resetCommand,
      );
      await client.factoryReset.cancelCurrentOperation();
      expect(await client.recordings.list(connectedDevice), hasLength(1));
      expect(
        await client.recordings.takeTransferMetadata('sink'),
        const BotaRecordingTransferMetadata(
          isE2EEncrypted: true,
          contentSha256Hex: 'ab',
        ),
      );
      await client.recordings.confirm(connectedDevice, 'recording');
      await client.recordings.cancelCurrentOperation();
      await client.ota.cancelCurrentOperation();
      await client.logs.stop();
      expect(
        await client.wifi.configure(
          connectedDevice,
          wifiCredentials,
          grantBlob: 'wifi-grant',
        ),
        BotaWifiConfigResult.success,
      );
      expect(
        await client.wifi.disconnect(connectedDevice),
        BotaWifiConfigResult.success,
      );
      expect(
        await client.wifi.readStatus(connectedDevice),
        isA<BotaWifiStatus>(),
      );
      expect(
        await client.wifi.scan(connectedDevice),
        isA<BotaWifiScanResult>(),
      );
      await client.wifi.cancelCurrentOperation();
      await client.destroy();

      expect(host.methodNames, <String>[
        'configure',
        'connect',
        'reconnect',
        'disconnect',
        'readDeviceStatus',
        'cancelDeviceOperation',
        'startRecording',
        'stopRecording',
        'readRecordingState',
        'provision',
        'readConnectionSettings',
        'writeConnectionSettings',
        'deprovision',
        'cancelProvisioningOperation',
        'factoryReset',
        'resumePendingFactoryReset',
        'resumeUnjournaledFactoryReset',
        'cancelFactoryResetOperation',
        'listRecordings',
        'takeTransferMetadata',
        'confirmRecording',
        'cancelRecordingOperation',
        'cancelOtaOperation',
        'stopLogs',
        'configureWifi',
        'disconnectWifi',
        'readWifiStatus',
        'scanWifi',
        'cancelWifiOperation',
        'destroy',
      ]);
      expect(
        host.calls.map((HostCall call) => call.id),
        everyElement(matches(RegExp(r'^[0-9a-f]{32}$'))),
      );
    },
  );
}

const _countryDelivery = BotaCountryConfigurationDelivery(
  protocolVersion: 1,
  bindingGeneration: 7,
  countryAlpha2: 'GB',
  countryRevision: '9007199254740993',
  expectedFirmwareVersion: '1.2.0',
  document: BotaCountryConfigurationDocument(
    format: 'bota-country-config-v1',
    encoding: 'base64url',
    data: 'document',
  ),
);

PlatformException _nativeFailure(BotaSdkException failure) => PlatformException(
  code: 'bota_sdk_error',
  details: BotaErrorMessage(
    code: BotaErrorCodeMessage(name: failure.code.name),
    operation: BotaOperationMessage(name: failure.operation.name),
    retryable: failure.retryable,
    protocolStatus: failure.protocolStatus,
    detail: failure.detail,
  ),
);

Future<Object> _captureError(Future<Object?> future) async {
  try {
    await future;
  } on Object catch (error) {
    return error;
  }
  throw StateError('Expected the future to fail.');
}

final BotaDiscoveredDevice discoveredDevice = BotaDiscoveredDevice(
  id: 'peripheral',
  name: 'Bota Pin',
  deviceType: BotaDeviceType.botaPin,
  firmwareVersion: '1.2.0',
  pairingState: BotaPairingState.paired,
  rssi: -42,
  discoveredAt: DateTime.fromMillisecondsSinceEpoch(1700000000000, isUtc: true),
);

const BotaConnectedDevice connectedDevice = BotaConnectedDevice(
  id: 'peripheral',
  serialNumber: 'BP0001',
  deviceType: BotaDeviceType.botaPin,
  firmwareVersion: '1.2.0',
  isProvisioned: true,
  connectionState: BotaConnectionState.connected,
  mtu: 256,
);

const BotaFactoryResetCommand resetCommand = BotaFactoryResetCommand(
  commandId: 'reset-command',
  bindingGeneration: 3,
);

const BotaWifiCredentials wifiCredentials = BotaWifiCredentials(
  ssid: 'Bota Lab',
  password: 'password',
);
