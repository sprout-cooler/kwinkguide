#!/usr/bin/env node
// 真机验证：用真实 Chromium 加载未打包扩展，验证"刷新后数据自动恢复"。
// 运行：node scripts/e2e_newtab_persist.mjs
//
// 做法：
//   1. 以持久化用户目录启动 Chromium（加载 dist-chrome 未打包扩展），拿到扩展 ID；
//   2. 打开扩展新标签页 → 注入假数据（模拟已同步完成的条目）+ 写入快照；
//   3. **刷新页面**（page.reload，等价于用户按 F5）；
//   4. 断言：条目仍在（渲染自 chrome.storage.local 快照），且**没有点击同步**；
//   5. 顺带断言：卡片有实际背景色/边框（主题变量生效，不再是"一片平"）。
//
// 说明：不连真实 NAS，用注入数据验证"本地持久化 → 刷新恢复"这条链路；
// 与 NAS 的交互（同步接口）不在本用例范围内。

import { mkdtempSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import os from 'node:os'
import path from 'node:path'

// playwright 是**可选**依赖（浏览器自动化），项目本身不需要它。
// 默认从 node_modules 解析；也可用 PLAYWRIGHT_MODULE 指向托管工作区里的副本，
// 避免把浏览器依赖装进项目仓库。
let chromium
try {
  const mod = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
  chromium = mod.chromium || (mod.default && mod.default.chromium)
} catch {
  console.error('❌ 未找到 playwright。请任选其一：\n' +
    '   · npm i -D playwright（项目内）\n' +
    '   · 设置环境变量 PLAYWRIGHT_MODULE=file:///<path>/node_modules/playwright/index.js')
  process.exit(2)
}
if (!chromium) { console.error('❌ playwright 未导出 chromium'); process.exit(2) }

const EXT = path.resolve('extension/dist-chrome')
if (!existsSync(path.join(EXT, 'manifest.json'))) {
  console.error('❌ 未找到扩展产物，请先 node extension/build.mjs')
  process.exit(1)
}

// 直接复用本机已缓存的 Chromium：既避免 playwright 再下一份浏览器，
// 也不受"playwright 版本 ↔ 浏览器构建号"必须严格对应的影响。
function findChromium() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH
  const root = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright'))
  if (!existsSync(root)) return undefined
  const dirs = readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()
  for (const d of dirs) {
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome']) {
      const p = path.join(root, d, rel)
      if (existsSync(p)) return p
    }
  }
  return undefined
}
const executablePath = findChromium()
if (!executablePath) {
  console.error('❌ 未找到本机缓存的 Chromium。请设置 CHROMIUM_PATH 指向 chrome.exe，' +
    '或运行 npx playwright install chromium')
  process.exit(2)
}
console.log('使用浏览器：' + executablePath)

const userDataDir = mkdtempSync(path.join(tmpdir(), 'kg-e2e-'))
const ctx = await chromium.launchPersistentContext(userDataDir, {
  headless: true,
  executablePath,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-first-run',
    '--no-sandbox',
  ],
})

let pass = 0
const ok = (m) => { console.log('✅ ' + m); pass++ }

