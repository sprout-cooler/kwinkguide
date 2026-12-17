// 同步核心（SW 与扩展页面共用）：账号授权登录 / 配对码 / 拉取 / 推送 / 离线脏行重试。
//
// 双入口（借鉴 fnosvault 真机验证方案）：
//  - 设备直连端口（推荐）：http://<NAS-IP>:39232/api/...，Bearer-only，
//    与 NAS 网页登录态无关（统一网关对 /app/* 每个请求都校验登录态，插件必须绕行）。
//  - 统一网关：仅授权流程（grant.html 依赖 fnOS 登录态）与 Web 页面使用。

import { uuidV7 } from './uuid.js'
import * as db from './db.js'
import { buildSnapshot, mergeWithSnapshot, snapshotFromStorage, getSettingCached, readCardCache, classifySettingError, describeErr, SNAPSHOT_KEY, CARD_CACHE_PREFIX } from './snapshot.js'

// 错误分类（设置页横幅据此给出不同指引）：'auth' 需重新授权 / 'network' 查网络 / 'other' 看详情
export { classifySettingError as classifyErr, describeErr }

export const GATEWAY_PREFIX = '/app/kwinkguide'
export const DEFAULT_DEVICE_PORT = 39232
// 单次请求超时：手动同步/轮询共用。超时即失败并提示，不无限等待。
export const SYNC_TIMEOUT_MS = 12000
export function nowISO() { return new Date().toISOString() }

// ---- 卡片数据缓存（热榜/资讯/系统）：刷新后先渲染缓存，再后台刷新 ----
async function readCard(got, ttlMs = 30 * 60 * 1000) {
  if (!got) return null
  const key = Object.keys(got)[0]
  return readCardCache(got[key], ttlMs)
}
async function writeCard(name, data, ttlMs) {
  if (!data) return
  try {
    await chrome.storage.local.set({ [CARD_CACHE_PREFIX + name]: { data, at: Date.now(), ttlMs } })
  } catch { /* 配额异常忽略：缓存只是兜底 */ }
}

// ---- 本地快照（chrome.storage.local 二级副本，见 snapshot.js 的说明）----

/** 同步/本地写入后调用：把当前条目写成快照，供刷新后即时渲染与故障兜底。 */
export async function saveItemsSnapshot() {
  try {
    const rows = await db.allRows()
    // ⚠️ 读取失败或库里空时**不覆盖**快照：
    //    否则「本地库被清空 / 读取失败」这一场景会把旧快照覆盖成空快照，
    //    兜底能力被自己破坏（表现为清空后刷新连快照兜底都没了）。
    //    正常情况下删除是 tombstone（deleted=1，行仍在库里），总行数不会为 0。
    if (!rows || !rows.length) {
      console.warn('[kwinkguide:snapshot] 本地库为空或读取失败，保留原快照不覆盖')
      return null
    }
    const snap = buildSnapshot(rows, Date.now())
    await chrome.storage.local.set({ [SNAPSHOT_KEY]: snap })
    return snap
  } catch (e) {
    console.warn('[kwinkguide:snapshot] 写入失败', e && e.message)
    return null
  }
}

/** 读取快照（页面初始化时用）。 */
export async function readItemsSnapshot() {
  try {
    const got = await chrome.storage.local.get(SNAPSHOT_KEY)
    return snapshotFromStorage(got && got[SNAPSHOT_KEY])
  } catch {
    return null
  }
}

/**
 * 初始化用读取：IndexedDB 优先，失败/为空则用快照补齐。
 * @returns {{rows: Array, source: 'idb'|'snapshot'|'empty', restored: number}}
 *          restored = 由快照补回来的条数（>0 说明本地库当时不可用，页面会提示用户）
 */
export async function loadLocalRows() {
  let idbRows = []
  let idbError = ''
  try {
    idbRows = await db.allItems()
  } catch (e) {
    idbError = (e && e.message) || String(e)
    console.warn('[kwinkguide:local] IndexedDB 读取失败：', idbError)
  }
  const snap = await readItemsSnapshot()
  const merged = mergeWithSnapshot(idbRows, snap)
  let source = 'idb'
  if (!idbRows.length && merged.rows.length) source = 'snapshot'
  if (!merged.rows.length) source = 'empty'
  return { rows: merged.rows, source, restored: merged.fromSnapshot, idbError, snapshotAt: snap ? snap.at : 0 }
}

