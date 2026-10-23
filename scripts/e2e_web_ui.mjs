#!/usr/bin/env node
// Web 端（NAS 导航/管理页）UI 验收：起本地服务 → 真实浏览器打开 → 断言新设计要点 → 出深浅色截图。
// 运行：
//   1) 先起服务：cd app/server && go build -o kg.exe . && GATEWAY_PREFIX=/app/kwinkguide DEV_PORT=8099 DATA_DIR=<dir> ./kg.exe
//   2) PLAYWRIGHT_MODULE=file:///<playwright>/index.js node scripts/e2e_web_ui.mjs [baseUrl]
// 默认 baseUrl = http://127.0.0.1:8099/app/kwinkguide
//
// 说明：Web 端有「只读分享」能力，这里不做授权，直接看未登录/空态下的布局与设计体系是否成立。

import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

let chromium
try {
  const mod = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
  chromium = mod.chromium || (mod.default && mod.default.chromium)
} catch {
  console.error('❌ 未找到 playwright，请设置 PLAYWRIGHT_MODULE 环境变量')
  process.exit(2)
}
function findChromium() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH
  const root = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'ms-playwright'))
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
if (!executablePath) { console.error('❌ 未找到缓存的 Chromium，请设置 CHROMIUM_PATH'); process.exit(2) }

// 默认走本地静态服务（python -m http.server 指向 app/www）。
// 这样不依赖 Go 二进制——本地构建产物常被安全软件短暂锁定，跑不起来。
// 代价是没有后端，页面处于"未连接 NAS"状态，正好用于校验布局与设计体系。
const BASE = process.argv[2] || 'http://127.0.0.1:8098'
let pass = 0
const ok = (m) => { console.log('✅ ' + m); pass++ }
const fail = (m) => { console.error('❌ ' + m); process.exit(1) }

