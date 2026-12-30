import assert from 'node:assert'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
  createBundleEntriesFromStack,
  deleteWorkspaceBundle,
  getBundleFilePath,
  normalizeBundleRelativePath,
  parseBundleFile,
  readWorkspaceBundles,
  resolveWorkspacePath,
  saveWorkspaceBundle,
  toWorkspaceRelativePath
} from '../bundleStore'

describe('bundleStore', () => {
  it('normalizes POSIX workspace-relative paths and rejects traversal or absolute paths', () => {
    assert.strictEqual(normalizeBundleRelativePath('src\\auth\\login.ts'), 'src/auth/login.ts')
    assert.strictEqual(normalizeBundleRelativePath('./src/index.ts'), 'src/index.ts')
    assert.strictEqual(normalizeBundleRelativePath('src//utils/./a.ts'), 'src/utils/a.ts')

    assert.strictEqual(normalizeBundleRelativePath(''), null)
    assert.strictEqual(normalizeBundleRelativePath('/etc/passwd'), null)
    assert.strictEqual(normalizeBundleRelativePath('C:\\Users\\test\\a.ts'), null)
    assert.strictEqual(normalizeBundleRelativePath('../outside.ts'), null)
    assert.strictEqual(normalizeBundleRelativePath('src/../../outside.ts'), null)
  })

  it('converts and resolves workspace paths safely without escaping workspace root', () => {
    const root = path.resolve('/tmp/sample-workspace')
    const inside = path.join(root, 'src', 'auth', 'login.ts')
    const outside = path.resolve('/tmp/other-workspace/secret.ts')

    assert.strictEqual(toWorkspaceRelativePath(root, inside), 'src/auth/login.ts')
    assert.strictEqual(toWorkspaceRelativePath(root, outside), null)

    assert.strictEqual(resolveWorkspacePath(root, 'src/auth/login.ts'), inside)
    assert.strictEqual(resolveWorkspacePath(root, '../secret.ts'), null)
  })

  it('creates bundle entries from stack items, skipping untitled and out-of-workspace items', () => {
    const root = path.resolve('/tmp/ws')
    const entries = createBundleEntriesFromStack(root, [
      {
        id: '1',
        fsPath: path.join(root, 'src', 'a.ts'),
        relativePath: 'src/a.ts',
        language: 'typescript',
        isSnippet: false,
        previewText: 'Whole file',
        addedAt: 1
      },
      {
        id: '1-dup',
        fsPath: path.join(root, 'src', 'a.ts'),
        relativePath: 'src/a.ts',
        language: 'typescript',
        isSnippet: false,
        previewText: 'Whole file',
        addedAt: 2
      },
      {
        id: '2',
        fsPath: 'untitled:Untitled-1',
        relativePath: 'Untitled-1',
        language: 'plaintext',
        isSnippet: false,
        previewText: 'Unsaved',
        addedAt: 3
      },
      {
        id: '3',
        fsPath: path.resolve('/tmp/outside/x.ts'),
        relativePath: 'x.ts',
        language: 'typescript',
        isSnippet: false,
        previewText: 'Outside',
        addedAt: 4
      },
      {
        id: '4',
        fsPath: path.join(root, 'src', 'b.ts'),
        relativePath: 'src/b.ts',
        language: 'typescript',
        isSnippet: true,
        lineRange: 'lines 10-20',
        snippetContent: 'export const x = 1;',
        previewText: 'export const x = 1;',
        addedAt: 5
      }
    ])

    assert.strictEqual(entries.length, 2)
    assert.deepStrictEqual(entries[0], { path: 'src/a.ts', isSnippet: false })
    assert.deepStrictEqual(entries[1], {
      path: 'src/b.ts',
      isSnippet: true,
      language: 'typescript',
      lineRange: 'lines 10-20',
      snippetContent: 'export const x = 1;',
      previewText: 'export const x = 1;'
    })
  })

  it('saves, reads, updates, and deletes bundles in .blockclip/bundles.json', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blockclip-bundles-'))
    try {
      const initial = await readWorkspaceBundles(tmpDir)
      assert.strictEqual(initial.status, 'not_found')
      assert.deepStrictEqual(initial.bundles, [])

      const save1 = await saveWorkspaceBundle(
        tmpDir,
        'auth-flow',
        [{ path: 'src/auth/login.ts', isSnippet: false }],
        '2026-12-29T10:00:00.000Z'
      )
      assert.strictEqual(save1.ok, true)

      const filePath = getBundleFilePath(tmpDir)
      const raw = await fs.readFile(filePath, 'utf8')
      assert.ok(raw.includes('"version": 1'))
      assert.ok(raw.includes('"auth-flow"'))

      const save2 = await saveWorkspaceBundle(
        tmpDir,
        'billing',
        [
          {
            path: 'src/billing/charge.ts',
            isSnippet: true,
            language: 'typescript',
            lineRange: 'line 42',
            snippetContent: 'charge()',
            previewText: 'charge()'
          }
        ],
        '2026-12-29T11:00:00.000Z'
      )
      assert.strictEqual(save2.ok, true)

      const readAfterSave = await readWorkspaceBundles(tmpDir)
      assert.strictEqual(readAfterSave.status, 'ok')
      assert.strictEqual(readAfterSave.bundles.length, 2)
      assert.strictEqual(readAfterSave.bundles[0].name, 'auth-flow')
      assert.strictEqual(readAfterSave.bundles[1].name, 'billing')

      // Updating an existing bundle name overwrites in place
      const update1 = await saveWorkspaceBundle(
        tmpDir,
        'auth-flow',
        [
          { path: 'src/auth/login.ts', isSnippet: false },
          { path: 'src/auth/session.ts', isSnippet: false }
        ],
        '2026-12-29T12:00:00.000Z'
      )
      assert.strictEqual(update1.ok, true)
      const readAfterUpdate = await readWorkspaceBundles(tmpDir)
      assert.strictEqual(readAfterUpdate.bundles.length, 2)
      assert.strictEqual(readAfterUpdate.bundles[0].entries.length, 2)

      // Delete bundle
      const del = await deleteWorkspaceBundle(tmpDir, 'auth-flow')
      assert.strictEqual(del.ok, true)
      if (del.ok) {
        assert.strictEqual(del.removed, true)
        assert.strictEqual(del.bundles.length, 1)
        assert.strictEqual(del.bundles[0].name, 'billing')
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('fails safely on malformed .blockclip/bundles.json without throwing', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blockclip-bad-'))
    try {
      const bundlePath = getBundleFilePath(tmpDir)
      await fs.mkdir(path.dirname(bundlePath), { recursive: true })
      await fs.writeFile(bundlePath, '{ invalid json', 'utf8')

      const res = await readWorkspaceBundles(tmpDir)
      assert.strictEqual(res.status, 'error')
      assert.deepStrictEqual(res.bundles, [])

      const badShape = parseBundleFile('{"version": 1, "bundles": "not-an-array"}')
      assert.strictEqual(badShape.status, 'error')
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