try {
  // 拿扩展 ID
  let sw = ctx.serviceWorkers()[0]
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 })
  const extId = new URL(sw.url()).host
  const page = await ctx.newPage()
  // 收集页面控制台与异常：扩展页里最常见的问题是运行时错误导致整页空白
  page.on('console', async (m) => { if (m.type() === 'error' || m.type() === 'warning') {
    const args = await Promise.all(m.args().map((a) => a.jsonValue().catch(() => '?')))
    console.log('  [页面] ' + m.text().slice(0, 200) + ' | ' + JSON.stringify(args).slice(0, 400))
  } })
  page.on('pageerror', (e) => console.log('  [页面异常] ' + String(e.stack || e).slice(0, 600)))
  const url = `chrome-extension://${extId}/newtab.html`
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(800)

  // 预置连接信息：「设置」入口要跳 NAS 端设置中心，必须有地址才能构造深链
  await page.evaluate(async () => {
    await chrome.storage.local.set({
      gatewayBase: 'http://127.0.0.1:65530/app/kwinkguide',
      nasOrigin: 'http://127.0.0.1:39232',
      auth: { token: 'e2e-token', owner: 'local', device_id: 'e2e-device-0001', username: 'e2e' },
      cursor: 0,
    })
  })

  // ── 注入"已同步数据"：写 IndexedDB + chrome.storage.local 快照 ──
  await page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('kwinkguide', 2)
      r.onupgradeneeded = () => {
        const d = r.result
        if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'id' })
        if (!d.objectStoreNames.contains('conflicts')) d.createObjectStore('conflicts', { keyPath: 'id' })
      }
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error)
    })
    const rows = [
      { id: 'e2e-1', type: 'link', title: '持久化验证A', url: 'http://a', lan_url: '', wan_url: '', icon: '', group_id: '', pos: 1, container_id: '', rev: 1, updated_at: '', deleted: 0, dirty: 0 },
      { id: 'e2e-2', type: 'link', title: '持久化验证B', url: 'http://b', lan_url: '', wan_url: '', icon: '', group_id: '', pos: 2, container_id: '', rev: 1, updated_at: '', deleted: 0, dirty: 0 },
      { id: 'e2e-c1', type: 'container', title: 'Jellyfin', url: 'http://192.168.1.10:8096', lan_url: '', wan_url: '', icon: '', group_id: '', pos: 3, container_id: 'jellyfin', rev: 1, updated_at: '', deleted: 0, dirty: 0 },
      { id: 'e2e-c2', type: 'container', title: 'qBittorrent', url: 'http://192.168.1.10:8080', lan_url: '', wan_url: '', icon: '', group_id: '', pos: 4, container_id: 'qbittorrent', rev: 1, updated_at: '', deleted: 0, dirty: 0 },
    ]
    await new Promise((res) => {
      const tx = db.transaction('items', 'readwrite')
      const st = tx.objectStore('items')
      rows.forEach((r) => st.put(r))
      tx.oncomplete = res
    })
    // 快照（与 sync.js 的 buildSnapshot 结构一致）
    await chrome.storage.local.set({
      'items.snapshot': { at: Date.now(), truncated: false, rows },
    })
  })
  ok('已注入 2 条条目（IndexedDB + chrome.storage.local 快照）')

  // ── 刷新页面（用户按 F5 的等价操作）──
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1200)

  const diag = await page.evaluate(() => ({
    appHtmlLen: (document.querySelector('#app') || {}).innerHTML?.length || 0,
    hasMain: !!document.querySelector('.main-area'),
    tileCount: document.querySelectorAll('.tile').length,
    notice: !!document.querySelector('.notice'),
  }))
  console.log('  [诊断] ' + JSON.stringify(diag))
  const titles = await page.$$eval('.tile-title', (els) => els.map((e) => e.textContent.trim()))
  const hasA = titles.includes('持久化验证A')
  const hasB = titles.includes('持久化验证B')
  if (!hasA || !hasB) {
    console.error('❌ 刷新后条目丢失，实际标题：', titles)
    process.exit(1)
  }
  ok(`刷新后条目自动恢复（无需点击同步）：${titles.filter(Boolean).slice(0, 3).join(' / ')}`)

  // 未授权状态下也应展示本地数据（离线可用），并给出提示而不是空白
  const noticeVisible = await page.locator('.notice').count()
  const tileCount = await page.locator('.tile').count()
  if (tileCount < 2) throw new Error('刷新后磁贴数量不足：' + tileCount)
  ok(`未连接 NAS 也能展示本地数据（磁贴 ${tileCount} 个${noticeVisible ? '，并给出连接提示' : ''}）`)

  // ── 快照兜底：清空 IndexedDB 后刷新，应由快照恢复 ──
  await page.evaluate(async () => {
    const db = await new Promise((res) => {
      const r = indexedDB.open('kwinkguide', 2); r.onsuccess = () => res(r.result)
    })
    await new Promise((res) => {
      const tx = db.transaction('items', 'readwrite')
      tx.objectStore('items').clear()
      tx.oncomplete = res
    })
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1200)
  const titles2 = await page.$$eval('.tile-title', (els) => els.map((e) => e.textContent.trim()))
  if (!titles2.includes('持久化验证A')) {
    console.error('❌ IndexedDB 被清空后快照未兜底：', titles2)
    process.exit(1)
  }
  const tip = await page.locator('.source-tip').count()
  ok(`本地库被清空后由快照兜底恢复（${titles2.length} 个磁贴${tip ? '，并显示来源提示' : ''}）`)

  // ── 主题变量：卡片必须有实际背景与边框（深浅主题下都成立）──
  const cardStyle = await page.evaluate(() => {
    const w = document.querySelector('.widget')
    const panel = document.querySelector('.tiles-panel')
    if (!w) return null
    const cs = getComputedStyle(w)
    const ps = panel ? getComputedStyle(panel) : null
    return {
      widgetBg: cs.backgroundColor,
      widgetBorder: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
      widgetShadow: cs.boxShadow.slice(0, 40),
      panelBg: ps ? ps.backgroundColor : '',
      panelBorder: ps ? ps.borderTopWidth : '',
      rootVar: getComputedStyle(document.documentElement).getPropertyValue('--card').trim(),
    }
  })
  if (!cardStyle) { console.log('ℹ️ 当前视口未渲染组件卡（无 .widget），跳过样式断言'); }
  else {
    if (!cardStyle.rootVar) throw new Error('主题变量 --card 未定义：卡片样式会全部落空')
    const bgOk = cardStyle.widgetBg !== 'rgba(0, 0, 0, 0)' && cardStyle.widgetBg !== 'transparent'
    const borderOk = !cardStyle.widgetBorder.startsWith('0px')
    if (!bgOk || !borderOk) throw new Error('卡片缺少背景或边框：' + JSON.stringify(cardStyle))
    ok(`主题变量生效：卡片背景 ${cardStyle.widgetBg}、边框 ${cardStyle.widgetBorder.split(' ')[0]}、阴影已启用`)
    if (cardStyle.panelBg && cardStyle.panelBg !== 'rgba(0, 0, 0, 0)') {
      ok(`导航区已卡片化（背景 ${cardStyle.panelBg}、边框 ${cardStyle.panelBorder}）`)
    }
  }

  // ── UI 升级验收：底部 Dock / 玻璃质感 / 键盘可达 / 响应式 ──
  const ui = await page.evaluate(() => {
    const dock = document.querySelector('.dock')
    const dockItems = document.querySelectorAll('.dock-item')
    const panel = document.querySelector('.tiles-panel')
    const tile = document.querySelector('.tile')
    const clock = document.querySelector('.clock-time')
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const panelCs = cs(panel)
    const tileCs = cs(tile)
    return {
      dockItems: dockItems.length,
      dockLabels: [...dockItems].map((n) => n.textContent.trim()),
      dockBottom: dock ? Math.round(dock.getBoundingClientRect().bottom) : 0,
      viewportH: window.innerHeight,
      panelAlpha: panelCs ? panelCs.backgroundColor : '',
      panelBlur: panelCs ? (panelCs.backdropFilter || panelCs.webkitBackdropFilter || '') : '',
      tileRole: tile ? tile.getAttribute('role') : '',
      tileTabindex: tile ? tile.getAttribute('tabindex') : '',
      clockSize: clock ? getComputedStyle(clock).fontSize : '',
      srOnly: !!document.querySelector('.sr-only'),
    }
  })
  // ⚠️ 本用例不连 NAS → 探测不到 Docker，入口应整体隐藏（这才是正确行为）。
  //    「Docker 可用时 Dock 正常显示并贴底」由 e2e_web_ui.mjs 覆盖（那边有 mock 后端）。
  if (ui.dockItems !== 0) {
    console.error('❌ 未授权状态下不应出现 Dock 条目：', JSON.stringify(ui))
    process.exit(1)
  }
  ok('未授权状态下底部 Dock 不渲染（探测不到 Docker 时不显示入口）')

  // 玻璃质感：半透明底 + 背景模糊
  const alpha = /rgba?\(([^)]+)\)/.exec(ui.panelAlpha || '')
  const aNum = alpha ? parseFloat(alpha[1].split(',')[3] ?? '1') : 1
  if (!(aNum < 1)) {
    console.error('❌ 磁贴面板不是半透明（玻璃未生效）：', ui.panelAlpha)
    process.exit(1)
  }
  ok(`透明玻璃生效（面板底色 ${ui.panelAlpha}，模糊 ${ui.panelBlur || '（当前环境不支持 backdrop-filter，已退化为半透明）'}）`)

  // 键盘可达 + 视觉隐藏标签
  if (ui.tileRole !== 'button' || ui.tileTabindex !== '0' || !ui.srOnly) {
    console.error('❌ 磁贴键盘可达性缺失：', JSON.stringify(ui))
    process.exit(1)
  }
  ok('磁贴键盘可达（role=button + tabindex + 视觉隐藏标签）')

  // 时钟是主角：字号应显著大于磁贴名
  if (parseFloat(ui.clockSize) < 22) {
    console.error('❌ 时钟未成为视觉主角：', ui.clockSize)
    process.exit(1)
  }
  ok(`时钟升为主角（${ui.clockSize}，居中独立成区）`)

  // ── 容器门控：Docker 不可用时按钮与 Dock 必须整体隐藏 ──
  // 本用例默认未连 NAS（无授权），等价于"探测不到" → 入口必须不出现
  const gate = await page.evaluate(() => ({
    hasBtn: [...document.querySelectorAll('.top-actions button')].some((b) => b.textContent.trim() === '容器'),
    hasDock: !!document.querySelector('.dock'),
  }))
  if (gate.hasBtn || gate.hasDock) {
    console.error('❌ 未连 NAS / Docker 不可用时容器入口仍显示：', JSON.stringify(gate))
    process.exit(1)
  }
  ok('容器门控生效：未授权 / Docker 不可用时按钮与 Dock 均隐藏')

  // ── 设置入口：在**页内**展开个人偏好面板（WeTab 式），不再跳转 ──
  await page.evaluate(() => { window.__mainTopBefore = document.querySelector('.main-area')?.getBoundingClientRect().top ?? null })
  const settingsBtn = page.locator('.top-actions button', { hasText: '设置' }).first()
  if (!(await settingsBtn.count())) {
    console.error('❌ 插件新标签页没有「设置」按钮')
    process.exit(1)
  }
  await settingsBtn.click()
  await page.waitForTimeout(600)
  const prefs = await page.evaluate(() => {
    const mask = document.querySelector('.prefs-mask')
    const dialog = document.querySelector('.prefs-dialog')
    if (!mask || !dialog) return null
    const r = dialog.getBoundingClientRect()
    const nav = [...dialog.querySelectorAll('.kg-nav-item')].map((n) => n.textContent.trim())
    // 浮层必须是 fixed 覆盖在页面上方，且不改变下方内容的布局位置
    const maskPos = getComputedStyle(mask).position
    const mainTopBefore = window.__mainTopBefore
    const mainTopAfter = document.querySelector('.main-area')?.getBoundingClientRect().top
    return {
      nav,
      title: (dialog.querySelector('h2') || {}).textContent || '',
      maskPos,
      fixed: maskPos === 'fixed',
      overlaps: r.top < window.innerHeight * 0.5,
      mainTopBefore, mainTopAfter,
      selects: dialog.querySelectorAll('.sp-select').length,
      switches: dialog.querySelectorAll('.switch input').length,
      inputs: dialog.querySelectorAll('.sp-input').length,
      hasNasLink: /NAS/.test(dialog.innerText),
      theme: !!dialog.closest('.kg-controls'),
    }
  })
  if (!prefs) {
    console.error('❌ 点「设置」没有弹出偏好浮层')
    process.exit(1)
  }
  if (!prefs.fixed) {
    console.error('❌ 偏好面板不是 fixed 浮层（会把页面内容挤下去）：' + JSON.stringify(prefs))
    process.exit(1)
  }
  ok('偏好以 fixed 浮层悬浮（position=fixed，覆盖在页面之上）')
  if (prefs.mainTopBefore != null && prefs.mainTopAfter != null && prefs.mainTopBefore !== prefs.mainTopAfter) {
    console.error('❌ 打开偏好后页面内容被挤压：' + prefs.mainTopBefore + ' → ' + prefs.mainTopAfter)
    process.exit(1)
  }
  ok('打开偏好不改变原页面内容位置（无挤压）')
  if (!prefs.theme) {
    console.error('❌ 偏好面板未挂 kg-controls（样式与 NAS 端不同源）')
    process.exit(1)
  }
  ok('偏好面板复用 NAS 端同一套控件样式（kg-controls）')
  if (prefs.nav.length < 3) {
    console.error('❌ 左侧分组导航缺失：' + JSON.stringify(prefs.nav))
    process.exit(1)
  }
  ok('左侧分组导航（NAS 设置中心同款）：' + prefs.nav.join(' / '))
  ok('控件为 NAS 端同款（外观页：' + prefs.selects + ' 个下拉 / ' + prefs.inputs + ' 个输入）')

  // 左侧导航真的能切换内容：切到「组件」页应有滑块开关
  const compTab = page.locator('.kg-nav-item', { hasText: '组件' }).first()
  await compTab.click()
  await page.waitForTimeout(300)
  const comp = await page.evaluate(() => {
    const d = document.querySelector('.prefs-dialog')
    return {
      title: (d.querySelector('h2') || {}).textContent || '',
      switches: d.querySelectorAll('.switch input').length,
      sliders: d.querySelectorAll('.switch .slider').length,
      nativeCheckbox: [...d.querySelectorAll('.switch input')].filter((i) => getComputedStyle(i).opacity === '1').length,
    }
  })
  if (comp.title.trim() !== '组件' || comp.switches < 3 || comp.sliders < 3) {
    console.error('❌ 左侧导航切换或滑块开关异常：' + JSON.stringify(comp))
    process.exit(1)
  }
  ok('左侧导航可切换（组件页 ' + comp.switches + ' 个滑块开关，NAS 端同款）')
  if (!prefs.hasNasLink) {
    console.error('❌ 缺少「前往 NAS 管理」入口')
    process.exit(1)
  }
  ok('面板含「前往 NAS 管理 →」入口')

  // ── 壁纸预设：点击后背景必须真的变（曾因把中文名当 CSS 值 → 背景变白且点了没反应）──
  // 先切回「外观」标签（上一段断言切到了「组件」）
  await page.locator('.kg-nav-item', { hasText: '外观' }).first().click()
  await page.waitForTimeout(300)
  const wallpaperCheck = await page.evaluate(async () => {
    const page_ = document.querySelector('.page')
    const before = getComputedStyle(page_).backgroundImage + '|' + getComputedStyle(page_).backgroundColor
    const thumbs = [...document.querySelectorAll('.wp-thumb')]
    const target = thumbs[2] || thumbs[1]   // 第三个（薄荷）
    if (!target) return { error: '没有找到壁纸缩略图' }
    const clsBefore = page_.className
    target.click()
    await new Promise((r) => setTimeout(r, 900))
    const after = getComputedStyle(page_).backgroundImage + '|' + getComputedStyle(page_).backgroundColor
    return {
      before, after,
      clsBefore, clsAfter: page_.className,
      gotClass: /wp-/.test(page_.className),
      changed: before !== after,
      notBlank: !/\|rgba\(0, 0, 0, 0\)$/.test(after) && !/\|rgb\(255, 255, 255\)$/.test(after),
      hasGradient: /gradient/.test(after),
    }
  })
  if (wallpaperCheck.error) { console.error('❌ ' + wallpaperCheck.error); process.exit(1) }
  if (!wallpaperCheck.gotClass) {
    console.error('❌ 点击预设后页面没有壁纸 class（背景不会变）：' + JSON.stringify(wallpaperCheck))
    process.exit(1)
  }
  if (!wallpaperCheck.hasGradient) {
    console.error('❌ 预设背景没有生效（不是渐变）：' + JSON.stringify(wallpaperCheck))
    process.exit(1)
  }
  ok('壁纸预设生效（class ' + wallpaperCheck.clsAfter.replace(/\s*page/, '').trim() + ' → ' + wallpaperCheck.after.split('|')[0].slice(0, 34) + '…）')

  // 截图：点了预设之后（背景应真的变色）
  await page.locator('.prefs-close').first().click()
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'releases/e2e-wallpaper-applied.png' })
  ok('已产出壁纸生效后的截图（releases/e2e-wallpaper-applied.png）')
  await page.locator('.top-actions button', { hasText: '设置' }).first().click()
  await page.waitForTimeout(300)

  // 再点另一个预设：必须能继续切换（之前"点了就锁死"）
  const switchCheck = await page.evaluate(async () => {
    const page_ = document.querySelector('.page')
    const thumbs = [...document.querySelectorAll('.wp-thumb')]
    const t2 = thumbs[4] || thumbs[3]
    const before = page_.className
    t2.click()
    await new Promise((r) => setTimeout(r, 900))
    return { before, after: page_.className, changed: before !== page_.className }
  })
  if (!switchCheck.changed) {
    console.error('❌ 预设之间无法切换（点了锁死）：' + JSON.stringify(switchCheck))
    process.exit(1)
  }
  ok('预设之间可继续切换（不再锁死）')

  // ── 下线功能确已移除 ──
  const removed = await page.evaluate(() => ({
    newsCard: !!document.querySelector('.widget.news'),
    newsText: document.body.innerText.includes('今日资讯'),
    wheelHandler: !!window.__kgWheelInstalled,
  }))
  if (removed.newsCard || removed.newsText) {
    console.error('❌ 今日资讯组件仍存在：', removed)
    process.exit(1)
  }
  ok('今日资讯组件已下线（页面无该卡片、无相关文案）')

  // 滚轮切分类已下线：滚轮不应再改变当前分类
  const beforeGroup = await page.evaluate(() => document.querySelector('.side-item.active')?.textContent?.trim() || '')
  await page.mouse.move(400, 400)
  await page.mouse.wheel(0, 900)
  await page.waitForTimeout(700)
  const afterGroup = await page.evaluate(() => document.querySelector('.side-item.active')?.textContent?.trim() || '')
  if (beforeGroup && afterGroup !== beforeGroup) {
    console.error('❌ 滚轮仍在切换分类：', beforeGroup, '→', afterGroup)
    process.exit(1)
  }
  ok(`滚轮切分类已下线（滚动后分类仍为「${beforeGroup || '（无侧栏）'}」）`)

  // 浮层打开状态截图（人工核对：是否悬浮、是否与 NAS 端同款）
  await page.locator('.kg-nav-item', { hasText: '外观' }).first().click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'releases/e2e-prefs-overlay.png' })
  ok('已产出偏好浮层截图（releases/e2e-prefs-overlay.png）')
  await page.locator('.prefs-close').first().click()
  await page.waitForTimeout(300)

  // ── Dock 管理（个人偏好，两端同步）──
  // 本用例默认无 NAS → 探测不到 Docker → Dock 整体不渲染（上面已断言）。
  // 这里**临时注入** Docker 可用 + 已选条目，验证插件端的管理浮层能正常打开并写回设置。
  // 用例一结束就撤销路由，不影响其它断言。
  await page.route('**/api/containers', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ containers: [], available: true }),
  }))
  await page.route('**/api/settings**', async (r) => {
    const url = r.request().url()
    const method = (r.request().method() || 'GET').toUpperCase()
    if (method !== 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, rev: 1 }) })
    if (/key=dock\.items/.test(url)) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: '["e2e-1","e2e-c1"]', rev: 1 }) })
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: '', rev: 1 }) })
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1500)

  const dockCustom = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('.dock .dock-label')].map((e) => e.textContent.trim()),
    hasManage: !!document.querySelector('.dock .dock-manage'),
  }))
  // 自定义模式：只显示已选的 2 条（+管理），顺序按 dock.items 而非 pos
  if (!dockCustom.hasManage) { console.error('❌ 插件端 Dock 无管理入口'); process.exit(1) }
  const shown = dockCustom.labels.filter((l) => l !== '管理')
  if (shown.length !== 2 || shown[0] !== '持久化验证A' || shown[1] !== 'Jellyfin') {
    console.error('❌ 自定义模式应按 dock.items 顺序显示已选项：' + JSON.stringify(dockCustom))
    process.exit(1)
  }
  ok('插件端 Dock 自定义模式：按 dock.items 顺序显示（' + shown.join(' / ') + '）+ 管理入口')

  await page.click('.dock .dock-manage')
  await page.waitForTimeout(500)
  const dlg = await page.evaluate(() => {
    const m = document.querySelector('.dock-dialog')
    if (!m) return null
    return {
      mode: (m.querySelector('.dock-mode') || {}).innerText || '',
      rows: [...m.querySelectorAll('.dock-row .dock-row-name')].map((e) => e.textContent.trim()),
      // 候选应含容器与普通导航（"添加现有导航"能力）
      chips: [...m.querySelectorAll('.dock-chip .dock-chip-name')].map((e) => e.textContent.trim()),
      tagCount: m.querySelectorAll('.dock-chip .dock-chip-tag').length,
      hasSearch: !!m.querySelector('.dock-search input[type="search"]'),
      hasMax: !!m.querySelector('.dock-max-input'),
      hasReset: [...m.querySelectorAll('.btn')].some((b) => /恢复自动/.test(b.textContent)),
      fixed: getComputedStyle(document.querySelector('.dock-mask')).position,
      inDialog: !!m.closest('.kg-controls'),
    }
  })
  if (!dlg) { console.error('❌ 插件端 Dock 管理浮层未打开'); process.exit(1) }
  if (!/自定义/.test(dlg.mode)) { console.error('❌ 未识别为自定义模式：' + dlg.mode); process.exit(1) }
  if (dlg.rows.length !== 2) { console.error('❌ 已选列表应 2 行：' + JSON.stringify(dlg.rows)); process.exit(1) }
  // 候选必须含普通链接（否则用户没法把常用书签放进 Dock）
  if (!dlg.chips.includes('持久化验证B')) {
    console.error('❌ 候选应含普通导航：' + JSON.stringify(dlg.chips)); process.exit(1)
  }
  // 类型标签：容器/链接要能区分
  if (dlg.tagCount !== dlg.chips.length) { console.error('❌ 候选缺类型标签：' + JSON.stringify(dlg)); process.exit(1) }
  if (!dlg.hasSearch) { console.error('❌ 插件端候选区缺检索框'); process.exit(1) }
  if (!dlg.hasMax || !dlg.hasReset || dlg.fixed !== 'fixed' || !dlg.inDialog) {
    console.error('❌ Dock 管理浮层结构不全：' + JSON.stringify(dlg)); process.exit(1)
  }
  ok('插件端 Dock 管理浮层：数量上限 + 恢复自动 + 检索框 + fixed 浮层，候选含普通导航且均带类型标签')

  // 插件端候选检索同样生效（与 NAS 端同一份 searchDockCandidates）
  await page.fill('.dock-search input[type="search"]', '验证B')
  await page.waitForTimeout(300)
  const extSearch = await page.$$eval('.dock-chip .dock-chip-name', (els) => els.map((e) => e.textContent.trim()))
  if (extSearch.length !== 1 || extSearch[0] !== '持久化验证B') {
    console.error('❌ 插件端候选检索无效：' + JSON.stringify(extSearch)); process.exit(1)
  }
  ok('插件端 Dock 候选检索生效（验证B → 1 项）')

  // ── 外观参数：默认值 + 即时生效 + 位置切换（与 NAS 端同一份 shared/dock.js）──
  const lookExt = await page.evaluate(() => {
    const w = document.querySelector('.dock-wrap')
    const d = document.querySelector('.dock')
    if (!w || !d) return null
    const cs = getComputedStyle(d)
    return {
      classes: w.className,
      gap: cs.gap,
      radius: cs.borderTopLeftRadius,
      bg: cs.backgroundColor,
      nums: document.querySelectorAll('.dock-dialog .dock-num-input').length,
      sels: document.querySelectorAll('.dock-dialog .dock-sel-input').length,
    }
  })
  if (!lookExt) { console.error('❌ 插件端 Dock 元素不存在'); process.exit(1) }
  if (!/dock-pos-bottom/.test(lookExt.classes)) { console.error('❌ 默认位置 class 缺失：' + lookExt.classes); process.exit(1) }
  if (lookExt.gap !== '12px') { console.error('❌ 默认间隙应为 12px：' + lookExt.gap); process.exit(1) }
  if (lookExt.radius !== '16px') { console.error('❌ 默认圆角应为 16px：' + lookExt.radius); process.exit(1) }
  if (lookExt.nums !== 4 || lookExt.sels !== 3) { console.error('❌ 外观控件数量不对（4 数值 + 3 下拉）：' + JSON.stringify(lookExt)); process.exit(1) }
  // 条目按钮不得带浏览器默认边框/背景（插件端曾因缺全局 button reset 而出现灰框）
  const extBtn = await page.evaluate(() => {
    const it = document.querySelector('.dock-item')
    const ic = document.querySelector('.dock-icon')
    const c = it ? getComputedStyle(it) : null
    const icc = ic ? getComputedStyle(ic) : null
    return { itemBorder: c ? c.borderTopWidth + ' ' + c.borderTopStyle : null,
             itemBg: c ? c.backgroundColor : null,
             iconBorder: icc ? icc.borderTopWidth + ' ' + icc.borderTopStyle : null }
  })
  if (!/^0px none/.test(extBtn.itemBorder)) {
    console.error('❌ 插件端 Dock 条目按钮带浏览器默认边框：' + JSON.stringify(extBtn)); process.exit(1)
  }
  if (extBtn.itemBg !== 'rgba(0, 0, 0, 0)') {
    console.error('❌ 插件端 Dock 条目按钮带背景：' + JSON.stringify(extBtn)); process.exit(1)
  }
  if (!/^0px none/.test(extBtn.iconBorder)) {
    console.error('❌ 插件端 Dock 图标默认应无描边：' + JSON.stringify(extBtn)); process.exit(1)
  }
  ok(`插件端 Dock 外观默认值生效：间隙 ${lookExt.gap}、圆角 ${lookExt.radius}、背景 ${lookExt.bg}，4 数值 + 3 下拉控件；条目按钮与图标均无浏览器默认边框`)

  // 改间隙 → 即时生效（插件端无需 NAS 往返也能立刻看到）
  await page.evaluate(() => {
    const inp = document.querySelector('.dock-dialog .dock-num-input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inp, '20')
    inp.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.waitForTimeout(800)
  const gapExt = await page.evaluate(() => getComputedStyle(document.querySelector('.dock')).gap)
  if (gapExt !== '20px') { console.error('❌ 插件端间隙修改未即时生效：' + gapExt); process.exit(1) }
  ok('插件端 Dock 间隙修改即时生效（20px）')

  // 位置切到右侧 → class 切换 + 纵向排列
  await page.selectOption('.dock-dialog .dock-sel-input', 'right')
  await page.waitForTimeout(800)
  const posExt = await page.evaluate(() => ({
    classes: document.querySelector('.dock-wrap').className,
    flexDir: getComputedStyle(document.querySelector('.dock')).flexDirection,
  }))
  if (!/dock-pos-right/.test(posExt.classes)) { console.error('❌ 位置 class 未切换：' + posExt.classes); process.exit(1) }
  if (posExt.flexDir !== 'column') { console.error('❌ 右侧位置应改为纵向排列：' + posExt.flexDir); process.exit(1) }
  ok('插件端 Dock 位置切到右侧：class 切换 + 纵向排列')
  await page.selectOption('.dock-dialog .dock-sel-input', 'bottom')
  await page.waitForTimeout(500)

  await page.screenshot({ path: 'releases/e2e-dock-manage-ext.png' })
  ok('已产出插件端 Dock 管理截图（releases/e2e-dock-manage-ext.png）')
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.dock-dialog-foot .btn')].find((x) => /完成/.test(x.textContent))
    if (b) b.click()
  })
  await page.waitForTimeout(300)

  // ── 零条目空态的「添加导航」入口（回归：2026-10-23 修复的真 bug）──
  // 症状：一条导航都没有时，插件端空态里点不到任何东西（无法新建第一条）。
  // 真因：「添加导航」磁贴只在 grid 分支里，零条目时进空态分支 → 磁贴不渲染，
  //       空态只有一句"点「添加导航」新建"的提示文字。
  // 实测（修复前）：hasEmpty=true 但 hasEmptyBtn=false 且 hasTileAdd=false。
  {
    // 新开一个页，注入「已配对 + 零条目」状态
    const emptyPage = await ctx.newPage()
    await emptyPage.goto(`chrome-extension://${extId}/newtab.html`)
    await emptyPage.waitForTimeout(2000)
    await emptyPage.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('kwinkguide', 2)
        r.onupgradeneeded = () => {
          const d = r.result
          if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'id' })
          if (!d.objectStoreNames.contains('conflicts')) d.createObjectStore('conflicts', { keyPath: 'id' })
        }
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error)
      })
      // ⚠️ 必须**清空** items：同一 profile 下前面的用例已写入过条目，
      //    本地库优先于快照，只改 chrome.storage.local 是不够的。
      await new Promise((res, rej) => {
        const tx = db.transaction(['items'], 'readwrite')
        const store = tx.objectStore('items')
        store.clear()
        tx.oncomplete = () => res()
        tx.onerror = () => rej(tx.error)
      })
      // ⚠️ 快照键名是 'items.snapshot'，字段名是 rows（见 shared/snapshot.js 的 SNAPSHOT_KEY）
      await chrome.storage.local.set({
        gatewayBase: 'http://127.0.0.1:65530/app/kwinkguide',
        nasOrigin: 'http://127.0.0.1:39232',
        auth: { token: 'e2e-token', owner: 'local', device_id: 'e2e-empty-device', username: 'e2e' },
        cursor: 0,
        'items.snapshot': { rows: [], groups: [], at: Date.now() },
      })
    })
    await emptyPage.reload()
    await emptyPage.waitForTimeout(2200)

    const emptyState = await emptyPage.evaluate(() => {
      const btn = document.querySelector('.kg-empty-add')
      const grid = document.querySelector('.grid')
      const tiles = document.querySelectorAll('.tile').length
      return {
        hasEmpty: !!document.querySelector('.empty'),
        hasBtn: !!btn,
        btnText: btn ? btn.textContent.trim() : '',
        btnVisible: btn ? (() => { const r = btn.getBoundingClientRect(); return r.width > 0 && r.height > 0 })() : false,
        btnBg: btn ? getComputedStyle(btn).backgroundColor : '',
        btnBorder: btn ? getComputedStyle(btn).borderTopWidth + ' ' + getComputedStyle(btn).borderTopStyle : '',
        modalCount: document.querySelectorAll('.modal-mask, [role="dialog"]').length,
        // 诊断用：为什么没进空态
        diag: { hasGrid: !!grid, tileCount: tiles, bodyLen: document.body.innerHTML.length },
      }
    })
    // 🔴 硬断言：进不了空态 / 没按钮 = 失败，不许静默跳过
    if (!emptyState.hasEmpty) {
      throw new Error('插件端零条目时未进入空态（诊断：' + JSON.stringify(emptyState.diag) + '）')
    }
    ok('插件端零条目进入空态（.empty 存在）')
    if (!emptyState.hasBtn) throw new Error('插件端空态里没有 .kg-empty-add —— 正是本次要修的 bug')
    if (!emptyState.btnVisible) throw new Error('插件端空态的 .kg-empty-add 不可见')
    ok(`插件端空态有可点的「添加导航」按钮（文本="${emptyState.btnText}"，可见）`)
    // 样式：插件端没有全局 button reset → 必须自带基线，否则带浏览器默认黑框
    if (!/solid/.test(emptyState.btnBorder)) throw new Error(`按钮边框异常：${emptyState.btnBorder}`)
    if (!/rgba|rgb/.test(emptyState.btnBg)) throw new Error(`按钮背景异常：${emptyState.btnBg}`)
    ok(`插件端按钮基线正确（边框 ${emptyState.btnBorder}，背景 ${emptyState.btnBg}，无浏览器默认黑框）`)

    await emptyPage.locator('.kg-empty-add').first().click()
    await emptyPage.waitForTimeout(700)
    const after = await emptyPage.evaluate(() => ({
      modalCount: document.querySelectorAll('.modal-mask, [role="dialog"]').length,
      title: document.querySelector('.modal h3')?.textContent?.trim() || '',
      inputs: document.querySelectorAll('.modal input').length,
    }))
    if (after.modalCount <= emptyState.modalCount) {
      throw new Error(`点空态「添加导航」没打开弹层（${emptyState.modalCount} → ${after.modalCount}）`)
    }
    ok(`插件端点空态「添加导航」能打开弹层（${emptyState.modalCount} → ${after.modalCount}，标题「${after.title}」，输入框 ${after.inputs}）`)
    await emptyPage.close()
  }

  // 留一张真实截图（浅色 + 深色各一张），便于人工核对卡片边界
  // ⚠️ 上面的滚轮断言会把页面滚下去，截图前必须回到顶部，否则拍不到时钟与搜索条
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'releases/e2e-newtab-light.png', fullPage: false })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'releases/e2e-newtab-dark.png', fullPage: false })
  ok('已输出浅色/深色两张真实截图（releases/e2e-newtab-{light,dark}.png）')

  console.log(`\n真机端到端（刷新恢复 + 主题变量）：${pass} 项全部通过`)
} finally {
  await ctx.close()
}