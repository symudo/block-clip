package com.symudo.blockclip

import com.intellij.openapi.progress.ProgressIndicator
import java.util.Locale

enum class SecretScanMode(val id: String) {
    REDACT("redact"),
    WARN("warn"),
    SKIP("skip"),
    OFF("off");

    companion object {
        fun fromId(value: String?): SecretScanMode {
            if (value == null) return REDACT
            val normalized = value.trim().lowercase(Locale.ROOT)
            return entries.firstOrNull { it.id == normalized } ?: REDACT
        }
    }
}

enum class SecretRuleId(val label: String) {
    PRIVATE_KEY("PEM Private Key"),
    AWS_ACCESS_KEY("AWS Access Key"),
    AWS_SECRET_KEY("AWS Secret Access Key"),
    GITHUB_TOKEN("GitHub Token"),
    GITLAB_TOKEN("GitLab Token"),
    SLACK_TOKEN("Slack Token"),
    ANTHROPIC_API_KEY("Anthropic API Key"),
    OPENAI_API_KEY("OpenAI API Key"),
    DATABASE_URL("Database URL Password"),
    BEARER_TOKEN("Bearer Token")
}

data class SecretMatch(
    val ruleId: SecretRuleId,
    val label: String,
    val start: Int,
    val end: Int
)

data class SecretRuleSummary(
    val ruleId: SecretRuleId,
    val label: String,
    val count: Int
)

data class SecretScanResult(
    val hasSecrets: Boolean,
    val matchCount: Int,
    val rules: List<SecretRuleSummary>,
    val redactedText: String
)

data class SecretBatchSummary(
    val totalMatches: Int = 0,
    val affectedItemCount: Int = 0,
    val affectedPaths: List<String> = emptyList(),
    val ruleLabels: List<String> = emptyList()
)

class MutableSecretBatchSummary {
    var totalMatches: Int = 0
        private set
    var affectedItemCount: Int = 0
        private set
    private val affectedPaths = LinkedHashSet<String>()
    private val ruleLabels = LinkedHashSet<String>()

    fun merge(itemPath: String, scan: SecretScanResult) {
        if (!scan.hasSecrets) return
        totalMatches += scan.matchCount
        affectedItemCount += 1
        affectedPaths.add(itemPath)
        for (rule in scan.rules) {
            ruleLabels.add(rule.label)
        }
    }

    fun toImmutable(): SecretBatchSummary {
        return SecretBatchSummary(
            totalMatches = totalMatches,
            affectedItemCount = affectedItemCount,
            affectedPaths = affectedPaths.toList(),
            ruleLabels = ruleLabels.toList()
        )
    }
}

object SecretScanner {
    private data class RegexRule(
        val id: SecretRuleId,
        val priority: Int,
        val regex: Regex,
        val secretGroup: Int
    )

    private data class InternalMatch(
        val ruleId: SecretRuleId,
        val label: String,
        val start: Int,
        val end: Int,
        val priority: Int
    )

    private val regexRules = listOf(
        RegexRule(
            id = SecretRuleId.AWS_ACCESS_KEY,
            priority = 10,
            regex = Regex("\\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\\b"),
            secretGroup = 0
        ),
        RegexRule(
            id = SecretRuleId.AWS_SECRET_KEY,
            priority = 10,
            regex = Regex(
                "\\b(?:aws_secret_access_key|awsSecretAccessKey|AWS_SECRET_ACCESS_KEY)[ \\t]*[:=][ \\t]*(['\"]?)([A-Za-z0-9/+=]{40})\\1(?![A-Za-z0-9/+=])",
                RegexOption.IGNORE_CASE
            ),
            secretGroup = 2
        ),
        RegexRule(
            id = SecretRuleId.GITHUB_TOKEN,
            priority = 10,
            regex = Regex("\\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\\b"),
            secretGroup = 0
        ),
        RegexRule(
            id = SecretRuleId.GITLAB_TOKEN,
            priority = 10,
            regex = Regex("\\b(?:glpat|glptt|glrt|gldt|glft|glimt|gloas|glagent)-[A-Za-z0-9_-]{20,255}\\b"),
            secretGroup = 0
        ),
        RegexRule(
            id = SecretRuleId.SLACK_TOKEN,
            priority = 10,
            regex = Regex("\\b(?:xox[bparse]-[0-9]{10,13}-[0-9A-Za-z-]{10,255}|xapp-\\d-[A-Z0-9]{8,32}-\\d{10,15}-[a-z0-9]{32,128})\\b"),
            secretGroup = 0
        ),
        RegexRule(
            id = SecretRuleId.ANTHROPIC_API_KEY,
            priority = 10,
            regex = Regex("\\bsk-ant-(?:api\\d{2}|admin\\d{2})-[A-Za-z0-9_-]{20,255}\\b"),
            secretGroup = 0
        ),
        RegexRule(
            id = SecretRuleId.OPENAI_API_KEY,
            priority = 10,
            regex = Regex("\\b(?:sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,255}|sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}|sk-[A-Za-z0-9]{48})\\b"),
            secretGroup = 0
        ),
        RegexRule(
            id = SecretRuleId.DATABASE_URL,
            priority = 10,
            regex = Regex(
                "\\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\\+srv)?|redis|rediss|amqp|amqps|mssql|sqlserver)://[^:/\\s'\"`<>@]{1,128}:([^@/\\s'\"`<>]{1,256})@[^\\s'\"`<>]{1,256}",
                RegexOption.IGNORE_CASE
            ),
            secretGroup = 1
        ),
        RegexRule(
            id = SecretRuleId.BEARER_TOKEN,
            priority = 5,
            regex = Regex(
                "\\bAuthorization[ \\t]*[:=][ \\t]*['\"]?Bearer[ \\t]+([A-Za-z0-9._~+/=-]{20,512})(?![A-Za-z0-9._~+/=-])",
                RegexOption.IGNORE_CASE
            ),
            secretGroup = 1
        ),
        RegexRule(
            id = SecretRuleId.BEARER_TOKEN,
            priority = 5,
            regex = Regex("\\bBearer[ \\t]+(eyJ[A-Za-z0-9_-]{10,256}\\.eyJ[A-Za-z0-9_-]{10,512}\\.[A-Za-z0-9_-]{10,256})\\b"),
            secretGroup = 1
        )
    )

