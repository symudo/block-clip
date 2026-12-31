package com.symudo.blockclip

import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream

class SecretScannerTest {

    private class InMemoryVirtualFile(
        private val fileName: String,
        private val rawContent: String
    ) : VirtualFile() {
        private val bytes = rawContent.toByteArray(Charsets.UTF_8)
        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/project/$fileName"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = true
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = bytes
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = bytes.size.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = ByteArrayInputStream(bytes)
        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    // Construct synthetic credentials programmatically so test fixtures are unmistakable as synthetic
    private val fakeAwsKey = "AKIA" + "1234567890ABCDEF"
    private val fakeAwsSecret = "aws_secret_access_key = \"" + "wJalrXUtnFEMI/K7MDENG/bPxRfiCY" + "1234567890\""
    private val fakeGithubPat = "ghp" + "_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"
    private val fakeGithubFineGrained = "github_pat" + "_" + "11AAAAAA0123456789abcdef_XYZ9876543210fedcba"
    private val fakeGitlabPat = "glpat" + "-" + "AbCdEfGhIjKlMnOpQrStUvWx"
    private val fakeSlackBot = "xoxb" + "-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx"
    private val fakeOpenAiKey = "sk-proj" + "-" + "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"
    private val fakeAnthropicKey = "sk-ant-api03" + "-" + "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"
    private val fakePemBlock = listOf(
        "-----BEGIN RSA PRIVATE KEY-----",
        "MIIEowIBAAKCAQEA7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1GB4t7x9q5z1k2L3m",
        "N4o5P6q7R8s9T0u1V2w3X4y5Z6a7B8c9D0e1F2g3H4i5J6k7L8m9N0o1P2q3R4s5",
        "-----END RSA PRIVATE KEY-----"
    ).joinToString("\n")
    private val fakeBearer = "Authorization: Bearer " +
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    private val fakeDbUrl = "postgres://app_user:" + "Sup3rS3cr3tP4ss!" + "@db.internal:5432/prod"

    @Test
    fun testSecretScanModeParsingAndSettingsPersistence() {
        assertEquals(SecretScanMode.REDACT, SecretScanMode.fromId("redact"))
        assertEquals(SecretScanMode.WARN, SecretScanMode.fromId("warn"))
        assertEquals(SecretScanMode.SKIP, SecretScanMode.fromId("skip"))
        assertEquals(SecretScanMode.OFF, SecretScanMode.fromId("off"))
        assertEquals(SecretScanMode.WARN, SecretScanMode.fromId(" WARN "))
        assertEquals(SecretScanMode.REDACT, SecretScanMode.fromId("unknown"))
        assertEquals(SecretScanMode.REDACT, SecretScanMode.fromId(null))

        val settings = BlockClipSettings()
        assertEquals(SecretScanMode.REDACT, settings.secretScanMode)
        settings.secretScanMode = SecretScanMode.SKIP
        assertEquals("skip", settings.state.secretScanMode)

        settings.loadState(BlockClipSettings.StateData(maxContentSizeMB = 25, secretScanMode = "warn"))
        assertEquals(25, settings.maxContentSizeMB)
        assertEquals(SecretScanMode.WARN, settings.secretScanMode)
    }

    @Test
    fun testDetectsAndRedactsAllHighConfidenceCredentialClasses() {
        data class Case(val name: String, val input: String, val ruleId: SecretRuleId, val rawSecret: String)

        val cases = listOf(
            Case("AWS Access Key", "val key = \"$fakeAwsKey\"", SecretRuleId.AWS_ACCESS_KEY, fakeAwsKey),
            Case(
                "AWS Secret Access Key",
                fakeAwsSecret,
                SecretRuleId.AWS_SECRET_KEY,
                "wJalrXUtnFEMI/K7MDENG/bPxRfiCY1234567890"
            ),
            Case("GitHub PAT", "GITHUB_TOKEN=$fakeGithubPat", SecretRuleId.GITHUB_TOKEN, fakeGithubPat),
            Case("GitHub Fine-grained PAT", "token: \"$fakeGithubFineGrained\"", SecretRuleId.GITHUB_TOKEN, fakeGithubFineGrained),
            Case("GitLab PAT", "GITLAB_TOKEN=$fakeGitlabPat", SecretRuleId.GITLAB_TOKEN, fakeGitlabPat),
            Case("Slack Token", "SLACK_BOT_TOKEN=$fakeSlackBot", SecretRuleId.SLACK_TOKEN, fakeSlackBot),
            Case("OpenAI API Key", "OPENAI_API_KEY=$fakeOpenAiKey", SecretRuleId.OPENAI_API_KEY, fakeOpenAiKey),
            Case("Anthropic API Key", "ANTHROPIC_API_KEY=$fakeAnthropicKey", SecretRuleId.ANTHROPIC_API_KEY, fakeAnthropicKey),
            Case("PEM Private Key", fakePemBlock, SecretRuleId.PRIVATE_KEY, "MIIEowIBAAKCAQEA7VJTUt9Us8cKjMz"),
            Case("Bearer Token", fakeBearer, SecretRuleId.BEARER_TOKEN, "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"),
            Case("Database URL Password", "DATABASE_URL=$fakeDbUrl", SecretRuleId.DATABASE_URL, "Sup3rS3cr3tP4ss!")
        )

        for (tc in cases) {
            val result = SecretScanner.scanText(tc.input)
            assertTrue(result.hasSecrets, "Expected ${tc.name} to be detected")
            assertEquals(1, result.matchCount, "Expected 1 match for ${tc.name}")
            assertEquals(tc.ruleId, result.rules[0].ruleId, "Unexpected ruleId for ${tc.name}")
            assertFalse(result.redactedText.contains(tc.rawSecret), "Raw secret leaked for ${tc.name}")
            assertTrue(
                result.redactedText.contains(SecretScanner.formatRedactionToken(tc.ruleId)),
                "Missing redaction token for ${tc.name}"
            )
        }

        val dbScan = SecretScanner.scanText("DATABASE_URL=$fakeDbUrl")
        assertEquals(
            "DATABASE_URL=postgres://app_user:[REDACTED:DATABASE_URL]@db.internal:5432/prod",
            dbScan.redactedText
        )
    }

    @Test
    fun testIgnoresSyntheticPlaceholderFixtures() {
        val negativeFixtures = listOf(
            "OPENAI_API_KEY=YOUR_API_KEY",
            "Authorization: Bearer YOUR_API_KEY_HERE_123456",
            "Authorization: Bearer \${API_TOKEN_FROM_ENV_12345}",
            "Authorization: Bearer {{api_token_placeholder}}",
            "Authorization: Bearer <your-bearer-token-here>",
            "DATABASE_URL=postgres://user:password@localhost:5432/mydb",
            "DATABASE_URL=postgres://user:your_password@localhost:5432/mydb",
            "DATABASE_URL=postgres://user:\${DB_PASS}@localhost:5432/mydb",
            "DATABASE_URL=postgres://localhost:5432/mydb",
            "https://example.com/api/v1/users",
            "val fake = \"" + "sk-proj" + "-your-api-key-placeholder-12345\"",
            "val repeated = \"" + "ghp" + "_" + "x".repeat(36) + "\"",
            "val alreadyRedacted = \"[REDACTED:OPENAI_API_KEY]\""
        )

        for (fixture in negativeFixtures) {
            val result = SecretScanner.scanText(fixture)
            assertFalse(result.hasSecrets, "Unexpected secret match in placeholder fixture: $fixture")
            assertEquals(0, result.matchCount)
            assertEquals(fixture, result.redactedText)
        }
    }

    @Test
    fun testPrefersSpecificTokenRuleOverGenericBearerHeader() {
        val input = "Authorization: Bearer $fakeOpenAiKey"
        val result = SecretScanner.scanText(input)
        assertTrue(result.hasSecrets)
        assertEquals(1, result.matchCount)
        assertEquals(SecretRuleId.OPENAI_API_KEY, result.rules[0].ruleId)
        assertEquals("Authorization: Bearer [REDACTED:OPENAI_API_KEY]", result.redactedText)
    }

    @Test
    fun testMarkdownFormatterScanModesAcrossFilesSelectionAndClipItems() {
        val cleanFile = InMemoryVirtualFile("clean.kt", "val ok = true")
        val dirtyFile = InMemoryVirtualFile("config.kt", "val key = \"$fakeAwsKey\"\nval db = \"$fakeDbUrl\"")

        // 1. processFiles in REDACT mode
        val redactFiles = MarkdownFormatter.processFiles(
            files = listOf(cleanFile, dirtyFile),
            project = null,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH,
            secretScanMode = SecretScanMode.REDACT
        )
        assertEquals(2, redactFiles.processedCount)
        assertEquals(2, redactFiles.secretSummary.totalMatches)
        assertFalse(redactFiles.content.contains(fakeAwsKey))
        assertTrue(redactFiles.content.contains("[REDACTED:AWS_ACCESS_KEY]"))
        assertTrue(redactFiles.content.contains("[REDACTED:DATABASE_URL]"))

        // 2. processFiles in SKIP mode
        val skipFiles = MarkdownFormatter.processFiles(
            files = listOf(cleanFile, dirtyFile),
            project = null,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH,
            secretScanMode = SecretScanMode.SKIP
        )
        assertEquals(1, skipFiles.processedCount)
        assertEquals(1, skipFiles.skippedSecretCount)
        assertTrue(skipFiles.content.contains("val ok = true"))
        assertFalse(skipFiles.content.contains("config.kt"))

        // 3. processFiles in WARN mode preserves raw content AND provides redactedContent
        val warnFiles = MarkdownFormatter.processFiles(
            files = listOf(cleanFile, dirtyFile),
            project = null,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH,
            secretScanMode = SecretScanMode.WARN
        )
        assertEquals(2, warnFiles.processedCount)
        assertEquals(2, warnFiles.secretSummary.totalMatches)
        assertTrue(warnFiles.content.contains(fakeAwsKey))
        assertNotNull(warnFiles.redactedContent)
        assertFalse(warnFiles.redactedContent!!.contains(fakeAwsKey))
        assertTrue(warnFiles.redactedContent!!.contains("[REDACTED:AWS_ACCESS_KEY]"))

        // 4. processFiles in OFF mode leaves content untouched
        val offFiles = MarkdownFormatter.processFiles(
            files = listOf(dirtyFile),
            project = null,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH,
            secretScanMode = SecretScanMode.OFF
        )
        assertEquals(1, offFiles.processedCount)
        assertEquals(0, offFiles.secretSummary.totalMatches)
        assertTrue(offFiles.content.contains(fakeAwsKey))

        // 5. formatSelectionWithScan across modes
        val redactSel = MarkdownFormatter.formatSelectionWithScan(dirtyFile, null, "val t = \"$fakeGithubPat\"", "line 1", SecretScanMode.REDACT)
        assertFalse(redactSel.skippedSecret)
        assertFalse(redactSel.content.contains(fakeGithubPat))
        assertTrue(redactSel.content.contains("[REDACTED:GITHUB_TOKEN]"))

        val skipSel = MarkdownFormatter.formatSelectionWithScan(dirtyFile, null, "val t = \"$fakeGithubPat\"", "line 1", SecretScanMode.SKIP)
        assertTrue(skipSel.skippedSecret)
        assertEquals("", skipSel.content)

        // 6. processClipItems for snippets and files
        val snippetItem = ClipItem(
            id = "s1",
            file = dirtyFile,
            relativePath = "config.kt",
            language = "kotlin",
            isSnippet = true,
            lineRange = "line 1",
            snippetContent = "val pat = \"$fakeGithubPat\"",
            previewText = "val pat"
        )
        val stackRedacted = MarkdownFormatter.processClipItems(
            items = listOf(snippetItem),
            project = null,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH,
            secretScanMode = SecretScanMode.REDACT
        )
        assertEquals(1, stackRedacted.processedCount)
        assertFalse(stackRedacted.content.contains(fakeGithubPat))
        assertTrue(stackRedacted.content.contains("[REDACTED:GITHUB_TOKEN]"))
    }
}
