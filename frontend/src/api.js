// API 客户端：自配对 + Bearer 鉴权 + 网关前缀兼容。
//
// 关键点：
// 1. fnOS 统一网关把页面挂在 /app/kwinkguide 下，API 请求必须带同前缀；
//    本地 dev 时无前缀。用 location.pathname 自动探测。
// 2. Web 页本身没有预置令牌：首次加载走「自配对」——pair/start 拿配对码
//    → pair 兑换成设备令牌，存 localStorage。这与浏览器插件的配对流程一致。
// 3. 401 时自动重配对一次（令牌失效/数据库重建场景）。

const AUTH_KEY = 'kwinkguide.auth'

function detectBase() {
  const m = window.location.pathname.match(/^\/app\/[^/]+/) // /app/kwinkguide
  return m ? m[0] : ''
}
const BASE = detectBase()

function fullUrl(path) {
  return BASE + path
}

// apiUrl 返回可直接用于 <img src> 的绝对地址（favicon 图片标签无法带 Authorization 头，
// 因此该接口在服务端是公开只读的，限制见 server/favicon.go）。
export function apiUrl(path) {
  return BASE + path
}

export function getAuth() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_KEY))
  } catch {
    return null
  }
}
export function setAuth(a) {
  localStorage.setItem(AUTH_KEY, JSON.stringify(a))
}
export function clearAuth() {
  localStorage.removeItem(AUTH_KEY)
}

export async function selfPair() {
  const r0 = await fetch(fullUrl('/api/pair/start'), { method: 'POST' })
  if (!r0.ok) throw new Error('获取配对码失败 ' + r0.status)
  const { code } = await r0.json()
  const r1 = await fetch(fullUrl('/api/pair'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name: 'web-' + Math.random().toString(36).slice(2, 6) }),
  })
  if (!r1.ok) throw new Error('配对失败 ' + r1.status)
  const data = await r1.json()
  setAuth(data)
  return data
}

export async function ensureAuth() {
  if (!getAuth()) await selfPair()
}

async function req(path, opts = {}, retried = false) {
  const auth = getAuth()
  const headers = { ...(opts.headers || {}) }
  if (auth?.token) headers.Authorization = 'Bearer ' + auth.token
  // FormData 必须让浏览器自己带 multipart boundary，手动设 JSON 头会导致服务端解析失败
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData
  if (opts.body && !isForm) headers['Content-Type'] = 'application/json'
  // 统一超时：NAS IP 可达但服务挂起时不能无限等待（同步刷新按钮要有明确结果）
  const timeout = opts.timeout || 12000
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  let res
  try {
    res = await fetch(fullUrl(path), { ...opts, headers, signal: ctrl.signal })
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`请求超时（${Math.round(timeout / 1000)}s 内 NAS 无响应）`)
    throw e
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 401 && !retried) {
    await selfPair()
    return req(path, opts, true)
  }
  if (!res.ok) {
    let msg = 'HTTP ' + res.status
    let data = null
    try {
      data = await res.json()
      if (data.error) msg = data.error
    } catch { /* ignore */ }
    const err = new Error(msg)
    err.status = res.status
    err.data = data
    throw err
  }
  return res.json()
}

// 增量同步读取：按 seq 游标拉 op_log（与插件同一通道、同一字段）
export function changes(cursor, limit = 200) {
  return req(`/api/changes?cursor=${cursor}&limit=${limit}`)
}

// ---- 条目写操作：统一走增量同步接口（与插件端同一通道）----
// ⚠️ change.item 是 Go itemRow 直出，推送时用 Go 字段名（大小写不敏感，但保持一致）。

// 冲突刷新钩子：由 App.vue 注入（拉一次增量 → 返回该 id 的最新条目）。
// 推送撞 conflict 时先刷新再重试，用户的点击不白费，也不会 silently 覆盖别人的修改。
let onConflictRefresh = null
export function setConflictRefresh(fn) { onConflictRefresh = fn }

export function nowISO() {
  return new Date().toISOString()
}

export async function pushUpsert(itemRowFields, rev, retried = false) {
  const id = itemRowFields.ID
  const change = {
    id,
    op: 'upsert',
    rev,
    updated_at: nowISO(),
    origin: 'web',
    item: itemRowFields,
  }
  const { results } = await api.push([change])
  const r = results?.[0]
  if (!r) throw new Error('服务端未返回推送结果')
  if (r.status === 'conflict') {
    // 冲突：本地 rev 已过期。先拉最新增量，再用最新 rev 重试一次。
    if (!retried && onConflictRefresh) {
      const fresh = await onConflictRefresh(id)
      if (fresh && (fresh.rev || 0) !== rev - 1) {
        return pushUpsert(itemRowFields, (fresh.rev || 0) + 1, true)
      }
      if (!fresh) {
        // 条目在服务端已不存在（被删）：等同于写入成功，交由随后的刷新体现
        return { id, status: 'ignored' }
      }
    }
    throw new Error('冲突：NAS 上已有更新的版本，请点「同步刷新」后重试')
  }
  // ignored = 幂等命中（网络重试），同样算成功——不能当成错误报给用户
  return r
}

