package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.core.CoreCapabilities
import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.host.EncryptedUploadV2HostException
import dev.bota.sdk.model.DeviceFlags
import dev.bota.sdk.model.DeviceState
import dev.bota.sdk.model.DeviceStatus
import dev.bota.sdk.model.DeviceWiFiScanResult
import dev.bota.sdk.model.LteStatus
import dev.bota.sdk.model.WiFiConnectionStatus
import dev.bota.sdk.model.WiFiScanUpdate
import dev.bota.sdk.model.WiFiStatusInfo
import dev.bota.sdk.model.WireValue
import dev.bota.sdk.model.CountryConfigurationDelivery
import dev.bota.sdk.model.CountryConfigurationDocument
import dev.bota.sdk.model.WiFiConfigGrant
import dev.bota.sdk.model.WiFiConfigResult
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Real Rust/JNI codec, simulated GATT. The vectors contain synthetic data only. */
class SecureWiFiManagerTest {
    @Test
    fun managementUsesCanonicalSealedV2AndV3AndInvalidatesDeletionReferences() = runTest {
        for (version in listOf(2, 3)) Fixture(version).use { f ->
            val fixture = vector("wifi-saved.vector.json")
            val cases = fixture.getJSONObject("versions").getJSONObject(version.toString()).getJSONArray("cases")
            var next = 0
            fun select(index: Int) {
                next = index
                val item = cases.getJSONObject(index)
                f.nonce = item.getJSONObject("response").getString("auth_nonce").hexBytes()
                f.result = item.getString("resultHex").hexBytes()
            }
            f.scanResponse = fixture.getString("capabilityHex").hexBytes()
            val setup = f.wifi.setupSession(f.device, "dev_synthetic", 2, { path, json ->
                assertTrue(path.endsWith("/wifi-config/grant"))
                val body = JSONObject(json)
                assertEquals(4, body.length())
                val grant = cases.getJSONObject(next).getJSONObject("response")
                assertEquals(grant.getString("action"), body.getString("action"))
                assertEquals(grant.getString("auth_nonce"), body.getString("auth_nonce"))
                grant.put("expires_at", Instant.now().plusSeconds(30).toString()).toString()
            }, { true })
            select(0)
            assertTrue(setup.savedCapabilities().forget)
            assertArrayEquals(fixture.getString("probeHex").hexBytes(), f.writes.single().second)
            val list = setup.listSaved()
            assertEquals(listOf("Home", "Office"), list.networks.map { it.ssid })
            assertEquals("578437695752307201", list.snapshotId)
            assertTrue(list.networks.first().isCurrent)
            assertTrue(list.networks.last().canForget)
            assertArrayEquals(cases.getJSONObject(0).getString("credentialHex").hexBytes(), f.writes.last().second)
            assertTrue(runCatching { setup.forget(list.snapshotId, 2, "Other") }.isFailure)
            select(1)
            assertEquals(WiFiConfigResult.Success, setup.forget(list.snapshotId, 2, "Office"))
            assertArrayEquals(cases.getJSONObject(1).getString("credentialHex").hexBytes(), f.writes.last().second)
            val writes = f.writes.size
            assertTrue(runCatching { setup.forget(list.snapshotId, 2, "Office") }.isFailure)
            assertEquals(writes, f.writes.size)
            assertEquals(0, f.signedWrites)
        }
    }

    @Test
    fun missingSavedCapabilityCannotIssueGrantsOrModifyProfiles() = runTest {
        Fixture().use { f ->
            val setup = f.setup()
            assertFalse(setup.savedCapabilities().list)
            assertTrue(runCatching { setup.listSaved() }.isFailure)
            assertTrue(f.calls.isEmpty())
            assertTrue(f.writes.all { it.first == Gatt.WifiScan })
        }
    }