// ⚠️ mkdirSync 返回 undefined（不是路径），必须先取路径再建目录
const userDataDir = path.join(tmpdir(), 'kg-web-')
mkdirSync(userDataDir, { recursive: true })
const ctx = await chromium.launchPersistentContext(userDataDir, {
  headless: true,
  executablePath,
  viewport: { width: 1440, height: 900 },
  args: ['--no-sandbox', '--no-first-run'],
})
try {
  const page = await ctx.newPage()

  // ---- 用路由拦截提供样例数据：本地只有静态页面、没有后端，
  // 不 mock 就只能看到空态，验证不了磁贴区与卡片区。----
  // ⚠️ Playwright 的路由匹配是「后注册优先」，所以兜底必须**最先**注册，
  //    否则它会盖掉后面所有具体 mock（曾因此只看到空页面）。
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
  const items = [
    { id: 'w1', type: 'link', title: 'GitHub', url: 'https://github.com', icon: '', lan_url: '', wan_url: '', group_id: '', pos: 1, rev: 1, updated_at: '', deleted: 0, container_id: '' },
    { id: 'w2', type: 'link', title: '少数派', url: 'https://sspai.com', icon: '', lan_url: '', wan_url: '', group_id: '', pos: 2, rev: 1, updated_at: '', deleted: 0, container_id: '' },
    { id: 'w3', type: 'container', title: 'Jellyfin', url: 'http://192.168.1.10:8096', icon: '', lan_url: '', wan_url: '', group_id: '', pos: 3, rev: 1, updated_at: '', deleted: 0, container_id: 'jellyfin' },
    { id: 'w4', type: 'container', title: 'qBittorrent', url: 'http://192.168.1.10:8080', icon: '', lan_url: '', wan_url: '', group_id: '', pos: 4, rev: 1, updated_at: '', deleted: 0, container_id: 'qbittorrent' },
    { id: 'w5', type: 'link', title: 'V2EX', url: 'https://v2ex.com', icon: '', lan_url: '', wan_url: '', group_id: '', pos: 5, rev: 1, updated_at: '', deleted: 0, container_id: '' },
  ]
  await page.route('**/api/items', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, max_seq: 5 }) }))
  // Dock 设置：默认跑"自动模式"（空 = 收录全部容器），需要验证自定义模式时用环境变量注入
  const SETTINGS = {
    dockItems: process.env.E2E_DOCK_ITEMS || '',
    dockMax: process.env.E2E_DOCK_MAX || '',
    gap: process.env.E2E_DOCK_GAP || '',
    radius: process.env.E2E_DOCK_RADIUS || '',
    opacity: process.env.E2E_DOCK_OPACITY || '',
    position: process.env.E2E_DOCK_POSITION || '',
    align: process.env.E2E_DOCK_ALIGN || '',
    offset: process.env.E2E_DOCK_OFFSET || '',
  }
  await page.route('**/api/settings?key=nav.groups**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: JSON.stringify([{ id: 'g1', name: '常用', icon: '⭐️' }, { id: 'g2', name: '开发', icon: '🧩' }]), rev: 1 }) }))
  await page.route('**/api/settings?key=**', (r) => {
    // Dock 管理断言需要能注入 dock.items / dock.max；其余设置项一律返回空
    const u = r.request().url()
    if (/key=dock\.items/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.dockItems, rev: 1 }) })
    if (/key=dock\.max/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.dockMax, rev: 1 }) })
    if (/key=dock\.gap/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.gap, rev: 1 }) })
    if (/key=dock\.radius/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.radius, rev: 1 }) })
    if (/key=dock\.opacity/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.opacity, rev: 1 }) })
    if (/key=dock\.position/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.position, rev: 1 }) })
    if (/key=dock\.align/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.align, rev: 1 }) })
    if (/key=dock\.offset/.test(u)) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: SETTINGS.offset, rev: 1 }) })
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: '', rev: 1 }) })
  })
  await page.route('**/api/system', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cpuPercent: 18.4, memUsedMb: 5120, memTotalMb: 16384, memPercent: 31.3, load1: 0.62, load5: 0.55, uptimeSec: 372000, containers: { running: 6, total: 8 }, sampledAt: new Date().toISOString(), ok: true }) }))
  await page.route('**/api/hot', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sources: [{ key: 'baidu', name: '百度热搜', items: Array.from({ length: 8 }, (_, i) => ({ rank: i + 1, title: '示例热点标题 ' + (i + 1), url: 'https://example.com/' + (i + 1), hot: String(100000 - i * 1000) })) }], fetchedAt: new Date().toISOString(), ageSec: 120, stale: false, ttlSec: 1800, empty: false }) }))
  // 容器可用性由测试参数控制：'yes' 正常 / 'no' 模拟 Docker 不可用（socket 无权限等）
  const dockerUp = (process.env.E2E_DOCKER || 'yes') === 'yes'
  const DOCKER_LIST = [
    { id: 'aaaaaaaaaaaabbbb', shortId: 'aaaaaaaaaaa', name: 'jellyfin', image: 'jellyfin/jellyfin:10', state: 'running', status: 'Up 2 days', health: 'healthy', compose: 'media', created: 1700000000, ports: [{ ip: '0.0.0.0', private_port: 8096, public_port: 8096, type: 'tcp' }], adopted: true },
    { id: 'ccccccccccccdddd', shortId: 'cccccccccccc', name: 'qbittorrent', image: 'linuxserver/qbittorrent', state: 'exited', status: 'Exited (0) 1 hour ago', health: '', compose: 'media', created: 1700000500, ports: [{ ip: '0.0.0.0', private_port: 8080, public_port: 8080, type: 'tcp' }], adopted: false },
    { id: 'eeeeeeeeffffgggg', shortId: 'eeeeeeeeffff', name: 'uptime-kuma', image: 'louislam/uptime-kuma', state: 'running', status: 'Up 5 minutes', health: 'unhealthy', compose: 'monitor', created: 1700000900, ports: [], adopted: false },
  ]
  await page.route('**/api/containers', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(dockerUp ? { containers: DOCKER_LIST, available: true } : { containers: [], available: false, reason: 'docker.sock 权限不足' }),
  }))
  await page.route('**/api/docker/stats', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available: true, total: 3, running: 2, stopped: 1, unhealthy: 1 }) }))
  await page.route('**/api/docker/batch', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ id: 'x', ok: true }], ok: 1, total: 1 }) }))
  await page.route('**/api/docker/adopt/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, removed: 1 }) }))
  await page.route('**/api/devices', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ devices: [
      { device_id: 'e2e-device-0001', name: 'Chrome · 测试机', last_seen: new Date().toISOString(), current: true },
      { device_id: 'e2e-device-0002', name: 'Firefox · 备用机', last_seen: new Date().toISOString(), current: false },
    ] }),
  }))
  await page.route('**/api/owners', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ owners: [{ owner: 'local', isSelf: true, items: 5, devices: 1, shares: 0 }], self: 'local', admin: false }) }))
  // 授权链路：Web 端挂载时先 ensureAuth，失败就不会去取条目（必须 mock）
  await page.route('**/api/pair/start', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: '123456', expires: 600 }) }))
  await page.route('**/api/pair', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'e2e-token', owner: 'local' }) }))
  await page.route('**/api/health', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', service: 'kwinkguide', version: '0.5.27', device_port: 39232, device_base: 'http://127.0.0.1:39232' }) }))
  await page.route('**/api/changes**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ changes: [], nextCursor: 5, hasMore: false, maxSeq: 5 }) }))
  page.on('pageerror', (e) => console.log('  [页面异常] ' + String(e.stack || e).slice(0, 400)))
  page.on('console', (m) => { if (m.type() === 'error') console.log('  [页面] ' + m.text().slice(0, 200)) })

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3000)

  const ui = await page.evaluate(() => {
    const q = (s) => document.querySelector(s)
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const panel = cs(q('.tiles-panel'))
    const card = cs(q('.widget'))
    const clock = q('.clock-time')
    return {
      hasHero: !!q('.hero'),
      hasTopActions: !!q('.top-actions'),
      clockSize: clock ? cs(clock).fontSize : '',
      clockNumeric: clock ? cs(clock).fontVariantNumeric : '',
      panelBg: panel ? panel.backgroundColor : '',
      panelBlur: panel ? (panel.backdropFilter || panel.webkitBackdropFilter || '') : '',
      cardBorder: card ? card.borderTopWidth + ' ' + card.borderTopColor : '',
      sidebar: !!q('.sidebar'),
      sidebarAria: q('.sidebar') ? q('.sidebar').getAttribute('aria-label') : '',
      srOnly: !!q('.sr-only'),
      searchLabel: !!document.querySelector('label[for="kg-search"]'),
      gradients: [...document.querySelectorAll('.ghost-btn, .logo, .search-btn')]
        .map((n) => cs(n).backgroundImage).filter((v) => v && v.includes('gradient')).length,
      accentArea: (() => {
        const all = document.querySelectorAll('*').length
        const acc = [...document.querySelectorAll('.ghost-btn,.search-btn,.logo,.search-engine,.side-item.active')]
          .filter((n) => { const c = cs(n); return c && (c.backgroundColor.includes('59, 111, 224') || c.backgroundColor.includes('91, 143, 235')) }).length
        return all ? +(acc / all * 100).toFixed(1) : 0
      })(),
    }
  })

  // 调试信息：断言失败时把页面结构一并打出来，避免"猜"
  const probe = await page.evaluate(() => ({
    appHtmlLen: document.querySelector('#app')?.innerHTML.length || 0,
    mainArea: !!document.querySelector('.main-area'),
    grid: !!document.querySelector('.grid'),
    tilesPanel: !!document.querySelector('.tiles-panel'),
    empty: !!document.querySelector('.empty'),
    hint: !!document.querySelector('.hint'),
    text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 120),
    authKeys: Object.keys(localStorage).filter((k) => /kwink|auth/i.test(k)),
  }))
  if (!ui.hasHero) fail('未渲染 .hero 主角区（时钟 + 搜索）；页面结构=' + JSON.stringify(probe))
  ok('顶栏重排：主角区（时钟 + 搜索）与次级操作分离')
  if (!ui.hasTopActions) fail('未渲染次级操作区')
  if (parseFloat(ui.clockSize) < 22) fail('时钟未成为视觉主角：' + ui.clockSize)
  if (!/tabular-nums/.test(ui.clockNumeric)) fail('时钟数字未使用等宽数字（刷新会跳动）：' + ui.clockNumeric)
  ok(`时钟成为主角（${ui.clockSize}，tabular-nums 等宽）`)

  const m = /rgba?\(([^)]+)\)/.exec(ui.panelBg || '')
  const alpha = m ? parseFloat(m[1].split(',')[3] ?? '1') : 1
  if (!(alpha < 1)) fail('磁贴面板不是半透明（玻璃未生效）：' + ui.panelBg + '；页面结构=' + JSON.stringify(probe))
  ok(`透明玻璃生效（面板 ${ui.panelBg}；模糊 ${ui.panelBlur || '环境不支持，已退化为半透明'}）`)
  if (!/^1px /.test(ui.cardBorder || '')) fail('卡片缺少描边：' + ui.cardBorder)
  ok(`卡片描边生效（${ui.cardBorder.trim()}）`)

  if (!ui.sidebar || !ui.sidebarAria) fail('侧边菜单栏缺失或缺少无障碍标注')
  ok(`侧边菜单栏保留且有无障碍标注（aria-label="${ui.sidebarAria}"）`)
  if (!ui.srOnly || !ui.searchLabel) fail('缺少视觉隐藏标签 / 搜索框 label')
  ok('搜索框具备 label 与视觉隐藏类（screen reader 可读）')
  if (ui.gradients > 0) fail(`仍有 ${ui.gradients} 处渐变底，与克制基调冲突`)
  ok('已无蓝紫渐变底（强调色统一为单色主色）')
  if (ui.accentArea > 5) fail(`强调色面积 ${ui.accentArea}% 超过 5% 上限`)
  ok(`强调色面积克制（${ui.accentArea}%，上限 5%）`)

  // 深链：?settings=1 直接打开设置中心（插件「设置」按钮走的就是这条）
  const deepPage = await ctx.newPage()
  await deepPage.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
  await deepPage.goto(BASE + '/?settings=1&tab=devices', { waitUntil: 'domcontentloaded' })
  await deepPage.waitForTimeout(2000)
  const deep = await deepPage.evaluate(() => ({
    open: !!document.querySelector('.settings-page'),
    activeTab: (document.querySelector('.sp-tab.active') || {}).textContent || '',
  }))
  if (!deep.open) {
    console.error('❌ 深链 ?settings=1 未打开设置中心')
    process.exit(1)
  }
  if (!/设备/.test(deep.activeTab)) {
    console.error('❌ 深链指定 tab=devices 未生效，实际：' + deep.activeTab)
    process.exit(1)
  }
  ok('深链 ?settings=1&tab=devices 直接打开设置中心的「设备」页')
  await deepPage.close()

  // 设置中心：逐个标签必须能打开（用户反馈"除设备外都打不开"）
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ghost-btn')].find((b) => b.textContent.trim() === '设置')
    if (btn) btn.click()
  })
  await page.waitForTimeout(1200)
  const tabs = await page.evaluate(() => {
    const list = [...document.querySelectorAll('.sp-tab')]
    return { names: list.map((t) => t.textContent.trim()), count: list.length }
  })
  if (!tabs.count) { console.error('❌ 设置面板未打开'); process.exit(1) }
  ok(`设置面板已打开（${tabs.count} 个标签：${tabs.names.join(' / ')}）`)

  // 逐个点击，断言对应区块真的可见
  const tabCheck = await page.evaluate(async () => {
    const out = []
    const list = [...document.querySelectorAll('.sp-tab')]
    for (const t of list) {
      t.click()
      await new Promise((r) => setTimeout(r, 260))
      const secs = [...document.querySelectorAll('.settings-page section')]
      const visible = secs.filter((s) => s.offsetParent !== null && s.getBoundingClientRect().height > 0)
      out.push({ name: t.textContent.trim(), visible: visible.length, active: t.classList.contains('active') })
    }
    return out
  })
  const badTab = tabCheck.filter((t) => !t.active || t.visible === 0)
  if (badTab.length) {
    console.error('❌ 标签打不开：' + JSON.stringify(badTab))
    process.exit(1)
  }
  ok(`全部 ${tabCheck.length} 个标签均可打开（${tabCheck.map((t) => t.name).join('、')}）`)

  // 设备列表必须能渲染出已授权设备（mock 返回两台）
  const devInfo = await page.evaluate(async () => {
    const t = [...document.querySelectorAll('.sp-tab')].find((x) => x.textContent.includes('设备'))
    if (!t) return { found: false }
    t.click()
    await new Promise((r) => setTimeout(r, 600))
    return {
      found: true,
      rows: document.querySelectorAll('.dev-row').length,
      text: document.querySelector('.dev-list')?.innerText?.slice(0, 80) || '',
    }
  })
  if (!devInfo.found || devInfo.rows === 0) {
    console.error('❌ 设备列表未渲染：' + JSON.stringify(devInfo))
    process.exit(1)
  }
  ok(`设备列表正常渲染（${devInfo.rows} 行：${devInfo.text.replace(/\n/g, ' ').trim()}）`)

  // 关掉设置面板，继续后面的容器入口断言
  // 关闭设置中心（NAS 端关闭按钮文案是「← 返回主页」，别只匹配"关闭"）
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.sp-close, .settings-page button')]
      .find((b) => /返回主页|关闭|完成|取消/.test(b.textContent))
    if (btn) btn.click()
  })
  await page.waitForTimeout(600)

  // 容器入口：可用时显示按钮与 Dock，不可用时必须整体隐藏（不点了报空）
  const dockerUi = await page.evaluate(() => ({
    hasBtn: [...document.querySelectorAll('.top-actions button')].some((b) => b.textContent.trim() === '容器'),
    hasDock: !!document.querySelector('.dock'),
  }))
  if (process.env.E2E_DOCKER === 'no') {
    if (dockerUi.hasBtn || dockerUi.hasDock) {
      console.error('❌ Docker 不可用时容器入口仍显示：', JSON.stringify(dockerUi))
      process.exit(1)
    }
    ok('Docker 不可用：容器按钮与底部 Dock 均已隐藏')
  } else if (!dockerUi.hasBtn) {
    console.error('❌ Docker 可用但容器按钮未显示')
    process.exit(1)
  } else {
    ok(`Docker 可用：容器按钮${dockerUi.hasDock ? '与底部 Dock 均显示' : '已显示（Dock 未满足条件）'}`)
  }

  // ── Docker 容器管理面板（NAS 端专属）──
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ghost-btn')].find((b) => b.textContent.trim() === '容器')
    if (btn) btn.click()
  })
  await page.waitForTimeout(900)
  const dock = await page.evaluate(() => {
    const m = document.querySelector('.modal')
    if (!m) return null
    return {
      rows: m.querySelectorAll('.list .row').length,
      stats: (m.querySelector('.stats') || {}).innerText || '',
      hasSearch: !!m.querySelector('input[type="search"]'),
      filters: m.querySelectorAll('.toolbar select').length,
      batchBtns: [...m.querySelectorAll('.batch .mini')].map((b) => b.textContent.trim()),
      hasUnadopt: [...m.querySelectorAll('.btn')].some((b) => b.textContent.trim() === '取消收录'),
      hasPortLink: !!m.querySelector('.ports a'),
      hasCopy: [...m.querySelectorAll('.link')].some((b) => /复制/.test(b.textContent)),
      autoRefresh: [...m.querySelectorAll('.mini')].some((b) => /自动刷新/.test(b.textContent)),
    }
  })
  if (!dock) { console.error('❌ 容器管理面板未打开'); process.exit(1) }
  if (dock.rows !== 3) { console.error('❌ 容器列表行数不对：' + JSON.stringify(dock)); process.exit(1) }
  if (!dock.hasSearch || dock.filters < 2) { console.error('❌ 缺少搜索/筛选：' + JSON.stringify(dock)); process.exit(1) }
  if (!dock.batchBtns.some((t) => /批量停止/.test(t))) { console.error('❌ 缺少批量操作：' + JSON.stringify(dock)); process.exit(1) }
  if (!dock.hasUnadopt) { console.error('❌ 缺少「取消收录」：' + JSON.stringify(dock)); process.exit(1) }
  if (!dock.hasPortLink || !dock.hasCopy) { console.error('❌ 缺少端口直链/复制：' + JSON.stringify(dock)); process.exit(1) }
  if (!dock.autoRefresh) { console.error('❌ 缺少自动刷新：' + JSON.stringify(dock)); process.exit(1) }
  ok('容器管理面板：' + dock.rows + ' 个容器、搜索/筛选/排序、批量启停、收录与取消收录、端口直链、复制、自动刷新')

  // 面板截图（人工核对视觉）
  await page.screenshot({ path: 'releases/e2e-docker-panel.png' })
  ok('已产出容器面板截图（releases/e2e-docker-panel.png）')

  // 搜索过滤生效
  await page.fill('.modal input[type="search"]', 'jellyfin')
  await page.waitForTimeout(400)
  const filtered = await page.$$eval('.modal .list .row', (els) => els.length)
  if (filtered !== 1) { console.error('❌ 搜索过滤无效，结果 ' + filtered + ' 行'); process.exit(1) }
  ok('容器搜索过滤生效（jellyfin → 1 行）')

  // 状态筛选生效
  await page.fill('.modal input[type="search"]', '')
  await page.selectOption('.modal .toolbar select', 'stopped')
  await page.waitForTimeout(400)
  const stopped = await page.$$eval('.modal .list .row', (els) => els.length)
  if (stopped !== 1) { console.error('❌ 状态筛选无效，已停止应剩 1 行，实际 ' + stopped); process.exit(1) }
  ok('容器状态筛选生效（已停止 → 1 行）')

  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.modal .actions .btn')].find((x) => /关闭/.test(x.textContent))
    if (b) b.click()
  })
  await page.waitForTimeout(400)

  // ── 底部 Dock 管理（个人偏好，两端同步）──
  // 记录设置写入，才能验证"挑选/排序真的存回去了"而不只是界面变了
  await page.evaluate(() => {
    window.__dockWrites = []
    const orig = window.fetch
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || ''
      if (/api\/settings/.test(url) && init && init.method === 'PUT') {
        try { window.__dockWrites.push(JSON.parse(init.body)) } catch (e) { /* 忽略非 JSON */ }
      }
      return orig.apply(this, arguments)
    }
  })

  const dockDefault = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('.dock .dock-label')].map((e) => e.textContent.trim()),
    hasManage: !!document.querySelector('.dock .dock-manage'),
  }))
  if (!dockDefault.hasManage) { console.error('❌ Dock 上没有管理入口'); process.exit(1) }
  if (!dockDefault.labels.includes('Jellyfin') || !dockDefault.labels.includes('qBittorrent')) {
    console.error('❌ 默认模式应自动收录容器：' + JSON.stringify(dockDefault)); process.exit(1)
  }
  ok(`Dock 默认模式：自动收录容器（${dockDefault.labels.join('/')}）+ 管理入口`)

  await page.click('.dock .dock-manage')
  await page.waitForTimeout(500)
  const dlg = await page.evaluate(() => {
    const m = document.querySelector('.dock-dialog')
    if (!m) return null
    return {
      mode: (m.querySelector('.dock-mode') || {}).innerText || '',
      chips: [...m.querySelectorAll('.dock-chip')].map((c) => c.querySelector('.dock-chip-name').textContent.trim()),
      tagCount: m.querySelectorAll('.dock-chip .dock-chip-tag').length,
      autoCount: m.querySelectorAll('.dock-chip.auto').length,
      hasSearch: !!m.querySelector('.dock-search input[type="search"]'),
      hasMax: !!m.querySelector('.dock-max-input'),
      maxVal: (m.querySelector('.dock-max-input') || {}).value || '',
      hasReset: [...m.querySelectorAll('.btn')].some((b) => /恢复自动/.test(b.textContent)),
      isMask: (() => { const s = getComputedStyle(document.querySelector('.dock-mask')); return s.position })(),
    }
  })
  if (!dlg) { console.error('❌ Dock 管理浮层未打开'); process.exit(1) }
  if (!/自动收录全部容器/.test(dlg.mode)) { console.error('❌ 默认模式标识不对：' + dlg.mode); process.exit(1) }
  // 候选必须**同时含容器与普通导航**（2026-10-20 新增「添加现有导航」）：
  // 默认模式下的候选若只列容器，用户想加书签必须先乱挑一个容器解锁，看不到任何链接。
  if (!dlg.chips.includes('Jellyfin')) { console.error('❌ 候选缺容器：' + JSON.stringify(dlg.chips)); process.exit(1) }
  if (!dlg.chips.includes('GitHub')) { console.error('❌ 默认模式下应能直接看到普通导航项：' + JSON.stringify(dlg.chips)); process.exit(1) }
  // 类型标签：容器/链接要能区分
  if (!dlg.tagCount || dlg.tagCount !== dlg.chips.length) {
    console.error('❌ 候选缺少类型标签：' + JSON.stringify(dlg)); process.exit(1)
  }
  if (!dlg.hasSearch) { console.error('❌ 候选区缺检索框'); process.exit(1) }
  if (!dlg.hasMax) { console.error('❌ 缺数量上限输入：' + JSON.stringify(dlg)); process.exit(1) }
  if (!/恢复自动/.test(dlg.mode) && dlg.hasReset) { console.error('❌ 默认模式不该出现「恢复自动」'); process.exit(1) }
  if (dlg.isMask !== 'fixed') { console.error('❌ 遮罩必须是 fixed（悬浮不挤压页面）'); process.exit(1) }
  ok(`Dock 管理面板：数量上限（默认 ${dlg.maxVal}）+ 遮罩 ${dlg.isMask} + 检索框，候选含容器与普通导航（${dlg.chips.length} 项，均带类型标签）`)

  // 候选检索：按标题过滤
  await page.fill('.dock-search input[type="search"]', 'git')
  await page.waitForTimeout(300)
  const searched = await page.evaluate(() => ({
    chips: [...document.querySelectorAll('.dock-chip .dock-chip-name')].map((e) => e.textContent.trim()),
    counter: (document.querySelector('.dock-search .dim') || {}).textContent || '',
  }))
  if (searched.chips.length !== 1 || searched.chips[0] !== 'GitHub') {
    console.error('❌ 候选检索无效：' + JSON.stringify(searched)); process.exit(1)
  }
  ok('Dock 候选检索生效（git → 1 项，计数 ' + searched.counter.trim() + '）')

  // 按地址检索
  await page.fill('.dock-search input[type="search"]', 'v2ex.com')
  await page.waitForTimeout(300)
  const byUrl = await page.$$eval('.dock-chip .dock-chip-name', (els) => els.map((e) => e.textContent.trim()))
  if (byUrl.length !== 1 || byUrl[0] !== 'V2EX') {
    console.error('❌ 按地址检索无效：' + JSON.stringify(byUrl)); process.exit(1)
  }
  ok('Dock 候选支持按地址检索（v2ex.com → V2EX）')

  // 无结果时要有明确空态，不能是空白面板
  await page.fill('.dock-search input[type="search"]', 'zzz-not-exist')
  await page.waitForTimeout(300)
  const emptyState = await page.evaluate(() => {
    const m = document.querySelector('.dock-dialog')
    return (m ? m.innerText : '')
  })
  if (!/没有匹配/.test(emptyState)) { console.error('❌ 检索无结果时缺少空态提示'); process.exit(1) }
  ok('Dock 检索无结果时给出空态提示')

  await page.fill('.dock-search input[type="search"]', '')
  await page.waitForTimeout(300)

  // ── 外观参数：默认值的真实计算样式 ──
  // 不注入任何设置 → 应回落默认（间隙 12px / 圆角 16px / 透明度 0.8 / 底部居中）
  const lookDefault = await page.evaluate(() => {
    const w = document.querySelector('.dock-wrap')
    const d = document.querySelector('.dock')
    if (!w || !d) return null
    const cs = getComputedStyle(d)
    return {
      classes: w.className,
      gap: cs.gap,
      radius: cs.borderTopLeftRadius,
      bg: cs.backgroundColor,
      position: getComputedStyle(w).bottom,
    }
  })
  if (!lookDefault) { console.error('❌ Dock 元素不存在'); process.exit(1) }
  if (!/dock-pos-bottom/.test(lookDefault.classes)) { console.error('❌ 默认位置 class 缺失：' + lookDefault.classes); process.exit(1) }
  // 页面根必须用独立的 dock-page-pos-* 前缀：若它也带 dock-pos-*，
  // 整页会被 translateX(-50%) 平移出视口，页面内浮层全部点不到。
  const pageCls = await page.evaluate(() => (document.querySelector('.page') || {}).className || '')
  if (/dock-pos-/.test(pageCls)) { console.error('❌ 页面根混入了 Dock 定位 class：' + pageCls); process.exit(1) }
  if (!/dock-page-pos-/.test(pageCls)) { console.error('❌ 页面根缺少 dock-page-pos-*：' + pageCls); process.exit(1) }
  if (lookDefault.gap !== '12px') { console.error('❌ 默认间隙应为 12px：' + lookDefault.gap); process.exit(1) }
  if (lookDefault.radius !== '16px') { console.error('❌ 默认圆角应为 16px：' + lookDefault.radius); process.exit(1) }
  // 透明度 0.8 → rgba(255,255,255,0.8)（浅色主题本色为白）
  if (!/0\.8\)$|0\.80\)$/.test(lookDefault.bg)) { console.error('❌ 默认透明度应为 0.8：' + lookDefault.bg); process.exit(1) }
  ok(`Dock 外观默认值生效：间隙 ${lookDefault.gap}、圆角 ${lookDefault.radius}、背景 ${lookDefault.bg}、底部定位`)

  // 外观设置区必须在管理浮层里，且六个控件齐全
  const lookUi = await page.evaluate(() => {
    const m = document.querySelector('.dock-dialog')
    if (!m) return null
    const nums = [...m.querySelectorAll('.dock-num-input')].map((i) => ({
      min: i.getAttribute('min'), max: i.getAttribute('max'), value: i.value,
    }))
    const sels = [...m.querySelectorAll('.dock-sel-input')].map((s) => [...s.options].map((o) => o.value))
    return { nums, sels }
  })
  if (!lookUi) { console.error('❌ 管理浮层未打开'); process.exit(1) }
  if (lookUi.nums.length !== 4) { console.error('❌ 数值控件应有 4 个（间隙/圆角/透明度/偏移）：' + JSON.stringify(lookUi)); process.exit(1) }
  if (lookUi.sels.length !== 3) { console.error('❌ 下拉应有 3 个（位置/对齐/图标描边）：' + JSON.stringify(lookUi)); process.exit(1) }
  // 取值范围限制必须落到 DOM 上
  const gapInput = lookUi.nums[0]
  if (gapInput.min !== '0' || gapInput.max !== '32') { console.error('❌ 间隙取值范围不对：' + JSON.stringify(gapInput)); process.exit(1) }
  if (lookUi.sels[0].join(',') !== 'bottom,top,left,right') { console.error('❌ 位置枚举不对：' + lookUi.sels[0]); process.exit(1) }
  if (lookUi.sels[1].join(',') !== 'center,start,end') { console.error('❌ 对齐枚举不对：' + lookUi.sels[1]); process.exit(1) }
  if (lookUi.sels[2].join(',') !== 'none,soft,solid') { console.error('❌ 图标描边枚举不对：' + lookUi.sels[2]); process.exit(1) }
  ok('Dock 外观设置区：4 个数值控件（带 min/max 限制）+ 位置/对齐/图标描边三个下拉（枚举完整）')

  // 图标描边：三个档位的下拉 + 默认无描边（两端一致的基线）
  const iconStyleUi = await page.evaluate(() => {
    const sels = [...document.querySelectorAll('.dock-sel-input')]
    const styleSel = sels.find((s) => [...s.options].some((o) => o.value === 'soft'))
    const icon = document.querySelector('.dock-icon')
    const item = document.querySelector('.dock-item')
    const ic = icon ? getComputedStyle(icon) : null
    const it = item ? getComputedStyle(item) : null
    return {
      hasStyleSel: !!styleSel,
      options: styleSel ? [...styleSel.options].map((o) => o.value) : [],
      value: styleSel ? styleSel.value : null,
      iconBorder: ic ? ic.borderTopWidth + ' ' + ic.borderTopStyle : null,
      iconShadow: ic ? ic.boxShadow : null,
      // 条目按钮本身不能带浏览器默认边框/背景（插件端曾因缺全局 reset 而出现灰框）
      itemBorder: it ? it.borderTopWidth + ' ' + it.borderTopStyle : null,
      itemBg: it ? it.backgroundColor : null,
    }
  })
  if (!iconStyleUi.hasStyleSel) { console.error('❌ 缺「图标描边」下拉：' + JSON.stringify(iconStyleUi)); process.exit(1) }
  if (iconStyleUi.options.join(',') !== 'none,soft,solid') {
    console.error('❌ 图标描边枚举不对：' + JSON.stringify(iconStyleUi.options)); process.exit(1)
  }
  // 默认「无描边」→ 图标容器无边框无阴影
  if (!/^0px none/.test(iconStyleUi.iconBorder)) {
    console.error('❌ 默认图标应无描边：' + iconStyleUi.iconBorder); process.exit(1)
  }
  // 条目按钮不得带浏览器默认边框/背景（两端一致性的关键）
  if (!/^0px none/.test(iconStyleUi.itemBorder)) {
    console.error('❌ Dock 条目按钮带边框（应显式重置 button 样式）：' + iconStyleUi.itemBorder); process.exit(1)
  }
  if (iconStyleUi.itemBg !== 'rgba(0, 0, 0, 0)') {
    console.error('❌ Dock 条目按钮带背景：' + iconStyleUi.itemBg); process.exit(1)
  }
  ok('Dock 图标描边：默认无描边、条目按钮无浏览器默认边框/背景（两端一致基线）')

  // 切到「实描边」→ 图标容器应出现边框
  await page.selectOption('.dock-dialog .dock-sel-input >> nth=2', 'solid')
  await page.waitForTimeout(700)
  const solidIcon = await page.evaluate(() => {
    const ic = document.querySelector('.dock-icon')
    const c = ic ? getComputedStyle(ic) : null
    return { border: c ? c.borderTopWidth + ' ' + c.borderTopStyle : null, shadow: c ? c.boxShadow : null }
  })
  if (!/^1px solid/.test(solidIcon.border)) {
    console.error('❌ 切「实描边」后图标应出现 1px 实线边框：' + JSON.stringify(solidIcon)); process.exit(1)
  }
  ok('Dock 图标描边可切换为「实描边」（1px 实线 + 轻微阴影）')
  await page.selectOption('.dock-dialog .dock-sel-input >> nth=2', 'none')
  await page.waitForTimeout(500)

  // 改间隙 → 立即生效（不需要刷新）
  await page.evaluate(() => {
    const inp = document.querySelector('.dock-dialog .dock-num-input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inp, '24')
    inp.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.waitForTimeout(700)
  const afterGap = await page.evaluate(() => ({
    gap: getComputedStyle(document.querySelector('.dock')).gap,
    writes: (window.__dockWrites || []).map((w) => w.key + '=' + w.value),
  }))
  if (afterGap.gap !== '24px') { console.error('❌ 间隙修改未即时生效：' + afterGap.gap); process.exit(1) }
  if (!afterGap.writes.some((w) => w === 'dock.gap=24')) { console.error('❌ 间隙未写回 settings：' + JSON.stringify(afterGap.writes)); process.exit(1) }
  ok('Dock 间隙修改即时生效（24px）并写回 dock.gap')

  // 改位置为左侧 → class 与纵向排列都要变
  await page.selectOption('.dock-dialog .dock-sel-input', 'left')
  await page.waitForTimeout(700)
  const afterPos = await page.evaluate(() => {
    const w = document.querySelector('.dock-wrap')
    const d = document.querySelector('.dock')
    return {
      classes: w.className,
      flexDir: getComputedStyle(d).flexDirection,
      left: getComputedStyle(w).left,
      top: getComputedStyle(w).top,
      contentPadLeft: getComputedStyle(document.querySelector('.content')).paddingLeft,
    }
  })
  if (!/dock-pos-left/.test(afterPos.classes)) { console.error('❌ 位置 class 未切换：' + afterPos.classes); process.exit(1) }
  if (afterPos.flexDir !== 'column') { console.error('❌ 左侧位置应改为纵向排列：' + afterPos.flexDir); process.exit(1) }
  // 内容区必须为左侧 Dock 留出空间（此前写死底部 padding，移位后会遮挡）
  if (afterPos.contentPadLeft === '0px') { console.error('❌ 内容区未为左侧 Dock 预留空间'); process.exit(1) }
  ok('Dock 位置切到左侧：class 切换 + 纵向排列 + 内容区预留空间（' + afterPos.contentPadLeft + '）')

  // 复原为底部，避免影响后续截图
  await page.selectOption('.dock-dialog .dock-sel-input', 'bottom')
  await page.waitForTimeout(700)
  const restored = await page.evaluate(() => ({
    classes: document.querySelector('.dock-wrap').className,
    flexDir: getComputedStyle(document.querySelector('.dock')).flexDirection,
  }))
  if (!/dock-pos-bottom/.test(restored.classes) || restored.flexDir !== 'row') {
    console.error('❌ 位置未复原：' + JSON.stringify(restored)); process.exit(1)
  }
  ok('Dock 位置可复原为底部（横向排列）')

  // 从默认模式加入一个**普通导航**（GitHub）——这是本轮新增能力的核心场景。
  // 期望：原本自动收录的两个容器**必须保留**，新条目追加到末尾。
  // （若把 dock.items 直接写成 ["w1"]，Jellyfin/qBittorrent 会集体消失。）
  await page.evaluate(() => {
    const c = [...document.querySelectorAll('.dock-chip')].find((x) => /GitHub/.test(x.textContent))
    if (c) c.click()
  })
  await page.waitForTimeout(600)
  const afterAdd = await page.evaluate(() => ({
    mode: (document.querySelector('.dock-mode') || {}).innerText || '',
    rows: [...document.querySelectorAll('.dock-row .dock-row-name')].map((e) => e.textContent.trim()),
    writes: (window.__dockWrites || []).map((w) => w.key + '=' + w.value),
    labels: [...document.querySelectorAll('.dock .dock-label')].map((e) => e.textContent.trim()),
  }))
  if (!/自定义/.test(afterAdd.mode)) { console.error('❌ 加入后未切到自定义模式'); process.exit(1) }
  // 基底保留：两个原自动收录的容器都还在，且新加的 GitHub 也在
  for (const want of ['Jellyfin', 'qBittorrent', 'GitHub']) {
    if (!afterAdd.rows.includes(want)) {
      console.error('❌ 已选列表缺 ' + want + '：' + JSON.stringify(afterAdd.rows)); process.exit(1)
    }
  }
  const write = afterAdd.writes.find((w) => /dock\.items/.test(w)) || ''
  if (!/dock\.items=\["w3","w4","w1"\]/.test(write)) {
    console.error('❌ dock.items 应为「原容器基底 + 新增条目」：' + write); process.exit(1)
  }
  const shownNow = afterAdd.labels.filter((l) => l !== '管理')
  if (shownNow.length !== 3 || !shownNow.includes('GitHub') || !shownNow.includes('Jellyfin')) {
    console.error('❌ Dock 应显示基底容器 + 新增项：' + JSON.stringify(afterAdd.labels)); process.exit(1)
  }
  ok('Dock「添加现有导航」：默认模式下加入普通导航，' + write + '（原自动收录的容器一个没丢）')

  // 面板截图（人工核对视觉）
  await page.screenshot({ path: 'releases/e2e-dock-manage.png' })
  ok('已产出 Dock 管理面板截图（releases/e2e-dock-manage.png）')

  // 已添加边界：已选过的条目在候选区必须标 picked，且再点一次是**移除**而不是追加重复项
  const dupCheck = await page.evaluate(() => {
    const chip = [...document.querySelectorAll('.dock-chip')].find((x) => /GitHub/.test(x.textContent))
    const wasPicked = chip ? chip.classList.contains('picked') : false
    if (chip) chip.click()
    return { wasPicked }
  })
  await page.waitForTimeout(600)
  const afterUnpick = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.dock-row .dock-row-name')].map((e) => e.textContent.trim()),
    writes: (window.__dockWrites || []).map((w) => w.key + '=' + w.value),
  }))
  if (!dupCheck.wasPicked) { console.error('❌ 已添加的条目在候选区未标 picked'); process.exit(1) }
  if (afterUnpick.rows.includes('GitHub')) {
    console.error('❌ 再次点击应移除而非重复添加：' + JSON.stringify(afterUnpick.rows)); process.exit(1)
  }
  // 移除只影响该条目，两个容器基底必须还在
  for (const keep of ['Jellyfin', 'qBittorrent']) {
    if (!afterUnpick.rows.includes(keep)) {
      console.error('❌ 移除一个条目不应影响其他：' + JSON.stringify(afterUnpick.rows)); process.exit(1)
    }
  }
  ok('Dock 已添加/重复点击：标 picked，再点=移除且不影响其它条目')

  // 恢复自动 → 回到"全部容器"
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.dock-dialog .btn')].find((x) => /恢复自动/.test(x.textContent))
    if (b) b.click()
  })
  await page.waitForTimeout(600)
  const afterReset = await page.evaluate(() => ({
    mode: (document.querySelector('.dock-mode') || {}).innerText || '',
    labels: [...document.querySelectorAll('.dock .dock-label')].map((e) => e.textContent.trim()),
    maxValid: !document.querySelector('.dock-warn'),
  }))
  if (!/自动收录全部容器/.test(afterReset.mode)) { console.error('❌ 恢复自动失败：' + afterReset.mode); process.exit(1) }
  if (!afterReset.labels.includes('qBittorrent')) { console.error('❌ 恢复后应重新收录容器'); process.exit(1) }
  ok('Dock「恢复自动」可还原默认收录（挑乱了也能一键退回）')

  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.dock-dialog-foot .btn')].find((x) => /完成/.test(x.textContent))
    if (b) b.click()
  })
  await page.waitForTimeout(400)

  // ── 空分类「添加导航」入口（回归：2026-10-23 修复的真 bug）──
  // 症状：当前分类下无条目时点「添加条目」无响应。
  // 真因：「添加导航」磁贴只存在于 v-else 的 grid 分支，空态分支里根本没有它，
  //       空态只有一句"点「添加导航」新建"的提示文字 → 用户点不到任何东西。
  // 现在空态里有真正的按钮（.empty-add-btn），与网格磁贴走同一条 openAddItem 路径。
  //
  // ⚠️ 这里**必须真断言**，不能"没找到就跳过"—— 上一版就是这么写的，
  //    结果侧栏新建分类失败（window.prompt 未处理）却报"36 项全部通过"= 假通过。
  {
    // 新建分类走 window.prompt（Sidebar.vue 的 addGroup）→ 必须接住对话框
    const promptName = '空态回归用分类'
    let dialogSeen = false
    const onDialog = async (d) => {
      dialogSeen = true
      if (d.type() === 'prompt') await d.accept(promptName)
      else await d.accept()
    }
    page.on('dialog', onDialog)
    await page.locator('.side-add').first().click()
    await page.waitForTimeout(1200)
    page.off('dialog', onDialog)

    if (!dialogSeen) throw new Error('侧栏新建分类未弹出 prompt，无法构造空分类')

    // 选中刚建的分类（最后一个侧栏项，排除「全部」）
    const groupCount = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.side-item')]
      const last = items[items.length - 1]
      if (last) last.click()
      return items.length
    })
    await page.waitForTimeout(900)

    const emptyState = await page.evaluate(() => {
      const empty = document.querySelector('.empty')
      const btn = document.querySelector('.empty-add-btn')
      return {
        hasEmpty: !!empty,
        hasBtn: !!btn,
        btnText: btn ? btn.textContent.trim() : '',
        btnVisible: btn ? (() => { const r = btn.getBoundingClientRect(); return r.width > 0 && r.height > 0 })() : false,
        modalCount: document.querySelectorAll('[role="dialog"], .modal-mask, .modal, .item-modal').length,
        activeLabel: document.querySelector('.side-item.active')?.textContent?.trim() || '',
      }
    })
    // 🔴 硬断言：进不了空态就是失败，不许静默跳过
    if (!emptyState.hasEmpty) {
      throw new Error(`未能进入空态（侧栏 ${groupCount} 项，当前=${emptyState.activeLabel}）`)
    }
    ok(`空分类进入空态（侧栏 ${groupCount} 项，当前="${emptyState.activeLabel}"，.empty 存在）`)

    if (!emptyState.hasBtn) throw new Error('空态里没有 .empty-add-btn —— 这正是本次要修的 bug')
    if (!emptyState.btnVisible) throw new Error('空态的 .empty-add-btn 不可见')
    ok(`空态有可点的「添加导航」按钮（文本="${emptyState.btnText}"，可见）`)

    await page.locator('.empty-add-btn').first().click()
    await page.waitForTimeout(700)
    const after = await page.evaluate(() =>
      document.querySelectorAll('[role="dialog"], .modal-mask, .modal, .item-modal').length)
    if (after <= emptyState.modalCount) {
      throw new Error(`点空态「添加导航」没打开弹层（弹层数 ${emptyState.modalCount} → ${after}）`)
    }
    ok(`空态点「添加导航」能打开编辑弹层（弹层数 ${emptyState.modalCount} → ${after}）`)

    // 弹层里的字段是否可用（新增模式：标题/地址输入框存在且可编辑）
    const formReady = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('.modal input, .item-modal input, [role="dialog"] input')]
      // ItemModal 的 placeholder 是「例如：Jellyfin 影视」/「例如：192.168.1.10:8096…」
      const ph = inputs.map((i) => i.placeholder || '')
      return {
        count: inputs.length,
        hasTitle: ph.some((p) => /例如|标题|名称/.test(p)),
        hasUrl: ph.some((p) => /192\.168|http|地址/.test(p)),
      }
    })
    if (formReady.count === 0) throw new Error('弹层里没有任何输入框')
    if (!formReady.hasTitle) throw new Error('弹层里找不到标题输入框')
    ok(`弹层表单可用（输入框 ${formReady.count} 个，标题=${formReady.hasTitle}，地址=${formReady.hasUrl}）`)

    // 关掉弹层，别影响后续断言
    await page.evaluate(() => {
      const cancel = [...document.querySelectorAll('button')].find((b) => /取消/.test(b.textContent))
      if (cancel) cancel.click()
    })
    await page.waitForTimeout(300)
  }

  // 深浅两套主题各出一张真实截图
  await page.screenshot({ path: 'releases/e2e-web-light.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'releases/e2e-web-dark.png' })
  const darkVar = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--glass-bg').trim())
  ok(`深浅主题截图已产出（深色玻璃底 ${darkVar}）`)

  console.log(`\nWeb 端 UI 验收：${pass} 项全部通过`)
} finally {
  await ctx.close()
}