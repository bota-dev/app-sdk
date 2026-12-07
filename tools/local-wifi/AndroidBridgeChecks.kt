package dev.bota.sdk.reactnative.localwifi

import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.withLock

fun main() {
    // Exercise both orderings of Android's Wi-Fi availability and Activity-resume callbacks.
    for (resumeBeforeNetwork in listOf(true, false)) {
        val entry = pendingJoin()
        check(!entry.retire(keepPendingJoin = true))
        val resumed = AtomicBoolean(resumeBeforeNetwork)
        val waitingForResume = CountDownLatch(1)
        val join = CompletableFuture.runAsync {
            entry.completeJoin({ waitingForResume.countDown(); resumed.get() }, { check(resumed.get()) })
        }
        if (!resumeBeforeNetwork) {
            check(waitingForResume.await(2, TimeUnit.SECONDS))
            entry.lock.withLock {
                check(!entry.joined)
                resumed.set(true)
                entry.idle.signalAll()
            }
        }
        join.get(2, TimeUnit.SECONDS)
        check(entry.joined)
        check(entry.retire(keepPendingJoin = true)) // Normal foreground-only policy resumes after join.
    }

    // Explicit Stop or Activity.onStop after onAvailable must wake both join and lease cleanup.
    val entry = pendingJoin()
    val verified = AtomicBoolean()
    val waitingForResume = CountDownLatch(1)
    val join = CompletableFuture.runAsync {
        try {
            entry.completeJoin({ waitingForResume.countDown(); false }, { verified.set(true) })
        } finally { entry.lock.withLock { entry.joining = false; entry.idle.signalAll() } }
    }
    check(waitingForResume.await(2, TimeUnit.SECONDS))
    val close = CompletableFuture.runAsync { entry.close() }
    check(runCatching { join.get(2, TimeUnit.SECONDS) }.exceptionOrNull() is ExecutionException)
    close.get(2, TimeUnit.SECONDS)
    check(!verified.get() && !entry.joined)

    val expired = pendingJoin().apply { deadline = System.nanoTime() }
    check(runCatching { expired.completeJoin({ false }, {}) }.exceptionOrNull() is IllegalStateException)
    val preJoin = BotaLocalWifiTransportModule.Entry("pre-join")
    check(preJoin.retire(keepPendingJoin = true))
    println("Android picker pause, resume, stop, and expired-join checks passed")
}

private fun pendingJoin() = BotaLocalWifiTransportModule.Entry("pending").apply {
    joining = true
    deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(1)
}