export async function pushDelete(id, rev, retried = false) {
  const change = { id, op: 'delete', rev, updated_at: nowISO(), origin: 'web' }
  const { results } = await api.push([change])
  const r = results?.[0]
  if (!r) throw new Error('服务端未返回推送结果')
  if (r.status === 'conflict' && !retried && onConflictRefresh) {
    const fresh = await onConflictRefresh(id)
    if (!fresh) return { id, status: 'ignored' } // 服务端已删除 → 目标达成
    if ((fresh.rev || 0) !== rev - 1) return pushDelete(id, (fresh.rev || 0) + 1, true)
  }
  return r
}

export const api = {
  health: () => req('/api/health'),
  items: () => req('/api/items'),
  changes: (cursor, limit) => changes(cursor, limit),
  push: (changes) => req('/api/changes', { method: 'POST', body: JSON.stringify({ changes }) }),
  containers: () => req('/api/containers'),
  system: () => req('/api/system'),
  // 多用户归属总览（仅统计；非管理员只看自己）
  owners: () => req('/api/owners'),
  hot: () => req('/api/hot'),
  // 访客只读分享（创建/列表/撤销需鉴权；shareData 公开，令牌即凭证）
  shares: () => req('/api/shares'),
  createShare: (label, ttlDays) => req('/api/shares', { method: 'POST', body: JSON.stringify({ label, ttl_days: ttlDays }) }),
  revokeShare: (token) => req('/api/shares/' + encodeURIComponent(token), { method: 'DELETE' }),
  shareData: (token) => req('/api/share/' + encodeURIComponent(token)),
  adopt: (id) => req(`/api/containers/${encodeURIComponent(id)}/adopt`, { method: 'POST' }),
  news: (source) => req('/api/news' + (source ? '?source=' + encodeURIComponent(source) : '')),
  weather: (city) => req('/api/weather?city=' + encodeURIComponent(city || '北京')),
  devices: () => req('/api/devices'),
  whoami: () => req('/api/auth/whoami'),
  revokeDevice: (id) => req('/api/devices/' + encodeURIComponent(id), { method: 'DELETE' }),
  containerAction: (id, action) => req(`/api/containers/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
  // 容器管理增强（NAS 端专属：容器是 NAS 侧资源，不属个人偏好）
  containerBatch: (ids, action) => req('/api/docker/batch', { method: 'POST', body: JSON.stringify({ ids, action }) }),
  containerStats: () => req('/api/docker/stats'),
  unadoptContainer: (id) => req(`/api/docker/adopt/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // 设备直连端口监听范围（lan / all / off）：默认 lan，不监听公网 IPv6。
  deviceListen: () => req('/api/device/listen'),
  setDeviceListen: (mode) => req('/api/device/listen', { method: 'PUT', body: JSON.stringify({ mode }) }),
  getSetting: (key) => req('/api/settings?key=' + encodeURIComponent(key)),
  // 设置写入带乐观并发校验（if_rev）：两端同时改同一设置时后写方拿 409 + 服务端现值，
  // 基于最新值重试一次——把"静默覆盖"变成"可见的一次重试"（与插件端同一策略）。
  setSetting: async (key, value) => {
    const q = '/api/settings?key=' + encodeURIComponent(key)
    const put = (rev) => req('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ key, value, if_rev: rev }),
    })
    const cur = await req(q)
    try {
      return await put(cur.rev || 0)
    } catch (e) {
      if (e && e.status === 409) {
        console.warn('[kwinkguide:settings] %s 已被其他端修改，基于最新值重试', key)
        const latest = await req(q)
        return await put(latest.rev || 0)
      }
      throw e
    }
  },
  // 书签导入：multipart 上传（Chrome/Edge 书签 HTML、WeTab 等 JSON）；dryRun=true 只预览不落库
  importBookmarks: (file, dryRun = false) => {
    const fd = new FormData()
    fd.append('file', file)
    return req('/api/import/bookmarks' + (dryRun ? '?dry_run=1' : ''), { method: 'POST', body: fd })
  },
  // 变更历史统计 / 清理（手工触发；服务端有"活跃设备游标 + 保留天数"双重保险）
  changesStats: (days) => req('/api/changes/stats' + (days ? '?days=' + days : '')),
  pruneChanges: (days) => req('/api/changes/prune' + (days ? '?days=' + days : ''), { method: 'POST' }),
  // 配对码生成（公开接口，供插件/新设备配对）
  pairStart: () => req('/api/pair/start', { method: 'POST' }),
}
