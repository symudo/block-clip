import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const args = process.argv.slice(2)
const onlyArg = args.find((a) => a.startsWith('--only='))?.split('=')[1] || 'all'
const minify = args.includes('--production')

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dest, entry.name)
    if (entry.isDirectory()) copyDirSync(s, d)
    else fs.copyFileSync(s, d)
  }
}

async function buildVscode() {
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/extension.ts')],
    bundle: true,
    format: 'cjs',
    minify,
    sourcemap: !minify,
    platform: 'node',
    outfile: path.join(ROOT, 'dist/extension.js'),
    external: ['vscode']
  })
  console.log('[build] VS Code extension -> dist/extension.js')
}

async function buildHost() {
  const outDir = path.join(ROOT, 'native-host/dist')
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })

  await esbuild.build({
    entryPoints: [path.join(ROOT, 'native-host/src/index.ts')],
    bundle: true,
    format: 'cjs',
    minify,
    platform: 'node',
    target: 'node18',
    outfile: path.join(outDir, 'blockclip-host.cjs')
  })

  copyDirSync(path.join(ROOT, 'native-host/scripts'), outDir)
  console.log('[build] Native Messaging Host -> native-host/dist/blockclip-host.cjs')
}

async function buildBrowserExtension() {
  const targets = [
    { name: 'chrome', manifest: 'browser-extension/manifests/manifest.chrome.json' },
    { name: 'firefox', manifest: 'browser-extension/manifests/manifest.firefox.json' }
  ]

  for (const target of targets) {
    const outDir = path.join(ROOT, 'browser-extension/dist', target.name)
    fs.rmSync(outDir, { recursive: true, force: true })
    fs.mkdirSync(path.join(outDir, 'sidepanel'), { recursive: true })

    await Promise.all([
      esbuild.build({
        entryPoints: [path.join(ROOT, 'browser-extension/src/background/index.ts')],
        bundle: true,
        format: 'esm',
        minify,
        platform: 'browser',
        target: ['chrome114', 'firefox121'],
        outfile: path.join(outDir, 'background.js')
      }),
      esbuild.build({
        entryPoints: [path.join(ROOT, 'browser-extension/src/content/index.ts')],
        bundle: true,
        format: 'iife',
        minify,
        platform: 'browser',
        target: ['chrome114', 'firefox121'],
        outfile: path.join(outDir, 'content.js')
      }),
      esbuild.build({
        entryPoints: [path.join(ROOT, 'browser-extension/src/sidepanel/main.ts')],
        bundle: true,
        format: 'esm',
        minify,
        platform: 'browser',
        target: ['chrome114', 'firefox121'],
        outfile: path.join(outDir, 'sidepanel/main.js')
      })
    ])

    fs.copyFileSync(path.join(ROOT, target.manifest), path.join(outDir, 'manifest.json'))
    fs.copyFileSync(
      path.join(ROOT, 'browser-extension/src/sidepanel/index.html'),
      path.join(outDir, 'sidepanel/index.html')
    )
    fs.copyFileSync(
      path.join(ROOT, 'browser-extension/src/sidepanel/styles.css'),
      path.join(outDir, 'sidepanel/styles.css')
    )
    copyDirSync(path.join(ROOT, 'browser-extension/icons'), path.join(outDir, 'icons'))
    console.log(`[build] Browser Extension (${target.name}) -> browser-extension/dist/${target.name}`)
  }
}

async function buildBridgeTests() {
  const outDir = path.join(ROOT, 'out/bridge-tests')
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })

  const testFiles = fs
    .readdirSync(path.join(ROOT, 'test'))
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => path.join(ROOT, 'test', f))

  await esbuild.build({
    entryPoints: testFiles,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outdir: outDir,
    outExtension: { '.js': '.cjs' }
  })
  console.log(`[build] Bridge tests -> out/bridge-tests/ (${testFiles.length} suites)`)
}

async function main() {
  if (onlyArg === 'all' || onlyArg === 'vscode') await buildVscode()
  if (onlyArg === 'all' || onlyArg === 'host') await buildHost()
  if (onlyArg === 'all' || onlyArg === 'ext') await buildBrowserExtension()
  if (onlyArg === 'tests') await buildBridgeTests()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
