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
  if (opts.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(fullUrl(path), { ...opts, headers })
  if (res.status === 401 && !retried) {
    await selfPair()
    return req(path, opts, true)
  }
  if (!res.ok) {
    let msg = 'HTTP ' + res.status
    try {
      const j = await res.json()
      if (j.error) msg = j.error
    } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

// ---- 条目写操作：统一走增量同步接口（与插件端同一通道）----
// ⚠️ change.item 是 Go itemRow 直出，推送时用 Go 字段名（大小写不敏感，但保持一致）。

export function nowISO() {
  return new Date().toISOString()
}

export async function pushUpsert(itemRowFields, rev) {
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
  if (r?.status === 'conflict') throw new Error('冲突：服务器已有更新的版本，请刷新后重试')
  if (r?.status === 'ignored') throw new Error('重复提交被忽略')
  return r
}

export async function pushDelete(id, rev) {
  const change = { id, op: 'delete', rev, updated_at: nowISO(), origin: 'web' }
  const { results } = await api.push([change])
  return results?.[0]
}

export const api = {
  health: () => req('/api/health'),
  items: () => req('/api/items'),
  push: (changes) => req('/api/changes', { method: 'POST', body: JSON.stringify({ changes }) }),
  containers: () => req('/api/containers'),
  adopt: (id) => req(`/api/containers/${encodeURIComponent(id)}/adopt`, { method: 'POST' }),
  news: (source) => req('/api/news' + (source ? '?source=' + encodeURIComponent(source) : '')),
  weather: (city) => req('/api/weather?city=' + encodeURIComponent(city || '北京')),
  devices: () => req('/api/devices'),
  whoami: () => req('/api/auth/whoami'),
  revokeDevice: (id) => req('/api/devices/' + encodeURIComponent(id), { method: 'DELETE' }),
  containerAction: (id, action) => req(`/api/containers/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
  getSetting: (key) => req('/api/settings?key=' + encodeURIComponent(key)),
  setSetting: (key, value) => req('/api/settings', { method: 'PUT', body: JSON.stringify({ key, value }) }),
  // 配对码生成（公开接口，供插件/新设备配对）
  pairStart: () => req('/api/pair/start', { method: 'POST' }),
}
