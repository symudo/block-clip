package com.symudo.blockclip

import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.util.AbstractProgressIndicatorBase
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MarkdownFormatterConcurrencyTest {

    private class StubVirtualFile(
        private val fileName: String,
        private val body: ByteArray,
        private val reportedLength: Long = body.size.toLong(),
        private val onRead: (() -> Unit)? = null
    ) : VirtualFile() {
        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/proj/$fileName"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = true
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray {
            onRead?.invoke()
            return body
        }
        override fun getTimeStamp(): Long = 0L
        override fun getLength(): Long = reportedLength
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = ByteArrayInputStream(body)
    }

    @Test
    fun testBoundedConcurrencyPreservesOrder() {
        val active = AtomicInteger(0)
        val peak = AtomicInteger(0)
        val files = (0 until 12).map { i ->
            StubVirtualFile("file$i.ts", "export const v = $i;\n".toByteArray(Charsets.UTF_8)) {
                val cur = active.incrementAndGet()
                peak.accumulateAndGet(cur, ::maxOf)
                Thread.sleep(if (i % 3 == 0) 20L else 5L)
                active.decrementAndGet()
            }
        }
        val executor = Executors.newFixedThreadPool(4)
        try {
            val res = MarkdownFormatter.processItemsWithBoundedConcurrency(
                items = files,
                maxLength = Long.MAX_VALUE,
                indicator = null,
                concurrency = 3,
                executor = executor,
                readAccessHeld = false,
                fileNameOf = { it.name },
                prepareItem = { MarkdownFormatter.PreparedItem.UncachedVfs(it, it.name) },
                formatTextBlock = { _, rel, content -> "File: $rel\n\n```ts\n$content\n```\n" }
            )
            assertEquals(12, res.processedCount)
            assertTrue(peak.get() in 2..3, "Expected bounded concurrency in 2..3, got ${peak.get()}")
            val positions = (0 until 12).map { res.content.indexOf("File: file$it.ts") }
            assertEquals(positions.sorted(), positions)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun testReadAccessHeldFallsBackToSerialWithoutExecutorSubmission() {
        val submitted = AtomicInteger(0)
        val trackingExecutor = object : AbstractExecutorService() {
            override fun shutdown() {}
            override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
            override fun isShutdown(): Boolean = false
            override fun isTerminated(): Boolean = false
            override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
            override fun execute(command: Runnable) {
                submitted.incrementAndGet()
                command.run()
            }
        }
        val files = (0 until 4).map { i ->
            StubVirtualFile("f$i.kt", "val x = $i".toByteArray(Charsets.UTF_8))
        }
        val res = MarkdownFormatter.processItemsWithBoundedConcurrency(
            items = files,
            maxLength = Long.MAX_VALUE,
            indicator = null,
            concurrency = 4,
            executor = trackingExecutor,
            readAccessHeld = true,
            fileNameOf = { it.name },
            prepareItem = { MarkdownFormatter.PreparedItem.UncachedVfs(it, it.name) },
            formatTextBlock = { _, rel, content -> "File: $rel\n$content\n" }
        )
        assertEquals(4, res.processedCount)
        assertEquals(0, submitted.get(), "Must not submit background tasks while ReadAction is held")
    }

    @Test
    fun testLargeFileReservationCapsConcurrentPrefetch() {
        val active = AtomicInteger(0)
        val peak = AtomicInteger(0)
        val executor = Executors.newFixedThreadPool(4)
        try {
            val files = (0 until 4).map { i ->
                StubVirtualFile(
                    fileName = "big$i.txt",
                    body = "hello $i".toByteArray(Charsets.UTF_8),
                    reportedLength = 40L * 1024L * 1024L,
                    onRead = {
                        val cur = active.incrementAndGet()
                        peak.accumulateAndGet(cur, ::maxOf)
                        Thread.sleep(25L)
                        active.decrementAndGet()
                    }
                )
            }
            val res = MarkdownFormatter.processItemsWithBoundedConcurrency(
                items = files,
                maxLength = 50L * 1024L * 1024L,
                indicator = null,
                concurrency = 4,
                executor = executor,
                readAccessHeld = false,
                fileNameOf = { it.name },
                prepareItem = { MarkdownFormatter.PreparedItem.UncachedVfs(it, it.name) },
                formatTextBlock = { _, rel, content -> "File: $rel\n$content\n" }
            )
            assertEquals(4, res.processedCount)
            assertEquals(1, peak.get(), "Large file reservation must avoid prefetching multiple 40MB siblings concurrently")
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun testRejectedExecutionAndCancellation() {
        val rejectingExecutor = object : AbstractExecutorService() {
            override fun shutdown() {}
            override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
            override fun isShutdown(): Boolean = false
            override fun isTerminated(): Boolean = false
            override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
            override fun execute(command: Runnable) {
                throw RejectedExecutionException("pool full")
            }
        }
        val files = listOf(
            StubVirtualFile("a.ts", "const a = 1".toByteArray(Charsets.UTF_8)),
            StubVirtualFile("b.ts", "const b = 2".toByteArray(Charsets.UTF_8))
        )
        val fallbackRes = MarkdownFormatter.processItemsWithBoundedConcurrency(
            items = files,
            maxLength = Long.MAX_VALUE,
            indicator = null,
            concurrency = 2,
            executor = rejectingExecutor,
            readAccessHeld = false,
            fileNameOf = { it.name },
            prepareItem = { MarkdownFormatter.PreparedItem.UncachedVfs(it, it.name) },
            formatTextBlock = { _, rel, content -> "File: $rel\n$content\n" }
        )
        assertEquals(2, fallbackRes.processedCount)

        val executor = Executors.newFixedThreadPool(2)
        try {
            val indicator = object : AbstractProgressIndicatorBase() {
                override fun checkCanceled() {
                    throw ProcessCanceledException()
                }
            }
            assertThrows(ProcessCanceledException::class.java) {
                MarkdownFormatter.processItemsWithBoundedConcurrency(
                    items = files,
                    maxLength = Long.MAX_VALUE,
                    indicator = indicator,
                    concurrency = 2,
                    executor = executor,
                    readAccessHeld = false,
                    fileNameOf = { it.name },
                    prepareItem = { MarkdownFormatter.PreparedItem.UncachedVfs(it, it.name) },
                    formatTextBlock = { _, rel, content -> "File: $rel\n$content\n" }
                )
            }
        } finally {
            executor.shutdownNow()
        }
    }
}
