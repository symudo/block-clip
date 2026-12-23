import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { resolveSiteAdapter } from '../browser-extension/src/content/adapters/registry.ts'
import { buildChannelOrder } from '../browser-extension/src/content/delivery.ts'
import { sanitizeSettings } from '../browser-extension/src/shared/settings.ts'
import { generateHostRegistrationFiles } from '../native-host/src/register.ts'

describe('Site Adapter Registry & WorkBuddy routing', () => {
  it('routes Gemini, AI Studio, ChatGPT, WorkBuddy CN, WorkBuddy Global, and Generic accurately', () => {
    assert.equal(resolveSiteAdapter('gemini.google.com').id, 'gemini')
    assert.equal(resolveSiteAdapter('aistudio.google.com').id, 'aistudio')
    assert.equal(resolveSiteAdapter('ai.dev').id, 'aistudio')
    assert.equal(resolveSiteAdapter('chatgpt.com').id, 'chatgpt')
    assert.equal(resolveSiteAdapter('chat.openai.com').id, 'chatgpt')
    assert.equal(resolveSiteAdapter('www.workbuddy.cn').id, 'workbuddy-cn')
    assert.equal(resolveSiteAdapter('workbuddy.cn').id, 'workbuddy-cn')
    assert.equal(resolveSiteAdapter('www.workbuddy.ai').id, 'workbuddy-ai')
    assert.equal(resolveSiteAdapter('workbuddy.ai').id, 'workbuddy-ai')
    // Must NOT misclassify unrelated workbuddy.com domain
    assert.equal(resolveSiteAdapter('www.workbuddy.com').id, 'generic')
    assert.equal(resolveSiteAdapter('example.com').id, 'generic')
  })

  it('orders delivery channels cleanly with preferred strategy memory', () => {
    assert.deepEqual(buildChannelOrder('auto', ['input', 'paste', 'drop'], 'paste'), ['paste', 'input', 'drop'])
    assert.deepEqual(buildChannelOrder('drop', ['input', 'paste', 'drop'], 'paste'), ['drop'])
  })

  it('configures WorkBuddy CN & Global for paste-first delivery and inline editor file tags', () => {
    for (const host of ['www.workbuddy.cn', 'www.workbuddy.ai']) {
      const adapter = resolveSiteAdapter(host)
      assert.equal(adapter.defaultOrder[0], 'paste')
      assert.equal(adapter.allowAttachmentSignalsInsideEditor, true)
      assert.ok(adapter.attachmentPreviewSelectors.some((s) => s.includes('fileTag')))
      assert.ok(adapter.attachmentPreviewSelectors.some((s) => s.includes('inlineTag')))
    }
  })

  it('sanitizes extension settings safely across invalid inputs', () => {
    const clean = sanitizeSettings({
      exportFormat: 'invalid',
      uploadMode: 'paste',
      longTextThreshold: 999999999,
      defaultTextExt: '.exe',
      lastStrategyBySite: { chatgpt: 'input', evil: 'bogus' }
    })
    assert.equal(clean.exportFormat, 'zip')
    assert.equal(clean.uploadMode, 'paste')
    assert.equal(clean.longTextThreshold, 200_000)
    assert.equal(clean.defaultTextExt, '.txt')
    assert.deepEqual(clean.lastStrategyBySite, { chatgpt: 'input' })
  })
})

describe('Windows Native Host Registration & Chrome/Firefox Manifest Validation', () => {
  it('generates valid Windows .cmd launcher and Chrome/Firefox Native Messaging manifests', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blockclip-reg-'))
    try {
      const files = generateHostRegistrationFiles({
        hostScriptPath: path.join(tmpDir, 'blockclip-host.cjs'),
        nodeExecutablePath: 'C:\\Program Files\\nodejs\\node.exe',
        outputDir: tmpDir,
        chromeExtensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
        platform: 'win32'
      })

      assert.ok(files.launcherPath.endsWith('blockclip-host.bat'))
      const cmdBody = fs.readFileSync(files.launcherPath, 'utf8')
      assert.match(cmdBody, /node\.exe/)
      assert.match(cmdBody, /%~dp0blockclip-host\.cjs/)

      const chromeJson = JSON.parse(fs.readFileSync(files.chromeManifestPath, 'utf8'))
      assert.equal(chromeJson.name, 'com.symudo.blockclip')
      assert.equal(chromeJson.type, 'stdio')
      assert.deepEqual(chromeJson.allowed_origins, ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/'])

      const ffJson = JSON.parse(fs.readFileSync(files.firefoxManifestPath, 'utf8'))
      assert.deepEqual(ffJson.allowed_extensions, ['blockclip-bridge@symudo.github.io'])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('validates both Chrome and Firefox MV3 manifest targets include WorkBuddy CN & Global', () => {
    const chromeManifest = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'browser-extension/manifests/manifest.chrome.json'), 'utf8')
    )
    const ffManifest = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'browser-extension/manifests/manifest.firefox.json'), 'utf8')
    )

    for (const m of [chromeManifest, ffManifest]) {
      assert.equal(m.manifest_version, 3)
      assert.ok(m.permissions.includes('nativeMessaging'))
      const matches: string[] = m.content_scripts[0].matches
      assert.ok(matches.includes('*://gemini.google.com/*'))
      assert.ok(matches.includes('*://aistudio.google.com/*'))
      assert.ok(matches.includes('*://chatgpt.com/*'))
      assert.ok(matches.includes('*://*.workbuddy.cn/*'))
      assert.ok(matches.includes('*://*.workbuddy.ai/*'))
    }
    assert.ok(chromeManifest.side_panel?.default_path)
    assert.ok(ffManifest.sidebar_action?.default_panel)
    assert.equal(ffManifest.browser_specific_settings?.gecko?.id, 'blockclip-bridge@symudo.github.io')
  })
})
