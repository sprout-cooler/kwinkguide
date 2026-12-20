// KwinkGuide MV3 Service Worker：周期同步 + 按需同步 + 一键收藏
// sync.js 为原生 ESM（无打包依赖），MV3 type:module 下可直接 import。
// ⚠️ 路径必须与 build.mjs 的拷贝目标一致：dist/shared/（没有 src/ 层），
// 写成 ./src/shared/ 会导致 SW 注册失败（Status code: 3 = 脚本加载失败）。
import { syncNow, localUpsert, loadGroups, saveGroups, pickGroupIcon, migrateLegacyPullCursor } from './shared/sync.js'
import { startRealtime, stopRealtime } from './shared/ws.js'
// 右键「检查更新」：版本比较与网络降级都在 shared/update-check.js 里（与新标签页共用同一套规则）
import { runUpdateCheck } from './shared/update-check.js'

const ALARM = 'kwinkguide-sync'

// 一次性迁移：v0.4.16 修复拉取字段名大小写后，游标已被旧版推进的存量安装需重置补拉。
// 迁移成功（确实重置了游标）时立即补一次同步。
migrateLegacyPullCursor()
  .then((reset) => { if (reset) return syncNow().catch(() => {}) })
  .catch(() => {})

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
  // 右键菜单：页面内「收藏到 KwinkGuide」+ 扩展图标「添加当前网址」两项
  //   · 一键收藏：直接写入默认分类（group_id 空）并触发同步，无弹窗
  //   · 手动收藏：打开新标签页的编辑弹窗，预填当前页标题/地址/图标
  // 先 removeAll：扩展更新时 onInstalled 会重跑，同名 id 重复创建会直接报错。
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'kwinkguide-collect',
      title: '收藏到 KwinkGuide',
      contexts: ['page', 'image', 'link', 'selection'],
    })
    chrome.contextMenus.create({
      id: 'kwinkguide-add',
      title: '添加当前网址',
      contexts: ['action'],
    })
    chrome.contextMenus.create({
      id: 'kwinkguide-add-quick',
      parentId: 'kwinkguide-add',
      title: '一键收藏（默认分类）',
      contexts: ['action'],
    })
    chrome.contextMenus.create({
      id: 'kwinkguide-add-edit',
      parentId: 'kwinkguide-add',
      title: '手动收藏（编辑信息）',
      contexts: ['action'],
    })
    // 扩展图标右键「检查更新」：只放在图标菜单里，页面右键菜单不再往里塞条目
    chrome.contextMenus.create({
      id: 'kwinkguide-update',
      title: '检查更新',
      contexts: ['action'],
    })
  })
  startRealtime()
})
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
  startRealtime()
})
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) syncNow().catch(() => {})
})

// 页面（新标签页/设置页）写入本地库后触发即时同步
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false

  if (msg.type === 'sync' || msg.type === 'kw-sync-refresh') {
    syncNow()
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }))
    return true // 异步 sendResponse
  }

  // 授权/重新解析成功后重启实时通道：换令牌、换直连地址后旧连接要立刻作废重连
  if (msg.type === 'kw-realtime-start') {
    try { startRealtime() } catch { /* ignore */ }
    sendResponse({ ok: true })
    return true
  }

  if (msg.type === 'kw-groups') {
    loadGroups()
      .then((groups) => sendResponse(groups.map((g) => ({ id: g.id, name: g.name, icon: g.icon }))))
      .catch(() => sendResponse([]))
    return true
  }

  // 网页内收藏浮层（content script）新建分类：与侧栏/弹窗同一条路径（nav.groups + saveGroups）
  if (msg.type === 'kw-add-group') {
    const name = String(msg.name || '').trim()
    if (!name) { sendResponse(null); return false }
    loadGroups()
      .then(async (list) => {
        const g = { id: crypto.randomUUID(), name, icon: pickGroupIcon() }
        await saveGroups([...list, g])
        sendResponse(g)
      })
      .catch(() => sendResponse(null))
    return true
  }

  if (msg.type === 'kw-quick-add') {
    const p = msg.payload || {}
    if (!p.title || !p.url) { sendResponse({ ok: false, error: '标题与地址必填' }); return false }
    localUpsert({
      title: String(p.title).slice(0, 120),
      url: String(p.url).slice(0, 500),
      icon: p.icon || '',
      group_id: p.group_id || '',
    })
      .then(() => { syncNow().catch(() => {}); sendResponse({ ok: true }) })
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }))
    return true
  }
  return false
})

