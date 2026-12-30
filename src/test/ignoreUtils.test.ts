import assert from 'node:assert'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import ignore from 'ignore'
import {
  collectFilteredFiles,
  DEFAULT_FILTER_OPTIONS,
  getRelativeSubpath,
  isIgnoredByScopes,
  type ScopedIgnore
} from '../ignoreUtils'

async function withTempRepo(files: Record<string, string>, run: (rootDir: string) => Promise<void>): Promise<void> {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blockclip-test-'))
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(rootDir, relPath)
      await fs.mkdir(path.dirname(fullPath), { recursive: true })
      await fs.writeFile(fullPath, content, 'utf8')
    }
    await run(rootDir)
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true })
  }
}

function toSortedRelPaths(rootDir: string, paths: string[]): string[] {
  return paths.map((p) => path.relative(rootDir, p).replace(/\\/g, '/')).sort()
}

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

  it('applies root .blockclipignore and nested subdirectory negation overrides', async () => {
    await withTempRepo(
      {
        '.blockclipignore': '**/*.test.ts\n',
        'app.ts': 'export const app = 1',
        'root.test.ts': 'test("root")',
        'src/index.ts': 'export const idx = 1',
        'src/index.test.ts': 'test("idx")',
        'src/critical/.blockclipignore': '!important.test.ts\n',
        'src/critical/important.test.ts': 'test("important")',
        'src/critical/other.test.ts': 'test("other")'
      },
      async (rootDir) => {
        const files = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), [
          '.blockclipignore',
          'app.ts',
          'src/critical/.blockclipignore',
          'src/critical/important.test.ts',
          'src/index.ts'
        ])
      }
    )
  })

  it('gives .blockclipignore precedence over .gitignore, .git/info/exclude, and default ignores', async () => {
    await withTempRepo(
      {
        '.gitignore': '*.log\nkeep-via-blockclip.txt\n',
        '.git/info/exclude': 'local-secret.txt\n',
        '.blockclipignore': '!keep-via-blockclip.txt\n!local-secret.txt\n!pnpm-lock.yaml\n',
        'debug.log': 'ignored',
        'keep-via-blockclip.txt': 'kept',
        'local-secret.txt': 'kept',
        'pnpm-lock.yaml': 'lockfileVersion: 9',
        'package-lock.json': '{}'
      },
      async (rootDir) => {
        const files = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), [
          '.blockclipignore',
          '.gitignore',
          'keep-via-blockclip.txt',
          'local-secret.txt',
          'pnpm-lock.yaml'
        ])
      }
    )
  })

  it('applies customIgnorePatterns at root scope after .gitignore without modifying .gitignore', async () => {
    await withTempRepo(
      {
        '.gitignore': '*.log\n',
        'src/app.ts': 'export const a = 1',
        'docs/guide.md': '# Guide',
        'docs/api/ref.md': '# API',
        'debug.log': 'log'
      },
      async (rootDir) => {
        const files = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir,
          options: {
            ...DEFAULT_FILTER_OPTIONS,
            customIgnorePatterns: ['docs/']
          }
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), ['.gitignore', 'src/app.ts'])
      }
    )
  })

  it('filters files with includePatterns while traversing non-ignored directories', async () => {
    await withTempRepo(
      {
        'README.md': '# Readme',
        'src/index.ts': 'export const a = 1',
        'src/nested/util.ts': 'export const b = 2',
        'src/nested/notes.md': 'notes',
        'src/nested/ignored.test.ts': 'test()',
        'other/extra.ts': 'export const c = 3',
        '.blockclipignore': '**/*.test.ts\n'
      },
      async (rootDir) => {
        const files = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir,
          options: {
            ...DEFAULT_FILTER_OPTIONS,
            includePatterns: ['src/**/*.ts']
          }
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), ['src/index.ts', 'src/nested/util.ts'])
      }
    )
  })

  it('supports useDefaultIgnores=false and useGitignore=false toggles', async () => {
    await withTempRepo(
      {
        '.gitignore': 'ignored-by-git.txt\n',
        '.git/info/exclude': 'ignored-by-exclude.txt\n',
        '.blockclipignore': 'ignored-by-blockclip.txt\n',
        'package-lock.json': '{}',
        'dist/bundle.js': 'console.log(1)',
        'ignored-by-git.txt': 'git',
        'ignored-by-exclude.txt': 'exclude',
        'ignored-by-blockclip.txt': 'bc',
        'src/app.ts': 'export const ok = true'
      },
      async (rootDir) => {
        const noDefaults = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir,
          options: {
            ...DEFAULT_FILTER_OPTIONS,
            useDefaultIgnores: false
          }
        })
        const noDefaultsRel = toSortedRelPaths(rootDir, noDefaults)
        assert.strictEqual(noDefaultsRel.includes('package-lock.json'), true)
        assert.strictEqual(noDefaultsRel.includes('dist/bundle.js'), true)
        assert.strictEqual(noDefaultsRel.includes('ignored-by-git.txt'), false)
        assert.strictEqual(noDefaultsRel.includes('ignored-by-blockclip.txt'), false)

        const noGitignore = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir,
          options: {
            ...DEFAULT_FILTER_OPTIONS,
            useGitignore: false,
            customIgnorePatterns: ['src/app.ts']
          }
        })
        const noGitignoreRel = toSortedRelPaths(rootDir, noGitignore)
        assert.strictEqual(noGitignoreRel.includes('ignored-by-git.txt'), true)
        assert.strictEqual(noGitignoreRel.includes('ignored-by-exclude.txt'), true)
        assert.strictEqual(noGitignoreRel.includes('ignored-by-blockclip.txt'), false)
        assert.strictEqual(noGitignoreRel.includes('src/app.ts'), false)
        assert.strictEqual(noGitignoreRel.includes('package-lock.json'), false)
      }
    )
  })

  it('never copies sensitive files even when negated by .blockclipignore or matched by includePatterns', async () => {
    await withTempRepo(
      {
        '.blockclipignore': '!.env\n!.env.production\n!private.key\n',
        '.env': 'SECRET=123',
        '.env.production': 'SECRET=456',
        '.env.example': 'SECRET=placeholder',
        'certs/private.key': 'KEY',
        'src/app.ts': 'export const ok = true'
      },
      async (rootDir) => {
        const files = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir,
          options: {
            ...DEFAULT_FILTER_OPTIONS,
            useDefaultIgnores: false,
            useGitignore: false,
            includePatterns: ['.env', '.env.*', '**/*.key', 'src/**/*.ts']
          }
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), ['.env.example', 'src/app.ts'])
      }
    )
  })

  it('preserves re-root behavior for explicitly selected ignored folders and loads inner .blockclipignore', async () => {
    await withTempRepo(
      {
        '.blockclipignore': 'fixtures/\n',
        'fixtures/.blockclipignore': 'skip.json\n',
        'fixtures/keep.json': '{"ok":true}',
        'fixtures/skip.json': '{"skip":true}',
        'fixtures/.env': 'SECRET=1'
      },
      async (rootDir) => {
        const fixturesDir = path.join(rootDir, 'fixtures')
        const files = await collectFilteredFiles({
          folderPath: fixturesDir,
          workspaceRootPath: rootDir
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), ['fixtures/.blockclipignore', 'fixtures/keep.json'])
      }
    )
  })

  it('skips invalid or malformed glob patterns individually without breaking valid rules', async () => {
    await withTempRepo(
      {
        '.blockclipignore': '\uFEFF[unclosed\n!\n   \n# comment\n*.skip\n',
        'a.skip': 'skip me',
        'b.ts': 'keep me',
        'c.drop': 'drop me via custom'
      },
      async (rootDir) => {
        const files = await collectFilteredFiles({
          folderPath: rootDir,
          workspaceRootPath: rootDir,
          options: {
            ...DEFAULT_FILTER_OPTIONS,
            customIgnorePatterns: ['[invalid', '!', '\0bad', '*.drop'],
            includePatterns: ['[unclosed', '!negated.ts', '**/*.ts', '*.skip', '*.drop']
          }
        })
        assert.deepStrictEqual(toSortedRelPaths(rootDir, files), ['b.ts'])
      }
    )
  })
})
