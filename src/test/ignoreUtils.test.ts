import assert from 'node:assert'
import { describe, it } from 'node:test'
import ignore from 'ignore'
import {
  addSafeIgnorePatterns,
  buildUserIgnoreScope,
  getRelativeSubpath,
  isIgnoredByScopes,
  MAX_LINE_LENGTH,
  MAX_LINES_PER_FILE,
  MAX_PATTERN_LENGTH,
  MAX_RULES_PER_FILE,
  MAX_WILDCARDS_PER_PATTERN,
  type ScopedIgnore
} from '../ignoreUtils'

describe('ignoreUtils', () => {
  it('computes relative subpath strictly without misclassifying names starting with ".."', () => {
    assert.strictEqual(getRelativeSubpath('/repo', '/repo/src/app.ts'), 'src/app.ts')
    assert.strictEqual(getRelativeSubpath('/repo', '/repo/..config/settings.json'), '..config/settings.json')
    assert.strictEqual(getRelativeSubpath('/repo', '/repo/..env.ts'), '..env.ts')
    assert.strictEqual(getRelativeSubpath('/repo', '/repo'), null)
    assert.strictEqual(getRelativeSubpath('/repo/sub', '/repo/other.ts'), null)
    assert.strictEqual(getRelativeSubpath('/repo/sub', '/repo'), null)
  })

  it('allows nested .gitignore negation rules to override outer ignore scopes', () => {
    const rootScope: ScopedIgnore = {
      baseDir: '/repo',
      ig: ignore().add(['*.log', 'generated/'])
    }
    const nestedScope: ScopedIgnore = {
      baseDir: '/repo/config',
      ig: ignore().add(['!important.log'])
    }

    assert.strictEqual(isIgnoredByScopes('/repo/debug.log', false, [rootScope]), true)
    assert.strictEqual(isIgnoredByScopes('/repo/config/debug.log', false, [rootScope, nestedScope]), true)
    assert.strictEqual(isIgnoredByScopes('/repo/config/important.log', false, [rootScope, nestedScope]), false)
    assert.strictEqual(isIgnoredByScopes('/repo/generated', true, [rootScope]), true)
  })

  it('still applies ignore rules to files or folders starting with ".."', () => {
    const rootScope: ScopedIgnore = {
      baseDir: '/repo',
      ig: ignore().add(['..cache/', '..secret.txt'])
    }

    assert.strictEqual(isIgnoredByScopes('/repo/..cache', true, [rootScope]), true)
    assert.strictEqual(isIgnoredByScopes('/repo/..secret.txt', false, [rootScope]), true)
    assert.strictEqual(isIgnoredByScopes('/repo/..keep.txt', false, [rootScope]), false)
  })

  it('safely skips invalid or malformed patterns while keeping valid custom ignore rules', () => {
    const ig = ignore()
    const added = addSafeIgnorePatterns(ig, [
      null,
      undefined,
      42,
      '',
      '   ',
      '# comment line',
      '!',
      'dangling\\',
      'null\0byte.ts',
      '*.snap',
      '!keep.snap'
    ])
    assert.strictEqual(added, true)
    assert.strictEqual(ig.test('a.snap').ignored, true)
    assert.strictEqual(ig.test('keep.snap').ignored, false)
    assert.strictEqual(ig.test('keep.snap').unignored, true)
    assert.strictEqual(ig.test('dangling').ignored, false)

    assert.strictEqual(buildUserIgnoreScope('/repo', []), null)
    assert.strictEqual(buildUserIgnoreScope('/repo', ['', '# only comment', null, 'trailing\\']), null)

    const userScope = buildUserIgnoreScope('/repo', ['*.test.ts', '!important.test.ts'])
    assert.ok(userScope)
    assert.strictEqual(isIgnoredByScopes('/repo/src/a.test.ts', false, [userScope]), true)
    assert.strictEqual(isIgnoredByScopes('/repo/src/important.test.ts', false, [userScope]), false)
  })

  it('enforces line length, pattern length, wildcard, rule count, and line count limits', () => {
    const ig = ignore()
    const oversizedLine = `${'a'.repeat(MAX_LINE_LENGTH + 1)}.log`
    const oversizedPattern = `${'b'.repeat(MAX_PATTERN_LENGTH + 1)}.txt`
    const tooManyWildcards = `${'a?'.repeat(MAX_WILDCARDS_PER_PATTERN + 1)}`

    const added = addSafeIgnorePatterns(ig, [oversizedLine, oversizedPattern, tooManyWildcards, '*.valid'])
    assert.strictEqual(added, true)
    assert.strictEqual(ig.test('ok.valid').ignored, true)
    assert.strictEqual(ig.test(oversizedLine).ignored, false)
    assert.strictEqual(ig.test(oversizedPattern).ignored, false)

    // Rule count cap
    const manyRules = Array.from({ length: MAX_RULES_PER_FILE + 25 }, (_, i) => `rule-${i}.tmp`)
    const cappedRulesIg = ignore()
    addSafeIgnorePatterns(cappedRulesIg, manyRules)
    assert.strictEqual(cappedRulesIg.test('rule-0.tmp').ignored, true)
    assert.strictEqual(cappedRulesIg.test(`rule-${MAX_RULES_PER_FILE - 1}.tmp`).ignored, true)
    assert.strictEqual(cappedRulesIg.test(`rule-${MAX_RULES_PER_FILE}.tmp`).ignored, false)

    // Line count cap (blank/comment lines still count toward MAX_LINES_PER_FILE)
    const manyLines = `${'# comment\n'.repeat(MAX_LINES_PER_FILE)}after-limit.tmp`
    const cappedLinesIg = ignore()
    assert.strictEqual(addSafeIgnorePatterns(cappedLinesIg, [manyLines]), false)
    assert.strictEqual(cappedLinesIg.test('after-limit.tmp').ignored, false)
  })

  it('allows a later scope negation rule to un-ignore a directory and its descendants without duplicating rules in rootScope', () => {
    const rootScope: ScopedIgnore = {
      baseDir: '/repo',
      ig: ignore().add(['dist'])
    }
    const userScope = buildUserIgnoreScope('/repo', ['!dist/', '*.log'])
    assert.ok(userScope)

    assert.strictEqual(isIgnoredByScopes('/repo/dist', true, [rootScope, userScope]), false)
    assert.strictEqual(isIgnoredByScopes('/repo/dist/bundle.js', false, [rootScope, userScope]), false)
    assert.strictEqual(isIgnoredByScopes('/repo/dist/debug.log', false, [rootScope, userScope]), true)
  })
})
