// Firefox 构建入口：MV3 event page 不支持 ES Module，
// 由 build.mjs 经 esbuild 打包为单文件 IIFE（内联 sync/db/uuid）。
import { syncNow, localUpsert, loadGroups, migrateLegacyPullCursor } from './src/shared/sync.js'
import { startRealtime } from './src/shared/ws.js'

const ALARM = 'kwinkguide-sync'

// 一次性迁移：v0.4.16 修复拉取字段名大小写后，游标已被旧版推进的存量安装需重置补拉。
migrateLegacyPullCursor()
  .then((reset) => { if (reset) return syncNow().catch(() => {}) })
  .catch(() => {})

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
  chrome.contextMenus.create({
    id: 'kwinkguide-collect',
    title: '收藏到 KwinkGuide',
    contexts: ['page', 'image', 'link', 'selection'],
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

// Firefox 无 chrome.scripting 时降级打开设置页
const menus = globalThis.browser?.menus ?? chrome.contextMenus
const scripting = globalThis.browser?.scripting ?? chrome.scripting
menus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'kwinkguide-collect' || !tab || tab.id == null) return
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
