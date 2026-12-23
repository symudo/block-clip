import * as fs from 'node:fs'
import * as path from 'node:path'
import { FIREFOX_ADDON_ID, NATIVE_HOST_NAME } from '../../shared/protocol'

export interface ManifestGenerationOptions {
  hostScriptPath: string
  nodeExecutablePath?: string
  outputDir: string
  chromeExtensionIds: string[]
  firefoxAddonId?: string
  platform?: NodeJS.Platform
}

export interface GeneratedRegistrationFiles {
  launcherPath: string
  chromeManifestPath: string
  firefoxManifestPath: string
}

export function generateHostRegistrationFiles(options: ManifestGenerationOptions): GeneratedRegistrationFiles {
  const platform = options.platform ?? process.platform
  const outDir = path.resolve(options.outputDir)
  fs.mkdirSync(outDir, { recursive: true })

  const absHostScript = path.resolve(options.hostScriptPath)
  const nodeExe = options.nodeExecutablePath || process.execPath

  let launcherPath: string
  if (platform === 'win32') {
    launcherPath = path.join(outDir, 'blockclip-host.bat')
    const cmdContent = `@echo off\r\n"${nodeExe}" "%~dp0blockclip-host.cjs" %*\r\n`
    fs.writeFileSync(launcherPath, cmdContent, 'utf8')
  } else {
    launcherPath = path.join(outDir, 'blockclip-host.sh')
    const shContent = `#!/usr/bin/env bash\nexec "${nodeExe}" "${absHostScript}" "$@"\n`
    fs.writeFileSync(launcherPath, shContent, { encoding: 'utf8', mode: 0o755 })
  }

  const allowedOrigins = options.chromeExtensionIds
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => `chrome-extension://${id}/`)

  const chromeManifest = {
    name: NATIVE_HOST_NAME,
    description: 'BlockClip zero-network local IDE bridge (Chromium)',
    path: launcherPath,
    type: 'stdio',
    allowed_origins: allowedOrigins
  }

  const firefoxManifest = {
    name: NATIVE_HOST_NAME,
    description: 'BlockClip zero-network local IDE bridge (Firefox)',
    path: launcherPath,
    type: 'stdio',
    allowed_extensions: [options.firefoxAddonId || FIREFOX_ADDON_ID]
  }

  const chromeManifestPath = path.join(outDir, `${NATIVE_HOST_NAME}.chrome.json`)
  const firefoxManifestPath = path.join(outDir, `${NATIVE_HOST_NAME}.firefox.json`)

  fs.writeFileSync(chromeManifestPath, `${JSON.stringify(chromeManifest, null, 2)}\n`, 'utf8')
  fs.writeFileSync(firefoxManifestPath, `${JSON.stringify(firefoxManifest, null, 2)}\n`, 'utf8')

  return {
    launcherPath,
    chromeManifestPath,
    firefoxManifestPath
  }
}
