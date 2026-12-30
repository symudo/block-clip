package com.symudo.blockclip

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.Locale

class MarkdownFormatterTest {

    @Test
    fun testGetCodeFenceWithoutBackticks() {
        val content = "const a = 1;\nconsole.log(a);"
        assertEquals("```", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testGetCodeFenceWithThreeBackticks() {
        val content = "Here is some markdown:\n```js\nconst x = 10;\n```"
        assertEquals("````", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testGetCodeFenceWithFourBackticks() {
        val content = "Nested code:\n````markdown\n```js\nx = 1\n```\n````"
        assertEquals("`````", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testGetCodeFenceWithMixedBackticks() {
        val content = "Inline `code` and triple ```code``` and five `````fence`````."
        assertEquals("``````", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testExtensionlessLanguageDetection() {
        assertEquals("dockerfile", MarkdownFormatter.getLanguageByName("Dockerfile"))
        assertEquals("dockerfile", MarkdownFormatter.getLanguageByName("Dockerfile.prod"))
        assertEquals("makefile", MarkdownFormatter.getLanguageByName("Makefile"))
        assertEquals("cmake", MarkdownFormatter.getLanguageByName("CMakeLists.txt"))
        assertEquals("typescriptreact", MarkdownFormatter.getLanguageByName("App.tsx"))
        assertEquals("plaintext", MarkdownFormatter.getLanguageByName("README"))
    }

    @Test
    fun testNormalizePathKey() {
        assertEquals("d:/proj/src/app.kt", MarkdownFormatter.normalizePathKey("D:\\Proj\\Src\\App.kt", caseInsensitive = true))
        assertEquals("d:/proj/src/app.kt", MarkdownFormatter.normalizePathKey("d:/Proj/Src/App.kt", caseInsensitive = true))
        assertEquals("/proj/Src/App.kt", MarkdownFormatter.normalizePathKey("/proj/Src/App.kt", caseInsensitive = false))
    }

    @Test
    fun testIsPathUnderDirectory() {
        assertTrue(MarkdownFormatter.isPathUnderDirectory("D:\\Proj\\src\\app\\Main.kt", "d:/proj/src/app", caseInsensitive = true))
        assertTrue(MarkdownFormatter.isPathUnderDirectory("/proj/src/app/sub/A.kt", "/proj/src/app/", caseInsensitive = false))
        // 前缀相似但非子目录不得误匹配
        assertFalse(MarkdownFormatter.isPathUnderDirectory("/proj/src/app-v2/Main.kt", "/proj/src/app", caseInsensitive = false))
        assertFalse(MarkdownFormatter.isPathUnderDirectory("/proj/src/app", "/proj/src/app", caseInsensitive = false))
    }

    @Test
    fun testFormatLineRangeAndOffByOneFix() {
        assertEquals("line 1", MarkdownFormatter.formatLineRange(0, 0, 12))
        assertEquals("lines 10-15", MarkdownFormatter.formatLineRange(9, 14, 8))
        assertEquals("lines 10-15", MarkdownFormatter.formatLineRange(9, 15, 0))
        assertEquals("line 10", MarkdownFormatter.formatLineRange(9, 10, 0))
    }

    @Test
    fun testParseStartLineZeroBased() {
        assertEquals(0, MarkdownFormatter.parseStartLineZeroBased(null))
        assertEquals(0, MarkdownFormatter.parseStartLineZeroBased("line 1"))
        assertEquals(49, MarkdownFormatter.parseStartLineZeroBased("lines 50-82"))
    }

    @Test
    fun testIsSensitiveFile() {
        assertTrue(MarkdownFormatter.isSensitiveFile(".env"))
        assertTrue(MarkdownFormatter.isSensitiveFile(".env.local"))
        assertTrue(MarkdownFormatter.isSensitiveFile("config/.env.production"))
        assertTrue(MarkdownFormatter.isSensitiveFile("certs/server.pem"))
        assertTrue(MarkdownFormatter.isSensitiveFile("private.key"))
        assertTrue(MarkdownFormatter.isSensitiveFile("id_rsa"))

        assertFalse(MarkdownFormatter.isSensitiveFile(".env.example"))
        assertFalse(MarkdownFormatter.isSensitiveFile(".env.sample"))
        assertFalse(MarkdownFormatter.isSensitiveFile(".env.template"))
        assertFalse(MarkdownFormatter.isSensitiveFile(".env.dist"))
        assertFalse(MarkdownFormatter.isSensitiveFile("src/App.kt"))
    }

    @Test
    fun testTokenEstimationAndLocaleIndependentFormatting() {
        val originalLocale = Locale.getDefault()
        try {
            // 模拟德语等逗号小数点系统 Locale，确保始终输出标准小数点格式
            Locale.setDefault(Locale.GERMANY)
            assertEquals(0, MarkdownFormatter.estimateTokens(""))
            assertEquals(100, MarkdownFormatter.estimateTokens("a".repeat(400)))
            assertTrue(MarkdownFormatter.estimateTokens("你好世界测试代码") >= 5)

            assertEquals("512 B", MarkdownFormatter.formatBytes(512))
            assertEquals("2.0 KB", MarkdownFormatter.formatBytes(2048))
            assertEquals("2.00 MB", MarkdownFormatter.formatBytes(2L * 1024 * 1024))
            assertEquals("~1.5k tokens", MarkdownFormatter.formatTokenCount(1500))

            val stats = MarkdownFormatter.formatStats("console.log('hello world');")
            assertTrue(stats.contains("B, ~"))
            assertTrue(stats.endsWith("tokens"))
        } finally {
            Locale.setDefault(originalLocale)
        }
    }

    @Test
    fun testResolveMaxContentLengthNoOverflow() {
        assertEquals(50L * 1024L * 1024L, MarkdownFormatter.resolveMaxContentLength(50))
        // 验证 2048MB 不会发生 32 位 Int 溢出变成负数
        assertEquals(2048L * 1024L * 1024L, MarkdownFormatter.resolveMaxContentLength(2048))
        assertTrue(MarkdownFormatter.resolveMaxContentLength(2048) > 0L)
        assertEquals(Long.MAX_VALUE, MarkdownFormatter.resolveMaxContentLength(0))
        assertEquals(Long.MAX_VALUE, MarkdownFormatter.resolveMaxContentLength(-10))
    }

    @Test
    fun testBinaryBytesDetectionAndClipboardSanitization() {
        assertTrue(MarkdownFormatter.isBinaryBytes("SQLite format 3\u0000header".toByteArray(Charsets.UTF_8)))
        assertTrue(MarkdownFormatter.isBinaryBytes(byteArrayOf(0x41, 0x42, 0x00, 0x43)))
        assertFalse(MarkdownFormatter.isBinaryBytes("fun main() { println(\"你好世界\") }".toByteArray(Charsets.UTF_8)))

        assertEquals("abcdef", MarkdownFormatter.sanitizeForClipboard("abc\u0000def"))
        assertEquals("clean", MarkdownFormatter.sanitizeForClipboard("clean"))
    }

    @Test
    fun testUtf8ByteLengthMatchesStandardEncoding() {
        val samples = listOf(
            "",
            "hello world 123",
            "café résumé",
            "你好世界，BlockClip 测试！",
            "Emoji 🚀🎉👨‍👩‍👧‍👦 end",
            "unpaired high \uD83D and low \uDE80 surrogates"
        )
        for (sample in samples) {
            assertEquals(
                sample.toByteArray(Charsets.UTF_8).size.toLong(),
                MarkdownFormatter.utf8ByteLength(sample),
                "Mismatch for sample: $sample"
            )
        }
    }

    @Test
    fun testBuildDirectoryTreeDeterministicAndDeduplicated() {
        assertEquals("", MarkdownFormatter.buildDirectoryTree(emptyList()))

        val tree = MarkdownFormatter.buildDirectoryTree(
            listOf(
                "README.md",
                "src/utils/b.ts",
                "src\\index.ts",
                "src/utils/a.ts",
                "src/index.ts",
                "./package.json"
            )
        )
        val expected = listOf(
            "├── src/",
            "│   ├── utils/",
            "│   │   ├── a.ts",
            "│   │   └── b.ts",
            "│   └── index.ts",
            "├── README.md",
            "└── package.json"
        ).joinToString("\n")
        assertEquals(expected, tree)
    }

    @Test
    fun testShouldIncludeDirectoryTreeModes() {
        assertFalse(MarkdownFormatter.shouldIncludeDirectoryTree(MarkdownFormatter.DirectoryTreeMode.AUTO, 0, isFolderCopy = true))
        assertFalse(MarkdownFormatter.shouldIncludeDirectoryTree(MarkdownFormatter.DirectoryTreeMode.AUTO, 1, isFolderCopy = false))
        assertTrue(MarkdownFormatter.shouldIncludeDirectoryTree(MarkdownFormatter.DirectoryTreeMode.AUTO, 1, isFolderCopy = true))
        assertTrue(MarkdownFormatter.shouldIncludeDirectoryTree(MarkdownFormatter.DirectoryTreeMode.AUTO, 2, isFolderCopy = false))
        assertTrue(MarkdownFormatter.shouldIncludeDirectoryTree(MarkdownFormatter.DirectoryTreeMode.ALWAYS, 1, isFolderCopy = false))
        assertFalse(MarkdownFormatter.shouldIncludeDirectoryTree(MarkdownFormatter.DirectoryTreeMode.NEVER, 5, isFolderCopy = true))
    }

    @Test
    fun testFormatDocumentAllFormatsAndParityWithVsCode() {
        val entries = listOf(
            MarkdownFormatter.ExportEntry(
                relativePath = "src/app.ts",
                language = "typescript",
                content = "const x = a < b && c > d; // </file> \"quote\"",
                lineRange = "lines 1-3",
                binary = false
            ),
            MarkdownFormatter.ExportEntry(
                relativePath = "assets/logo.png",
                language = "plaintext",
                content = "",
                binary = true
            )
        )

        // Single file in default auto/markdown omits tree and matches legacy output
        val singleMd = MarkdownFormatter.formatDocument(
            listOf(entries[0]),
            MarkdownFormatter.OutputFormat.MARKDOWN,
            MarkdownFormatter.DirectoryTreeMode.AUTO
        )
        assertEquals(
            MarkdownFormatter.formatFileBlock(
                "src/app.ts",
                "typescript",
                "const x = a < b && c > d; // </file> \"quote\"",
                "lines 1-3"
            ),
            singleMd
        )

        // Multi-file markdown includes directory tree
        val multiMd = MarkdownFormatter.formatDocument(
            entries,
            MarkdownFormatter.OutputFormat.MARKDOWN,
            MarkdownFormatter.DirectoryTreeMode.AUTO
        )
        val expectedMd = listOf(
            "Directory Structure:\n\n```text\n├── assets/\n│   └── logo.png\n└── src/\n    └── app.ts\n```\n",
            MarkdownFormatter.formatFileBlock(
                "src/app.ts",
                "typescript",
                "const x = a < b && c > d; // </file> \"quote\"",
                "lines 1-3"
            ),
            "File: assets/logo.png\n"
        ).joinToString(MarkdownFormatter.BLOCK_SEPARATOR)
        assertEquals(expectedMd, multiMd)

        // XML output is strictly well-formed XML 1.0 even with closing tags and special chars
        assertEquals("a &lt; b &amp; c &gt; d", MarkdownFormatter.escapeXmlText("a < b & c > d\u0007\u0000"))
        assertEquals("a&quot;b&apos;c&amp;&lt;d&gt;", MarkdownFormatter.escapeXmlAttr("a\"b'c&<d>"))

        val xmlOut = MarkdownFormatter.formatDocument(
            entries,
            MarkdownFormatter.OutputFormat.XML,
            MarkdownFormatter.DirectoryTreeMode.AUTO
        )
        val expectedXml = listOf(
            "<blockclip>",
            "<directory_structure>",
            "├── assets/",
            "│   └── logo.png",
            "└── src/",
            "    └── app.ts",
            "</directory_structure>",
            "<files>",
            "<file path=\"src/app.ts\" language=\"typescript\" lines=\"lines 1-3\">",
            "const x = a &lt; b &amp;&amp; c &gt; d; // &lt;/file&gt; \"quote\"",
            "</file>",
            "<file path=\"assets/logo.png\" binary=\"true\" />",
            "</files>",
            "</blockclip>\n"
        ).joinToString("\n")
        assertEquals(expectedXml, xmlOut)

        // Parse with standard JDK XML DOM parser to guarantee well-formedness
        val docBuilder = javax.xml.parsers.DocumentBuilderFactory.newInstance().newDocumentBuilder()
        val xmlDoc = docBuilder.parse(java.io.ByteArrayInputStream(xmlOut.toByteArray(Charsets.UTF_8)))
        assertEquals("blockclip", xmlDoc.documentElement.tagName)
        assertEquals(1, xmlDoc.getElementsByTagName("directory_structure").length)
        assertEquals(2, xmlDoc.getElementsByTagName("file").length)

        // JSON output matches JS JSON.stringify(obj, null, 2) + "\n" byte-for-byte
        val jsonOut = MarkdownFormatter.formatDocument(
            entries,
            MarkdownFormatter.OutputFormat.JSON,
            MarkdownFormatter.DirectoryTreeMode.AUTO
        )
        val expectedJson = listOf(
            "{",
            "  \"directoryTree\": \"├── assets/\\n│   └── logo.png\\n└── src/\\n    └── app.ts\",",
            "  \"files\": [",
            "    {",
            "      \"path\": \"src/app.ts\",",
            "      \"language\": \"typescript\",",
            "      \"lineRange\": \"lines 1-3\",",
            "      \"binary\": false,",
            "      \"content\": \"const x = a < b && c > d; // </file> \\\"quote\\\"\"",
            "    },",
            "    {",
            "      \"path\": \"assets/logo.png\",",
            "      \"language\": \"plaintext\",",
            "      \"binary\": true,",
            "      \"content\": \"\"",
            "    }",
            "  ]",
            "}\n"
        ).joinToString("\n")
        assertEquals(expectedJson, jsonOut)

        // Plain format matches VS Code output byte-for-byte
        val plainOut = MarkdownFormatter.formatDocument(
            entries,
            MarkdownFormatter.OutputFormat.PLAIN,
            MarkdownFormatter.DirectoryTreeMode.AUTO
        )
        val expectedPlain = listOf(
            "================",
            "Directory Structure",
            "================",
            "├── assets/",
            "│   └── logo.png",
            "└── src/",
            "    └── app.ts",
            "",
            "================",
            "File: src/app.ts (lines 1-3)",
            "================",
            "const x = a < b && c > d; // </file> \"quote\"",
            "",
            "================",
            "File: assets/logo.png (binary)",
            "================\n"
        ).joinToString("\n")
        assertEquals(expectedPlain, plainOut)
    }

    @Test
    fun testBlockClipSettingsSanitizesInvalidValues() {
        val settings = BlockClipSettings()
        settings.loadState(BlockClipSettings.StateData(maxContentSizeMB = -5, outputFormat = "XML", includeDirectoryTree = "ALWAYS"))
        assertEquals(0, settings.maxContentSizeMB)
        assertEquals("xml", settings.outputFormat)
        assertEquals("always", settings.includeDirectoryTree)

        settings.outputFormat = "unknown-format"
        settings.includeDirectoryTree = "unknown-mode"
        assertEquals("markdown", settings.outputFormat)
        assertEquals("auto", settings.includeDirectoryTree)
    }
}
