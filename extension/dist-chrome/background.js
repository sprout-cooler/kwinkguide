// KwinkGuide MV3 Service Worker：周期同步 + 按需同步
// sync.js 为原生 ESM（无打包依赖），MV3 type:module 下可直接 import。
import { syncNow } from './src/shared/sync.js'

const ALARM = 'kwinkguide-sync'

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
})
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 5 })
})
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) syncNow().catch(() => {})
})

// 页面（新标签页/设置页）写入本地库后触发即时同步
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'sync') {
    syncNow()
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }))
    return true // 异步 sendResponse
  }
  return false
})
