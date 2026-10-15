// 同步核心（SW 与扩展页面共用）：配对 / 拉取 / 推送 / 离线脏行重试。
// 通道与服务端 M1 完全一致：GET /api/changes 游标拉取、POST /api/changes 推送（LWW）。

import { uuidV7 } from './uuid.js'
import * as db from './db.js'

export const GATEWAY_PREFIX = '/app/kwinkguide'
export function nowISO() { return new Date().toISOString() }

export async function getConfig() {
  const { nasOrigin = '', auth = null, cursor = 0, lastSync = '' } =
    await chrome.storage.local.get(['nasOrigin', 'auth', 'cursor', 'lastSync'])
  return { nasOrigin, auth, cursor, lastSync }
}

function apiBase(origin) {
  return origin.replace(/\/+$/, '') + GATEWAY_PREFIX
}

async function req(path, opts = {}, retried = false) {
  const { nasOrigin, auth } = await getConfig()
  if (!nasOrigin || !auth || !auth.token) throw new Error('未配置 NAS 地址或尚未配对')
  const headers = { ...(opts.headers || {}) }
  headers.Authorization = 'Bearer ' + auth.token
  if (opts.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(apiBase(nasOrigin) + path, { ...opts, headers })
  if (res.status === 401 && !retried) throw new Error('令牌已失效，请在设置页重新配对')
  if (!res.ok) {
    let msg = 'HTTP ' + res.status
    try { const j = await res.json(); if (j.error) msg = j.error } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

// 配对：code 来自 Web 端「设置 → 生成配对码」
export async function pair(origin, code, name) {
  const r = await fetch(apiBase(origin) + '/api/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name: name || 'ext' }),
  })
  if (!r.ok) {
    let msg = '配对失败 ' + r.status
    try { const j = await r.json(); if (j.error) msg = j.error } catch { /* ignore */ }
    throw new Error(msg)
  }
  const data = await r.json()
  await chrome.storage.local.set({ nasOrigin: origin.replace(/\/+$/, ''), auth: data, cursor: 0 })
  return data
}

export async function unpair() {
  await chrome.storage.local.remove(['nasOrigin', 'auth', 'cursor', 'lastSync'])
}

export function isConfigured() {
  return getConfig().then((c) => !!(c.nasOrigin && c.auth))
}

// 动态申请 NAS 站点权限：Chrome 走 optional_host_permissions；
// Firefox MV3 的 host_permissions 本身即"可选"，同样用 permissions.request 授予。
export async function ensureOriginPermission(origin) {
  const u = new URL(origin).origin + '/*'
  const api = globalThis.browser ?? chrome
  const has = await api.permissions.contains({ origins: [u] })
  if (has) return true
  return api.permissions.request({ origins: [u] })
}

// ---- 拉取：按 seq 游标增量应用到本地库 ----
export async function pullNow() {
  const { auth } = await getConfig()
  if (!auth) return { skipped: 'unpaired' }
  let { cursor } = await getConfig()
  let applied = 0
  for (let i = 0; i < 50; i++) {
    const d = await req(`/api/changes?cursor=${cursor}&limit=200`)
    for (const c of d.changes || []) {
      const local = await db.getItem(c.id)
      if (local && local.dirty) continue // 本地未推送变更优先，随后 pushDirty 处理
      if (c.op === 'upsert' && c.Item) {
        const it = c.Item
        await db.putItem({
          id: it.ID, type: it.Type || 'link', title: it.Title || '', url: it.URL || '',
          lan_url: it.LanURL || '', wan_url: it.WanURL || '', icon: it.Icon || '',
          group_id: it.GroupID || '', pos: it.Pos || 0, container_id: it.ContainerID || '',
          rev: it.Rev || 0, updated_at: it.UpdatedAt || '', deleted: 0, dirty: 0,
        })
      } else if (c.op === 'delete') {
        await db.putItem({ id: c.id, deleted: 1, rev: c.Rev || 0, dirty: 0 })
      }
      applied++
    }
    cursor = d.nextCursor
    await chrome.storage.local.set({ cursor })
    if (!d.hasMore) break
  }
  return { applied }
}

// ---- 推送：把本地脏行（离线写入/本地修改）推给服务端 ----
export async function pushDirty() {
  const { auth } = await getConfig()
  if (!auth) return { skipped: 'unpaired' }
  const rows = await db.dirtyRows()
  if (!rows.length) return { pushed: 0 }
  const changes = rows.map((it) => {
    const rev = (it.rev || 0) + 1
    if (it.deleted) {
      return { id: it.id, op: 'delete', rev, updated_at: it.updated_at || nowISO(), origin: 'ext' }
    }
    return {
      id: it.id, op: 'upsert', rev, updated_at: nowISO(), origin: 'ext',
      item: {
        ID: it.id, Type: it.type || 'link', Title: it.title || '', URL: it.url || '',
        LanURL: it.lan_url || '', WanURL: it.wan_url || '', Icon: it.icon || '',
        GroupID: it.group_id || '', Pos: it.pos || 0, ContainerID: it.container_id || '',
        Payload: '{}',
      },
    }
  })
  const { results } = await req('/api/changes', { method: 'POST', body: JSON.stringify({ changes }) })
  let pushed = 0
  ;(results || []).forEach((r, i) => {
    const row = rows[i]
    if (r.status === 'applied' || r.status === 'ignored') {
      db.clearDirty(row.id, (row.rev || 0) + 1)
      pushed++
    } else if (r.status === 'conflict') {
      // 基础版策略：冲突放弃本地、以服务端为准（clearDirty 后下一轮 pull 覆盖）
      db.clearDirty(row.id)
    }
  })
  return { pushed, conflicts: (results || []).filter((r) => r.status === 'conflict').length }
}

// ---- 完整同步：先推脏行，再拉增量 ----
export async function syncNow() {
  let push
  try { push = await pushDirty() } catch (e) { push = { error: String(e && e.message || e) } }
  let pull
  try { pull = await pullNow() } catch (e) { pull = { error: String(e && e.message || e) } }
  const lastSync = nowISO()
  await chrome.storage.local.set({ lastSync })
  return { push, pull, lastSync }
}

// ---- 本地写操作（离线优先）：写库置脏，再尽力触发同步 ----
export async function localUpsert(fields) {
  const prev = fields.id ? await db.getItem(fields.id) : null
  const row = {
    id: fields.id || uuidV7(),
    type: 'link',
    title: fields.title || '',
    url: fields.url || '',
    icon: fields.icon || '',
    group_id: '',
    pos: fields.pos != null ? fields.pos : 0,
    container_id: '',
    rev: prev ? prev.rev || 0 : 0,
    updated_at: nowISO(),
    deleted: 0,
    dirty: 1,
  }
  await db.putItem(row)
  triggerSync()
  return row
}

export async function localDelete(id) {
  const it = await db.getItem(id)
  if (!it) return
  it.deleted = 1
  it.dirty = 1
  it.updated_at = nowISO()
  await db.putItem(it)
  triggerSync()
}

export function triggerSync() {
  try {
    chrome.runtime.sendMessage({ type: 'sync' }, () => void chrome.runtime.lastError)
  } catch { /* SW 未就绪等场景忽略，下一轮 alarm 兜底 */ }
}
