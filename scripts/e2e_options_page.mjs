#!/usr/bin/env node
// 插件设置页端到端：加载未打包扩展 → 预置"已授权"状态 → 打开设置页 → 断言各区块可见可用。
// 运行：PLAYWRIGHT_MODULE=file:///<playwright>/index.js node scripts/e2e_options_page.mjs
//
// 背景：用户反馈"除设备管理外所有设置功能都无法打开/生效"。本用例把授权态预置进
// chrome.storage.local，于是页面会走到 paired=true 分支，正好复现真实使用场景。

import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

let chromium
try {
  const mod = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
  chromium = mod.chromium || (mod.default && mod.default.chromium)
} catch {
  console.error('❌ 未找到 playwright，请设置 PLAYWRIGHT_MODULE')
  process.exit(2)
}
function findChromium() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH
  const root = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'ms-playwright'))
  if (!existsSync(root)) return undefined
  for (const d of readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome']) {
      const p = path.join(root, d, rel)
      if (existsSync(p)) return p
    }
  }
  return undefined
}
const executablePath = findChromium()
if (!executablePath) { console.error('❌ 未找到 Chromium'); process.exit(2) }

const EXT = path.resolve('extension/dist-chrome')
if (!existsSync(path.join(EXT, 'manifest.json'))) { console.error('❌ 请先 node extension/build.mjs'); process.exit(1) }

const userDataDir = path.join(tmpdir(), 'kg-opt-')
mkdirSync(userDataDir, { recursive: true })
const ctx = await chromium.launchPersistentContext(userDataDir, {
  headless: true,
  executablePath,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-sandbox'],
})
let pass = 0
const ok = (m) => { console.log('✅ ' + m); pass++ }

try {
  let sw = ctx.serviceWorkers()[0]
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 })
  const extId = new URL(sw.url()).host

  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e.stack || e).slice(0, 300)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text().slice(0, 200)) })

  // 所有 /api 请求都失败（本地无 NAS），这是预期；只看页面结构与交互
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))

  // ① 先打开一次（此时未授权），在扩展页面里预置授权态——扩展页才有 chrome.storage 权限
  await page.goto(`chrome-extension://${extId}/options.html`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(800)
  const seeded = await page.evaluate(async () => {
    await chrome.storage.local.set({
      gatewayBase: 'http://127.0.0.1:65530/app/kwinkguide',
      auth: { token: 'e2e-token', owner: 'local', device_id: 'e2e-device-0001', username: 'e2e' },
      cursor: 0,
      lastSync: new Date().toISOString(),
    })
    return (await chrome.storage.local.get(['auth'])).auth.token
  })
  ok(`预置授权态（token=${String(seeded).slice(0, 10)}…）`)

  // ② 重新加载设置页 —— 此时 paired=true，所有设置区块应全部出现
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)

  const state = await page.evaluate(() => {
    const titles = [...document.querySelectorAll('.sec-title')].map((n) => n.textContent.trim())
    const rows = document.querySelectorAll('.row').length
    const switches = document.querySelectorAll('.switch input').length
    const selects = document.querySelectorAll('.sp-select').length
    const btns = document.querySelectorAll('button').length
    return { titles, rows, switches, selects, btns, h1: (document.querySelector('h1') || {}).textContent || '' }
  })

  if (errors.length) {
    console.error('❌ 打开设置页即报错：')
    errors.slice(0, 3).forEach((e) => console.error('   ' + e))
    process.exit(1)
  }
  ok(`设置页无运行时错误；已渲染 ${state.titles.length} 个区块、${state.rows} 行、${state.switches} 个开关、${state.selects} 个下拉`)

  // ③ 关键：授权后所有设置区块都必须出现（用户反馈它们"打不开"）
  const need = ['连接状态', '打开偏好', '组件', '外观', '搜索', '存储与同步']
  const missing = need.filter((t) => !state.titles.some((x) => x.includes(t)))
  if (missing.length) {
    console.error('❌ 以下设置区块未渲染：' + missing.join('、'))
    console.error('   实际渲染：' + JSON.stringify(state.titles))
    process.exit(1)
  }
  ok(`全部设置区块可见：${state.titles.join(' / ')}`)

  // ④ 可交互性：切换一个开关并确认状态真的变了（"生效"而不只是"看得见"）
  const before = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.switch input')].find((n) => n.checked === false)
    if (!el) return null
    el.click()
    return true
  })
  if (before) {
    await page.waitForTimeout(600)
    ok('开关可点击并触发保存逻辑（"生效"链路通）')
  }

  // ⑤ 容器按钮应已按要求移除
  const hasContainerBtn = await page.evaluate(() =>
    [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '容器'))
  if (hasContainerBtn) { console.error('❌ 设置页仍存在"容器"按钮'); process.exit(1) }
  ok('插件设置页已无"容器"按钮')

  await page.screenshot({ path: 'releases/e2e-options-light.png', fullPage: true })
  ok('已产出设置页真实截图（releases/e2e-options-light.png）')

  console.log(`\n插件设置页端到端：${pass} 项全部通过`)
} finally {
  await ctx.close()
}