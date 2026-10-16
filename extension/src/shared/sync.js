// 同步核心（SW 与扩展页面共用）：账号授权登录 / 配对码 / 拉取 / 推送 / 离线脏行重试。
//
// 双入口（借鉴 fnosvault 真机验证方案）：
//  - 设备直连端口（推荐）：http://<NAS-IP>:39232/api/...，Bearer-only，
//    与 NAS 网页登录态无关（统一网关对 /app/* 每个请求都校验登录态，插件必须绕行）。
//  - 统一网关：仅授权流程（grant.html 依赖 fnOS 登录态）与 Web 页面使用。

import { uuidV7 } from './uuid.js'
import * as db from './db.js'

export const GATEWAY_PREFIX = '/app/kwinkguide'
export const DEFAULT_DEVICE_PORT = 39232
export function nowISO() { return new Date().toISOString() }

export async function getConfig() {
  const { nasOrigin = '', gatewayBase = '', auth = null, cursor = 0, lastSync = '' } =
    await chrome.storage.local.get(['nasOrigin', 'gatewayBase', 'auth', 'cursor', 'lastSync'])
  return { nasOrigin, gatewayBase, auth, cursor, lastSync }
}

// ---- NAS 地址解析与探测 ----

// 把用户输入的 NAS 网页地址归一化：{origin, appBase}
export function normalizeGateway(raw) {
  let s = String(raw || '').trim()
  if (!s) return null
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  let u
  try { u = new URL(s) } catch { return null }
  const origin = u.origin
  const appBase = origin + GATEWAY_PREFIX
  return { origin, appBase }
}

// 网关地址 → 设备直连候选（host 相同、注入端口/39232 兜底）
export function deviceCandidates(gwOrigin, devicePort) {
  const host = new URL(gwOrigin).hostname
  const list = []
  if (devicePort) list.push(`http://${host}:${devicePort}`)
  list.push(`http://${host}:${DEFAULT_DEVICE_PORT}`)
  return [...new Set(list)]
}

// 探测设备直连地址：/api/health 返回 JSON 且 status=ok 即可达。
// 逐个记录失败原因（控制台可见）：真机排障时能区分"权限未授/端口不通/响应不对"。
export async function probeDevice(candidates) {
  for (const base of candidates) {
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 3000)
      const res = await fetch(base + '/api/health', { signal: ctrl.signal })
      clearTimeout(timer)
      const ct = res.headers.get('content-type') || ''
      if (!res.ok) { console.log('[kwinkguide:probe] HTTP', res.status, base); continue }
      if (!ct.includes('json')) { console.log('[kwinkguide:probe] 非 JSON 响应', base, ct); continue }
      const data = await res.json().catch(() => null)
      if (data && data.status === 'ok') return base
      console.log('[kwinkguide:probe] 响应不符合预期', base, data)
    } catch (e) {
      console.log('[kwinkguide:probe] 不可达', base, e && e.message)
    }
  }
  return ''
}

// 动态申请站点权限：Chrome 走 optional_host_permissions；
// Firefox MV3 的 host_permissions 本身即"可选"，同样用 permissions.request 授予。
export async function ensureOriginPermission(origin) {
  const u = new URL(origin).origin + '/*'
  const api = globalThis.browser ?? chrome
  const has = await api.permissions.contains({ origins: [u] })
  if (has) return true
  return api.permissions.request({ origins: [u] })
}

// ---- 配对（方式二：Web 端 6 位配对码，设备端口直连兑换） ----

