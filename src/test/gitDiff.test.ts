import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { ClipStackStore } from '../clipStackStore'
import { BLOCK_SEPARATOR } from '../formatter'
import {
  buildGitDiffArgs,
  classifyGitError,
  filterSensitiveDiffSections,
  formatGitDiffOutput,
  type GitCommandRunner,
  parseDiffSectionFilePaths,
  resolveGitBufferLimit,
  runGitDiff,
  validateRelativeGitPaths
} from '../gitDiff'

function createTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'block-clip-gitdiff-'))
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'BlockClip Test'], { cwd: dir, stdio: 'ignore' })
  return dir
}

describe('gitDiff parsing, filtering, and formatting', () => {
  it('parses file paths from normal, spaced, renamed, and quoted diff sections', () => {
    const simple = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b'
    assert.deepStrictEqual(parseDiffSectionFilePaths(simple), ['src/app.ts'])

    const withSpaces =
      'diff --git a/my dir/my file.ts b/my dir/my file.ts\n--- a/my dir/my file.ts\n+++ b/my dir/my file.ts\n@@ -1 +1 @@\n-a\n+b'
    assert.deepStrictEqual(parseDiffSectionFilePaths(withSpaces), ['my dir/my file.ts'])

    const renamed = 'diff --git a/.env b/config.txt\nsimilarity index 100%\nrename from .env\nrename to config.txt'
    assert.deepStrictEqual(parseDiffSectionFilePaths(renamed).sort(), ['.env', 'config.txt'])

    const quoted =
      'diff --git "a/certs/server \\"prod\\".pem" "b/certs/server \\"prod\\".pem"\n--- "a/certs/server \\"prod\\".pem"\n+++ "b/certs/server \\"prod\\".pem"'
    assert.deepStrictEqual(parseDiffSectionFilePaths(quoted), ['certs/server "prod".pem'])
  })

  it('filters sensitive files (.env, .pem, id_rsa) while keeping safe templates (.env.example)', () => {
    const rawDiff = [
      'diff --git a/src/index.ts b/src/index.ts',
      '--- a/src/index.ts',
      '+++ b/src/index.ts',
      '@@ -1 +1 @@',
      '-export const a = 1',
      '+export const a = 2',
      'diff --git a/.env b/.env',
      '--- a/.env',
      '+++ b/.env',
      '@@ -1 +1 @@',
      '-API_KEY=old',
      '+API_KEY=super-secret',
      'diff --git a/.env.example b/.env.example',
      '--- a/.env.example',
      '+++ b/.env.example',
      '@@ -1 +1 @@',
      '-API_KEY=',
      '+API_KEY=placeholder',
      'diff --git a/certs/private.pem b/certs/private.pem',
      '--- a/certs/private.pem',
      '+++ b/certs/private.pem',
      '@@ -1 +1 @@',
      '+-----BEGIN PRIVATE KEY-----'
    ].join('\n')

    const result = filterSensitiveDiffSections(rawDiff)
    assert.strictEqual(result.includedFileCount, 2)
    assert.strictEqual(result.skippedSensitiveCount, 2)
    assert.ok(result.filteredDiff.includes('src/index.ts'))
    assert.ok(result.filteredDiff.includes('.env.example'))
    assert.strictEqual(result.filteredDiff.includes('super-secret'), false)
    assert.strictEqual(result.filteredDiff.includes('BEGIN PRIVATE KEY'), false)
  })

  it('uses adaptive fences and sanitizes NUL bytes in formatted diff output', () => {
    const diffWithTripleBackticks = 'diff --git a/README.md b/README.md\n+```ts\n+const x = 1\u0000\n+```'
    const formatted = formatGitDiffOutput({
      scope: 'all',
      stagedDiff: diffWithTripleBackticks,
      unstagedDiff: 'diff --git a/src/a.ts b/src/a.ts\n+const y = 2'
    })

    assert.ok(formatted.includes('Git Diff: Staged Changes\n\n````diff\n'))
    assert.ok(formatted.includes('Git Diff: Unstaged Changes\n\n```diff\n'))
    assert.strictEqual(formatted.includes('\u0000'), false)
  })

  it('validates relative git paths and rejects traversal outside repo root', () => {
    const repoRoot = path.resolve('/tmp/sample-repo')
    const validated = validateRelativeGitPaths(repoRoot, [
      path.join(repoRoot, 'src', 'a.ts'),
      path.join(repoRoot, 'src', 'a.ts'),
      path.join(repoRoot, '..', 'outside.ts'),
      'src/b.ts',
      '../../etc/passwd'
    ])
    assert.deepStrictEqual(validated, ['src/a.ts', 'src/b.ts'])

    const args = buildGitDiffArgs('staged', validated)
    assert.deepStrictEqual(args, [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--cached',
      '--',
      'src/a.ts',
      'src/b.ts'
    ])
  })

  it('classifies missing git binary, non-git repo, timeout, and maxBuffer errors', () => {
    const enoent = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    assert.strictEqual(classifyGitError(enoent).kind, 'git_not_found')

    const maxBuf = Object.assign(new Error('stdout maxBuffer length exceeded'), {
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
    })
    assert.strictEqual(classifyGitError(maxBuf).kind, 'too_large')

    const timedOut = Object.assign(new Error('Command timed out'), { killed: true, signal: 'SIGTERM' as const })
    assert.strictEqual(classifyGitError(timedOut).kind, 'timeout')

    const notRepo = Object.assign(new Error('Command failed'), {
      stderr: 'fatal: not a git repository (or any of the parent directories): .git'
    })
    assert.strictEqual(classifyGitError(notRepo).kind, 'not_a_git_repo')

    assert.ok(resolveGitBufferLimit(Number.MAX_SAFE_INTEGER) <= 128 * 1024 * 1024)
    assert.ok(resolveGitBufferLimit(1024) >= 2 * 1024 * 1024)
  })
})