    private val exactPlaceholderValues = setOf(
        "password",
        "passwd",
        "pass",
        "secret",
        "token",
        "apikey",
        "api_key",
        "api-key",
        "your_api_key",
        "your-api-key",
        "your_token",
        "your-token",
        "your_password",
        "your-password",
        "your_secret",
        "your-secret",
        "example",
        "sample",
        "dummy",
        "fake",
        "test",
        "changeme",
        "placeholder",
        "redacted"
    )

    private val placeholderSubstrings = listOf(
        "your_",
        "your-",
        "yourkey",
        "yourtoken",
        "yourpassword",
        "yoursecret",
        "placeholder",
        "replace_me",
        "replace-me",
        "changeme",
        "dummy",
        "fake_",
        "fake-",
        "sample_",
        "sample-",
        "example_",
        "example-",
        "my_api_key",
        "insert_",
        "redacted",
        "todo_"
    )

    private const val PEM_BEGIN_MARKER = "-----BEGIN "
    private const val PEM_END_MARKER = "-----END "
    private const val PEM_HEADER_SUFFIX = "-----"
    private const val MAX_PEM_HEADER_LENGTH = 80

    fun formatRedactionToken(ruleId: SecretRuleId): String = "[REDACTED:${ruleId.name}]"

    fun isLikelyPlaceholder(value: String): Boolean {
        val trimmed = value.trim()
        if (trimmed.isEmpty()) return true

        if (
            trimmed.contains("\${") ||
            trimmed.contains("{{") ||
            (trimmed.contains('<') && trimmed.contains('>')) ||
            trimmed.startsWith("[REDACTED:")
        ) {
            return true
        }

        val lower = trimmed.lowercase(Locale.ROOT)
        if (exactPlaceholderValues.contains(lower)) {
            return true
        }

        for (marker in placeholderSubstrings) {
            if (lower.contains(marker)) {
                return true
            }
        }

        fun hasLowDiversity(segment: String): Boolean {
            val distinctChars = HashSet<Char>(4)
            for (ch in segment) {
                if (ch != '-' && ch != '_' && ch != ' ' && ch != '\t' && ch != '\r' && ch != '\n') {
                    distinctChars.add(ch)
                    if (distinctChars.size > 2) {
                        return false
                    }
                }
            }
            return true
        }

        if (hasLowDiversity(lower)) {
            return true
        }

        val sepIdx = maxOf(lower.lastIndexOf('_'), lower.lastIndexOf('-'))
        if (sepIdx != -1 && lower.length - sepIdx - 1 >= 8 && hasLowDiversity(lower.substring(sepIdx + 1))) {
            return true
        }

        return false
    }