export async function getConfig() {
  const { nasOrigin = '', gatewayBase = '', auth = null, cursor = 0, lastSync = '' } =
    await chrome.storage.local.get(['nasOrigin', 'gatewayBase', 'auth', 'cursor', 'lastSync'])
  // ⚠️ 兼容旧版令牌键名：早期版本把令牌存在 auth.access_token，
  //    新代码只读 auth.token → 升级后 auth 对象在、token 却是 undefined，
  //    所有请求都在前置检查处抛"未连接 NAS"，表现成"授权还在但什么都用不了"。
  //    这里做一次幂等迁移，把旧键补齐。
  if (auth && !auth.token && (auth.access_token || auth.accessToken)) {
    const fixed = { ...auth, token: auth.access_token || auth.accessToken }
    console.warn('[kwinkguide:config] 检测到旧版令牌键名，已迁移为 auth.token')
    try { await chrome.storage.local.set({ auth: fixed }) } catch { /* 忽略写失败 */ }
    return { nasOrigin, gatewayBase, auth: fixed, cursor, lastSync }
  }
  return { nasOrigin, gatewayBase, auth, cursor, lastSync }
}

// 连接状态快照：一行看清"到底缺什么"，避免所有故障都笼统报"未连接 NAS"
export function connState(c) {
  const { nasOrigin = '', gatewayBase = '', auth = null, lastSync = '' } = c || {}
  return {
    hasDirect: !!nasOrigin,
    hasGateway: !!gatewayBase,
    hasToken: !!(auth && auth.token),
    tokenLen: (auth && auth.token) ? String(auth.token).length : 0,
    deviceId: (auth && auth.device_id) || '',
    username: (auth && auth.username) || '',
    lastSync: lastSync || '',
  }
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

// 网关地址 → 设备直连候选（host 相同、指定端口/39232 兜底）
export function deviceCandidates(gwOrigin, devicePort) {
  const host = hostOf(gwOrigin)
  if (!host) return []
  const list = []
  if (devicePort) list.push(`http://${host}:${devicePort}`)
  list.push(`http://${host}:${DEFAULT_DEVICE_PORT}`)
  return [...new Set(list)]
}

export function hostOf(raw) {
  try { return new URL(String(raw || '')).hostname } catch { return '' }
}
export function portOf(raw) {
  try { return new URL(String(raw || '')).port || '' } catch { return '' }
}

// ⚠️ 服务指纹：必须校验 service === 'kwinkguide' 才能采信一个地址。
// 真机教训（2026-10-16）：39231 被同机 fnosvault 占用且同样提供 /api/health，
// 旧版探测只判断 status === 'ok' → 插件认错服务：授权成功却推送0/拉取0、读不到版本。
export const SERVICE_FINGERPRINT = 'kwinkguide'

// 服务端换埠候选（与 app/server/main.go 的 devicePortFallbacks 保持一致）；
// 39231 排在末尾：它可能是本应用注册的旧端口，也可能是别的 honeypot。
export const DEVICE_PORT_RANGE = ['39232', '39233', '39234', '39235', '39236', '39237', '39238', '39239', '39240', '39231']

// healthAt 取 /api/health 并校验服务指纹；不可达/不是本服务一律返回 null。
// 逐个记录失败原因（控制台可见）：真机排障时能区分"端口不通/返回网页/是别的应用"。
export async function healthAt(base, { timeout = 3000, credentials } = {}) {
  const url = String(base || '').replace(/\/+$/, '') + '/api/health'
  if (!base) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await fetch(url, { signal: ctrl.signal, ...(credentials ? { credentials } : {}) })
    const ct = res.headers.get('content-type') || ''
    if (!res.ok) { console.log('[kwinkguide:probe] HTTP', res.status, base); return null }
    if (!ct.includes('json')) { console.log('[kwinkguide:probe] 非 JSON（登录页？）', base, ct); return null }
    const data = await res.json().catch(() => null)
    if (!data || data.status !== 'ok') { console.log('[kwinkguide:probe] 响应不符合预期', base, data); return null }
    if (data.service !== SERVICE_FINGERPRINT) {
      console.log('[kwinkguide:probe] 非本服务（别的应用占了该端口）', base, data.service); return null
    }
    return data
  } catch (e) {
    console.log('[kwinkguide:probe] 不可达', base, e && e.message)
    return null
  } finally {
    clearTimeout(timer)
  }
}

