import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  DEFAULT_SECRET_SCAN_MODE,
  formatRedactionToken,
  isLikelyPlaceholder,
  resolveSecretScanMode,
  scanTextForSecrets
} from '../secretScanner'

// Construct synthetic credentials programmatically so test fixtures are unmistakable as synthetic
const FAKE_AWS_KEY = `${'AKIA'}1234567890ABCDEF`
const FAKE_AWS_SECRET = `aws_secret_access_key = "${'wJalrXUtnFEMI/K7MDENG/bPxRfiCY'}${'1234567890'}"`
const FAKE_GITHUB_PAT = `${'ghp'}_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}`
const FAKE_GITHUB_FINE_GRAINED = `${'github_pat'}_${'11AAAAAA0123456789abcdef_XYZ9876543210fedcba'}`
const FAKE_GITLAB_PAT = `${'glpat'}-${'AbCdEfGhIjKlMnOpQrStUvWx'}`
const FAKE_SLACK_BOT = `${'xoxb'}-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx`
const FAKE_OPENAI_KEY = `${'sk-proj'}-${'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'}`
const FAKE_ANTHROPIC_KEY = `${'sk-ant-api03'}-${'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'}`
const FAKE_PEM_BLOCK = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEA7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1GB4t7x9q5z1k2L3m',
  'N4o5P6q7R8s9T0u1V2w3X4y5Z6a7B8c9D0e1F2g3H4i5J6k7L8m9N0o1P2q3R4s5',
  '-----END RSA PRIVATE KEY-----'
].join('\n')
const FAKE_BEARER = `Authorization: Bearer ${'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'}.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c`
const FAKE_DB_URL = `postgres://app_user:${'Sup3rS3cr3tP4ss!'}@db.internal:5432/prod`

