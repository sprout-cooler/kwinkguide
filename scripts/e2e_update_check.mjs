#!/usr/bin/env node
// 插件「检查更新」端到端：加载未打包扩展 → 校验结果页三态渲染 → 校验版本比较规则与网络降级。
// 运行：PLAYWRIGHT_MODULE=file:///<playwright>/index.mjs node scripts/e2e_update_check.mjs
//
// 覆盖范围（右键菜单本身的点击无法脚本化，故从「可观测的三段」分别验）：
//   1. 构建产物：background 里确有菜单项与检查逻辑（Chrome 与 Firefox 两份都要有）
//   2. 版本比较：与 shared/update-check.js 同一份规则（附件名取版本、逐段数字比较）
//   3. 结果页：available / latest / failed 三态文案与按钮，复制有反馈、不悬空
//   4. 降级链路：网络不可达 / 非 2xx / 非 JSON / 404 全部折成 ok:false 且带仓库地址

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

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

const EXT = path.resolve('extension/dist-chrome')
const EXT_FF = path.resolve('extension/dist-firefox')
if (!existsSync(path.join(EXT, 'manifest.json'))) {
  console.error('❌ 请先 node extension/build.mjs')
  process.exit(1)
}

let pass = 0
let failed = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const bad = (m) => { console.log('  ❌ ' + m); failed++ }
const check = (cond, m) => (cond ? ok(m) : bad(m))

/* ── 1. 构建产物层面：菜单项与检查逻辑真的进了包 ── */
console.log('== 构建产物 ==')
const bgChrome = readFileSync(path.join(EXT, 'background.js'), 'utf8')
const bgFirefox = readFileSync(path.join(EXT_FF, 'background.js'), 'utf8')
const manifestChrome = JSON.parse(readFileSync(path.join(EXT, 'manifest.json'), 'utf8'))
const srcManifest = JSON.parse(readFileSync(path.resolve('extension/manifest.json'), 'utf8'))
check(manifestChrome.version === srcManifest.version, `dist 内 manifest 版本与源一致（${manifestChrome.version}）`)
check(bgChrome.includes('kwinkguide-update'), 'Chrome background 有「检查更新」菜单 id')
check(bgFirefox.includes('kwinkguide-update'), 'Firefox bundled background 有「检查更新」菜单项')
check(existsSync(path.join(EXT, 'update.html')) && existsSync(path.join(EXT, 'update-page.js')), '结果页 update.html / update-page.js 在包内')
check(existsSync(path.join(EXT, 'shared/update-check.js')), 'shared/update-check.js 在包内（新标签页与后台共用）')
check(manifestChrome.permissions.includes('contextMenus'), 'manifest 声明 contextMenus（右键菜单前置条件）')

/* ── 2. 版本比较规则（同一份模块，纯函数，不依赖浏览器） ── */
console.log('\n== 版本比较规则 ==')
const mod = await import(pathToFileURL(path.resolve('extension/src/shared/update-check.js')).href)
const cases = [
  ['0.4.54', '0.4.55', -1],
  ['0.4.55', '0.4.55', 0],
  ['0.5.63', '0.4.55', 1],
  ['v0.4.55', '0.4.55', 0],
  ['0.4.55-beta', '0.4.55', 0],
]
let cmpOk = true
for (const [a, b, want] of cases) {
  const got = mod.compareVer(a, b)
  if (got !== want) { cmpOk = false; bad(`compareVer(${a}, ${b}) = ${got}，期望 ${want}`) }
}
if (cmpOk) ok(`${cases.length} 组版本比较边界全部符合应用端同一规则`)
check(mod.pluginVersionOfAsset('kwinkguide-ext-0.4.54-chrome_20261218.zip') === '0.4.54', '从附件名取插件版本（chrome）')
check(mod.pluginVersionOfAsset('kwinkguide-ext-0.4.54-firefox_20261218.zip') === '0.4.54', '从附件名取插件版本（firefox）')
check(mod.pluginVersionOfAsset('kwinkguide_0.5.63_x86_20261220.fpk') === '', '应用 fpk 附件名不被当成插件版本')
check(mod.pluginVersionOfAsset('v0.5.63.zip') === '', '源码包附件名不被当成插件版本')

/* ── 3. 真实浏览器：结果页三态 + 网络降级 ── */
const executablePath = findChromium()
if (!executablePath) {
  console.error('❌ 未找到 Chromium')
  process.exit(2)
}
const userDataDir = path.join(tmpdir(), 'kg-upd-' + Date.now())
mkdirSync(userDataDir, { recursive: true })
const ctx = await chromium.launchPersistentContext(userDataDir, {
  headless: true,
  executablePath,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-sandbox'],
})

