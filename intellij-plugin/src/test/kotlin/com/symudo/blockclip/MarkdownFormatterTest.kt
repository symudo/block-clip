package com.symudo.blockclip

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.xml.sax.InputSource
import java.io.StringReader
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory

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
    fun testXmlEscapingAndCdataSafety() {
        assertEquals("a&amp;b&lt;c&gt;d&quot;e&apos;f", MarkdownFormatter.escapeXmlAttr("a&b<c>d\"e'f"))
        assertEquals("1 &lt; 2 &amp; 3 &gt; 0", MarkdownFormatter.escapeXmlText("1 < 2 & 3 > 0"))

        val tricky = "val end = \"</file>\"\nval cdata = \"]]>\"\n"
        val wrapped = MarkdownFormatter.wrapXmlCdata(tricky)
        assertTrue(wrapped.startsWith("<![CDATA[\n"))
        assertTrue(wrapped.endsWith("\n]]>"))
        assertTrue(wrapped.contains("</file>"))
        assertTrue(wrapped.contains("]]]]><![CDATA[>"))
        assertEquals("<![CDATA[]]>", MarkdownFormatter.wrapXmlCdata(""))

        val binaryXml = MarkdownFormatter.formatBinaryBlock(
            "assets/logo&1.png",
            MarkdownFormatter.OutputFormatOptions(outputStyle = MarkdownFormatter.OutputStyle.XML)
        )
        assertEquals("<file path=\"assets/logo&amp;1.png\" binary=\"true\" />", binaryXml)
    }

    @Test
    fun testLineNumberPrefixing() {
        assertEquals(1, MarkdownFormatter.parseStartLineOneBased(null))
        assertEquals(1, MarkdownFormatter.parseStartLineOneBased("line 1"))
        assertEquals(42, MarkdownFormatter.parseStartLineOneBased("lines 42-50"))

        assertEquals("", MarkdownFormatter.addLineNumbers(""))
        assertEquals("1: val a = 1\n2: val b = 2", MarkdownFormatter.addLineNumbers("val a = 1\nval b = 2"))
        assertEquals("1: val a = 1\n2: val b = 2\n", MarkdownFormatter.addLineNumbers("val a = 1\nval b = 2\n"))
        assertEquals("10: return x\n11: return y", MarkdownFormatter.addLineNumbers("return x\nreturn y", 10))
        assertEquals("3: a\r\n4: b\r\n", MarkdownFormatter.addLineNumbers("a\r\nb\r\n", 3))
    }

    @Test
    fun testDeterministicDirectoryTree() {
        assertEquals("", MarkdownFormatter.buildDirectoryTree(emptyList()))
        assertEquals("└── README.md", MarkdownFormatter.buildDirectoryTree(listOf("README.md")))

        val tree = MarkdownFormatter.buildDirectoryTree(
            listOf(
                "src/b.kt",
                "README.md",
                "src/a.kt",
                "src\\utils\\helper.kt",
                "src/a.kt"
            )
        )
        assertEquals(
            listOf(
                "├── src/",
                "│   ├── utils/",
                "│   │   └── helper.kt",
                "│   ├── a.kt",
                "│   └── b.kt",
                "└── README.md"
            ).joinToString("\n"),
            tree
        )
    }

    @Test
    fun testOutputDocumentBuilderXmlWellFormedAndSizeLimitTruncation() {
        val options = MarkdownFormatter.OutputFormatOptions(
            outputStyle = MarkdownFormatter.OutputStyle.XML,
            includeDirectoryTree = true,
            showLineNumbers = true,
            headerInstructions = "Review <security> & edge cases."
        )
        val block1 = MarkdownFormatter.formatFileBlock(
            "src/\"a&b\".kt",
            "kotlin",
            "val tag = \"</file>\"\nval cdata = \"]]>\"",
            null,
            options
        )
        val block2 = MarkdownFormatter.formatFileBlock(
            "src/b.kt",
            "kotlin",
            "val b = 2",
            null,
            options
        )

        val fullBuilder = MarkdownFormatter.OutputDocumentBuilder(Long.MAX_VALUE, options)
        assertTrue(fullBuilder.tryAdd("src/\"a&b\".kt", block1))
        assertTrue(fullBuilder.tryAdd("src/b.kt", block2))
        val fullXml = fullBuilder.build()

        // Parse with standard JDK XML parser to prove strict well-formedness
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(InputSource(StringReader(fullXml)))
        assertEquals("blockclip", doc.documentElement.tagName)
        assertEquals(1, doc.getElementsByTagName("instruction").length)
        assertEquals(1, doc.getElementsByTagName("file_summary").length)
        assertEquals(1, doc.getElementsByTagName("directory_structure").length)
        assertEquals(2, doc.getElementsByTagName("file").length)

        val oneFileBuilder = MarkdownFormatter.OutputDocumentBuilder(Long.MAX_VALUE, options)
        assertTrue(oneFileBuilder.tryAdd("src/\"a&b\".kt", block1))
        val oneFileXml = oneFileBuilder.build()

        val limitedBuilder = MarkdownFormatter.OutputDocumentBuilder(oneFileXml.length.toLong(), options)
        assertTrue(limitedBuilder.tryAdd("src/\"a&b\".kt", block1))
        assertFalse(limitedBuilder.tryAdd("src/b.kt", block2))
        assertEquals(oneFileXml, limitedBuilder.build())

        val tooSmallBuilder = MarkdownFormatter.OutputDocumentBuilder(oneFileXml.length.toLong() - 1L, options)
        assertFalse(tooSmallBuilder.tryAdd("src/\"a&b\".kt", block1))
        assertEquals(0, tooSmallBuilder.count())
        assertEquals("", tooSmallBuilder.build())
    }
}