    private fun findPemPrivateKeyMatches(text: String, indicator: ProgressIndicator?): List<InternalMatch> {
        val matches = mutableListOf<InternalMatch>()
        var searchPos = 0

        while (searchPos < text.length) {
            indicator?.checkCanceled()
            val beginIdx = text.indexOf(PEM_BEGIN_MARKER, searchPos)
            if (beginIdx == -1) break

            val headerEnd = text.indexOf(PEM_HEADER_SUFFIX, beginIdx + PEM_BEGIN_MARKER.length)
            if (headerEnd == -1 || headerEnd - beginIdx > MAX_PEM_HEADER_LENGTH) {
                searchPos = beginIdx + PEM_BEGIN_MARKER.length
                continue
            }

            val headerType = text.substring(beginIdx + PEM_BEGIN_MARKER.length, headerEnd)
            if (!headerType.endsWith("PRIVATE KEY") && !headerType.endsWith("PRIVATE KEY BLOCK")) {
                searchPos = headerEnd + PEM_HEADER_SUFFIX.length
                continue
            }

            val expectedFooter = "$PEM_END_MARKER$headerType$PEM_HEADER_SUFFIX"
            val bodyStart = headerEnd + PEM_HEADER_SUFFIX.length
            val footerIdx = text.indexOf(expectedFooter, bodyStart)
            if (footerIdx == -1) {
                searchPos = bodyStart
                continue
            }

            val body = text.substring(bodyStart, footerIdx)
            val compactBody = buildString(body.length) {
                for (ch in body) {
                    if (!ch.isWhitespace()) append(ch)
                }
            }
            val endIdx = footerIdx + expectedFooter.length

            if (compactBody.length >= 16 && !isLikelyPlaceholder(compactBody)) {
                matches.add(
                    InternalMatch(
                        ruleId = SecretRuleId.PRIVATE_KEY,
                        label = SecretRuleId.PRIVATE_KEY.label,
                        start = beginIdx,
                        end = endIdx,
                        priority = 20
                    )
                )
            }

            searchPos = endIdx
        }

        return matches
    }

    private fun collectRawMatches(text: String, indicator: ProgressIndicator?): List<InternalMatch> {
        if (text.isEmpty()) return emptyList()

        val matches = findPemPrivateKeyMatches(text, indicator).toMutableList()

        for (rule in regexRules) {
            indicator?.checkCanceled()
            for (matchResult in rule.regex.findAll(text)) {
                indicator?.checkCanceled()
                val group = if (rule.secretGroup == 0) {
                    matchResult.groups[0]
                } else {
                    matchResult.groups[rule.secretGroup]
                } ?: continue

                val secretValue = group.value
                if (secretValue.isNotEmpty() && !isLikelyPlaceholder(secretValue)) {
                    matches.add(
                        InternalMatch(
                            ruleId = rule.id,
                            label = rule.id.label,
                            start = group.range.first,
                            end = group.range.last + 1,
                            priority = rule.priority
                        )
                    )
                }
            }
        }

        return matches
    }

    private fun resolveNonOverlappingMatches(rawMatches: List<InternalMatch>): List<SecretMatch> {
        if (rawMatches.size <= 1) {
            return rawMatches.map { SecretMatch(it.ruleId, it.label, it.start, it.end) }
        }

        val sortedByPriority = rawMatches.sortedWith(
            compareByDescending<InternalMatch> { it.priority }
                .thenBy { it.start }
                .thenByDescending { it.end - it.start }
        )

        val accepted = mutableListOf<InternalMatch>()
        for (candidate in sortedByPriority) {
            val overlaps = accepted.any { existing -> candidate.start < existing.end && candidate.end > existing.start }
            if (!overlaps) {
                accepted.add(candidate)
            }
        }

        accepted.sortBy { it.start }
        return accepted.map { SecretMatch(it.ruleId, it.label, it.start, it.end) }
    }

    fun scanText(text: String, indicator: ProgressIndicator? = null): SecretScanResult {
        if (text.isEmpty()) {
            return SecretScanResult(
                hasSecrets = false,
                matchCount = 0,
                rules = emptyList(),
                redactedText = text
            )
        }

        indicator?.checkCanceled()
        val rawMatches = collectRawMatches(text, indicator)
        if (rawMatches.isEmpty()) {
            return SecretScanResult(
                hasSecrets = false,
                matchCount = 0,
                rules = emptyList(),
                redactedText = text
            )
        }

        val resolved = resolveNonOverlappingMatches(rawMatches)
        val ruleCounts = LinkedHashMap<SecretRuleId, Int>()
        val sb = StringBuilder(text.length)
        var cursor = 0

        for (match in resolved) {
            sb.append(text, cursor, match.start)
            sb.append(formatRedactionToken(match.ruleId))
            cursor = match.end
            ruleCounts[match.ruleId] = (ruleCounts[match.ruleId] ?: 0) + 1
        }
        sb.append(text, cursor, text.length)

        val summaries = ruleCounts.entries.map { (ruleId, count) ->
            SecretRuleSummary(ruleId = ruleId, label = ruleId.label, count = count)
        }

        return SecretScanResult(
            hasSecrets = true,
            matchCount = resolved.size,
            rules = summaries,
            redactedText = sb.toString()
        )
    }
}