// 探测设备直连地址：逐个候选，返回第一个"确认是 KwinkGuide"的基址。
export async function probeDevice(candidates) {
  for (const base of candidates) {
    if (await healthAt(base)) return base
  }
  return ''
}

// 端口扫描（并发、保序）：服务端可能已换到任何候选端口，逐一串行太慢。
export async function scanDevicePorts(host, ports, timeout = 2500) {
  const list = [...new Set(ports.filter(Boolean))]
  const results = await Promise.all(list.map(async (p) => {
    const base = `http://${host}:${p}`
    return (await healthAt(base, { timeout })) ? base : ''
  }))
  return results.find(Boolean) || ''
}

/**
 * 解析真实设备直连地址（自愈核心）。三级递进，成功即返回：
 *   ① 已存直连地址仍然有效（快路径）
 *   ② 问网关 /api/health：服务端会把「实际绑定的端口」写在 device_port / device_base 里
 *      ——这是唯一可信的真值，比任何本地假设都准
 *   ③ 按候选端口并发扫描（服务端自行换埠兜底后仍能找到）
 * 插件不再假设固定端口，也不需要用户手填地址。
 */
export async function resolveDevice({ hints = [], forceScan = false, timeout = 2500 } = {}) {
  const cfg = await getConfig()
  const tried = []

  if (cfg.nasOrigin && !forceScan) {
    tried.push(cfg.nasOrigin)
    const h = await healthAt(cfg.nasOrigin, { timeout })
    if (h) return { picked: cfg.nasOrigin, via: 'direct', health: h, tried }
  }

  if (cfg.gatewayBase) {
    tried.push(cfg.gatewayBase + ' (gateway)')
    const gh = await healthAt(cfg.gatewayBase, { timeout: 4000, credentials: 'include' })
    if (gh) {
      const host = hostOf(gh.device_base || cfg.gatewayBase)
      const cands = [gh.device_base, gh.device_port ? `http://${host}:${gh.device_port}` : ''].filter(Boolean)
      for (const c of cands) {
        tried.push(c)
        if (await healthAt(c, { timeout })) return { picked: c, via: 'gateway-hint', health: gh, tried }
      }
    }
  }

  const host = hostOf(cfg.gatewayBase) || hostOf(cfg.nasOrigin)
  if (host) {
    const ports = [...hints, portOf(cfg.nasOrigin), portOf(cfg.auth?.device_base), cfg.auth?.device_port, ...DEVICE_PORT_RANGE]
    tried.push(`scan ${host}:[${ports.filter(Boolean).join(',')}]`)
    const picked = await scanDevicePorts(host, ports, timeout)
    if (picked) {
      const h = await healthAt(picked, { timeout })
      return { picked, via: 'scan', health: h, tried }
    }
  }
  return { picked: '', via: 'none', tried }
}

// 动态申请站点权限：Chrome 走 optional_host_permissions；
// Firefox MV3 的 host_permissions 本身即"可选"，同样用 permissions.request 授予。
// apiBase 当前可用的接口基址（设备直连优先，其次统一网关）。
// favicon 走 <img src>，无法带 Bearer 头——服务端该接口为公开只读（限制见 server/favicon.go）。
export async function apiBase() {
  const { nasOrigin, gatewayBase } = await getConfig()
  return (nasOrigin || gatewayBase || '').replace(/\/+$/, '')
}

export async function ensureOriginPermission(origin) {
  const u = new URL(origin).origin + '/*'
  const api = globalThis.browser ?? chrome
  const has = await api.permissions.contains({ origins: [u] })
  if (has) return true
  return api.permissions.request({ origins: [u] })
}