    @Test
    fun onboardingUsesScopedHeartbeatWhenConfirmationHasNoDocumentAndIgnoresLateGrants() = runTest {
        Fixture().use { f ->
            var current = true
            val paths = mutableListOf<String>()
            val setup = f.setup({ path, body ->
                paths.add(path)
                assertEquals(7L, body.getLong("binding_generation"))
                if (path.endsWith("/country-sync")) {
                    val reply = JSONObject().put("country_sync_result", "accepted")
                    if (body.getBoolean("force")) reply.put("country_config", f.signedCountry)
                    else assertEquals("applied", body.getJSONObject("state").getString("status"))
                    reply
                } else {
                    assertEquals(3, body.getInt("protocol_version"))
                    assertEquals(f.response.getString("auth_nonce"), body.getString("auth_nonce"))
                    assertEquals("set", body.getString("action"))
                    assertEquals(4, body.length())
                    current = false
                    f.response
                }
            }) { current }
            assertTrue(runCatching { setup.connectSaved("Guest") }.isFailure)
            assertEquals(listOf("country-sync", "country-sync", "wifi-config/grant"),
                paths.map { it.removePrefix("/api/devices/dev_synthetic/") })
            assertFalse(current)
            assertTrue(f.writes.isEmpty())
        }
    }

    @Test
    fun onboardingReportsOnlyDeviceRejectionsAndStopsWhenTheProjectChanges() = runTest {
        Fixture().use { f ->
            var revision = "4"
            val reports = mutableListOf<JSONObject>()
            val setup = f.setup({ path, body ->
                assertTrue(path.endsWith("/country-sync"))
                if (body.has("state")) reports += body.getJSONObject("state")
                val next = JSONObject(f.signedCountry.toString())
                if (body.has("state")) next.put("country_revision", revision)
                JSONObject().put("country_sync_result", "accepted").put("country_config", next)
            }) { true }
            assertTrue(runCatching { setup.connect("Guest", "") }.isFailure)
            assertFalse(f.reads.contains(Gatt.AuthNonce))
            assertEquals("applied", reports.single().getString("status"))
            // A heartbeat may repeat the current signed configuration.
            revision = "3"
            assertEquals(revision, setup.onBound(f.confirmation.toString()).countryRevision)
            f.rejection = 255u
            assertTrue(runCatching { setup.onBound(f.confirmation.toString()) }.isFailure)
            assertEquals("failed", reports.last().getString("status"))
            assertEquals(255, reports.last().getInt("result"))
            f.insecure = true
            assertTrue(runCatching { setup.onBound(f.confirmation.toString()) }.isFailure)
            assertEquals(3, reports.size)
            assertTrue(f.writes.isEmpty())
        }
    }

    @Test
    fun setupUsesConfirmationHeartbeatAndRecoveredBindingAndNeverPostsCredentials() = runTest {
        Fixture().use { f ->
            val setup = f.setup()
            assertEquals("CN", setup.onBound(f.confirmation.toString()).countryAlpha2)
            assertEquals(1, f.calls.size)
            assertEquals("applied", f.calls.single().second.getJSONObject("state").getString("status"))
            val missing = f.confirmation.apply { remove("country_config") }
            setup.onBound(missing.toString())
            setup.onReconnect()
            assertNull(setup.handleHeartbeat("""{"country_sync_result":"accepted"}"""))
            assertEquals("3", setup.handleHeartbeat(f.delivery.toString())?.countryRevision)
            assertEquals(4, f.signedWrites)
            assertEquals(WiFiConfigResult.Success, setup.connect("Audit-Network", "Audit-Only-123"))
            assertEquals(5, f.signedWrites)
            assertEquals(4, f.calls.last().second.length())
            assertTrue(f.calls.none { it.second.toString().contains("Audit-") })
            assertTrue(runCatching { setup.connectSaved("Guest") }.isFailure)
            assertEquals(1, f.writes.count { it.first == Gatt.WifiCredential })
        }
    }

