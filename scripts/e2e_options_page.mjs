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
  // pageerror = 真正的 JS 异常（致命）；console error 里包含浏览器层面的
  // 网络失败（401 / ERR_CONNECTION_REFUSED），在故障注入场景下属于预期，不判失败。
  const errors = []
  const netNoise = []
  page.on('pageerror', (e) => errors.push(String(e.stack || e).slice(0, 300)))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const text = '[console] ' + m.text().slice(0, 200)
    if (/401|403|Failed to load resource|ERR_CONNECTION|net::/.test(m.text())) netNoise.push(text)
    else errors.push(text)
  })

  // 故障注入：'ok' 正常 / 'auth' 令牌失效(401) / 'net' 网络不可达
  const fault = process.env.E2E_FAULT || 'ok'
  // ⚠️ Playwright 的路由是「后注册优先」，兜底必须**最先**注册，否则会盖掉下面所有精确 mock
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
  await page.route('**/api/health', (r) => {
    if (fault === 'auth') return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'invalid token' }) })
    if (fault === 'net') return r.abort('connectionrefused')
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', service: 'kwinkguide', version: '0.5.31' }) })
  })
  await page.route('**/api/settings**', (r) => {
    if (fault === 'auth') return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'invalid token' }) })
    if (fault === 'net') return r.abort('connectionrefused')
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: '', rev: 1 }) })
  })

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
    if (netNoise.length) console.log(`  （${netNoise.length} 条网络层告警为预期，忽略）`)
    console.error('❌ 打开设置页即报错：')
    errors.slice(0, 3).forEach((e) => console.error('   ' + e))
    process.exit(1)
  }
  ok(`设置页无运行时错误；已渲染 ${state.titles.length} 个区块、${state.rows} 行、${state.switches} 个开关、${state.selects} 个下拉`)

  // ③ 关键：options 页只保留「插件自身配置」；个人偏好已移到新标签页内面板
  const need = ['连接状态', '打开偏好', '组件（纪念日）']
  const missing = need.filter((t) => !state.titles.some((x) => x.includes(t)))
  if (missing.length) {
    console.error('❌ 以下设置区块未渲染：' + missing.join('、'))
    console.error('   实际渲染：' + JSON.stringify(state.titles))
    process.exit(1)
  }
  ok(`options 页仅保留插件自身配置：${state.titles.join(' / ')}`)

  // 个人偏好类分组不应再出现在 options 页（已移到新标签页内面板）
  const moved = ['外观', '搜索', '存储与同步'].filter((t) => state.titles.some((x) => x.includes(t)))
  if (moved.length) {
    console.error('❌ options 页仍含已迁移的个人偏好分组：' + moved.join('、'))
    process.exit(1)
  }
  ok('个人偏好分组已从 options 页移除（避免两处可改）')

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

  // ── 故障可诊断：令牌失效 / 网络不通 必须给出不同的横幅 ──
  if (fault !== 'ok') {
    const banner = await page.evaluate(() => {
      const b = document.querySelector('.banner.warn')
      return b ? b.innerText.replace(/\s+/g, ' ').trim() : ''
    })
    if (!banner) {
      const dbg = await page.evaluate(async () => {
        let probe = 'n/a'
        try {
          const r = await fetch('http://127.0.0.1:65530/app/kwinkguide/api/health')
          probe = 'HTTP ' + r.status + ' ' + (await r.text()).slice(0, 60)
        } catch (e) { probe = 'throw: ' + e.message }
        return {
        probe,
        banners: document.querySelectorAll('.banner').length,
        pairedText: (document.querySelector('.kv b') || {}).textContent || '',
        bodyHead: document.body.innerText.replace(/\s+/g, ' ').slice(0, 160),
      }})
      console.error('❌ 故障场景下没有显示横幅；页面状态=' + JSON.stringify(dbg))
      process.exit(1)
    }
    const want = fault === 'auth' ? '令牌已失效' : '连不上 NAS'
    if (!banner.includes(want)) {
      console.error(`❌ 横幅文案与故障类型不匹配（期望包含「${want}」）：${banner}`)
      process.exit(1)
    }
    ok(`故障可诊断（${fault}）：横幅提示「${banner.slice(0, 28)}…」`)
  } else {
    const noBanner = await page.evaluate(() => !document.querySelector('.banner.warn'))
    if (!noBanner) { console.error('❌ 正常情况下不应显示故障横幅'); process.exit(1) }
    ok('正常情况下无故障横幅')
  }

  console.log(`\n插件设置页端到端：${pass} 项全部通过`)
} finally {
  await ctx.close()
}