// 一次性申请某个 NAS 主机上「全部候选直连端口」的权限。
// 必须在用户手势内调用：服务端可能换到任何候选端口，扫描时若缺临时权限会被浏览器直接拦掉。
export async function ensureDevicePermissions(host) {
  if (!host) return false
  const api = globalThis.browser ?? chrome
  const origins = [`http://${host}/*`, ...DEVICE_PORT_RANGE.map((p) => `http://${host}:${p}/*`)]
  try {
    return await api.permissions.request({ origins })
  } catch (e) {
    console.log('[kwinkguide:perm] 批量权限申请失败', e && e.message)
    return false
  }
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

  // 1) 预申请权限：授权窗口返回后手势可能已失效，必须在 launchWebAuthFlow 之前。
  //    一次性覆盖全部候选直连端口——服务端换过端口时扫描不会被权限卡住。
  const candidates = deviceCandidates(gw.origin, DEFAULT_DEVICE_PORT)
  try { await ensureDevicePermissions(hostOf(gw.origin)) } catch { /* 批量失败不阻断 */ }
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

  // 4) 令牌先落盘（只出现这一次）；地址解析失败也不清令牌
  const devicePort = resp.get('device_port') || ''
  const deviceBase = resp.get('device_base') || ''
  const auth = {
    device_id: resp.get('device_id') || '',
    token,
    username: resp.get('username') || '',
    device_port: devicePort,
    device_base: deviceBase,
  }
  // 先落盘（含网关地址）：后面「问网关真实端口」这一步要用到 gatewayBase
  await chrome.storage.local.set({ gatewayBase: gw.appBase, auth, cursor: 0 })
  // 5) 三级解析直连地址（带重试）：升级安装后容器重建镜像需 30–60s，
  //    此窗口内授权不应误报失败
  let res = null
  for (let attempt = 0; attempt < 3 && !res?.picked; attempt++) {
    if (attempt > 0) {
      console.log('[kwinkguide:auth] ④ 第', attempt + 1, '轮解析直连地址', deviceBase || devicePort)
      await new Promise((r) => setTimeout(r, 3000))
    }
    res = await resolveDevice({
      hints: [portOf(deviceBase) || devicePort, String(DEFAULT_DEVICE_PORT)],
      timeout: 3000,
    })
  }
  const picked = res?.picked || ''
  console.log('[kwinkguide:auth] ④ 解析结果', picked || '不可达', 'via=' + res?.via)
  await chrome.storage.local.set({ nasOrigin: picked })
  return {
    picked,
    via: res?.via || 'none',
    tried: res?.tried || [],
    candidates: deviceCandidates(gw.origin, devicePort),
    username: auth.username,
    viaGateway: !picked && !!gw.appBase,
  }
}