    @Test
    fun setupRejectsAValidCountryDocumentSignedForAnotherDeviceID() = runTest {
        Fixture().use { f ->
            val setup = f.wifi.setupSession(f.device, "dev_other", 7, { _, _ -> f.delivery.toString() }) { true }
            assertTrue(runCatching { setup.connect("Guest", "") }.isFailure)
            assertFalse(f.reads.contains(Gatt.AuthNonce))
            assertEquals(0, f.signedWrites)
        }
    }

    @Test
    fun scanCanProceedOfflineButJoiningRequiresSuccessAndDisconnectSkipsCountry() = runTest {
        Fixture().use { f ->
            val setup = f.setup({ path, _ ->
                if (path.endsWith("/country-sync")) throw IllegalStateException("backend private detail")
                JSONObject().put("error", JSONObject().put("code", "not_found"))
            })
            assertEquals(0, setup.scan().networks.size)
            val error = runCatching { setup.connectSaved("Guest") }.exceptionOrNull()
            assertTrue(error is BotaSDKError && !error.message.orEmpty().contains("private"))
            assertFalse(f.reads.contains(Gatt.AuthNonce))
            assertEquals(WiFiConnectionStatus.Idle, setup.status().status)
            val count = f.calls.size
            assertTrue(runCatching { setup.disconnect() }.isFailure)
            assertEquals(count + 1, f.calls.size)
            assertEquals("disconnect", f.calls.last().second.getString("action"))
            assertTrue(f.reads.contains(Gatt.AuthNonce))
        }
    }

