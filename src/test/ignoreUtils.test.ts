import assert from 'node:assert'
import { describe, it } from 'node:test'
import ignore from 'ignore'
import {
  addSafeIgnorePatterns,
  buildUserIgnoreScope,
  getRelativeSubpath,
  isIgnoredByScopes,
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
})