// ---- 扩展图标右键「添加当前网址」 ----
// activeTab 已随「点击扩展」临时授权当前标签页，可直接读 tab.title / tab.url；
// 个别场景拿不到 tab 时再查一次当前窗口的活动标签兜底。
function resolveTab(tab) {
  if (tab && tab.url) return Promise.resolve(tab)
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (list) => resolve(list && list[0] ? list[0] : null))
    } catch {
      resolve(null)
    }
  })
}

// 图标：优先用浏览器给的 favIconUrl（data:/https 均可）；否则回落站点 /favicon.ico
function iconOf(tab, url) {
  if (tab && tab.favIconUrl) return String(tab.favIconUrl).slice(0, 500)
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin + '/favicon.ico'
  } catch { /* 非法地址忽略 */ }
  return ''
}

// 一键收藏后的轻反馈：扩展图标角标闪 1.8 秒（无需 notifications 权限）
function flashBadge(ok) {
  try {
    const api = globalThis.browser ?? chrome
    const action = api.action || api.browserAction
    if (!action || !action.setBadgeText) return
    action.setBadgeBackgroundColor({ color: ok ? '#2fa96e' : '#e5484d' })
    action.setBadgeText({ text: ok ? '✓' : '!' })
    setTimeout(() => {
      try { action.setBadgeText({ text: '' }) } catch { /* ignore */ }
    }, 1800)
  } catch { /* ignore */ }
}

// 一键收藏：与页面浮层共用 localUpsert（内部已含 dirty 标记、快照与同步触发），
// 默认分类 = group_id 空，与设置页/浮层里「默认」选项同一语义。
async function quickCollect(tab) {
  const url = String((tab && tab.url) || '').trim().slice(0, 500)
  if (!/^https?:\/\//i.test(url)) return false
  const title = String((tab && tab.title) || '').trim().slice(0, 120) || url
  await localUpsert({ title, url, icon: iconOf(tab, url), group_id: '' })
  return true
}

// 手动收藏：在**当前页之上**弹一个独立小窗口（chrome.windows.create，不新开标签页），
// 带查询参数预填编辑弹窗；保存/取消后由页面自行关窗，不污染标签页、不留查询串。
function openCollectEditor(tab) {
  const q = new URLSearchParams()
  q.set('add', '1')
  q.set('popup', '1')
  const title = String((tab && tab.title) || '').trim()
  const url = String((tab && tab.url) || '').trim()
  if (title) q.set('title', title.slice(0, 120))
  if (url) q.set('url', url.slice(0, 500))
  const icon = iconOf(tab, url)
  if (icon) q.set('icon', icon)
  const page = chrome.runtime.getURL('newtab.html') + '?' + q.toString()
  try {
    chrome.windows.create({ url: page, type: 'popup', width: 560, height: 720, focused: true }, (win) => {
      // 极端环境（无窗口权限/被策略拦）降级为新标签页，保证功能不丢
      if (chrome.runtime.lastError || !win) chrome.tabs.create({ url: page })
    })
  } catch {
    chrome.tabs.create({ url: page })
  }
}

// 右键菜单 → 注入收藏浮层（activeTab 临时授权，无需 <all_urls> 常驻权限）
chrome.contextMenus?.onClicked.addListener(async (info, tab) => {
  const id = info.menuItemId
  // 扩展图标菜单：检查更新（结果在扩展内小窗口展示，网络异常也有降级页面）
  if (id === 'kwinkguide-update') {
    await runUpdateCheck().catch(() => {})
    return
  }
  // 扩展图标菜单：一键收藏 / 手动收藏
  if (id === 'kwinkguide-add-quick' || id === 'kwinkguide-add-edit') {
    const t = await resolveTab(tab)
    if (!t) return
    if (id === 'kwinkguide-add-quick') {
      const ok = await quickCollect(t).catch(() => false)
      flashBadge(ok)
    } else {
      openCollectEditor(t)
    }
    return
  }
  if (id !== 'kwinkguide-collect' || !tab || tab.id == null) return
  const api = globalThis.browser ?? chrome
  if (!api.scripting || !api.scripting.executeScript) {
    // Firefox 等无 scripting 的环境：降级打开设置页
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })
    return
  }
  api.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content/collect.js'],
  }).catch(() => {
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })
  })
})
