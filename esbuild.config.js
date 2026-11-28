// 使用 CommonJS 的 require 语法
const fs = require('node:fs')
const process = require('node:process')
const esbuild = require('esbuild')

const production = process.argv.includes('--production')
const watch = process.argv.includes('--watch')

/**
 * @type {import('esbuild').BuildOptions['plugins']}
 */
const plugins = [
  {
    name: 'esbuild-problem-matcher',
    setup(build) {
      build.onStart(() => {
        console.log('[watch] build started')
      })
      build.onEnd((result) => {
        result.errors.forEach(({ text, location }) => {
          console.error(`✘ [ERROR] ${text}`)
          if (location) {
            console.error(`    ${location.file}:${location.line}:${location.column}:`)
          }
        })
        console.log('[watch] build finished')
      })
    }
  }
]

async function main() {
  if (production) {
    fs.rmSync('dist', { recursive: true, force: true })
  }
  const ctx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs', // 输出依然保持 CommonJS
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'silent',
    plugins
  })

  if (watch) {
    await ctx.watch()
  } else {
    await ctx.rebuild()
    await ctx.dispose()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
