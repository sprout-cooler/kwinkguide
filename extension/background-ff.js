// Firefox 构建入口：MV3 event page 不支持 ES Module，
// 由 build.mjs 经 esbuild 打包为单文件 IIFE（内联 sync/db/uuid）。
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'sync') {
    syncNow()
      .then((r) => sendResponse({ ok: true, result: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }))
    return true
  }
  return false
})