describe('secretScanner', () => {
  it('resolves valid secret scan modes and falls back to redact default', () => {
    assert.strictEqual(DEFAULT_SECRET_SCAN_MODE, 'redact')
    assert.strictEqual(resolveSecretScanMode('redact'), 'redact')
    assert.strictEqual(resolveSecretScanMode('warn'), 'warn')
    assert.strictEqual(resolveSecretScanMode('skip'), 'skip')
    assert.strictEqual(resolveSecretScanMode('off'), 'off')
    assert.strictEqual(resolveSecretScanMode(' WARN '), 'warn')
    assert.strictEqual(resolveSecretScanMode('invalid'), 'redact')
    assert.strictEqual(resolveSecretScanMode(undefined), 'redact')
  })

  it('detects and redacts all high-confidence credential classes', () => {
    const cases: Array<{
      name: string
      input: string
      ruleId: Parameters<typeof formatRedactionToken>[0]
      rawSecret: string
    }> = [
      {
        name: 'AWS Access Key',
        input: `const key = "${FAKE_AWS_KEY}";`,
        ruleId: 'AWS_ACCESS_KEY',
        rawSecret: FAKE_AWS_KEY
      },
      {
        name: 'AWS Secret Access Key',
        input: FAKE_AWS_SECRET,
        ruleId: 'AWS_SECRET_KEY',
        rawSecret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCY1234567890'
      },
      {
        name: 'GitHub PAT',
        input: `GITHUB_TOKEN=${FAKE_GITHUB_PAT}`,
        ruleId: 'GITHUB_TOKEN',
        rawSecret: FAKE_GITHUB_PAT
      },
      {
        name: 'GitHub Fine-grained PAT',
        input: `token: "${FAKE_GITHUB_FINE_GRAINED}"`,
        ruleId: 'GITHUB_TOKEN',
        rawSecret: FAKE_GITHUB_FINE_GRAINED
      },
      {
        name: 'GitLab PAT',
        input: `GITLAB_TOKEN=${FAKE_GITLAB_PAT}`,
        ruleId: 'GITLAB_TOKEN',
        rawSecret: FAKE_GITLAB_PAT
      },
      {
        name: 'Slack Token',
        input: `SLACK_BOT_TOKEN=${FAKE_SLACK_BOT}`,
        ruleId: 'SLACK_TOKEN',
        rawSecret: FAKE_SLACK_BOT
      },
      {
        name: 'OpenAI API Key',
        input: `OPENAI_API_KEY=${FAKE_OPENAI_KEY}`,
        ruleId: 'OPENAI_API_KEY',
        rawSecret: FAKE_OPENAI_KEY
      },
      {
        name: 'Anthropic API Key',
        input: `ANTHROPIC_API_KEY=${FAKE_ANTHROPIC_KEY}`,
        ruleId: 'ANTHROPIC_API_KEY',
        rawSecret: FAKE_ANTHROPIC_KEY
      },
      {
        name: 'PEM Private Key',
        input: FAKE_PEM_BLOCK,
        ruleId: 'PRIVATE_KEY',
        rawSecret: 'MIIEowIBAAKCAQEA7VJTUt9Us8cKjMz'
      },
      {
        name: 'Bearer Token',
        input: FAKE_BEARER,
        ruleId: 'BEARER_TOKEN',
        rawSecret: 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
      },
      {
        name: 'Database URL Password',
        input: `DATABASE_URL=${FAKE_DB_URL}`,
        ruleId: 'DATABASE_URL',
        rawSecret: 'Sup3rS3cr3tP4ss!'
      }
    ]

    for (const tc of cases) {
      const result = scanTextForSecrets(tc.input)
      assert.strictEqual(result.hasSecrets, true, `Expected ${tc.name} to be detected`)
      assert.strictEqual(result.matchCount, 1, `Expected 1 match for ${tc.name}, got ${result.matchCount}`)
      assert.strictEqual(result.rules[0].ruleId, tc.ruleId, `Unexpected ruleId for ${tc.name}`)
      assert.strictEqual(result.redactedText.includes(tc.rawSecret), false, `Raw secret leaked for ${tc.name}`)
      assert.strictEqual(
        result.redactedText.includes(formatRedactionToken(tc.ruleId)),
        true,
        `Missing redaction token for ${tc.name}`
      )
    }

    // Database URL preserves non-secret host/user structure
    const dbScan = scanTextForSecrets(`DATABASE_URL=${FAKE_DB_URL}`)
    assert.strictEqual(
      dbScan.redactedText,
      'DATABASE_URL=postgres://app_user:[REDACTED:DATABASE_URL]@db.internal:5432/prod'
    )
  })

  it('ignores synthetic placeholder values and benign text', () => {
    const negativeFixtures = [
      'OPENAI_API_KEY=YOUR_API_KEY',
      'Authorization: Bearer YOUR_API_KEY_HERE_123456',
      `Authorization: Bearer \${API_TOKEN_FROM_ENV_12345}`,
      'Authorization: Bearer {{api_token_placeholder}}',
      'Authorization: Bearer <your-bearer-token-here>',
      'DATABASE_URL=postgres://user:password@localhost:5432/mydb',
      'DATABASE_URL=postgres://user:your_password@localhost:5432/mydb',
      `DATABASE_URL=postgres://user:\${DB_PASS}@localhost:5432/mydb`,
      'DATABASE_URL=postgres://localhost:5432/mydb',
      'https://example.com/api/v1/users',
      `const fake = "${'sk-proj'}-your-api-key-placeholder-12345"`,
      `const repeated = "${'ghp'}_${'x'.repeat(36)}"`,
      'const alreadyRedacted = "[REDACTED:OPENAI_API_KEY]";'
    ]

    for (const fixture of negativeFixtures) {
      const result = scanTextForSecrets(fixture)
      assert.strictEqual(result.hasSecrets, false, `Unexpected secret match in placeholder fixture: ${fixture}`)
      assert.strictEqual(result.matchCount, 0)
      assert.strictEqual(result.redactedText, fixture)
    }

    assert.strictEqual(isLikelyPlaceholder('YOUR_API_KEY'), true)
    assert.strictEqual(isLikelyPlaceholder('00000000000000000000'), true)
    assert.strictEqual(isLikelyPlaceholder(FAKE_AWS_KEY), false)
  })

  it('prefers specific token rules over generic Bearer header when overlapping', () => {
    const input = `Authorization: Bearer ${FAKE_OPENAI_KEY}`
    const result = scanTextForSecrets(input)
    assert.strictEqual(result.hasSecrets, true)
    assert.strictEqual(result.matchCount, 1)
    assert.strictEqual(result.rules[0].ruleId, 'OPENAI_API_KEY')
    assert.strictEqual(result.redactedText, 'Authorization: Bearer [REDACTED:OPENAI_API_KEY]')
  })

  it('scans large adversarial input in linear time and respects cancellation', () => {
    const adversarial = `${'Authorization: Bearer '.repeat(5000)}${'a'.repeat(50000)}\n-----BEGIN RSA PRIVATE KEY-----\n${'x'.repeat(50000)}`
    const start = Date.now()
    const res = scanTextForSecrets(adversarial)
    const elapsedMs = Date.now() - start
    assert.strictEqual(res.hasSecrets, false)
    assert.ok(elapsedMs < 1000, `Expected linear-time scan (<1000ms), took ${elapsedMs}ms`)

    const cancelled = scanTextForSecrets(`const k = "${FAKE_AWS_KEY}";`, () => true)
    assert.strictEqual(cancelled.hasSecrets, false)
    assert.strictEqual(cancelled.matchCount, 0)
  })
})
