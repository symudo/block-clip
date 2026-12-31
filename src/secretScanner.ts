export type SecretScanMode = 'redact' | 'warn' | 'skip' | 'off'

export const DEFAULT_SECRET_SCAN_MODE: SecretScanMode = 'redact'

export const SECRET_SCAN_MODES: readonly SecretScanMode[] = ['redact', 'warn', 'skip', 'off']

export function resolveSecretScanMode(value: unknown): SecretScanMode {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'redact' || normalized === 'warn' || normalized === 'skip' || normalized === 'off') {
      return normalized
    }
  }
  return DEFAULT_SECRET_SCAN_MODE
}

export type SecretRuleId =
  | 'PRIVATE_KEY'
  | 'AWS_ACCESS_KEY'
  | 'AWS_SECRET_KEY'
  | 'GITHUB_TOKEN'
  | 'GITLAB_TOKEN'
  | 'SLACK_TOKEN'
  | 'ANTHROPIC_API_KEY'
  | 'OPENAI_API_KEY'
  | 'DATABASE_URL'
  | 'BEARER_TOKEN'

export interface SecretMatch {
  ruleId: SecretRuleId
  label: string
  start: number
  end: number
}

export interface SecretRuleSummary {
  ruleId: SecretRuleId
  label: string
  count: number
}

export interface SecretScanResult {
  hasSecrets: boolean
  matchCount: number
  rules: SecretRuleSummary[]
  redactedText: string
}

export interface SecretItemFinding {
  path: string
  matchCount: number
  ruleLabels: string[]
}

export interface SecretBatchSummary {
  totalMatches: number
  affectedItemCount: number
  affectedPaths: string[]
  ruleLabels: string[]
}

export function createEmptyBatchSummary(): SecretBatchSummary {
  return {
    totalMatches: 0,
    affectedItemCount: 0,
    affectedPaths: [],
    ruleLabels: []
  }
}

export function mergeBatchSummary(target: SecretBatchSummary, itemPath: string, scan: SecretScanResult): void {
  if (!scan.hasSecrets) {
    return
  }
  target.totalMatches += scan.matchCount
  target.affectedItemCount += 1
  if (!target.affectedPaths.includes(itemPath)) {
    target.affectedPaths.push(itemPath)
  }
  for (const rule of scan.rules) {
    if (!target.ruleLabels.includes(rule.label)) {
      target.ruleLabels.push(rule.label)
    }
  }
}

interface RegexRule {
  id: SecretRuleId
  label: string
  priority: number
  pattern: RegExp
  /** Capture group index holding the secret value to redact (0 = full match). */
  secretGroup: number
}