// 授权后「重新检查」（如按钮触发）：先把全部候选端口的权限补齐，再跑三级解析，
// 成功则补全 nasOrigin。返回 {picked, via, tried} 便于 UI 说明到底走了哪条路。
export async function recheckDevice() {
  const cfg = await getConfig()
  if (!cfg.auth) throw new Error('尚未授权或配对')
  const host = hostOf(cfg.gatewayBase) || hostOf(cfg.nasOrigin)
  if (host) {
    try { await ensureDevicePermissions(host) } catch { /* 缺权限也能走已授权端口 */ }
  }
  const r = await resolveDevice({ forceScan: true })
  if (r.picked) await chrome.storage.local.set({ nasOrigin: r.picked })
  return { picked: r.picked, via: r.via, tried: r.tried }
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
  // 统一请求超时：NAS IP 可达但服务挂起时，不能让同步永远 pending（卡住按钮/SW 回调）
  const timeout = opts.timeout || SYNC_TIMEOUT_MS
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  let res
  try {
    res = await fetch(base.replace(/\/+$/, '') + path, { ...opts, headers, signal: ctrl.signal })
  } catch (e) {
    if (e && e.name === 'AbortError') {
      const err = new Error(`请求超时（${Math.round(timeout / 1000)}s 内 NAS 无响应）`)
      err.code = 'TIMEOUT'
      throw err
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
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

// 导出 req：排障与自动化测试需要直接看到「未连接」的具体原因
// （getSetting 按设计会回落缓存、不向外抛错）
export async function req(path, opts = {}, retried = false, healed = false) {
  const { nasOrigin, gatewayBase, auth } = await getConfig()
  const st = connState({ nasOrigin, gatewayBase, auth })
  // ⚠️ 前置检查曾经把"缺设备令牌"当成一票否决（两条检查抛同一句话），后果是：
  //    插件明明还有网关通道（fnOS 登录态，不需要 Bearer）却被判为"未连接 NAS"，
  //    所有设置/条目读取全部失败，用户只看到一句无法定位的告警。
  //    现在按"缺什么"分别报错，并附带状态快照。
  if (!st.hasDirect && !st.hasGateway) {
    const err = new Error('未配置 NAS 地址：请先完成「NAS 账号授权」或「配对码」连接')
    err.code = 'NO_ADDRESS'
    err.state = st
    throw err
  }
  if (!st.hasToken && !st.hasGateway) {
    // 只有直连通道时缺令牌确实无解（直连是 Bearer-only）
    const err = new Error('缺少设备令牌（直连通道需要）：请重新授权或配对')
    err.code = 'NO_TOKEN'
    err.state = st
    throw err
  }

  let primaryErr = null
  let wrongService = false
  if (nasOrigin) {
    try {
      return await reqOnce(nasOrigin, path, opts)
    } catch (e) {
      // 仅网络级失败/疑似登录页 HTML 才继续尝试其它通道；明确的 HTTP 业务错误（401/400）不回退
      primaryErr = e
      const netFail = e.code === 'BAD_RESPONSE' || /无法连接|Failed to fetch|NetworkError/i.test(String(e.message))
      // ⚠️ 401 也可能是"认错服务"：地址指向占用该端口的同机其它应用（真机：39231 上的 fnosvault），
      // 它对我们的令牌一律 401。此时该换地址重试，而不是让用户去重新授权。
      if (!netFail && e.status === 401) {
        wrongService = !(await healthAt(nasOrigin, { timeout: 2000 }))
      }
      // 401（令牌失效/认错服务）也**继续尝试网关**：网关走 fnOS 会话、不依赖设备令牌，
      // 直接抛出等于把唯一还能用的通道堵死。仅当没有网关时才在此终止。
      if (!netFail && !wrongService && !gatewayBase) throw e
    }
  }
  if (gatewayBase && !retried) {
    try {
      // 网关入口：带 fnOS 会话 cookie（credentials include），网关校验登录态后转发。
      // ⚠️ 这里**不要求设备令牌**：网关凭 fnOS 登录态鉴权，令牌只在直连通道必需。
      return await reqOnce(gatewayBase, path, { ...opts, credentials: 'include' })
    } catch (e) {
      if (!nasOrigin) {
        const err = new Error('网关通道也未成功：' + (e && e.message ? e.message : String(e)))
        err.code = e && e.code ? e.code : 'GATEWAY_FAILED'
        err.state = st
        throw err
      }
    }
  }
  // 两条路都不通：服务端很可能已经换过端口（升级后 fnOS 仍注入旧端口 → 自动换埠兜底）。
  // 重新解析一次真实地址再重试——插件无需用户干预即可自愈。
  if (!healed) {
    const r = await resolveDevice({ forceScan: true }).catch(() => ({ picked: '' }))
    if (r.picked) {
      console.log('[kwinkguide:req] 已重新解析直连地址', nasOrigin || '(空)', '->', r.picked, 'via=' + r.via)
      await chrome.storage.local.set({ nasOrigin: r.picked })
      return req(path, opts, retried, true)
    }
    if (wrongService) {
      throw new Error('直连地址指向的不是 KwinkGuide 服务（该端口被同机其它应用占用），且未找到可用端口；请在 NAS 端确认应用已启动')
    }
  }
  throw primaryErr || new Error('未连接 NAS')
}

// ---- 拉取：按 seq 游标增量应用到本地库 ----

// 一次性迁移（v0.4.16 修复）：
// 旧版 pullNow 读取的是 c.Item / c.Rev，而 Go 服务端 change 的 JSON 标签是
// 小写 item / rev → 全部 upsert 被静默跳过、applied 恒为 0，但游标仍被保存推进，
// 导致存量用户的数据被永久跳过。这里对「游标已推进但本地为空」的存量安装重置游标补拉。
export async function migrateLegacyPullCursor() {
  const { fixPullCaseV1 } = await chrome.storage.local.get(['fixPullCaseV1'])
  if (fixPullCaseV1) return false
  const { cursor = 0 } = await chrome.storage.local.get(['cursor'])
  await chrome.storage.local.set({ fixPullCaseV1: true })
  if (cursor > 0) {
    await chrome.storage.local.set({ cursor: 0 })
    console.log('[kwinkguide:migrate] 修复拉取字段名大小写：游标重置 0，将重新全量补拉')
    return true
  }
  return false
}

export async function pullNow() {
  const { auth } = await getConfig()
  if (!auth) return { skipped: 'unpaired' }
  let { cursor } = await getConfig()
  let applied = 0
  let resetDone = false
  for (let i = 0; i < 50; i++) {
    const d = await req(`/api/changes?cursor=${cursor}&limit=200`)
    for (const c of d.changes || []) {
      const local = await db.getItem(c.id)
      if (local && local.dirty) continue // 本地未推送变更优先，随后 pushDirty 处理
      if (c.op === 'upsert' && c.item) {
        const it = c.item
        // 服务端下发的 item 可能已是 tombstone（同一页里 upsert 在前、delete 在后，
        // 或上一次同步中断在半路）：必须按 Deleted 落库，否则已删除的条目会在本地复活
        await db.putItem({
          id: it.ID, type: it.Type || 'link', title: it.Title || '', url: it.URL || '',
          lan_url: it.LanURL || '', wan_url: it.WanURL || '', icon: it.Icon || '',
          group_id: it.GroupID || '', pos: it.Pos || 0, container_id: it.ContainerID || '',
          rev: it.Rev || c.rev || 0, updated_at: it.UpdatedAt || c.updated_at || '',
          deleted: it.Deleted ? 1 : 0, dirty: 0,
        })
      } else if (c.op === 'delete') {
        await db.putItem({ id: c.id, deleted: 1, rev: c.rev || 0, updated_at: c.updated_at || '', dirty: 0 })
      }
      applied++
    }
    cursor = d.nextCursor
    await chrome.storage.local.set({ cursor })
    if (!d.hasMore) {
      // 服务端 op_log 被重建/回滚（数据库重置、导入旧备份）→ 游标超前，
      // 若不校准，之后所有增量都拉不到，表现为"NAS 改了插件没反应"。重置补拉一次。
      if (!resetDone && typeof d.maxSeq === 'number' && d.maxSeq > 0 && d.maxSeq < cursor) {
        console.log('[kwinkguide:pull] 服务端数据已回滚(maxSeq=%s < cursor=%s)，重置游标补拉', d.maxSeq, cursor)
        cursor = 0
        resetDone = true
        await chrome.storage.local.set({ cursor })
        continue
      }
      break
    }
  }
  return { applied }
}

// ---- 推送：把本地脏行（离线写入/本地修改）推给服务端 ----
// 服务端对每条结果回传权威 rev：客户端必须采用，否则本地版本号与服务端漂移，
// 之后每次推送都误判 conflict（表现为"改了却同步不上"）。
export async function pushDirty() {
  const { auth } = await getConfig()
  if (!auth) return { skipped: 'unpaired' }
  const rows = await db.dirtyRows()
  if (!rows.length) return { pushed: 0, conflicts: 0, total: 0 }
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
  let conflicts = 0
  ;(results || []).forEach((r, i) => {
    const row = rows[i]
    if (!row) return // 服务端少返回了结果：保守起见保留 dirty，下轮重推
    const serverRev = typeof r.rev === 'number' && r.rev > 0 ? r.rev : null
    if (r.status === 'applied' || r.status === 'ignored') {
      // ignored = 幂等命中（网络重试），同样算成功；rev 采用服务端真值
      db.clearDirty(row.id, serverRev != null ? serverRev : (row.rev || 0) + 1)
      pushed++
    } else if (r.status === 'conflict') {
      // 冲突：服务端版本胜出，但本地版本必须留证——永不静默丢弃用户的写
      db.putConflict({ id: row.id, local: row, server: r.conflict || null, at: nowISO() })
      db.clearDirty(row.id, serverRev != null ? serverRev : (row.rev || 0))
      conflicts++
    }
  })
  return { pushed, conflicts, total: rows.length }
}

// ---- 完整同步：先拉增量，再推本地脏行 ----
// ⚠️ 顺序必须是 PULL → PUSH（开发说明 §5 / skill §4）：先推会把"本地旧 rev 的编辑"
// 抢先撞上服务端新版本 → 直接 conflict → 本地编辑被丢弃。先拉可让推送基于最新服务端版本竞争。
// ⚠️ 单飞（single-flight）：同步进行中再次调用复用同一个 Promise——
//  alarms 轮询、WS 变更广播、本地写入、用户点按钮可能同时触发，并发同步会放大冲突与流量。
let syncFlight = null

export function syncNow() {
  if (syncFlight) return syncFlight
  syncFlight = (async () => {
    const started = Date.now()
    let pull = null
    let push = null
    let fatal = ''
    try {
      pull = await pullNow()
    } catch (e) {
      fatal = e && e.message ? e.message : String(e)
    }
    if (!fatal) {
      try {
        push = await pushDirty()
      } catch (e) {
        fatal = e && e.message ? e.message : String(e)
      }
    }
    const lastSync = nowISO()
    await chrome.storage.local.set({ lastSync })
    // 每次同步（含后台 5 分钟轮询）都刷新快照：用户刷新页面时，
    // 无论 IndexedDB 是否可用，都有一份可立刻渲染的本地副本。
    await saveItemsSnapshot().catch(() => {})
    return {
      ok: !fatal,
      error: fatal,
      push: push || { error: fatal },
      pull: pull || { error: fatal },
      conflicts: (push && push.conflicts) || 0,
      ms: Date.now() - started,
      lastSync,
    }
  })()
  const p = syncFlight
  return p.finally(() => {
    if (syncFlight === p) syncFlight = null
  })
}

// 同步结果的统一文案：插件（设置页/新标签页）与 Web 端共用同一套措辞，保证两端体验一致。
export function describeSyncResult(r) {
  if (!r) return '同步失败：无结果'
  if (!r.ok) return '同步失败：' + (r.error || '未知错误')
  const pulled = (r.pull && !r.pull.error && r.pull.applied) || 0
  const pushed = (r.push && !r.push.error && r.push.pushed) || 0
  if (!pulled && !pushed) return '已是最新（无变更）'
  let msg = `已同步：拉取 ${pulled} 条 · 推送 ${pushed} 条`
  if (r.conflicts) msg += `（${r.conflicts} 条冲突已保留副本，以 NAS 为准）`
  return msg
}

// 热榜聚合（2.5）：只读服务端 30min 缓存；失败静默返回 null
export async function loadHot() {
  const key = 'hot'
  const cached = await readCard(await chrome.storage.local.get(CARD_CACHE_PREFIX + key))
  try {
    const d = await req('/api/hot')
    await writeCard(key, d, 30 * 60 * 1000)
    return d
  } catch (e) {
    if (cached) return cached
    return null
  }
}

// dockerStatus 探测 Docker 是否可用（不可用时前端隐藏容器按钮与底部 Dock）
export async function dockerStatus() {
  try {
    const r = await req('/api/containers')
    return { available: !!(r && r.available), reason: (r && r.reason) || '' }
  } catch (e) {
    return { available: false, reason: (e && e.message) || String(e) }
  }
}

// probeSettingsHealth 设置页打开时的连通性探测
// 目的：把"设置读取失败"从控制台里的 warning 变成**页面上看得见的横幅**，
// 并区分是令牌失效（要重新授权）还是网络不可达（查网络）。
export async function probeSettingsHealth() {
  try {
    const h = await req('/api/health')   // 公开接口即可验证通道是否通
    if (h && h.status === 'ok' && h.service === 'kwinkguide') return { ok: true, issue: '', version: h.version || '' }
    return { ok: false, issue: 'other', detail: describeErr(new Error('health 响应异常：' + JSON.stringify(h))) }
  } catch (e) {
    return { ok: false, issue: classifySettingError(e), detail: describeErr(e) }
  }
}

// 系统监控（2.4）：只读服务端 30s 后台采样缓存；失败静默返回 null（组件显示"暂时读不到"）
export async function loadSystem() {
  const key = 'system'
  const cached = await readCard(await chrome.storage.local.get(CARD_CACHE_PREFIX + key), 10 * 60 * 1000)
  try {
    const d = await req('/api/system')
    await writeCard(key, d, 30 * 1000)
    return d
  } catch (e) {
    if (cached) return cached
    return null
  }
}

// mergeItem 字段级冲突合并：take 指定哪些字段用本地值，其余取服务端值。
// 服务端以 rev+1 写入，返回权威 rev，本地直接采用即可（不会再撞 conflict）。
export async function mergeItem(id, local, server, take) {
  const { results } = await req(`/api/items/${encodeURIComponent(id)}/merge`, {
    method: 'POST',
    body: JSON.stringify({ local, server, take }),
  })
  if (!results || !results.rev) throw new Error('合并失败：服务端未返回版本号')
  return results
}

// 冲突副本数量（设置页展示"本地版本已保留 N 份"，证明没有静默丢写）
export async function conflictCount() { return db.conflictCount() }

// 冲突副本列表（设置页可视化 + 可恢复）
export async function listConflicts() {
  const list = await db.allConflicts()
  return list.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
}
export async function clearConflicts() { return db.clearConflicts() }

/**
 * 恢复某个冲突副本的本地版本：把它写回本地库并标 dirty，下一次同步会以
 * 「服务端 rev + 1」重新提交（用服务端 rev 作为基线，避免又撞一次 conflict）。
 * resolved=1 的记录视为已处理（采用服务端版本），直接删除副本。
 */
export async function resolveConflict(id, keepLocal) {
  if (!id) throw new Error('缺少条目 id')
  if (!keepLocal) {
    // 采用服务端版本：本地已是服务端胜出版本（pushDirty 已按 server rev 校准），清掉副本即可
    await db.clearConflict(id)
    return { id, action: 'server' }
  }
  const rec = (await db.allConflicts()).find((c) => c.id === id)
  if (!rec || !rec.local) throw new Error('冲突副本不存在或已处理')
  const base = (rec.server && rec.server.Rev) || (rec.local.rev || 0)
  const src = { ...rec.local, rev: base, dirty: 1, deleted: 0 }
  await db.putItem(src)
  await db.clearConflict(id)
  return { id, action: 'local', rev: base }
}

// ---- 设置（跨端同步，与 Web 端共用 settings 表） ----
// 设置读取失败的全局回调（设置页用它亮横幅；不设则只记日志）
let settingErrorHandler = null
export function setSettingErrorHandler(fn) { settingErrorHandler = fn }

export async function getSetting(key, fallback = '') {
  // 服务端优先；NAS 不可达时回落到本地缓存（而不是默认值），
  // 避免"网络抖一下，用户的分类/壁纸/纪念日看起来被重置"。
  // ⚠️ 失败时通过 settingErrorHandler 上报：静默回落默认值会让用户以为设置"坏了/不生效"。
  return getSettingCached(
    chrome.storage.local,
    async (k) => req(`/api/settings?key=${encodeURIComponent(k)}`),
    key,
    fallback,
    (issue, detail, k) => {
      console.warn(`[kwinkguide:settings] ${k} 读取失败（${issue}）：${detail}`)
      if (settingErrorHandler) settingErrorHandler(issue, detail, k)
    },
  )
}
// 设置写入带乐观并发校验：先读当前 rev，再带 if_rev 提交。
// 两端同时改同一设置（分类/纪念日/壁纸…）时，后写方会拿到 409 + 服务端现值，
// 基于最新值重试一次——把"静默覆盖"变成"可见的一次重试"。
export async function setSetting(key, value) {
  const q = `?key=${encodeURIComponent(key)}`
  const put = (rev) => req(`/api/settings${q}`, {
    method: 'PUT',
    body: JSON.stringify({ key, value, if_rev: rev }),
  })
  const cur = await req(`/api/settings${q}`)
  try {
    const r = await put(cur.rev || 0)
    await chrome.storage.local.set({ ['cache.setting.' + key]: { value: String(value), at: Date.now() } }).catch(() => {})
    return r
  } catch (e) {
    if (e && e.status === 409) {
      console.warn('[kwinkguide:settings] %s 已被其他端修改，基于最新值重试', key)
      const latest = await req(`/api/settings${q}`)
      return await put(latest.rev || 0)
    }
    throw e
  }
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

// 分类图标预设：新建分类时随机分配。
// 侧栏「＋」与条目弹窗里的「＋ 新建分类…」共用这一份，与 NAS 端同一套图标。
export const GROUP_ICONS = ['📁', '⭐', '🛠️', '🎬', '🎮', '📚', '💼', '🌐', '🎵', '🛒']
export function pickGroupIcon() {
  return GROUP_ICONS[Math.floor(Math.random() * GROUP_ICONS.length)]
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
  const key = 'news:' + (source || 'sina')
  const cached = await readCard(await chrome.storage.local.get(CARD_CACHE_PREFIX + key))
  try {
    const d = await req('/api/news' + (source ? '?source=' + encodeURIComponent(source) : ''))
    await writeCard(key, d, 10 * 60 * 1000)
    return d
  } catch (e) {
    // 服务端不可达：用缓存兜底（刷新后仍能看到上次的资讯）
    if (cached) return cached
    throw e
  }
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
  await saveItemsSnapshot().catch(() => {})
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
  await saveItemsSnapshot().catch(() => {})
  triggerSync()
}

export function triggerSync() {
  try {
    chrome.runtime.sendMessage({ type: 'sync' }, () => void chrome.runtime.lastError)
  } catch { /* SW 未就绪等场景忽略，下一轮 alarm 兜底 */ }
}
