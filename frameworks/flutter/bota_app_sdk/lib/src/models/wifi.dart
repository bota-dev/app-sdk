import 'package:flutter/foundation.dart';

import 'device_operations.dart';

/// Application-owned authenticated POST. Return the decoded JSON response,
/// including structured server errors. Throw only for transport failures.
typedef BotaWifiPost =
    Future<Map<String, dynamic>> Function(
      String path,
      Map<String, dynamic> body,
    );

/// One verified binding on one BLE connection. Hand the SDK complete responses
/// without inspecting their contents. Close on sign-out or binding changes.
abstract interface class BotaWifiSetupSession {
  Future<void> onBound(Map<String, dynamic> confirmation);
  Future<void> onReconnect();
  Future<void> handleHeartbeat(Map<String, dynamic> response);
  Future<BotaWifiScanResult> scan();
  Future<BotaWifiConfigResult> connect({
    required String ssid,
    required String password,
  });
  Future<BotaWifiConfigResult> connectSaved({required String ssid});
  Future<BotaWifiConfigResult> disconnect();
  Future<BotaWifiStatus> status();
  Future<BotaSavedWifiCapabilities> savedCapabilities();
  Future<BotaSavedWifiList> listSaved();
  Future<BotaWifiConfigResult> forget({
    required String snapshotId,
    required int reference,
    required String ssid,
  });
  Future<void> close();
}

/// Signed project country document. Forward all fields unchanged.
final class BotaCountryConfigurationDocument {
  const BotaCountryConfigurationDocument({
    required this.format,
    required this.encoding,
    required this.data,
  });

  final String format;
  final String encoding;
  final String data;
}

/// A country_config from binding confirmation or a fresh authorized heartbeat.
final class BotaCountryConfigurationDelivery {
  const BotaCountryConfigurationDelivery({
    required this.protocolVersion,
    required this.bindingGeneration,
    required this.countryAlpha2,
    required this.countryRevision,
    required this.expectedFirmwareVersion,
    required this.document,
  });

  final int protocolVersion;
  final int bindingGeneration;
  final String countryAlpha2;
  final String countryRevision;
  final String expectedFirmwareVersion;
  final BotaCountryConfigurationDocument document;
}

/// Observation of a completed country write on the current connection.
final class BotaCountryConfigurationResult {
  const BotaCountryConfigurationResult({
    required this.result,
    required this.bindingGeneration,
    required this.countryAlpha2,
    required this.countryRevision,
  });

  final int result;
  final int bindingGeneration;
  final String countryAlpha2;
  final String countryRevision;
}

/// One-use Wi-Fi authorization. Never log, cache, or reuse it.
/// Keep the decimal request ID and UTC expiry text exactly as issued.
final class BotaWifiConfigGrant {
  BotaWifiConfigGrant({
    required this.format,
    required this.grantBlob,
    required this.keyBase64,
    required this.requestId,
    required this.authNonce,
    required this.action,
    required this.serialNumber,
    required this.bindingGeneration,
    required this.expiresAt,
  });

  final String format;
  final String grantBlob;
  final String keyBase64;
  final String requestId;
  final String authNonce;
  final String action;
  final String serialNumber;
  final int bindingGeneration;
  final String expiresAt;
}

final class BotaWifiCredentials {
  const BotaWifiCredentials({required this.ssid, required this.password});

  final String ssid;
  final String password;

  @override
  bool operator ==(Object other) =>
      other is BotaWifiCredentials &&
      ssid == other.ssid &&
      password == other.password;
  @override
  int get hashCode => Object.hash(ssid, password);
}

final class BotaWifiConfigResult {
  const BotaWifiConfigResult._(this.name, [this.rawValue]);
  const BotaWifiConfigResult.unknown(int rawValue)
    : this._('unknown', rawValue);

  static const success = BotaWifiConfigResult._('success');
  static const invalidGrant = BotaWifiConfigResult._('invalidGrant');
  static const grantExpired = BotaWifiConfigResult._('grantExpired');
  static const decryptionError = BotaWifiConfigResult._('decryptionError');
  static const storageError = BotaWifiConfigResult._('storageError');
  static const authFailed = BotaWifiConfigResult._('authFailed');

  final String name;
  final int? rawValue;

  @override
  bool operator ==(Object other) =>
      other is BotaWifiConfigResult &&
      name == other.name &&
      rawValue == other.rawValue;
  @override
  int get hashCode => Object.hash(name, rawValue);
  @override
  String toString() => rawValue == null ? name : '$name($rawValue)';
}

final class BotaWifiState {
  const BotaWifiState._(this.name, [this.rawValue]);
  const BotaWifiState.unknown(int rawValue) : this._('unknown', rawValue);

  static const idle = BotaWifiState._('idle');
  static const connecting = BotaWifiState._('connecting');
  static const connected = BotaWifiState._('connected');
  static const failed = BotaWifiState._('failed');
  static const disconnected = BotaWifiState._('disconnected');

  final String name;
  final int? rawValue;

  @override
  bool operator ==(Object other) =>
      other is BotaWifiState &&
      name == other.name &&
      rawValue == other.rawValue;
  @override
  int get hashCode => Object.hash(name, rawValue);
  @override
  String toString() => rawValue == null ? name : '$name($rawValue)';
}

final class BotaWifiStatus {
  const BotaWifiStatus({
    required this.state,
    this.signalStrength,
    this.ssid,
    this.lastError,
  });

  final BotaWifiState state;
  final int? signalStrength;
  final String? ssid;
  final String? lastError;

  @override
  bool operator ==(Object other) =>
      other is BotaWifiStatus &&
      state == other.state &&
      signalStrength == other.signalStrength &&
      ssid == other.ssid &&
      lastError == other.lastError;
  @override
  int get hashCode => Object.hash(state, signalStrength, ssid, lastError);
}

final class BotaWifiNetwork {
  const BotaWifiNetwork({
    required this.ssid,
    required this.quality,
    required this.isCurrent,
    required this.isOpen,
  });

  final String ssid;
  final int quality;
  final bool isCurrent;
  final bool isOpen;

  @override
  bool operator ==(Object other) =>
      other is BotaWifiNetwork &&
      ssid == other.ssid &&
      quality == other.quality &&
      isCurrent == other.isCurrent &&
      isOpen == other.isOpen;
  @override
  int get hashCode => Object.hash(ssid, quality, isCurrent, isOpen);
}

final class BotaWifiScanResult {
  BotaWifiScanResult({
    required List<BotaWifiNetwork> networks,
    this.currentSsid,
  }) : _networks = List<BotaWifiNetwork>.unmodifiable(networks);

  final List<BotaWifiNetwork> _networks;
  final String? currentSsid;

  List<BotaWifiNetwork> get networks => _networks;

  @override
  bool operator ==(Object other) =>
      other is BotaWifiScanResult &&
      listEquals(_networks, other._networks) &&
      currentSsid == other.currentSsid;
  @override
  int get hashCode => Object.hash(Object.hashAll(_networks), currentSsid);
}