describe('runGitDiff integration with real Git repositories', () => {
  it('copies staged, unstaged, combined, and per-file diffs while excluding sensitive files', async () => {
    const repoDir = createTempGitRepo()
    try {
      fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const v = 1\n')
      fs.writeFileSync(path.join(repoDir, 'other.ts'), 'export const other = 1\n')
      fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET=initial\n')
      execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })

      // Stage changes to app.ts and .env
      fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const v = 2\n')
      fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET=leaked\n')
      execFileSync('git', ['add', 'app.ts', '.env'], { cwd: repoDir, stdio: 'ignore' })

      // Unstaged change to other.ts
      fs.writeFileSync(path.join(repoDir, 'other.ts'), 'export const other = 2\n')

      const stagedRes = await runGitDiff({ cwd: repoDir, scope: 'staged' })
      assert.strictEqual(stagedRes.status, 'ok')
      assert.strictEqual(stagedRes.includedFileCount, 1)
      assert.strictEqual(stagedRes.skippedSensitiveCount, 1)
      assert.ok(stagedRes.content.includes('Git Diff: Staged Changes'))
      assert.ok(stagedRes.content.includes('export const v = 2'))
      assert.strictEqual(stagedRes.content.includes('SECRET=leaked'), false)

      const unstagedRes = await runGitDiff({ cwd: repoDir, scope: 'unstaged' })
      assert.strictEqual(unstagedRes.status, 'ok')
      assert.strictEqual(unstagedRes.includedFileCount, 1)
      assert.strictEqual(unstagedRes.skippedSensitiveCount, 0)
      assert.ok(unstagedRes.content.includes('Git Diff: Unstaged Changes'))
      assert.ok(unstagedRes.content.includes('export const other = 2'))

      const allRes = await runGitDiff({ cwd: repoDir, scope: 'all' })
      assert.strictEqual(allRes.status, 'ok')
      assert.strictEqual(allRes.includedFileCount, 2)
      assert.strictEqual(allRes.skippedSensitiveCount, 1)
      assert.ok(allRes.content.includes('Git Diff: Staged Changes'))
      assert.ok(allRes.content.includes('Git Diff: Unstaged Changes'))

      // Per-file scoped diff
      const singleFileRes = await runGitDiff({
        cwd: repoDir,
        scope: 'all',
        filePaths: [path.join(repoDir, 'other.ts')]
      })
      assert.strictEqual(singleFileRes.status, 'ok')
      assert.strictEqual(singleFileRes.includedFileCount, 1)
      assert.ok(singleFileRes.content.includes('other.ts'))
      assert.strictEqual(singleFileRes.content.includes('app.ts'), false)

      // Size limit enforcement
      const tooLargeRes = await runGitDiff({ cwd: repoDir, scope: 'all', maxLength: 32 })
      assert.strictEqual(tooLargeRes.status, 'too_large')
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('returns not_a_git_repo error for non-Git directory', async () => {
    const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'block-clip-nongit-'))
    try {
      const res = await runGitDiff({ cwd: nonGitDir, scope: 'all' })
      assert.strictEqual(res.status, 'error')
      assert.strictEqual(res.kind, 'not_a_git_repo')
    } finally {
      fs.rmSync(nonGitDir, { recursive: true, force: true })
    }
  })

  it('returns empty with skippedSensitiveCount when only sensitive files changed', async () => {
    const mockRunner: GitCommandRunner = async (args) => {
      if (args[0] === 'rev-parse') {
        return { stdout: '/repo\n', stderr: '' }
      }
      return {
        stdout: 'diff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-A=1\n+A=2\n',
        stderr: ''
      }
    }
    const res = await runGitDiff({ cwd: '/repo', scope: 'staged', execGit: mockRunner })
    assert.strictEqual(res.status, 'empty')
    assert.strictEqual(res.skippedSensitiveCount, 1)
  })
})

