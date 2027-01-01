package com.symudo.blockclip

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest

class BlockClipVectorsContractTest {

    private class VectorVirtualFile(
        private val relativePath: String,
        private val rawBytes: ByteArray
    ) : VirtualFile() {
        private val baseName: String = relativePath.substringAfterLast('/')

        override fun getName(): String = baseName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/workspace/$relativePath"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = true
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = rawBytes
        override fun getTimeStamp(): Long = 0L
        override fun getLength(): Long = rawBytes.size.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = ByteArrayInputStream(rawBytes)
        override fun getExtension(): String? {
            val idx = baseName.lastIndexOf('.')
            return if (idx > 0 && idx < baseName.length - 1) baseName.substring(idx + 1) else null
        }
    }

    private fun loadVectors(): JsonObject {
        val candidates = listOf(
            Path.of("..", "fixtures", "blockclip-vectors.json"),
            Path.of("fixtures", "blockclip-vectors.json")
        )
        val fixturePath = candidates.firstOrNull { Files.exists(it) }
            ?: error("Could not locate fixtures/blockclip-vectors.json from ${Path.of("").toAbsolutePath()}")
        val raw = Files.readString(fixturePath, StandardCharsets.UTF_8)
        return JsonParser.parseString(raw).asJsonObject
    }

    private fun computeCanonicalChecksum(doc: JsonObject): String {
        val sb = StringBuilder()
        sb.append("schemaVersion=").append(doc.get("schemaVersion").asInt).append('\n')
        for (caseEl in doc.getAsJsonArray("cases")) {
            val c = caseEl.asJsonObject
            sb.append("CASE\n")
            sb.append("name=").append(c.get("name").asString).append('\n')
            val producerInputsEl = c.get("producerInputs")
            if (producerInputsEl == null || producerInputsEl.isJsonNull) {
                sb.append("producerInputs=none\n")
            } else {
                val inputs = producerInputsEl.asJsonArray
                sb.append("producerInputs=").append(inputs.size()).append('\n')
                for (inpEl in inputs) {
                    val inp = inpEl.asJsonObject
                    val relPath = inp.get("relativePath").asString
                    val isBinary = inp.get("isBinary").asBoolean
                    val language = inp.get("language")?.takeIf { !it.isJsonNull }?.asString ?: ""
                    val lineRange = inp.get("lineRange")?.takeIf { !it.isJsonNull }?.asString ?: ""
                    val content = inp.get("content")?.takeIf { !it.isJsonNull }?.asString ?: ""
                    sb.append("INPUT\u0000")
                        .append(relPath).append('\u0000')
                        .append(isBinary).append('\u0000')
                        .append(language).append('\u0000')
                        .append(lineRange).append('\u0000')
                        .append(content).append('\n')
                }
            }
            sb.append("blockClipText=").append(c.get("blockClipText").asString).append('\n')
            val expectedRustEmpty = c.get("expectedRustEmpty")?.takeIf { !it.isJsonNull }?.asBoolean ?: false
            sb.append("expectedRustEmpty=").append(expectedRustEmpty).append('\n')
            val expectedFiles = c.getAsJsonArray("expectedFiles")
            sb.append("expectedFiles=").append(expectedFiles.size()).append('\n')
            for (efEl in expectedFiles) {
                val ef = efEl.asJsonObject
                sb.append("FILE\u0000")
                    .append(ef.get("relativePath").asString).append('\u0000')
                    .append(ef.get("isBinary").asBoolean).append('\u0000')
                    .append(ef.get("language").asString).append('\u0000')
                    .append(ef.get("snippetCount").asInt).append('\u0000')
                    .append(ef.get("isSensitive").asBoolean).append('\u0000')
                    .append(ef.get("content").asString).append('\n')
            }
        }
        for (spEl in doc.getAsJsonArray("sensitivePathCases")) {
            val sp = spEl.asJsonObject
            sb.append("SENSITIVE\u0000")
                .append(sp.get("path").asString).append('\u0000')
                .append(sp.get("blockClipExpected").asBoolean).append('\u0000')
                .append(sp.get("clipRelayExpected").asBoolean).append('\n')
        }
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(sb.toString().toByteArray(StandardCharsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    @Test
    fun testGoldenVectorsSchemaAndChecksum() {
        val doc = loadVectors()
        assertEquals(1, doc.get("schemaVersion").asInt)
        assertEquals("sha256-canonical-v1", doc.get("checksumAlgorithm").asString)
        assertEquals(doc.get("checksum").asString, computeCanonicalChecksum(doc))
        assertTrue(doc.getAsJsonArray("cases").size() >= 7)
        assertTrue(doc.getAsJsonArray("sensitivePathCases").size() >= 10)
    }

    @Test
    fun testProducerOutputsMatchGoldenVectorsByteIdentically() {
        val doc = loadVectors()
        for (caseEl in doc.getAsJsonArray("cases")) {
            val c = caseEl.asJsonObject
            val producerInputsEl = c.get("producerInputs")
            if (producerInputsEl == null || producerInputsEl.isJsonNull) {
                continue
            }
            val caseName = c.get("name").asString
            val expectedOutput = c.get("blockClipText").asString
            val inputs = producerInputsEl.asJsonArray

            val clipItems = mutableListOf<ClipItem>()
            for (inpEl in inputs) {
                val inp = inpEl.asJsonObject
                val relPath = inp.get("relativePath").asString
                val isBinary = inp.get("isBinary").asBoolean
                val lineRange = inp.get("lineRange")?.takeIf { !it.isJsonNull }?.asString
                val content = inp.get("content")?.takeIf { !it.isJsonNull }?.asString ?: ""
                val language = inp.get("language")?.takeIf { !it.isJsonNull }?.asString
                    ?: MarkdownFormatter.getLanguageByName(relPath)

                val vf = VectorVirtualFile(
                    relativePath = relPath,
                    rawBytes = if (isBinary) byteArrayOf(0, 1, 2, 3) else content.toByteArray(StandardCharsets.UTF_8)
                )
                val isSnippet = lineRange != null
                clipItems.add(
                    ClipItem(
                        file = vf,
                        relativePath = relPath,
                        language = language,
                        isSnippet = isSnippet,
                        snippetContent = if (isSnippet) content else null,
                        lineRange = lineRange
                    )
                )
            }

            val result = MarkdownFormatter.processClipItems(
                items = clipItems,
                project = null,
                maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH
            )
            assertEquals(inputs.size(), result.processedCount, "processedCount mismatch for $caseName")
            assertEquals(expectedOutput, result.content, "IntelliJ producer output drift for $caseName")
        }
    }

    @Test
    fun testSensitivePathPolicyMatchesGoldenVectors() {
        val doc = loadVectors()
        for (spEl in doc.getAsJsonArray("sensitivePathCases")) {
            val sp = spEl.asJsonObject
            val path = sp.get("path").asString
            val expected = sp.get("blockClipExpected").asBoolean
            val note = sp.get("policyNote").asString
            assertEquals(expected, MarkdownFormatter.isSensitiveFile(path), "isSensitiveFile($path) mismatch ($note)")
        }
    }
}