    @Test
    fun countryReportTimeoutIsRetriedButAnExplicitStaleBindingStopsTheGrant() = runTest {
        Fixture().use { f ->
            var timeout = true
            val setup = f.setup({ path, body ->
                when {
                    path.endsWith("/grant") -> f.validGrant
                    body.has("state") && timeout -> awaitCancellation()
                    else -> f.delivery
                }
            })
            assertEquals(WiFiConfigResult.Success, setup.connectSaved("Guest"))
            timeout = false
            val count = f.calls.size
            setup.handleHeartbeat("""{"country_sync_result":"accepted"}""")
            assertEquals(count + 1, f.calls.size)
            assertEquals("applied", f.calls.last().second.getJSONObject("state").getString("status"))
        }
        Fixture().use { f ->
            val setup = f.setup({ _, body ->
                if (body.has("state")) JSONObject("""{"error":{"code":"stale_binding"}}""") else f.delivery
            })
            assertTrue(runCatching { setup.connect("Guest", "") }.isFailure)
            assertFalse(f.reads.contains(Gatt.AuthNonce))
        }
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun latePostCannotContinueTheOperationOrStartAGrant() = runTest {
        Fixture().use { f ->
            val setup = f.setup({ _, _ ->
                withContext(NonCancellable) { delay(25_000) }
                f.delivery
            })
            val error = runCatching { setup.connect("Guest", "") }.exceptionOrNull()
            assertTrue(error is BotaSDKError)
            assertEquals(20_000L, testScheduler.currentTime)
            assertEquals(0, f.signedWrites)
            assertFalse(f.reads.contains(Gatt.AuthNonce))
        }
    }

    @Test
    fun rejectsWrongHeartbeatScopeOrAnExpiredAppSessionEvenForScanning() = runTest {
        Fixture().use { f ->
            assertTrue(runCatching {
                f.setup().handleHeartbeat(f.delivery.put("device_id", "dev_other").toString())
            }.isFailure)
            assertTrue(runCatching {
                f.setup().handleHeartbeat(f.delivery.put("binding_generation", 8).toString())
            }.isFailure)
            val expired = f.setup({ _, _ -> JSONObject("""{"error":{"code":"session_expired"}}""") })
            assertTrue(runCatching { expired.scan() }.isFailure)
            f.paired = false
            assertTrue(runCatching { f.setup().status() }.isFailure)
            assertEquals(0, f.signedWrites)
            assertTrue(f.writes.isEmpty())
        }
    }

    @Test
    fun unavailableResultReportDoesNotPreventJoinAndIsRetriedOnNextRequest() = runTest {
        Fixture().use { f ->
            val setup = f.setup({ path, body ->
                when {
                    path.endsWith("/grant") -> f.validGrant
                    body.optBoolean("force") -> f.delivery
                    else -> JSONObject("""{"country_sync_result":"unavailable"}""")
                }
            })
            assertEquals(WiFiConfigResult.Success, setup.connectSaved("Guest"))
            setup.onReconnect()
            val retry = f.calls[3].second
            assertEquals(true, retry.getBoolean("force"))
            assertEquals("applied", retry.getJSONObject("state").getString("status"))
        }
    }

    @Test
    fun setupRejectsOtaBusyPairingAndChangedConnectionAndCancelsPendingRequestsOnClose() = runTest {
        Fixture().use { f ->
            val started = CompletableDeferred<Unit>()
            val beforePairing = f.setup()
            f.state = DeviceState.Ota
            assertTrue(runCatching { beforePairing.scan() }.isFailure)
            f.state = DeviceState.Idle
            f.paired = false
            assertTrue(runCatching { beforePairing.onReconnect() }.isFailure)
            assertTrue(f.calls.isEmpty())
            f.paired = true
            val setup = f.setup({ _, _ -> started.complete(Unit); awaitCancellation() })
            val task = launch { runCatching { setup.connect("Guest", "") } }
            started.await()
            val busy = runCatching { f.wifi.readProvisioningVersion(f.device) }.exceptionOrNull()
            assertEquals(BotaErrorCode.OperationInProgress, (busy as BotaSDKError.Core).code)
            setup.close()
            task.join()
            assertTrue(runCatching { setup.scan() }.isFailure)
            val replacement = f.setup()
            f.reconnect()
            assertTrue(runCatching { replacement.status() }.isFailure)
            assertEquals(0, f.signedWrites)
            assertTrue(f.writes.isEmpty())
        }
    }

    @Test
    fun savedReconnectUsesASetGrantWithNoPassword() = runTest {
        Fixture().use { f ->
            val invalid = runCatching { f.wifi.configureSecure(f.device, "Guest", "extra", f.grant(requestId = "42"), useSaved = true) }
            assertTrue(invalid.isFailure && f.writes.isEmpty())
            assertEquals(WiFiConfigResult.Success, f.wifi.configureSecure(f.device, "Guest", "", f.grant(), useSaved = true))
        }
    }

    @Test
    fun uncertainNotificationCleanupBlocksAnotherAttemptOnThatConnection() = runTest {
        Fixture().use { f ->
            f.failUnsubscribe = true
            val validReceipt = f.result
            f.result = null
            assertTrue(runCatching { f.configure(f.grant(requestId = "42")) }.isFailure)
            f.failUnsubscribe = false
            f.result = validReceipt
            val count = f.writes.size
            assertTrue(runCatching { f.configure(f.grant()) }.isFailure)
            assertEquals(count, f.writes.size)
            f.reconnect()
            assertEquals(WiFiConfigResult.Success, f.configure(f.grant()))
        }
    }

    @Test
    fun countryUsesLiveLinkAndFirmwareAndPreservesFirmwareRejection() = runTest {
        Fixture().use { f ->
            val result = f.wifi.applyCountryConfiguration(f.device, f.country)
            assertEquals(0, result.result)
            assertEquals("CN", result.countryAlpha2)
            assertEquals("3", result.countryRevision)
            assertEquals(7L, result.bindingGeneration)
            assertEquals(listOf(Gatt.LinkSecurity, Gatt.FirmwareRevision), f.reads)
            assertEquals(1, f.signedWrites)
            f.rejection = 255u
            val error = runCatching { f.wifi.applyCountryConfiguration(f.device, f.country) }.exceptionOrNull()
            assertEquals(255.toUShort(), (error as BotaSDKError.Core).protocolStatus)
        }
    }

    @Test
    fun rejectsWrongCountryEnvelopeOrConnectionBeforeWrite() = runTest {
        Fixture().use { f ->
            for (bad in listOf(
                f.country.copy(countryAlpha2 = "US"), f.country.copy(bindingGeneration = 8),
                f.country.copy(countryRevision = "4"), f.country.copy(expectedFirmwareVersion = "different"),
                f.country.copy(protocolVersion = 2), f.country.copy(document = f.country.document.copy(encoding = "base64")),
                f.country.copy(document = f.country.document.copy(data = f.country.document.data + "=")),
            )) assertTrue(runCatching { f.wifi.applyCountryConfiguration(f.device, bad) }.isFailure)
            f.replaceOn = Gatt.FirmwareRevision
            assertTrue(runCatching { f.wifi.applyCountryConfiguration(f.device, f.country) }.isFailure)
            f.insecure = true
            assertTrue(runCatching { f.wifi.applyCountryConfiguration(f.device, f.country) }.isFailure)
            assertTrue(runCatching { f.wifi.readProvisioningVersion(f.device) }.isFailure)
            assertTrue(runCatching { f.configure(f.grant()) }.isFailure)
            assertEquals(0, f.signedWrites)
            assertTrue(f.writes.isEmpty())
        }
    }

    @Test
    fun secureSetUsesBothPublishedVectorsAndConsumesEachGrantOnce() = runTest {
        for (version in listOf(2, 3)) Fixture(version).use { f ->
            val grant = f.grant()
            assertFalse(grant.toString().contains(grant.keyBase64))
            assertEquals(version, f.wifi.readProvisioningVersion(f.device))
            assertEquals(WiFiConfigResult.Success, f.configure(grant))
            assertEquals(listOf(Gatt.LinkSecurity, Gatt.WifiGrant, Gatt.AuthNonce), f.reads.takeLast(3))
            assertTrue(f.writes.dropLast(1).all { it.first == Gatt.WifiGrant })
            assertEquals(Gatt.WifiCredential, f.writes.last().first)
            assertArrayEquals(f.vector.getString("credentialHex").hexBytes(), f.writes.last().second)
            assertEquals(1, f.removed)
            val count = f.writes.size
            assertTrue(runCatching { f.configure(grant) }.isFailure)
            assertTrue(runCatching { f.configure(f.grant()) }.isFailure)
            assertEquals(count, f.writes.size)
        }
    }

    @Test
    fun noWriteOnMismatchExpiryOrLossAndNoSuccessFromOrdinaryStatus() = runTest {
        Fixture().use { f ->
            for (grant in listOf(f.grant(version = 2), f.grant(expires = Instant.EPOCH.toString()),
                f.grant(nonce = "01".repeat(16)), f.grant(serial = "other"))) {
                assertTrue(runCatching { f.configure(grant) }.isFailure)
            }
            f.replaceOn = Gatt.AuthNonce
            assertTrue(runCatching { f.configure(f.grant()) }.isFailure)
            assertTrue(f.writes.isEmpty())
            f.replaceOn = null
            f.result = null
            assertTrue(runCatching { f.configure(f.grant(requestId = "42")) }.isFailure)
            f.result = f.vector.getString("successHex").hexBytes().also { it[it.lastIndex]++ }
            assertTrue(runCatching { f.configure(f.grant()) }.isFailure)
            assertEquals(2, f.removed)
        }
    }

    @Test
    fun statusUpdatesAndSecureConfigurationCannotCompeteForNotifications() = runTest {
        Fixture().use { f ->
            val reader = launch { f.wifi.statusUpdates(f.device).collect {} }
            f.subscribed.await()
            val error = runCatching { f.configure(f.grant()) }.exceptionOrNull() as BotaSDKError.Core
            assertEquals(BotaErrorCode.OperationInProgress, error.code)
            assertTrue(f.writes.isEmpty())
            reader.cancelAndJoin()
            f.unsubscribed.await()
            assertEquals(1, f.removed)
        }
    }

    @Test
    fun replacingTheGattSessionAfterAGrantChunkNeverWritesCredentialsOrUnsubscribesOnTheNewLink() = runTest {
        Fixture().use { f ->
            f.replaceAfterWrite = true
            val error = runCatching { f.configure(f.grant()) }.exceptionOrNull() as BotaSDKError.Core
            assertEquals(BotaErrorCode.NotConnected, error.code)
            assertEquals(Gatt.WifiGrant, f.writes.single().first)
            assertEquals(0, f.removed)
        }
    }

    @Test
    fun cancellationReleasesTheSubscriptionAndOwnership() = runTest {
        Fixture().use { f ->
            f.waitForResult = true
            val task = launch { runCatching { f.configure(f.grant(requestId = "42")) } }
            f.submitted.await()
            f.wifi.cancelCurrentOperation()
            task.join()
            assertEquals(1, f.removed)
            f.waitForResult = false
            assertEquals(WiFiConfigResult.Success, f.configure(f.grant()))
        }
    }

    private class Fixture(val version: Int = 3) : AutoCloseable {
        val vector = vector("wifi-config-v$version.vector.json")
        val response = vector.getJSONObject("response")
        val device = SecureRuntimeFixture().device.copy(serialNumber = response.getString("serial_number"), mtu = 185, firmwareVersion = "1.2.0")
        val country = CountryConfigurationDelivery(
            1, 7, "CN", "3", "1.2.0", CountryConfigurationDocument(
                "bota-country-config-v1", "base64url", vector("vectors/country-config-v1.json").getJSONObject("document").getString("data"),
            ),
        )
        val signedCountry = JSONObject().put("protocol_version", 1).put("binding_generation", 7)
            .put("country_alpha2", "CN").put("country_revision", "3").put("expected_firmware_version", "1.2.0")
            .put("document", vector("vectors/country-config-v1.json").getJSONObject("document"))
        val wifi = WiFiManager()
        val confirmation get() = JSONObject().put("state", "paired").put("device_id", "dev_synthetic")
            .put("binding_generation", 7).put("country_config", signedCountry)
        val delivery get() = JSONObject().put("country_sync_result", "accepted").put("country_config", signedCountry)
        val validGrant get() = JSONObject(response.toString()).put("binding_generation", 7)
            .put("expires_at", Instant.now().plusSeconds(60).toString())
        val calls = mutableListOf<Pair<String, JSONObject>>()
        var state = DeviceState.Idle
        var paired = true
        var nonce: ByteArray? = null
        var scanResponse = byteArrayOf(2)
        fun setup(
            post: suspend (String, JSONObject) -> JSONObject = { path, _ -> if (path.endsWith("/grant")) validGrant else delivery },
            isCurrent: () -> Boolean = { true },
        ) = wifi.setupSession(device, "dev_synthetic", 7, { path, json ->
            val body = JSONObject(json)
            calls += path to body
            post(path, body).toString()
        }, isCurrent)
        val reads = mutableListOf<UUID>()
        val writes = mutableListOf<Pair<UUID, ByteArray>>()
        var signedWrites = 0
        var rejection: UShort? = null
        var replaceOn: UUID? = null
        var replaceAfterWrite = false
        var gatt = "gatt-1"
        var insecure = false
        var removed = 0
        var failUnsubscribe = false
        var waitForResult = false
        val submitted = CompletableDeferred<Unit>()
        val subscribed = CompletableDeferred<Unit>()
        val unsubscribed = CompletableDeferred<Unit>()
        var result: ByteArray? = vector.getString("successHex").hexBytes()
        private val mapper = CoreModelMapper()
        private val connection = dev.bota.sdk.internal.DeviceConnectionRegistry()
        private val runtime = DeviceRuntime(
            engine = SecureWorkflowRunner(), capabilities = CoreCapabilities.Bluetooth + CoreCapabilities.Timer,
            authorize = {}, disconnect = {}, readStatus = { byteArrayOf() }, statusUpdates = { error("unused") },
            stopStatusUpdates = {}, decodeStatus = {
                DeviceStatus(100, storageTotalMb = 100, storageUsedMb = 1, state = WireValue.Known(state),
                    pendingRecordings = 0, lastTimeSyncAt = null, flags = DeviceFlags(false, false, false, false, false, false),
                    timestamp = 0u, lteStatus = WireValue.Known(LteStatus.Off))
            }, closeResources = mapper::close,
            createWiFiScanCommand = { byteArrayOf(1) },
            parseWiFiScanResult = { WiFiScanUpdate.Done(DeviceWiFiScanResult(emptyList(), null)) },
            parseWiFiStatusInfo = { WiFiStatusInfo(WiFiConnectionStatus.Idle, 0u, null) },
            connection = connection, connectionMtu = { 185 }, connectionIdentity = { gatt },
            wifiCodec = mapper,
            sendBoundDocument = { _, kind, bytes, isCurrent, sameConnection ->
                assertTrue(isCurrent() && sameConnection())
                assertEquals(8.toUByte(), kind)
                assertArrayEquals(vector("vectors/country-config-v1.json").getString("documentHex").hexBytes(), bytes)
                signedWrites++
                rejection?.let { throw EncryptedUploadV2HostException(17u, false, it, "denied") }
            },
            directRead = { _, _, characteristic ->
                reads += characteristic
                if (replaceOn == characteristic) connection.set(device)
                when (characteristic) {
                    Gatt.PairingState -> byteArrayOf(if (paired) 2 else 0)
                    Gatt.WifiStatus -> byteArrayOf(0, 0, 0)
                    Gatt.LinkSecurity -> if (insecure) ByteArray(4) else byteArrayOf(1, 1, 16, 0)
                    Gatt.FirmwareRevision -> "1.2.0".encodeToByteArray()
                    Gatt.WifiGrant -> if (version == 3) "b20307001d027e00".hexBytes() else "b2020700fd017e00".hexBytes()
                    Gatt.AuthNonce -> nonce?.copyOf() ?: response.getString("auth_nonce").hexBytes()
                    else -> error("unexpected read")
                }
            },
            directWrite = { _, _, characteristic, value ->
                writes += characteristic to value.copyOf()
                if (replaceAfterWrite) gatt = "gatt-2"
                if (characteristic == Gatt.WifiCredential) submitted.complete(Unit)
            },
            directSubscribe = { _, _, characteristic ->
                if (characteristic == Gatt.WifiScan) flow { emit(scanResponse) } else {
                    assertEquals(Gatt.WifiStatus, characteristic)
                    subscribed.complete(Unit)
                    flow {
                        submitted.await()
                        if (waitForResult) awaitCancellation()
                        emit(byteArrayOf(2, 50, 0))
                        result?.let { emit(it) }
                    }
                }
            },
            directUnsubscribe = { _, _, _ ->
                removed++
                unsubscribed.complete(Unit)
                if (failUnsubscribe) error("unconfirmed")
            },
        )

        init { connection.set(device); wifi.attach(runtime) }

        fun reconnect() { connection.clear(); connection.set(device) }

        fun grant(
            version: Int = this.version,
            nonce: String = response.getString("auth_nonce"),
            requestId: String = response.getString("request_id"),
            serial: String = device.serialNumber,
            expires: String = Instant.now().plusSeconds(60).toString(),
        ) = WiFiConfigGrant(
            "bota-wifi-config-v$version", response.getString("envelope_base64"), response.getString("key_base64"),
            requestId, nonce, response.getString("action"), serial,
            response.getLong("binding_generation"), expires,
        )

        suspend fun configure(grant: WiFiConfigGrant) = wifi.configureSecure(device, "Audit-Network", "Audit-Only-123", grant)
        override fun close() = runtime.close()
    }

    private companion object {
        fun String.hexBytes(): ByteArray = chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        fun vector(name: String): JSONObject {
            val root = generateSequence(File(checkNotNull(System.getProperty("user.dir")))) { it.parentFile }
                .first { File(it, "protocol/$name").isFile }
            return JSONObject(File(root, "protocol/$name").readText())
        }
    }
}
