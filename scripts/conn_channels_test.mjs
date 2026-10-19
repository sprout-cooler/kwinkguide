#!/usr/bin/env node
// 连接通道单测：验证"缺设备令牌时网关通道仍可用"与"旧版令牌键名自动迁移"。
// 运行：node scripts/conn_channels_test.mjs
//
// 背景（2026-10-19 真实故障）：插件设置页所有读取失败，报"未连接 NAS（请完成账号授权或配对）"。
// 根因有两层：
//   ① req() 的前置检查把"缺设备令牌"当成一票否决 —— 而网关通道靠 fnOS 登录态、**不需要 Bearer**，
//      于是唯一还能用的通道被自己堵死；
//   ② 早期版本把令牌存在 auth.access_token，新代码只读 auth.token → 升级后 auth 对象在、token 是 undefined。
// 本用例直接驱动 sync.js 的通道选择逻辑（用假 chrome.storage + 假 fetch）验证这两点。

import assert from 'node:assert'

// ---- 假浏览器环境 ----
const store = {}
globalThis.chrome = {
  storage: {
    local: {
      async get(keys) {
        const out = {}
        for (const k of [].concat(keys)) if (k in store) out[k] = store[k]
        return out
      },
      async set(obj) { Object.assign(store, obj) },
      async remove(keys) { for (const k of [].concat(keys)) delete store[k] },
    },
  },
  runtime: { getManifest: () => ({ version: 'test' }) },
}

let fetchHandler = null
globalThis.fetch = async (url, opts = {}) => {
  if (fetchHandler) return fetchHandler(url, opts)
  return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', service: 'kwinkguide' }) }
}
globalThis.AbortController = class { constructor() { this.signal = {} } abort() {} }

const sync = await import('../extension/src/shared/sync.js')
let pass = 0
const ok = (m) => { console.log('✅ ' + m); pass++ }

// ── ① 旧版令牌键名自动迁移 ──
store.auth = { device_id: 'dev-1', access_token: 'legacy-token-value', username: 'u' }
store.nasOrigin = 'http://10.0.0.9:39232'
store.gatewayBase = ''
let cfg = await sync.getConfig()
assert.equal(cfg.auth.token, 'legacy-token-value', '旧版 access_token 应被识别为 token')
assert.equal(store.auth.token, 'legacy-token-value', '迁移应写回 storage')
ok('旧版令牌键名自动迁移（auth.access_token → auth.token）')

// ── ② 缺令牌 + 有网关 → 仍能走网关（不因缺令牌一票否决）──
store.auth = { device_id: 'dev-1', username: 'u' }   // 无 token
store.nasOrigin = ''
store.gatewayBase = 'http://10.0.0.9:5666/app/kwinkguide'
const st = sync.connState(await sync.getConfig())
assert.equal(st.hasGateway, true)
assert.equal(st.hasToken, false)
assert.equal(st.hasDirect, false)
ok('状态快照正确：无直连、有网关、无令牌')

let called = []
fetchHandler = async (url) => {
  called.push(url)
  return { ok: true, status: 200, text: async () => JSON.stringify({ value: 'cached-setting', rev: 1 }) }
}
const val = await sync.getSetting('nav.groups', '[]')
assert.equal(val, 'cached-setting', '缺令牌时应能通过网关读到设置')
assert.ok(called.some((u) => u.includes('5666')), '请求应走网关地址，实际：' + called.join(','))
ok('缺设备令牌时仍走通网关通道（fnOS 会话鉴权，不依赖 Bearer）')

// ── ③ 无地址无令牌 → 明确报"未配置 NAS 地址"（而不是笼统的"未连接 NAS"）──
// 注意：getSetting 按设计会回落缓存/默认值、不向外抛错（这正是"静默"的来源），
// 所以这里用底层 req 断言真实错误，同时验证 getSetting 会把失败上报给错误处理器。
store.nasOrigin = ''
store.gatewayBase = ''
store.auth = null
let err = null
try {
  await sync.req('/api/settings?key=nav.groups')
} catch (e) { err = e }
assert.ok(err, '无地址时必须报错')
assert.equal(err.code, 'NO_ADDRESS', '错误码应为 NO_ADDRESS，实际：' + err.code)
assert.ok(/未配置 NAS 地址/.test(err.message), '错误文案应指明缺地址，实际：' + err.message)
assert.ok(err.state && typeof err.state.hasToken === 'boolean', '错误应带状态快照')
ok('无地址时报错可定位（NO_ADDRESS + 状态快照）')

// getSetting 必须把失败上报（否则用户永远看不到原因）
let reported = null
sync.setSettingErrorHandler((issue, detail) => { reported = { issue, detail } })
await sync.getSetting('nav.groups', '[]')
assert.ok(reported, 'getSetting 失败时必须上报给错误处理器')
assert.equal(reported.issue, 'auth', '无地址应归类为 auth 类（需重新授权/配对），实际：' + reported.issue)
ok('getSetting 读取失败会主动上报（不再静默）')

// ── ④ 只有直连且缺令牌 → 明确报"缺少设备令牌" ──
store.nasOrigin = 'http://10.0.0.9:39232'
store.gatewayBase = ''
store.auth = { device_id: 'dev-1' }
err = null
try {
  await sync.req('/api/settings?key=nav.groups')
} catch (e) { err = e }
assert.ok(err)
assert.equal(err.code, 'NO_TOKEN', '错误码应为 NO_TOKEN，实际：' + (err && err.code))
assert.ok(/缺少设备令牌/.test(err.message), '错误文案应指明缺令牌，实际：' + (err && err.message))
ok('仅直连且缺令牌时报错可定位（NO_TOKEN）')

// ── ⑤ 直连 401 → 仍会尝试网关（令牌失效不直接判死）──
store.nasOrigin = 'http://10.0.0.9:39232'
store.gatewayBase = 'http://10.0.0.9:5666/app/kwinkguide'
store.auth = { device_id: 'dev-1', token: 'stale-token' }
called = []
fetchHandler = async (url) => {
  called.push(url)
  if (url.includes('39232')) return { ok: false, status: 401, text: async () => JSON.stringify({ error: 'invalid token' }) }
  return { ok: true, status: 200, text: async () => JSON.stringify({ value: 'via-gateway', rev: 1 }) }
}
const v2 = await sync.getSetting('nav.groups', '[]')
assert.equal(v2, 'via-gateway', '直连 401 后应回退网关')
assert.ok(called.some((u) => u.includes('5666')), '应尝试过网关')
ok('直连 401 自动回退网关（不因令牌失效直接判死）')

console.log(`\n连接通道单测：${pass} 项全部通过`)
