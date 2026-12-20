// KwinkGuide 扩展构建编排（node build.mjs）：
//   dist-chrome/  —— Chrome/Edge（MV3 service worker + 原生 ESM shared）
//   dist-firefox/ —— Firefox（MV3 event page，esbuild 打包单文件背景脚本）
// 随后由外层脚本用 python zipfile 产出三端压缩包。
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import esbuild from 'esbuild'
import { cpSync, rmSync, mkdirSync } from 'node:fs'

const ICONS = [
  ['../app/ui/images/icon_16.png', 'icons/icon16.png'],
  ['../app/ui/images/icon_48.png', 'icons/icon48.png'],
  ['../app/ui/images/icon_128.png', 'icons/icon128.png'],
]

function copyIcons(dest) {
  mkdirSync(`${dest}/icons`, { recursive: true })
  for (const [from, to] of ICONS) cpSync(from, `${dest}/${to}`)
}

async function buildPages(dest) {
  await build({
    // ⚠️ 必须隔离配置：否则 vite.config.js 里的 vue() 与这里内联的 vue() 叠加，
    // 同一 .vue 模块被编译两次（第二次把 JS 当 SFC 解析 → "缺 template/script"）
    configFile: false,
    plugins: [vue()],
    base: './',
    publicDir: false,
    logLevel: 'error',
    build: {
      outDir: dest,
      emptyOutDir: true,
      rollupOptions: { input: { newtab: 'newtab.html', options: 'options.html' } },
    },
  })
}

// ---- Chrome / Edge ----
rmSync('dist-chrome', { recursive: true, force: true })
console.log('[build] pages -> dist-chrome')
await buildPages('dist-chrome')
cpSync('manifest.json', 'dist-chrome/manifest.json')
cpSync('background.js', 'dist-chrome/background.js')
// 检查更新结果页（静态页，不经 Vite；与 shared/update-check.js 一起被 background 使用）
cpSync('update.html', 'dist-chrome/update.html')
cpSync('update-page.js', 'dist-chrome/update-page.js')
mkdirSync('dist-chrome/shared', { recursive: true })
cpSync('src/shared', 'dist-chrome/shared', { recursive: true })
mkdirSync('dist-chrome/content', { recursive: true })
cpSync('src/content/collect.js', 'dist-chrome/content/collect.js')
copyIcons('dist-chrome')
console.log('[build] dist-chrome OK (chrome / edge)')

// ---- Firefox ----
rmSync('dist-firefox', { recursive: true, force: true })
console.log('[build] pages -> dist-firefox')
await buildPages('dist-firefox')
cpSync('manifest.firefox.json', 'dist-firefox/manifest.json')
cpSync('update.html', 'dist-firefox/update.html')
cpSync('update-page.js', 'dist-firefox/update-page.js')
copyIcons('dist-firefox')
await esbuild.build({
  entryPoints: ['background-ff.js'],
  bundle: true,
  format: 'iife',
  outfile: 'dist-firefox/background.js',
  logLevel: 'error',
})
mkdirSync('dist-firefox/content', { recursive: true })
cpSync('src/content/collect.js', 'dist-firefox/content/collect.js')
console.log('[build] dist-firefox OK (firefox, bundled background)')
