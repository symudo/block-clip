import assert from 'node:assert'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { parseCopiedFilePaths } from '../explorerSelection'

interface ManifestMenuItem {
  command?: string
  submenu?: string
  when?: string
  group?: string
}

interface ManifestKeybinding {
  command: string
  key: string
  when?: string
}

interface ManifestCommand {
  command: string
  title: string
}

interface ExtensionManifest {
  contributes: {
    commands: ManifestCommand[]
    keybindings: ManifestKeybinding[]
    menus: {
      commandPalette?: ManifestMenuItem[]
      'copy-code-with-path.stackSubmenu': ManifestMenuItem[]
      [key: string]: ManifestMenuItem[] | undefined
    }
  }
}

const repoRoot = path.resolve(__dirname, '..', '..')
const manifest: ExtensionManifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const nlsEn: Record<string, string> = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.nls.json'), 'utf8'))
const nlsZh: Record<string, string> = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.nls.zh-cn.json'), 'utf8'))

function hasToken(whenClause: string | undefined, token: string): boolean {
  if (!whenClause) {
    return false
  }
  return whenClause
    .split('&&')
    .map((part) => part.trim())
    .includes(token)
}

describe('Clip Stack manifest and Explorer shortcuts', () => {
  it('gates all stack-only submenu items on blockClip.hasStackItems', () => {
    const submenuItems = manifest.contributes.menus['copy-code-with-path.stackSubmenu']
    const stackOnlyCommands = [
      'copy-code-with-path.copyStack',
      'copy-code-with-path.manageStack',
      'copy-code-with-path.popFromStack',
      'copy-code-with-path.removeFromStack',
      'copy-code-with-path.removeFolderFromStack',
      'copy-code-with-path.clearStack'
    ]

    for (const command of stackOnlyCommands) {
      const entry = submenuItems.find((item) => item.command === command)
      assert.ok(entry, `Expected ${command} in copy-code-with-path.stackSubmenu`)
      assert.ok(
        hasToken(entry.when, 'blockClip.hasStackItems'),
        `Expected ${command} to require blockClip.hasStackItems, got: ${entry.when}`
      )
    }
  })

  it('uses mutually exclusive file and folder when clauses in stackSubmenu', () => {
    const submenuItems = manifest.contributes.menus['copy-code-with-path.stackSubmenu']

    const addFile = submenuItems.find((item) => item.command === 'copy-code-with-path.addToStack')
    const addFolder = submenuItems.find((item) => item.command === 'copy-code-with-path.addFolderToStack')
    assert.ok(addFile && addFolder)
    assert.ok(hasToken(addFile.when, '!explorerResourceIsFolder'))
    assert.ok(hasToken(addFolder.when, 'explorerResourceIsFolder'))
    assert.strictEqual(addFile.group, addFolder.group)

    const removeFile = submenuItems.find((item) => item.command === 'copy-code-with-path.removeFromStack')
    const removeFolder = submenuItems.find((item) => item.command === 'copy-code-with-path.removeFolderFromStack')
    assert.ok(removeFile && removeFolder)
    assert.ok(hasToken(removeFile.when, '!explorerResourceIsFolder'))
    assert.ok(hasToken(removeFolder.when, 'explorerResourceIsFolder'))
    assert.strictEqual(removeFile.group, removeFolder.group)
  })

  it('hides folder alias and Explorer helper commands from the Command Palette', () => {
    const paletteEntries = manifest.contributes.menus.commandPalette ?? []
    const hiddenCommands = [
      'copy-code-with-path.addFolderToStack',
      'copy-code-with-path.removeFolderFromStack',
      'copy-code-with-path.copyFromExplorer',
      'copy-code-with-path.addToStackFromExplorer'
    ]

    for (const command of hiddenCommands) {
      const entry = paletteEntries.find((item) => item.command === command)
      assert.ok(entry, `Expected ${command} in commandPalette menu`)
      assert.strictEqual(entry.when, 'false')
    }
  })

  it('registers Explorer-scoped alt+shift+b and alt+shift+s keybindings', () => {
    const keybindings = manifest.contributes.keybindings
    const explorerCopy = keybindings.find(
      (kb) => kb.key === 'alt+shift+b' && kb.when === 'filesExplorerFocus && !inputFocus'
    )
    const explorerAdd = keybindings.find(
      (kb) => kb.key === 'alt+shift+s' && kb.when === 'filesExplorerFocus && !inputFocus'
    )

    assert.ok(explorerCopy, 'Expected alt+shift+b keybinding for Explorer focus')
    assert.strictEqual(explorerCopy.command, 'copy-code-with-path.copyFromExplorer')
    assert.ok(explorerAdd, 'Expected alt+shift+s keybinding for Explorer focus')
    assert.strictEqual(explorerAdd.command, 'copy-code-with-path.addToStackFromExplorer')
  })

  it('keeps package.nls.json and package.nls.zh-cn.json keys aligned with package.json', () => {
    const enKeys = Object.keys(nlsEn).sort()
    const zhKeys = Object.keys(nlsZh).sort()
    assert.deepStrictEqual(enKeys, zhKeys)

    const rawManifest = JSON.stringify(manifest)
    const referencedKeys = new Set<string>()
    for (const match of rawManifest.matchAll(/%([a-zA-Z0-9_.-]+)%/g)) {
      referencedKeys.add(match[1])
    }

    for (const key of referencedKeys) {
      assert.ok(key in nlsEn, `Missing ${key} in package.nls.json`)
      assert.ok(key in nlsZh, `Missing ${key} in package.nls.zh-cn.json`)
    }

    assert.strictEqual(nlsEn['command.addToStack'].includes('File/Folder'), false)
    assert.strictEqual(nlsEn['command.removeFromStack'].includes('File/Folder'), false)
    assert.strictEqual(nlsZh['command.addToStack'].includes('文件/文件夹'), false)
    assert.strictEqual(nlsZh['command.removeFromStack'].includes('文件/文件夹'), false)
  })

  it('registers Git diff commands in commandPalette and SCM menus', () => {
    const gitCommands = [
      'copy-code-with-path.copyGitDiff',
      'copy-code-with-path.copyStagedGitDiff',
      'copy-code-with-path.copyUnstagedGitDiff',
      'copy-code-with-path.addGitDiffToStack'
    ]

    for (const command of gitCommands) {
      assert.ok(
        manifest.contributes.commands.some((entry) => entry.command === command),
        `Expected ${command} in contributes.commands`
      )
      assert.ok(
        (manifest.contributes.menus.commandPalette ?? []).some((entry) => entry.command === command),
        `Expected ${command} in commandPalette`
      )
      assert.ok(
        (manifest.contributes.menus['scm/title'] ?? []).some((entry) => entry.command === command),
        `Expected ${command} in scm/title`
      )
    }

    const groupMenu = manifest.contributes.menus['scm/resourceGroup/context'] ?? []
    assert.ok(groupMenu.some((e) => e.command === 'copy-code-with-path.copyStagedGitDiff'))
    assert.ok(groupMenu.some((e) => e.command === 'copy-code-with-path.copyUnstagedGitDiff'))
    assert.ok(groupMenu.some((e) => e.command === 'copy-code-with-path.addGitDiffToStack'))

    const stateMenu = manifest.contributes.menus['scm/resourceState/context'] ?? []
    assert.ok(stateMenu.some((e) => e.command === 'copy-code-with-path.copyStagedGitDiff'))
    assert.ok(stateMenu.some((e) => e.command === 'copy-code-with-path.copyUnstagedGitDiff'))
    assert.ok(stateMenu.some((e) => e.command === 'copy-code-with-path.copyGitDiff'))
    assert.ok(stateMenu.some((e) => e.command === 'copy-code-with-path.addGitDiffToStack'))
  })
})

describe('parseCopiedFilePaths', () => {
  it('handles empty and whitespace-only inputs', () => {
    assert.deepStrictEqual(parseCopiedFilePaths(''), [])
    assert.deepStrictEqual(parseCopiedFilePaths('   \n\r\n  \t  '), [])
  })

  it('parses a single file path with surrounding whitespace', () => {
    assert.deepStrictEqual(parseCopiedFilePaths('  /workspace/src/index.ts  '), ['/workspace/src/index.ts'])
  })

  it('parses multi-line Unix and Windows paths, skipping blanks and duplicates', () => {
    assert.deepStrictEqual(parseCopiedFilePaths('/workspace/src/a.ts\n/workspace/src/b.ts\n'), [
      '/workspace/src/a.ts',
      '/workspace/src/b.ts'
    ])
    assert.deepStrictEqual(
      parseCopiedFilePaths('C:\\repo\\My Folder\\a.ts\r\n\r\nC:\\repo\\b.ts\r\nC:\\repo\\My Folder\\a.ts\r\n'),
      ['C:\\repo\\My Folder\\a.ts', 'C:\\repo\\b.ts']
    )
  })
})
