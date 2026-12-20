// Firefox 构建入口：MV3 event page 不支持 ES Module，
// 由 build.mjs 经 esbuild 打包为单文件 IIFE（内联 sync/db/uuid）。
import { syncNow, localUpsert, loadGroups, saveGroups, pickGroupIcon, migrateLegacyPullCursor } from './src/shared/sync.js'
import { startRealtime } from './src/shared/ws.js'
// 右键「检查更新」：与 Chrome 版共用同一份实现（版本比较 + 降级口径不分叉）
import { runUpdateCheck } from './src/shared/update-check.js'

const ALARM = 'kwinkguide-sync'

// 一次性迁移：v0.4.16 修复拉取字段名大小写后，游标已被旧版推进的存量安装需重置补拉。
migrateLegacyPullCursor()
  .then((reset) => { if (reset) return syncNow().catch(() => {}) })
  .catch(() => {})

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
  // 右键菜单：页面内「收藏到 KwinkGuide」+ 扩展图标「添加当前网址」两项
  // 先 removeAll：更新时 onInstalled 会重跑，同名 id 重复创建会报错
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
    // 扩展图标右键「检查更新」（与 Chrome 版同一入口、同一套结果页）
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false
  if (msg.type === 'sync' || msg.type === 'kw-sync-refresh') {
    syncNow()
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }))
    return true
  }
  // 授权/重新解析成功后重启实时通道（换令牌、换直连地址）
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
function iconOf(tab, url) {
  if (tab && tab.favIconUrl) return String(tab.favIconUrl).slice(0, 500)
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin + '/favicon.ico'
  } catch { /* 非法地址忽略 */ }
  return ''
}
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
// 一键收藏：与浮层共用 localUpsert（含 dirty 标记与同步触发）；默认分类 = group_id 空
async function quickCollect(tab) {
  const url = String((tab && tab.url) || '').trim().slice(0, 500)
  if (!/^https?:\/\//i.test(url)) return false
  const title = String((tab && tab.title) || '').trim().slice(0, 120) || url
  await localUpsert({ title, url, icon: iconOf(tab, url), group_id: '' })
  return true
}
// 手动收藏：当前页之上弹独立小窗口（popup），保存/取消后由页面自行关窗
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
      if (chrome.runtime.lastError || !win) chrome.tabs.create({ url: page })
    })
  } catch {
    chrome.tabs.create({ url: page })
  }
}

// Firefox 无 chrome.scripting 时降级打开设置页
const menus = globalThis.browser?.menus ?? chrome.contextMenus
const scripting = globalThis.browser?.scripting ?? chrome.scripting
menus?.onClicked.addListener(async (info, tab) => {
  const id = info.menuItemId
  if (id === 'kwinkguide-update') {
    await runUpdateCheck().catch(() => {})
    return
  }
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
  if (!scripting || !scripting.executeScript) {
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })
    return
  }
  scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content/collect.js'],
  }).catch(() => {
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })
  })
})
