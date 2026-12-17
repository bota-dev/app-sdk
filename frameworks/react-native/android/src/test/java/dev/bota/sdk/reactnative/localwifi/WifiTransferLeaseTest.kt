package dev.bota.sdk.reactnative.localwifi

import dev.bota.sdk.reactnative.localwifi.BotaLocalWifiTransportModule.Entry
import java.io.IOException
import java.net.ProtocolException
import java.util.concurrent.CompletableFuture
import javax.net.ssl.SSLHandshakeException
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class WifiTransferLeaseTest {
    private fun joined(id: String = "wifi", release: (Entry) -> Unit = {}) = Entry(id, release).apply {
        deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        completeJoin({ true }, {})
    }

    @Test fun onlyPromotedJoinsSurvivePauseAndStop() {
        val picker = Entry("picker").apply { joining = true }
        assertFalse(picker.canPromote())
        assertFalse(picker.retire(keepPendingJoin = true, keepProtected = true))
        assertTrue(picker.retire(keepProtected = true))
        val pending = joined()
        assertTrue(pending.retire(keepPendingJoin = true, keepProtected = true))
        assertFalse(pending.promoted())

        val lease = joined()
        assertTrue(lease.promoted())
        assertTrue(lease.awaitPromotion(0))
        assertFalse(lease.retire(keepPendingJoin = true, keepProtected = true))
        assertFalse(lease.retire(keepProtected = true))
        assertTrue(lease.protectedTransfer)
        assertTrue(lease.retire()) // Host destruction or explicit Stop
        assertFalse(lease.protectedTransfer)
    }

    @Test fun declinedAndTimedOutServicesCannotPromoteLater() {
        val refused = joined()
        refused.foregroundOnly()
        val timeout = joined()
        for (lease in listOf(refused, timeout)) {
            assertFalse(lease.awaitPromotion(0))
            assertFalse(lease.promoted())
            assertFalse(lease.retiring)
            assertTrue(lease.retire(keepProtected = true))
        }
    }

    @Test fun closeInterruptsServiceStartupAndReleasesOnce() {
        val released = mutableListOf<Entry>()
        val lease = joined { released.add(it) }
        val waiting = CompletableFuture.supplyAsync { lease.awaitPromotion(TimeUnit.SECONDS.toNanos(20)) }
        lease.close()
        assertFalse(waiting.get(2, TimeUnit.SECONDS))
        lease.close()
        assertFalse(lease.promoted())
        assertSame(lease, released.single())
    }

    @Test fun lateReleaseCannotStopReplacementService() {
        val slot = WifiServiceSlot()
        val first = joined("one")
        val second = joined("two")
        val later = WifiServiceSlot.Request(second, {}, {})
        assertTrue(slot.claim(WifiServiceSlot.Request(first, {}, {})))
        assertFalse(slot.claim(later))
        first.retire()
        assertTrue(slot.clear(first))
        assertTrue(slot.claim(later))
        assertFalse(slot.clear(first))
        assertSame(later, slot.current)
        assertTrue(second.promoted())
    }

    @Test fun expiryFencesBothPendingAndActiveServices() {
        val pending = joined().apply { deadline = System.nanoTime() }
        assertFalse(pending.promoted())
        assertFalse(pending.awaitPromotion(TimeUnit.SECONDS.toNanos(1)))
        val active = joined()
        assertTrue(active.promoted())
        active.deadline = System.nanoTime()
        assertTrue(active.retire(keepProtected = true))
    }

    @Test fun stopDuringServiceStartCannotPromoteOrRequestRecovery() {
        val lease = joined()
        val slot = WifiServiceSlot()
        assertTrue(slot.claim(WifiServiceSlot.Request(lease, {}, {})))
        lease.close()
        assertTrue(slot.clear(lease))
        assertFalse(lease.promoted())
        assertFalse(lease.retire(systemInterruption = true))
        assertFalse(lease.interruptedDuring(IOException(), 0))
    }

    @Test fun interruptionsRequireAJoinedLeaseAndSystemEvidence() {
        val picker = Entry("picker").apply { joining = true }
        picker.retire(systemInterruption = true)
        assertFalse(picker.interruptedDuring(IOException(), 0))
        val lease = joined()
        assertFalse(lease.interruptedDuring(IOException(), 0))
        assertTrue(lease.retire(keepProtected = true, systemInterruption = true))
        assertTrue(lease.interruptedDuring(IOException(), 0))
        assertFalse(lease.interruptedDuring(SSLHandshakeException("bad certificate"), 0))
        assertFalse(lease.interruptedDuring(ProtocolException(), 0))
        assertFalse(lease.interruptedDuring(PhoneWifiDisabled(), 0))
        assertFalse(lease.interruptedDuring(SecurityException(), 0))
    }

    @Test fun aServiceLossAndAnExpiredConnectedDeadlineAreRecoverable() {
        val promoted = joined()
        assertTrue(promoted.promoted())
        assertFalse(promoted.retire(keepProtected = true, systemInterruption = true))
        assertFalse(promoted.interruptedDuring(IOException(), 0))
        assertTrue(promoted.retire(systemInterruption = true))
        assertTrue(promoted.interruptedDuring(IllegalStateException(), 0))
        val expired = joined().apply { expiresAtRealtime = 12345 }
        assertFalse(expired.interruptedDuring(IOException(), 12344))
        assertTrue(expired.interruptedDuring(IOException(), 12345))
        assertFalse(expired.interruptedDuring(SSLHandshakeException("wrong peer"), 12345))
    }
}
