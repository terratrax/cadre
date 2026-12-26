package com.cadrestudio.camera.camera

import java.security.SecureRandom
import java.util.Arrays
import java.util.LinkedHashMap
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Pure RAM-only ephemeral frame buffer for Studio-Only privacy mode.
 *
 * - Full-resolution still captures are keyed by a 128-bit random one-time token.
 * - Reading via [consumeStill] atomically removes the entry so repeat fetches return 404.
 * - Eviction, explicit purge, and background lifecycle hooks zero-fill underlying ByteArrays.
 * - Zero disk I/O ever occurs in this class.
 */
object NativeFrameMemoryStore {
    private const val MAX_STILL_ENTRIES = 6
    private val secureRandom = SecureRandom()

    private val stillLock = Any()
    private val stills = LinkedHashMap<String, ByteArray>()

    data class AnalysisFrameSlot(
        val seq: Long,
        val jpegBytes: ByteArray,
        val width: Int,
        val height: Int,
        val timestampMs: Long,
    )

    private val analysisSeq = AtomicLong(0L)
    private val latestAnalysis = AtomicReference<AnalysisFrameSlot?>(null)

    private fun nextToken(): String {
        val bytes = ByteArray(16)
        secureRandom.nextBytes(bytes)
        val sb = StringBuilder(32)
        for (b in bytes) {
            sb.append(String.format("%02x", b))
        }
        return sb.toString()
    }

    fun putStill(jpegBytes: ByteArray): String {
        val token = nextToken()
        synchronized(stillLock) {
            while (stills.size >= MAX_STILL_ENTRIES) {
                val oldestKey = stills.entries.iterator().next().key
                val evicted = stills.remove(oldestKey)
                if (evicted != null) {
                    Arrays.fill(evicted, 0.toByte())
                }
            }
            stills[token] = jpegBytes
        }
        return token
    }

    fun consumeStill(token: String): ByteArray? {
        synchronized(stillLock) {
            return stills.remove(token)
        }
    }

    fun purgeStill(token: String) {
        val removed = synchronized(stillLock) {
            stills.remove(token)
        }
        if (removed != null) {
            Arrays.fill(removed, 0.toByte())
        }
    }

    fun setAnalysisFrame(jpegBytes: ByteArray, width: Int, height: Int, timestampMs: Long): Long {
        val seq = analysisSeq.incrementAndGet()
        // Do not zero-fill the previous analysis buffer here; WebView IO threads may still
        // be streaming its ByteArrayInputStream. Let GC reclaim rotated preview frames.
        latestAnalysis.set(AnalysisFrameSlot(seq, jpegBytes, width, height, timestampMs))
        return seq
    }

    fun getAnalysisFrame(seq: Long): ByteArray? {
        val slot = latestAnalysis.get() ?: return null
        return if (slot.seq == seq) slot.jpegBytes else slot.jpegBytes
    }

    fun purgeAll() {
        synchronized(stillLock) {
            for (bytes in stills.values) {
                Arrays.fill(bytes, 0.toByte())
            }
            stills.clear()
        }
        val prev = latestAnalysis.getAndSet(null)
        if (prev != null) {
            Arrays.fill(prev.jpegBytes, 0.toByte())
        }
    }
}
