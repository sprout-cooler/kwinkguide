// KwinkGuide MV3 Service Worker：周期同步 + 按需同步 + 一键收藏
// sync.js 为原生 ESM（无打包依赖），MV3 type:module 下可直接 import。
// ⚠️ 路径必须与 build.mjs 的拷贝目标一致：dist/shared/（没有 src/ 层），
// 写成 ./src/shared/ 会导致 SW 注册失败（Status code: 3 = 脚本加载失败）。
import { syncNow, localUpsert, loadGroups, migrateLegacyPullCursor } from './shared/sync.js'
import { startRealtime, stopRealtime } from './shared/ws.js'

const ALARM = 'kwinkguide-sync'

// 一次性迁移：v0.4.16 修复拉取字段名大小写后，游标已被旧版推进的存量安装需重置补拉。
// 迁移成功（确实重置了游标）时立即补一次同步。
migrateLegacyPullCursor()
  .then((reset) => { if (reset) return syncNow().catch(() => {}) })
  .catch(() => {})

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
  // 右键菜单：一键收藏当前页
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

// 右键菜单 → 注入收藏浮层（activeTab 临时授权，无需 <all_urls> 常驻权限）
chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'kwinkguide-collect' || !tab || tab.id == null) return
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
