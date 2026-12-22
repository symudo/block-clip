package com.symudo.blockclip

import com.symudo.blockclip.bridge.BridgePathResolver
import com.symudo.blockclip.bridge.BridgeZipPacker
import com.symudo.blockclip.bridge.IdeBridgeService
import com.symudo.blockclip.bridge.PackInputItem
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets
import java.util.zip.ZipInputStream

class BridgeZipPackerTest {

    @Test
    fun `normalizes path traversal and packs valid UTF-8 ZIP with merged snippets`() {
        val items = listOf(
            PackInputItem("../src/App.kt", "kotlin", "fun a() = 1", lineRange = "lines 1-1"),
            PackInputItem("src/App.kt", "kotlin", "fun b() = 2", lineRange = "lines 5-5"),
            PackInputItem("docs/说明.md", "markdown", "# 中文标题\n```kt\nprintln(1)\n```"),
            PackInputItem(".env.local", "dotenv", "SECRET=123")
        )

        val artifact = BridgeZipPacker.pack(
            items = items,
            format = "zip",
            workspaceName = "demo-proj",
            excludePaths = setOf(".env.local")
        )

        assertEquals(2, artifact.fileCount)
        assertEquals(1, artifact.sensitiveExcluded)
        assertTrue(artifact.fileName.endsWith(".zip"))

        val extracted = mutableMapOf<String, String>()
        ZipInputStream(ByteArrayInputStream(artifact.bytes), StandardCharsets.UTF_8).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                extracted[entry.name] = String(zis.readAllBytes(), StandardCharsets.UTF_8)
                entry = zis.nextEntry
            }
        }

        assertEquals(setOf("src/App.kt", "docs/说明.md"), extracted.keys)
        val appContent = extracted.getValue("src/App.kt")
        assertTrue(appContent.contains("Snippet #1 (lines 1-1)"))
        assertTrue(appContent.contains("Snippet #2 (lines 5-5)"))
        assertTrue(extracted.getValue("docs/说明.md").contains("中文标题"))
    }

    @Test
    fun `packs single markdown with ASCII tree and adaptive backtick fence`() {
        val artifact = BridgeZipPacker.pack(
            items = listOf(
                PackInputItem("README.md", "markdown", "```ts\nconst x = 1\n```")
            ),
            format = "single_md",
            workspaceName = "demo"
        )

        val text = String(artifact.bytes, StandardCharsets.UTF_8)
        assertTrue(text.contains("## Directory Tree"))
        assertTrue(text.contains("└── README.md"))
        assertTrue(text.contains("````markdown"))
    }

    @Test
    fun `parses and escapes bridge JSON primitives accurately`() {
        val raw = """{"reqId":"r-1","action":"pack","source":"stack","selectedIds":["a","b\"c"],"skipBinaryPlaceholders":false}"""
        assertEquals("r-1", IdeBridgeService.extractJsonString(raw, "reqId"))
        assertEquals("pack", IdeBridgeService.extractJsonString(raw, "action"))
        assertEquals(listOf("a", "b\"c"), IdeBridgeService.extractJsonStringArray(raw, "selectedIds"))
        assertEquals(false, IdeBridgeService.extractJsonBoolean(raw, "skipBinaryPlaceholders"))
        assertFalse(BridgePathResolver.resolveBridgeRoot(mapOf("BLOCKCLIP_BRIDGE_DIR" to "/tmp/bc-test")).toString().isEmpty())
    }
}
