package com.symudo.blockclip

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path

class ContractFixtureTest {

    private fun loadFixtureRoot(): JsonObject {
        val candidates = listOf(
            Path.of("../fixtures/blockclip-contract.json"),
            Path.of("fixtures/blockclip-contract.json")
        )
        val fixturePath = candidates.firstOrNull { Files.exists(it) }
            ?: throw IllegalStateException(
                "Could not locate fixtures/blockclip-contract.json from ${Path.of("").toAbsolutePath()}"
            )
        val rawJson = Files.readString(fixturePath, StandardCharsets.UTF_8)
        return JsonParser.parseString(rawJson).asJsonObject
    }

    private class ContractMockVirtualFile(
        private val relativePath: String,
        private val bytes: ByteArray
    ) : VirtualFile() {
        private val fileName: String = relativePath.substringAfterLast('/')

        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/project/$relativePath"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = true
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()

        override fun contentsToByteArray(): ByteArray = bytes
        override fun getTimeStamp(): Long = 0L
        override fun getLength(): Long = bytes.size.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = ByteArrayInputStream(bytes)
        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    @Test
    fun testBlockSeparatorMatchesSharedContract() {
        val fixture = loadFixtureRoot()
        assertEquals(fixture.get("blockSeparator").asString, MarkdownFormatter.BLOCK_SEPARATOR)
    }

    @Test
    fun testFormatterProducesByteIdenticalOutputForAllSharedFixtures() {
        val fixture = loadFixtureRoot()
        val formatCases = fixture.getAsJsonArray("formatCases")

        for (caseElement in formatCases) {
            val caseObj = caseElement.asJsonObject
            val caseId = caseObj.get("id").asString
            val expectedFormatted = caseObj.get("expectedFormatted").asString
            val blocks = caseObj.getAsJsonArray("blocks")

            val formattedBlocks = mutableListOf<String>()
            val clipItems = mutableListOf<ClipItem>()

            for (blockElement in blocks) {
                val block = blockElement.asJsonObject
                val relativePath = block.get("relativePath").asString
                val isBinary = block.get("isBinary").asBoolean

                if (isBinary) {
                    formattedBlocks.add("File: $relativePath\n")
                    val mockBinaryFile = ContractMockVirtualFile(relativePath, byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x00))
                    clipItems.add(
                        ClipItem(
                            file = mockBinaryFile,
                            relativePath = relativePath,
                            language = "plaintext",
                            isSnippet = false
                        )
                    )
                } else {
                    val content = block.get("content").asString
                    val language = if (block.has("language") && !block.get("language").isJsonNull) {
                        block.get("language").asString
                    } else {
                        MarkdownFormatter.getLanguageByName(relativePath)
                    }
                    val lineRange = if (block.has("lineRangeInput") && !block.get("lineRangeInput").isJsonNull) {
                        val rangeObj = block.getAsJsonObject("lineRangeInput")
                        MarkdownFormatter.formatLineRange(
                            rangeObj.get("startLineZeroBased").asInt,
                            rangeObj.get("endLineZeroBased").asInt,
                            rangeObj.get("endColumn").asInt
                        )
                    } else {
                        null
                    }
                    formattedBlocks.add(
                        MarkdownFormatter.formatFileBlock(relativePath, language, content, lineRange)
                    )
                    val mockTextFile = ContractMockVirtualFile(relativePath, content.toByteArray(StandardCharsets.UTF_8))
                    clipItems.add(
                        ClipItem(
                            file = mockTextFile,
                            relativePath = relativePath,
                            language = language,
                            isSnippet = lineRange != null,
                            snippetContent = if (lineRange != null) content else null,
                            lineRange = lineRange
                        )
                    )
                }
            }

            val directFormatted = formattedBlocks.joinToString(MarkdownFormatter.BLOCK_SEPARATOR)
            assertEquals(expectedFormatted, directFormatted, "Direct formatFileBlock mismatch for case: $caseId")
            assertArrayEquals(
                expectedFormatted.toByteArray(StandardCharsets.UTF_8),
                directFormatted.toByteArray(StandardCharsets.UTF_8),
                "UTF-8 byte mismatch for case: $caseId"
            )

            val processed = MarkdownFormatter.processClipItems(clipItems, project = null, maxLength = Long.MAX_VALUE)
            assertEquals(expectedFormatted, processed.content, "processClipItems mismatch for case: $caseId")
        }
    }

    @Test
    fun testIsSensitiveFileMatchesSharedContractVectors() {
        val fixture = loadFixtureRoot()
        val sensitiveCases = fixture.getAsJsonArray("sensitiveFileCases")

        for (caseElement in sensitiveCases) {
            val caseObj = caseElement.asJsonObject
            val path = caseObj.get("path").asString
            val expected = caseObj.get("expected").asBoolean
            val reason = caseObj.get("reason").asString

            assertEquals(
                expected,
                MarkdownFormatter.isSensitiveFile(path),
                "MarkdownFormatter.isSensitiveFile mismatch for \"$path\" ($reason)"
            )
        }
    }
}