const REGEX_RULES: readonly RegexRule[] = [
  {
    id: 'AWS_ACCESS_KEY',
    label: 'AWS Access Key',
    priority: 10,
    pattern: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g,
    secretGroup: 0
  },
  {
    id: 'AWS_SECRET_KEY',
    label: 'AWS Secret Access Key',
    priority: 10,
    pattern:
      /\b(?:aws_secret_access_key|awsSecretAccessKey|AWS_SECRET_ACCESS_KEY)[ \t]*[:=][ \t]*(['"]?)([A-Za-z0-9/+=]{40})\1(?![A-Za-z0-9/+=])/gi,
    secretGroup: 2
  },
  {
    id: 'GITHUB_TOKEN',
    label: 'GitHub Token',
    priority: 10,
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g,
    secretGroup: 0
  },
  {
    id: 'GITLAB_TOKEN',
    label: 'GitLab Token',
    priority: 10,
    pattern: /\b(?:glpat|glptt|glrt|gldt|glft|glimt|gloas|glagent)-[A-Za-z0-9_-]{20,255}\b/g,
    secretGroup: 0
  },
  {
    id: 'SLACK_TOKEN',
    label: 'Slack Token',
    priority: 10,
    pattern: /\b(?:xox[bparse]-[0-9]{10,13}-[0-9A-Za-z-]{10,255}|xapp-\d-[A-Z0-9]{8,32}-\d{10,15}-[a-z0-9]{32,128})\b/g,
    secretGroup: 0
  },
  {
    id: 'ANTHROPIC_API_KEY',
    label: 'Anthropic API Key',
    priority: 10,
    pattern: /\bsk-ant-(?:api\d{2}|admin\d{2})-[A-Za-z0-9_-]{20,255}\b/g,
    secretGroup: 0
  },
  {
    id: 'OPENAI_API_KEY',
    label: 'OpenAI API Key',
    priority: 10,
    pattern:
      /\b(?:sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,255}|sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}|sk-[A-Za-z0-9]{48})\b/g,
    secretGroup: 0
  },
  {
    id: 'DATABASE_URL',
    label: 'Database URL Password',
    priority: 10,
    pattern:
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|sqlserver):\/\/[^:/\s'"`<>@]{1,128}:([^@/\s'"`<>]{1,256})@[^\s'"`<>]{1,256}/gi,
    secretGroup: 1
  },
  {
    id: 'BEARER_TOKEN',
    label: 'Bearer Token',
    priority: 5,
    pattern: /\bAuthorization[ \t]*[:=][ \t]*['"]?Bearer[ \t]+([A-Za-z0-9._~+/=-]{20,512})(?![A-Za-z0-9._~+/=-])/gi,
    secretGroup: 1
  },
  {
    id: 'BEARER_TOKEN',
    label: 'Bearer Token',
    priority: 5,
    pattern: /\bBearer[ \t]+(eyJ[A-Za-z0-9_-]{10,256}\.eyJ[A-Za-z0-9_-]{10,512}\.[A-Za-z0-9_-]{10,256})\b/g,
    secretGroup: 1
  }
]

const EXACT_PLACEHOLDER_VALUES = new Set([
  'password',
  'passwd',
  'pass',
  'secret',
  'token',
  'apikey',
  'api_key',
  'api-key',
  'your_api_key',
  'your-api-key',
  'your_token',
  'your-token',
  'your_password',
  'your-password',
  'your_secret',
  'your-secret',
  'example',
  'sample',
  'dummy',
  'fake',
  'test',
  'changeme',
  'placeholder',
  'redacted'
])

const PLACEHOLDER_SUBSTRINGS = [
  'your_',
  'your-',
  'yourkey',
  'yourtoken',
  'yourpassword',
  'yoursecret',
  'placeholder',
  'replace_me',
  'replace-me',
  'changeme',
  'dummy',
  'fake_',
  'fake-',
  'sample_',
  'sample-',
  'example_',
  'example-',
  'my_api_key',
  'insert_',
  'redacted',
  'todo_'
]

/**
 * Returns true if the candidate secret value looks like a synthetic documentation
 * placeholder or template variable rather than a live credential.
 */
export function isLikelyPlaceholder(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return true
  }

  if (
    trimmed.includes('${') ||
    trimmed.includes('{{') ||
    (trimmed.includes('<') && trimmed.includes('>')) ||
    trimmed.startsWith('[REDACTED:')
  ) {
    return true
  }

  const lower = trimmed.toLowerCase()
  if (EXACT_PLACEHOLDER_VALUES.has(lower)) {
    return true
  }

  for (const marker of PLACEHOLDER_SUBSTRINGS) {
    if (lower.includes(marker)) {
      return true
    }
  }

  // Reject low-diversity repeated-character strings like "xxxxxxxxxxxxxxxxxxxx" or "ghp_xxxxxxxxxxxxxxxxxxxx"
  const hasLowDiversity = (segment: string): boolean => {
    const distinctChars = new Set<string>()
    for (let i = 0; i < segment.length; i++) {
      const ch = segment[i]
      if (ch !== '-' && ch !== '_' && ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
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

  const sepIdx = Math.max(lower.lastIndexOf('_'), lower.lastIndexOf('-'))
  if (sepIdx !== -1 && lower.length - sepIdx - 1 >= 8 && hasLowDiversity(lower.slice(sepIdx + 1))) {
    return true
  }

  return false
}

const PEM_BEGIN_MARKER = '-----BEGIN '
const PEM_END_MARKER = '-----END '
const PEM_HEADER_SUFFIX = '-----'
const MAX_PEM_HEADER_LENGTH = 80

interface InternalMatch extends SecretMatch {
  priority: number
}

/**
 * Linear-time O(N) scanner for PEM private key blocks without regex backtracking.
 */
function findPemPrivateKeyMatches(text: string): InternalMatch[] {
  const matches: InternalMatch[] = []
  let searchPos = 0

  while (searchPos < text.length) {
    const beginIdx = text.indexOf(PEM_BEGIN_MARKER, searchPos)
    if (beginIdx === -1) {
      break
    }

    const headerEnd = text.indexOf(PEM_HEADER_SUFFIX, beginIdx + PEM_BEGIN_MARKER.length)
    if (headerEnd === -1 || headerEnd - beginIdx > MAX_PEM_HEADER_LENGTH) {
      searchPos = beginIdx + PEM_BEGIN_MARKER.length
      continue
    }

    const headerType = text.slice(beginIdx + PEM_BEGIN_MARKER.length, headerEnd)
    if (!headerType.endsWith('PRIVATE KEY') && !headerType.endsWith('PRIVATE KEY BLOCK')) {
      searchPos = headerEnd + PEM_HEADER_SUFFIX.length
      continue
    }

    const expectedFooter = `${PEM_END_MARKER}${headerType}${PEM_HEADER_SUFFIX}`
    const bodyStart = headerEnd + PEM_HEADER_SUFFIX.length
    const footerIdx = text.indexOf(expectedFooter, bodyStart)
    if (footerIdx === -1) {
      searchPos = bodyStart
      continue
    }

    const body = text.slice(bodyStart, footerIdx)
    const compactBody = body.replace(/\s+/g, '')
    const endIdx = footerIdx + expectedFooter.length

    if (compactBody.length >= 16 && !isLikelyPlaceholder(compactBody)) {
      matches.push({
        ruleId: 'PRIVATE_KEY',
        label: 'PEM Private Key',
        start: beginIdx,
        end: endIdx,
        priority: 20
      })
    }

    searchPos = endIdx
  }

  return matches
}

function collectRawMatches(text: string, isCancelled?: () => boolean): InternalMatch[] {
  if (!text) {
    return []
  }

  const matches: InternalMatch[] = findPemPrivateKeyMatches(text)

  for (const rule of REGEX_RULES) {
    if (isCancelled?.()) {
      return []
    }
    rule.pattern.lastIndex = 0
    let execResult: RegExpExecArray | null = rule.pattern.exec(text)
    while (execResult !== null) {
      if (isCancelled?.()) {
        return []
      }
      const fullMatch = execResult[0]
      const secretValue = rule.secretGroup === 0 ? fullMatch : execResult[rule.secretGroup]

      if (secretValue && !isLikelyPlaceholder(secretValue)) {
        let start = execResult.index
        if (rule.secretGroup > 0) {
          const groupOffset = fullMatch.lastIndexOf(secretValue)
          if (groupOffset >= 0) {
            start = execResult.index + groupOffset
          }
        }
        matches.push({
          ruleId: rule.id,
          label: rule.label,
          start,
          end: start + secretValue.length,
          priority: rule.priority
        })
      }

      if (execResult.index === rule.pattern.lastIndex) {
        rule.pattern.lastIndex++
      }
      execResult = rule.pattern.exec(text)
    }
  }

  return matches
}

function resolveNonOverlappingMatches(rawMatches: InternalMatch[]): SecretMatch[] {
  if (rawMatches.length <= 1) {
    return rawMatches.map(({ ruleId, label, start, end }) => ({ ruleId, label, start, end }))
  }

  // Sort by highest priority first for overlapping spans at the same region, then earlier start, then longer span.
  // We greedily accept non-overlapping intervals in priority order, then re-sort by start ascending.
  const sortedByPriority = [...rawMatches].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority
    if (a.start !== b.start) return a.start - b.start
    return b.end - b.start - (a.end - a.start)
  })

  const accepted: InternalMatch[] = []
  for (const candidate of sortedByPriority) {
    const overlaps = accepted.some((existing) => candidate.start < existing.end && candidate.end > existing.start)
    if (!overlaps) {
      accepted.push(candidate)
    }
  }

  accepted.sort((a, b) => a.start - b.start)
  return accepted.map(({ ruleId, label, start, end }) => ({ ruleId, label, start, end }))
}

export function formatRedactionToken(ruleId: SecretRuleId): string {
  return `[REDACTED:${ruleId}]`
}

/**
 * Scans text for high-confidence credentials and returns rule summaries plus a redacted copy.
 * Never includes raw secret values in any metadata field.
 */
export function scanTextForSecrets(text: string, isCancelled?: () => boolean): SecretScanResult {
  if (!text || isCancelled?.()) {
    return {
      hasSecrets: false,
      matchCount: 0,
      rules: [],
      redactedText: text
    }
  }

  const rawMatches = collectRawMatches(text, isCancelled)
  if (rawMatches.length === 0 || isCancelled?.()) {
    return {
      hasSecrets: false,
      matchCount: 0,
      rules: [],
      redactedText: text
    }
  }

  const resolved = resolveNonOverlappingMatches(rawMatches)
  const ruleCountMap = new Map<SecretRuleId, SecretRuleSummary>()
  const chunks: string[] = []
  let cursor = 0

  for (const match of resolved) {
    chunks.push(text.slice(cursor, match.start))
    chunks.push(formatRedactionToken(match.ruleId))
    cursor = match.end

    const existing = ruleCountMap.get(match.ruleId)
    if (existing) {
      existing.count += 1
    } else {
      ruleCountMap.set(match.ruleId, {
        ruleId: match.ruleId,
        label: match.label,
        count: 1
      })
    }
  }
  chunks.push(text.slice(cursor))

  return {
    hasSecrets: true,
    matchCount: resolved.length,
    rules: Array.from(ruleCountMap.values()),
    redactedText: chunks.join('')
  }
}