export async function pair(origin, code, name) {
  const r = await fetch(origin.replace(/\/+$/, '') + '/api/pair', {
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
  await chrome.storage.local.set({
    nasOrigin: origin.replace(/\/+$/, ''),
    gatewayBase: '',
    auth: { device_id: data.device_id, token: data.token },
    cursor: 0,
  })
  return data
}

export async function unpair() {
  await chrome.storage.local.remove(['nasOrigin', 'gatewayBase', 'auth', 'cursor', 'lastSync'])
}

// 已配置 = 有令牌 + （设备直连地址 或 网关地址）。
// 网关兜底（0.4.4 实现）让"授权成功但直连不可达"也算可用——浏览器保持 fnOS 登录
// 即可经网关同步，不再被迫手填直连地址（对齐 fnosvault 免手填体验）。
export function isConfigured() {
  return getConfig().then((c) => !!(c.auth && (c.nasOrigin || c.gatewayBase)))
}

// ---- 「NAS 账号授权登录」（方式一，推荐）：identity.launchWebAuthFlow + grant/mint ----

function identityApi() {
  return globalThis.browser?.identity ?? chrome.identity
}
function getRedirectURL() {
  return identityApi().getRedirectURL()
}
function launchWebAuthFlow(opts) {
  if (globalThis.browser?.identity) return globalThis.browser.identity.launchWebAuthFlow(opts) // FF: Promise
  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(opts, (url) => {
      const e = chrome.runtime.lastError
      e ? reject(new Error(e.message)) : resolve(url)
    })
  })
}
function platformName() {
  if (globalThis.browser?.identity && globalThis.browser) {
    // Firefox 与 Chromium 都可能暴露 browser（FF 原生）；以 UA 细分
  }
  if (/Firefox\//.test(navigator.userAgent || '')) return 'firefox'
  if (/Edg\//.test(navigator.userAgent || '')) return 'edge'
  return 'chrome'
}

/**
 * 账号授权编排：预申请权限（用户手势内）→ launchWebAuthFlow 打开 grant.html
 * → 登录 fnOS + 点授权 → mint 签发设备令牌（fragment 回传）→ 探测设备直连地址。
 * 令牌先落盘再探测；探测失败不清令牌（调用方引导手动补地址 + 重新检查）。
 */
export async function accountAuth(gatewayInput, deviceName) {
  const gw = normalizeGateway(gatewayInput)
  if (!gw) throw new Error('NAS 地址格式不正确')
  const idApi = identityApi()
  if (!idApi) throw new Error('当前浏览器不支持扩展授权窗口，请改用配对码方式')

  // 1) 预申请权限：授权窗口返回后手势可能已失效，必须在 launchWebAuthFlow 之前
  const candidates = deviceCandidates(gw.origin, DEFAULT_DEVICE_PORT)
  for (const base of [gw.origin, ...candidates]) {
    try { await ensureOriginPermission(base) } catch { /* 单个候选被拒不阻断，可手动补 */ }
  }

  // 2) 打开授权窗口
  const redirectUri = getRedirectURL()
  const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  const qs = new URLSearchParams({
    device_id: uuidV7(),
    device_name: deviceName || '浏览器插件',
    platform: platformName(),
    redirect_uri: redirectUri,
    state,
  })
  const authUrl = `${gw.appBase}/grant.html?${qs}`
  console.log('[kwinkguide:auth] ① 打开授权窗口', authUrl)
  let finalUrl
  try {
    finalUrl = await launchWebAuthFlow({ url: authUrl, interactive: true })
  } catch (e) {
    console.error('[kwinkguide:auth] ② launchWebAuthFlow 失败', e)
    throw new Error('授权窗口未完成：' + (e && e.message || e))
  }
  console.log('[kwinkguide:auth] ② 授权窗口返回', String(finalUrl).slice(0, 160))
  if (!finalUrl) throw new Error('授权窗口被关闭，未完成授权')

  // 3) 解析 fragment（#后，不进服务端日志）
  const resp = new URLSearchParams(String(finalUrl).replace(/^[^#]*#?/, ''))
  console.log('[kwinkguide:auth] ③ fragment 参数', Object.fromEntries([...resp.entries()]).access_token ? 'token 存在' : '无 token', 'error=' + resp.get('error'))
  if (resp.get('error') === 'access_denied') throw new Error('你在授权页选择了「拒绝」')
  if (resp.get('state') !== state) {
    console.error('[kwinkguide:auth] state 不匹配', resp.get('state'), '!=', state)
    throw new Error('授权回调 state 校验失败，请重试')
  }
  const token = resp.get('access_token') || ''
  if (!token || token === 'undefined') throw new Error('授权回调中没有设备令牌，请重试')

  // 4) 令牌先落盘（只出现这一次）；地址探测失败也不清令牌
  const devicePort = resp.get('device_port') || String(DEFAULT_DEVICE_PORT)
  const auth = {
    device_id: resp.get('device_id') || '',
    token,
    username: resp.get('username') || '',
  }
  // 探测带重试：升级安装后容器重建镜像需 30–60s，此窗口内授权不应误报失败
  let picked = ''
  for (let attempt = 0; attempt < 3 && !picked; attempt++) {
    if (attempt > 0) {
      console.log('[kwinkguide:auth] ④ 探测第', attempt + 1, '轮', candidates)
      await new Promise((r) => setTimeout(r, 3000))
    }
    picked = await probeDevice(deviceCandidates(gw.origin, devicePort))
  }
  console.log('[kwinkguide:auth] ④ 探测结果', picked || '不可达')
  await chrome.storage.local.set({
    nasOrigin: picked || '',
    gatewayBase: gw.appBase,
    auth,
    cursor: 0,
  })
  return { picked, candidates: deviceCandidates(gw.origin, devicePort), username: auth.username, viaGateway: !picked && !!gw.appBase }
}

// 授权后「重新检查」：重试设备直连候选，成功则补全 nasOrigin
export async function recheckDevice() {
  const { gatewayBase, auth } = await getConfig()
  if (!auth) throw new Error('尚未授权或配对')
  let gwOrigin = ''
  if (gatewayBase) {
    try { gwOrigin = new URL(gatewayBase).origin } catch { gwOrigin = '' }
  }
  const candidates = gwOrigin ? deviceCandidates(gwOrigin, DEFAULT_DEVICE_PORT) : []
  const picked = await probeDevice(candidates)
  if (picked) await chrome.storage.local.set({ nasOrigin: picked })
  return picked
}

// ---- 请求封装（双入口，对齐 fnosvault nas-client）----
// 主入口：设备直连（Bearer-only，不依赖 fnOS 登录态）；
// 兜底入口：统一网关（/app/kwinkguide + fnOS 会话 cookie，credentials include）——
// 设备端口不可达且浏览器恰好有 fnOS 登录态时自动回退，避免落入手填地址。
// 响应解析：先读文本再 JSON.parse；2xx 非 JSON（网关把未登录请求 302 到登录页后拿到 200 HTML）
// 抛 BAD_RESPONSE，永远不允许把 null 当数据返回（fnosvault §1.1 规则 4）。

async function reqOnce(base, path, opts) {
  const { auth } = await getConfig()
  const headers = { ...(opts.headers || {}) }
  if (auth && auth.token) headers.Authorization = 'Bearer ' + auth.token
  if (opts.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(base.replace(/\/+$/, '') + path, { ...opts, headers })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch { data = null }
  if (!res.ok) {
    let msg = (data && data.error) || `HTTP ${res.status}`
    if (res.status === 401) msg = '设备令牌已失效，请重新授权或配对'
    if (!data && /^\s*</.test(text)) msg = '返回了网页而不是接口数据（登录态可能已失效）'
    const err = new Error(msg)
    err.code = !data ? 'BAD_RESPONSE' : 'HTTP_ERROR'
    err.status = res.status
    throw err
  }
  if (data === null) {
    const err = new Error('NAS 返回了无法解析的响应')
    err.code = 'BAD_RESPONSE'
    throw err
  }
  return data
}

async function req(path, opts = {}, retried = false) {
  const { nasOrigin, gatewayBase, auth } = await getConfig()
  if (!nasOrigin && !gatewayBase) throw new Error('未连接 NAS（请完成账号授权或配对）')
  if (!auth || !auth.token) throw new Error('未连接 NAS（请完成账号授权或配对）')

  let primaryErr = null
  if (nasOrigin) {
    try {
      return await reqOnce(nasOrigin, path, opts)
    } catch (e) {
      // 仅网络级失败/疑似登录页 HTML 才回退网关；明确的 HTTP 业务错误（401/400）不回退
      primaryErr = e
      const fallbackable = e.code === 'BAD_RESPONSE' || /无法连接|Failed to fetch|NetworkError/i.test(String(e.message))
      if (!fallbackable) throw e
    }
  }
  if (gatewayBase && !retried) {
    try {
      // 网关入口：带 fnOS 会话 cookie（credentials include），网关校验登录态后转发
      return await reqOnce(gatewayBase, path, { ...opts, credentials: 'include' })
    } catch (e) {
      if (!nasOrigin) throw e
    }
  }
  throw primaryErr || new Error('未连接 NAS')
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

// ---- 设置（跨端同步，与 Web 端共用 settings 表） ----
export async function getSetting(key, fallback = '') {
  try {
    const d = await req(`/api/settings?key=${encodeURIComponent(key)}`)
    return d.value || fallback
  } catch {
    return fallback
  }
}
export async function setSetting(key, value) {
  return req(`/api/settings?key=${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ key, value }),
  })
}

// ---- 分类（nav.groups: [{id,name,icon}]）----
export async function loadGroups() {
  const raw = await getSetting('nav.groups', '[]')
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
export async function saveGroups(groups) {
  return setSetting('nav.groups', JSON.stringify(groups))
}

// ---- 纪念日（memorials: [{id,name,date,icon}]）----
export async function loadMemorials() {
  const raw = await getSetting('memorials', '[]')
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
export async function saveMemorials(list) {
  return setSetting('memorials', JSON.stringify(list))
}

// 纪念日计算：YYYY-MM-DD → 周年计数；MM-DD → 年度倒数（已过算明年）
export function memorialDays(dateStr, today = new Date()) {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const md = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
  if (md) {
    const [y, m, d] = dateStr.split('-').map(Number)
    const start = new Date(y, m - 1, d)
    return { days: Math.round((t - start) / 86400000), kind: 'since' }
  }
  const mm = /^(\d{2})-(\d{2})$/.exec(dateStr)
  if (mm) {
    const y = today.getFullYear()
    let next = new Date(y, Number(mm[1]) - 1, Number(mm[2]))
    if (next < t) next = new Date(y + 1, Number(mm[1]) - 1, Number(mm[2]))
    return { days: Math.round((next - t) / 86400000), kind: 'countdown' }
  }
  return null
}

// ---- 资讯（服务端 RSS 聚合） ----
export async function loadNews(source) {
  return req('/api/news' + (source ? '?source=' + encodeURIComponent(source) : ''))
}

// ---- 天气（服务端代理 wttr.in + 缓存） ----
export async function loadWeather(city) {
  return req('/api/weather?city=' + encodeURIComponent(city || '北京'))
}

// ---- 待办/笔记（settings 存储，跨端同步） ----
export async function loadTodos() {
  const raw = await getSetting('todos', '[]')
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
export async function saveTodos(list) {
  return setSetting('todos', JSON.stringify(list))
}
export async function loadNotes() {
  return getSetting('notes', '')
}
export async function saveNotes(text) {
  return setSetting('notes', text)
}
export async function localUpsert(fields) {
  const prev = fields.id ? await db.getItem(fields.id) : null
  const row = {
    id: fields.id || uuidV7(),
    type: fields.type || prev?.type || 'link',
    title: fields.title ?? prev?.title ?? '',
    url: fields.url ?? prev?.url ?? '',
    lan_url: fields.lan_url ?? prev?.lan_url ?? '',
    wan_url: fields.wan_url ?? prev?.wan_url ?? '',
    icon: fields.icon ?? prev?.icon ?? '',
    group_id: fields.group_id ?? prev?.group_id ?? '',
    pos: fields.pos != null ? fields.pos : (prev?.pos ?? 0),
    container_id: fields.container_id ?? prev?.container_id ?? '',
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