try {
  let sw = ctx.serviceWorkers()[0]
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 })
  const extId = new URL(sw.url()).host
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))

  console.log('\n== 结果页三态 ==')
  const base = `chrome-extension://${extId}/update.html`
  await page.goto(`${base}?state=available&current=0.4.54&latest=0.4.55&url=${encodeURIComponent('https://gitee.com/x/y/releases')}`)
  check((await page.textContent('#cur')) === 'v0.4.54', 'available：当前版本显示正确')
  check((await page.textContent('#latest')) === 'v0.4.55', 'available：最新版本显示正确')
  check(/发现新版本 v0\.4\.55/.test(await page.textContent('#state')), 'available：状态为「发现新版本」')
  check((await page.getAttribute('#state', 'class')).includes('new'), 'available：状态样式为 new')

  await page.goto(`${base}?state=latest&current=0.4.55&url=${encodeURIComponent('https://gitee.com/x/y/releases')}`)
  check(/已是最新版本 v0\.4\.55/.test(await page.textContent('#state')), 'latest：状态为「已是最新版本」')

  await page.goto(`${base}?state=failed&current=0.4.55&reason=network&message=${encodeURIComponent('无法连接更新服务（boom）。')}`)
  check((await page.textContent('#state')).includes('暂时无法检查更新，可直接去仓库查看'), 'failed：给出降级文案')
  check((await page.textContent('#latest')) === '—', 'failed：最新版本显示为 —，不编造版本号')
  check((await page.textContent('#url')).includes('gitee.com'), 'failed：仍给出可去的仓库地址')
  check((await page.textContent('#tip')).includes('无法连接更新服务'), 'failed：如实展示失败原因')
  await page.click('#copy')
  await page.waitForTimeout(400)
  const copyText = await page.textContent('#copy')
  check(/已复制|复制失败/.test(copyText), `failed：复制地址有明确反馈（${copyText.trim()}）`)

  console.log('\n== 网络降级（真实模块 + 故障注入） ==')
  const degrade = await page.evaluate(async () => {
    const m = await import('./shared/update-check.js')
    const orig = window.fetch
    const out = {}
    const run = async (fake) => {
      window.fetch = fake
      try { return await m.checkLatest('0.4.55') } finally { window.fetch = orig }
    }
    out.networkErr = await run(() => Promise.reject(new Error('network down')))
    out.status500 = await run(() => Promise.resolve(new Response('oops', { status: 500 })))
    out.notJson = await run(() => Promise.resolve(new Response('<html>not json</html>', { status: 200 })))
    out.notFound = await run(() => Promise.resolve(new Response('{}', { status: 404 })))
    out.noAsset = await run(() => Promise.resolve(new Response(JSON.stringify({ tag_name: 'v9.9.9', assets: [] }), { status: 200 })))
    return out
  })
  check(degrade.networkErr.ok === false && degrade.networkErr.reason === 'network', '网络不可达 → ok:false / reason=network')
  check(degrade.status500.ok === false, '非 2xx（500）→ 降级为 ok:false')
  check(degrade.notJson.ok === false, '非 JSON 响应 → 降级为 ok:false')
  check(degrade.notFound.reason === 'no-release', '404 → reason=no-release')
  check(degrade.noAsset.reason === 'no-asset', '最新发行版没有插件包 → reason=no-asset')
  check(
    [degrade.networkErr, degrade.status500, degrade.notJson, degrade.notFound, degrade.noAsset].every((r) => /gitee\.com/.test(r.releaseUrl || '')),
    '所有降级分支都带可跳转的仓库地址',
  )
  check(
    [degrade.networkErr, degrade.status500, degrade.notJson].every((r) => typeof r.message === 'string' && r.message.length > 0),
    '所有降级分支都有可读原因文案',
  )

  console.log('\n== 真实更新源（无 host 权限） ==')
  const live = await page.evaluate(async () => {
    const m = await import('./shared/update-check.js')
    try {
      const r = await m.checkLatest(window.chrome.runtime.getManifest().version)
      return { ok: r.ok, latest: r.latest, hasUpdate: r.hasUpdate, reason: r.reason || '' }
    } catch (e) {
      return { crash: String(e && e.message || e) }
    }
  })
  if (live.crash) bad(`checkLatest 抛异常：${live.crash}`)
  else if (!live.ok) {
    // 离线环境不算失败，但要如实标出来（不能假装通过）
    console.log(`  ⚠️ 跳过：网络不可用或更新源异常（reason=${live.reason}）`)
  } else {
    check(/^\d+\.\d+\.\d+$/.test(live.latest), `真实更新源返回插件版本 ${live.latest}（未使用 host 权限）`)
    check(typeof live.hasUpdate === 'boolean', `与当前版本比较结果可判定（hasUpdate=${live.hasUpdate}）`)
  }

  console.log('\n== 页面错误 ==')
  check(errors.length === 0, errors.length ? `页面 JS 异常：${errors.join(' | ')}` : '无页面 JS 异常')
} finally {
  await ctx.close()
}

console.log(`\n${failed ? '❌' : '✅'} 检查更新 E2E：${pass} 项通过，${failed} 项失败`)
process.exit(failed ? 1 : 0)
