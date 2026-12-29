import 'dart:async';
import 'package:bota_app_sdk/bota_app_sdk.dart';
import 'package:bota_app_sdk/src/generated/bota_api.g.dart';
import 'package:bota_app_sdk/src/pigeon_platform.dart';
import 'package:flutter_test/flutter_test.dart';
import 'support/in_memory_bota_host_api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late InMemoryBotaHostApi host;
  late PigeonBotaPlatform platform;
  late BotaDeviceClient client;
  setUp(() async {
    host = InMemoryBotaHostApi();
    platform = PigeonBotaPlatform(hostApi: host);
    client = BotaDeviceClient.forTesting(platform);
    await client.configure();
  });
  tearDown(() => client.destroy());
  BotaLocalWifiDelivery delivery([String? serial]) => BotaLocalWifiDelivery(
    deviceId: 'dev_test',
    serialNumber: serial ?? testConnectedDevice.serialNumber,
    bindingGeneration: 2,
    operationId: '00000000-0000-4000-8000-000000000001',
  );
  test(
    'handover, offline resume and confirmation use one owner after app restart',
    () async {
      final selection =
          (await client.recordings.listEncryptedUploadV2Recordings(
            testConnectedDevice,
          )).single;
      final states = <BotaHandoverState>[];
      late String request;
      host.handover = (id) {
        request = id;
        platform.onHandoverState('stale', true);
        platform.onHandoverState(id, false);
        platform.onHandoverState(id, true);
        platform.onHandoverState(
          id,
          false,
        ); // A late dispatch cannot reverse takeover.
      };
      expect(
        await client.recordings.startLocalWifiHandover(
          testConnectedDevice,
          selection,
          delivery(),
          onState: states.add,
        ),
        BotaDeliveryStatus.pendingUpload,
      );
      platform.onHandoverState(request, true);
      expect(states, [BotaHandoverState.pending, BotaHandoverState.active]);
      await client.destroy();
      client = BotaDeviceClient.forTesting(PigeonBotaPlatform(hostApi: host));
      await client.configure();
      expect(
        await client.recordings.resumeLocalWifiDelivery(delivery()),
        BotaDeliveryStatus.dormant,
      );
      expect(
        await client.recordings.resumeLocalWifiDelivery(delivery(), wake: true),
        BotaDeliveryStatus.pendingConfirmation,
      );
      expect(
        await client.recordings.confirmLocalWifiDelivery(
          testConnectedDevice,
          delivery(),
        ),
        BotaDeliveryStatus.confirmed,
      );
      expect(host.deliveryKeys.map((key) => key.operationId).toSet(), {
        delivery().operationId,
      });
      expect(host.deliveryKeys, hasLength(4));
      expect(host.methodNames, isNot(contains('confirmRecording')));
    },
  );
  test('markers keep BLE and never authorize offline handover', () async {
    host.marked = true;
    final selection = (await client.recordings.listEncryptedUploadV2Recordings(
      testConnectedDevice,
    )).single;
    await expectLater(
      client.recordings.startLocalWifiHandover(
        testConnectedDevice,
        selection,
        delivery(),
      ),
      throwsArgumentError,
    );
    await expectLater(
      client.recordings.confirmLocalWifiDelivery(
        testConnectedDevice,
        delivery('wrong'),
      ),
      throwsArgumentError,
    );
    expect(host.deliveryKeys, isEmpty);
    await client.recordings.syncEncryptedRecordingV2(
      testConnectedDevice,
      selection,
      deviceId: 'dev_test',
      bindingGeneration: 2,
      operationId: delivery().operationId,
      transport: BotaUploadTransport.localWifi,
    );
    expect(host.syncedMarkers, true);
  });
  test(
    'grants are bound to live operation, serial, action and recording and consumed once',
    () async {
      var index = 0;
      final actions = <String>[];
      host.command = (id, action, uuid) async {
        final request = BotaCommandGrantRequestMessage(
          operationId: id,
          requestId: (++index).toString().padLeft(32, '0'),
          serialNumber: 'wrong',
          action: action,
          recordingUuid: uuid,
          nonce: 'nonce',
        );
        await expectLater(
          platform.requestCommandGrant(request),
          throwsA(anything),
        );
        request.serialNumber = testConnectedDevice.serialNumber;
        expect(
          (await platform.requestCommandGrant(request)).grantBlob,
          'grant',
        );
        await expectLater(
          platform.requestCommandGrant(request),
          throwsA(anything),
        );
        actions.add(action);
      };
      Future<String> issue(String nonce) async {
        expect(nonce, 'nonce');
        return 'grant';
      }

      final control = client.controls;
      await control.requestStartRecording(testConnectedDevice, grant: issue);
      await control.requestPauseRecording(
        testConnectedDevice,
        recordingUuid: 'recording',
        grant: issue,
      );
      await control.requestResumeRecording(
        testConnectedDevice,
        recordingUuid: 'recording',
        grant: issue,
      );
      await control.requestStopRecording(
        testConnectedDevice,
        recordingUuid: 'recording',
        grant: issue,
      );
      await client.provisioning.deprovisionAuthorized(
        testConnectedDevice,
        grant: issue,
      );
      expect(actions, ['start', 'pause', 'resume', 'stop', 'deprovision']);
    },
  );
  test('local transfer stays on the v2 route', () async {
    final selection = (await client.recordings.listEncryptedUploadV2Recordings(
      testConnectedDevice,
    )).single;
    await client.recordings.syncEncryptedRecordingV2(
      testConnectedDevice,
      selection,
      deviceId: 'dev_test',
      bindingGeneration: 2,
      operationId: '00000000-0000-4000-8000-000000000001',
      transport: BotaUploadTransport.localWifi,
    );
    expect(host.calls.last.value, [
      'recording',
      4,
      'dev_test',
      2,
      '00000000-0000-4000-8000-000000000001',
      'localWifi',
    ]);
  });
  test(
    'live pairing, activity and diagnostics come from the selected native connection',
    () async {
      expect(
        await client.controls.readPairingState(testConnectedDevice),
        BotaPairingState.paired,
      );
      final activity = await client.controls.readRecordingActivity(
        testConnectedDevice,
      );
      expect(activity?.state, 'paused');
      final events = await client.logs.readDiagnosticEvents(
        testConnectedDevice,
      );
      expect(events.events.single.eventId, 'event');
      await client.logs.acknowledgeDiagnosticEvents(
        testConnectedDevice,
        acceptedEventIds: ['event'],
      );
      expect(host.calls.last.value, ['event']);
    },
  );
  test(
    'disconnect revokes a pending grant before its backend replies',
    () async {
      final pending = Completer<String>();
      final issued = Completer<void>();
      host.command = (id, action, uuid) async {
        await platform.requestCommandGrant(
          BotaCommandGrantRequestMessage(
            operationId: id,
            requestId: '9' * 32,
            serialNumber: testConnectedDevice.serialNumber,
            action: action,
            recordingUuid: uuid,
            nonce: 'nonce',
          ),
        );
      };
      final start = client.controls.requestStartRecording(
        testConnectedDevice,
        grant: (nonce) {
          issued.complete();
          return pending.future;
        },
      );
      final rejected = expectLater(start, throwsA(isA<BotaSdkException>()));
      await issued.future;
      await client.devices.disconnect();
      pending.complete('late');
      await rejected;
    },
  );

  test(
    'authorized OTA requests a grant only on matching verified image and subscription',
    () async {
      const image = BotaFirmwareImage(
        sourceId: 'source',
        version: '2',
        sizeBytes: 10,
        crc32: 1,
      );
      var issued = 0;
      Future<String> issue() async {
        issued++;
        return 'grant';
      }

      expect(
        () => client.ota.updateAuthorized(
          testConnectedDevice,
          image,
          sha256: 'bad',
          grant: issue,
        ),
        throwsArgumentError,
      );
      final sub = client.ota
          .updateAuthorized(
            testConnectedDevice,
            image,
            sha256: 'a' * 64,
            grant: issue,
          )
          .listen((_) {});
      final request =
          host.subscriptions.values.single
              as BotaFirmwareUpdateSubscriptionMessage;
      expect(request.sha256, 'a' * 64);
      expect(issued, 0);
      final callback = BotaCommandGrantRequestMessage(
        operationId: host.subscriptions.keys.single,
        serialNumber: testConnectedDevice.serialNumber,
        action: 'updateFirmware',
        requestId: '2' * 32,
        sha256: 'b' * 64,
      );
      await expectLater(
        platform.requestCommandGrant(callback),
        throwsA(anything),
      );
      expect(issued, 0);
      callback.sha256 = 'a' * 64;
      expect((await platform.requestCommandGrant(callback)).grantBlob, 'grant');
      callback.requestId = '3' * 32;
      await expectLater(
        platform.requestCommandGrant(callback),
        throwsA(anything),
      );
      await sub.cancel();
      await expectLater(
        platform.requestCommandGrant(callback),
        throwsA(anything),
      );
      expect(issued, 1);
    },
  );

  test(
    'cancelling OTA rejects a grant arriving from a suspended backend',
    () async {
      final issued = Completer<void>();
      final pending = Completer<String>();
      final sub = client.ota
          .updateAuthorized(
            testConnectedDevice,
            const BotaFirmwareImage(
              sourceId: 'source',
              version: '2',
              sizeBytes: 10,
              crc32: 1,
            ),
            sha256: 'a' * 64,
            grant: () {
              issued.complete();
              return pending.future;
            },
          )
          .listen((_) {});
      final request = BotaCommandGrantRequestMessage(
        operationId: host.subscriptions.keys.single,
        requestId: '1' * 32,
        serialNumber: testConnectedDevice.serialNumber,
        action: 'updateFirmware',
        sha256: 'a' * 64,
      );
      final rejected = expectLater(
        platform.requestCommandGrant(request),
        throwsA(anything),
      );
      await issued.future;
      await sub.cancel();
      pending.complete('late');
      await rejected;
    },
  );

  test('saved networks use the native snapshot, reference and SSID', () async {
    var index = 0;
    final posted = <String>[];
    host.savedGrant = (op, sessionId, action) async {
      await platform.postWifiRequest(
        BotaWifiPostRequestMessage(
          operationId: op,
          requestId: (++index).toString().padLeft(32, '0'),
          sessionId: sessionId,
          path: '/api/devices/dev_test/wifi-config/grant',
          bodyJson: '{"action":"$action"}',
        ),
      );
    };
    final session = await client.wifi.setupSession(
      testConnectedDevice,
      deviceId: 'dev_test',
      bindingGeneration: 2,
      post: (_, body) async {
        posted.add(body['action'] as String);
        return {};
      },
    );
    expect((await session.savedCapabilities()).forget, isTrue);
    final list = await session.listSaved();
    final network = list.networks.single;
    await session.forget(
      snapshotId: list.snapshotId,
      reference: network.reference,
      ssid: network.ssid,
    );
    expect(host.calls.last.value, ['snapshot', 1, 'network']);
    expect(posted, ['list_saved', 'forget']);
    await session.close();
    await expectLater(session.listSaved(), throwsA(isA<BotaSdkException>()));
  });
  test(
    'explicit encrypted v2 routes never invoke legacy sync or confirm',
    () async {
      final selection =
          (await client.recordings.listEncryptedUploadV2Recordings(
            testConnectedDevice,
          )).single;
      await client.recordings.syncEncryptedRecordingV2(
        testConnectedDevice,
        selection,
        deviceId: 'dev_test',
        bindingGeneration: 2,
        operationId: '00000000-0000-4000-8000-000000000001',
      );
      expect(host.methodNames, [
        'configure',
        'listEncryptedUploadV2Recordings',
        'syncEncryptedRecordingV2',
      ]);
    },
  );
}