describe('ClipStackStore raw Git diff block integration', () => {
  it('combines a Git diff snapshot with regular files separated by BLOCK_SEPARATOR and enforces budget', async () => {
    const store = new ClipStackStore()
    const diffBlock = formatGitDiffOutput({
      scope: 'staged',
      stagedDiff: 'diff --git a/src/a.ts b/src/a.ts\n+export const ok = true'
    })

    store.addItem({
      id: 'git-diff#staged#1',
      fsPath: '/repo',
      relativePath: 'Git Diff (Staged Changes)',
      language: 'diff',
      isSnippet: true,
      isRawBlock: true,
      lineRange: 'Git Diff',
      snippetContent: diffBlock,
      previewText: '1 file(s)',
      addedAt: Date.now(),
      estimatedTokens: 20
    })

    store.addItem({
      id: '/repo/src/types.ts',
      fsPath: '/repo/src/types.ts',
      relativePath: 'src/types.ts',
      language: 'typescript',
      isSnippet: false,
      previewText: 'Whole file content',
      addedAt: Date.now(),
      estimatedTokens: 10
    })

    const combined = await store.formatAll(async () => ({
      status: 'ok',
      content: 'export interface Foo { id: string }'
    }))
    assert.strictEqual(combined.processedCount, 2)
    assert.strictEqual(combined.stoppedEarly, false)
    assert.ok(combined.content.startsWith('Git Diff: Staged Changes\n\n```diff\n'))
    assert.strictEqual(combined.content.includes('File: Git Diff'), false)
    assert.ok(combined.content.includes(BLOCK_SEPARATOR))
    assert.ok(
      combined.content.includes('File: src/types.ts\n\n```typescript\nexport interface Foo { id: string }\n```\n')
    )

    const truncated = await store.formatAll(
      async () => ({ status: 'ok', content: 'export interface Foo { id: string }' }),
      Buffer.byteLength(diffBlock, 'utf8') + 5
    )
    assert.strictEqual(truncated.processedCount, 1)
    assert.strictEqual(truncated.stoppedEarly, true)
  })
})
