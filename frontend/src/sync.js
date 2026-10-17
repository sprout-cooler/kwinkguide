// Web 端（NAS 页面）同步引擎——与插件端 extension/src/shared/sync.js 同一套协议。
//
// 背景（2026-10-17 审计修复）：Web 端此前只有「全量读 /api/items + 立即写」，
// 没有按 seq 游标的增量拉取，也没有 tombstone 概念 → 插件删/改的条目在 Web 端
// 不刷新就看不到，删除更是永久看不到；更糟的是 Web 端拿陈旧 rev 去推送，会把
// 已被删除的条目"写活"（复活）。本文件把 Web 端也变成合格的增量副本。
//
// 协议（与服务端一致）：
//   PULL  GET /api/changes?cursor=&limit=200 → {changes[], nextCursor, maxSeq, hasMore}
//         · 按 seq 游标拉增量（禁止按 updatedAt 过滤）
//         · upsert 携带完整条目（含 deleted 态）；delete 为 tombstone
//         · maxSeq < cursor → 服务端数据被重建/回滚 → 重置游标补拉
//   PUSH  写操作仍走 POST /api/changes（api.js pushUpsert/pushDelete），
//         冲突时先拉增量再用最新 rev 重试一次，不静默丢用户的点击。
//
// ⚠️ describeSyncResult 的文案必须与插件端保持一致（两端体验一致）。

import { api } from './api.js'

const CURSOR_KEY = 'kwinkguide.cursor'
let cursor = Number(localStorage.getItem(CURSOR_KEY) || 0) || 0

// change 应用器由 App.vue 注入（它拥有 items 列表）
let applier = null
export function setChangeApplier(fn) { applier = fn }

export function syncCursor() { return cursor }
export function setSyncCursor(n) {
  cursor = n || 0
  try { localStorage.setItem(CURSOR_KEY, String(cursor)) } catch { /* ignore */ }
}
// 全量加载后调用：把游标直接推到服务端当前最大 seq，之后只拉更新的变更
export function initCursorFrom(maxSeq) { if (maxSeq) setSyncCursor(maxSeq) }
export function resetSyncCursor() { setSyncCursor(0) }

/** 拉取增量并应用到本地列表。返回 {applied}。 */
export async function pullChanges() {
  if (!applier) return { applied: 0 }
  let applied = 0
  let resetDone = false
  for (let i = 0; i < 50; i++) {
    const d = await api.changes(cursor, 200)
    for (const c of d.changes || []) {
      applier(c)
      applied++
    }
    setSyncCursor(d.nextCursor)
    if (!d.hasMore) {
      // 服务端 op_log 被重建/回滚（数据库重置、导入旧备份）：游标超前 →
      // 之后所有增量都拉不到。重置为 0 补拉一次（按 rev 覆盖，幂等）。
      if (!resetDone && typeof d.maxSeq === 'number' && d.maxSeq > 0 && d.maxSeq < cursor) {
        console.log('[kwinkguide:web-pull] 服务端数据已回滚(maxSeq=%s < cursor=%s)，重置游标补拉', d.maxSeq, cursor)
        setSyncCursor(0)
        resetDone = true
        continue
      }
      break
    }
  }
  return { applied }
}

/**
 * 手动「同步刷新」：拉增量（条目）+ 由调用方刷新设置项。
 * 与插件端同一套措辞/状态；单飞由调用方（按钮禁用态）与 syncFlight 共同保证。
 */
let flight = null
export async function syncRefresh() {
  if (flight) return flight
  flight = (async () => {
    const started = Date.now()
    let pull = null
    let fatal = ''
    try {
      pull = await pullChanges()
    } catch (e) {
      fatal = e && e.message ? e.message : String(e)
    }
    return {
      ok: !fatal,
      error: fatal,
      pull: pull || { error: fatal },
      ms: Date.now() - started,
    }
  })()
  const p = flight
  return p.finally(() => { if (flight === p) flight = null })
}

// 同步结果的统一文案：与插件端 describeSyncResult 保持逐字一致。
export function describeSyncResult(r) {
  if (!r) return '同步失败：无结果'
  if (!r.ok) return '同步失败：' + (r.error || '未知错误')
  const parts = []
  const pulled = r.pull && !r.pull.error ? (r.pull.applied || 0) : null
  const pushed = r.push && !r.push.error ? (r.push.pushed || 0) : null
  if (pulled !== null) parts.push(`拉取 ${pulled} 条`)
  if (pushed !== null) parts.push(`推送 ${pushed} 条`)
  if (!parts.length) return '已是最新（无变更）'
  if (pulled === 0 && (pushed === null || pushed === 0)) return '已是最新（无变更）'
  let msg = `已同步：${parts.join(' · ')}`
  if (r.conflicts) msg += `（${r.conflicts} 条冲突已保留副本，以 NAS 为准）`
  return msg
}
