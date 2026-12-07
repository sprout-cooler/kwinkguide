#!/usr/bin/env node
// 配对鉴权守卫（静态断言 + 可选在线负向断言），防 2026-12-07 飞牛审核打回项复发。
//
// 运行：
//   node scripts/auth_guard_test.mjs                       # 只跑静态源码断言
//   node scripts/auth_guard_test.mjs http://127.0.0.1:39299  # 加跑设备端口在线负向断言
//
// 背景（审核原文）：「设备直连端口监听公网 0.0.0.0，匿名可发起设备配对并取得配对码。请补充访问鉴权。」
// 修复要点（缺一不可）：
//   ① 配对码「生成」(/api/pair/start) 只在网关引擎注册；设备直连端口返回 403 GATEWAY_ONLY。
//   ② 配对码「兑换」(/api/pair) 两引擎保留，但按客户端 IP 限流（pair_guard.go），防 6 位码爆破。
//   ③ 正常流程不受影响：Web 自配对经网关、插件方式一(账号授权)不碰配对码、方式二在设备端口兑换。

import { readFileSync } from 'node:fs'
import assert from 'node:assert'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const mainGo = readFileSync(path.join(ROOT, 'app/server/main.go'), 'utf8')
const apiGo = readFileSync(path.join(ROOT, 'app/server/api.go'), 'utf8')
let guardGo = ''
try {
  guardGo = readFileSync(path.join(ROOT, 'app/server/pair_guard.go'), 'utf8')
} catch {
  assert.fail('缺少 app/server/pair_guard.go（兑换限流模块）')
}

let passed = 0
const ok = (msg) => { passed++; console.log('✅', msg) }

// ---- 静态断言：源码结构 ----
assert.match(mainGo, /func registerAPI\(r \*gin\.Engine, cfg config, store \*Store, deviceMode bool\)/,
  'registerAPI 必须带 deviceMode 参数区分两引擎')
ok('registerAPI 按 deviceMode 区分网关/设备引擎')

// deviceMode 分支内 pair/start 返回 403（GATEWAY_ONLY）
const deviceBranch = mainGo.match(/if deviceMode \{([\s\S]*?)\n\s*\} else \{/)?.[1] || ''
assert.match(deviceBranch, /api\.POST\("\/pair\/start"/, '设备模式分支必须注册 /pair/start 为拒绝 handler')
assert.match(deviceBranch, /StatusForbidden/, '设备模式 pair/start 必须返回 403')
assert.match(deviceBranch, /GATEWAY_ONLY/, '设备模式 pair/start 拒绝码必须是 GATEWAY_ONLY')
ok('设备端口 pair/start 返回 403 GATEWAY_ONLY')

// 网关分支保留真实 handlePairStart
assert.match(mainGo, /registerAPI\(r, cfg, store, false\)/, '网关引擎必须 deviceMode=false')
assert.match(mainGo, /registerAPI\(r, cfg, store, true\)/, '设备引擎必须 deviceMode=true')
ok('网关 true/设备 false 调用点正确（网关保留生成码能力）')

// 兑换两引擎都保留
assert.match(mainGo, /api\.POST\("\/pair", handlePairRedeem\(store\)\)/, '/api/pair 兑换必须两引擎共用注册')
ok('/api/pair 兑换仍注册（插件方式二/独立形态不受影响）')

// 兑换限流已接入
assert.match(apiGo, /redeemLimiter\.blocked\(/, 'handlePairRedeem 必须检查限流')
assert.match(apiGo, /redeemLimiter\.recordFail\(/, '兑换失败必须计数')
assert.match(apiGo, /redeemLimiter\.reset\(/, '兑换成功必须清零（不误伤正常用户）')
assert.match(apiGo, /StatusTooManyRequests/, '限流命中应返回 429')
assert.match(apiGo, /c\.ClientIP\(\)/, '限流必须按客户端 IP 维度')
ok('兑换限流三件套：blocked / recordFail / reset + 429 + 按 IP')

// 限流模块关键常量
assert.match(guardGo, /pairRedeemMaxFailures\s*=\s*10/, '失败阈值应为 10')
assert.match(guardGo, /pairRedeemWindow\s*=\s*10\s*\*\s*time\.Minute/, '窗口应为 10 分钟')
assert.match(guardGo, /sync\.Mutex/, '限流计数必须并发安全')
ok('限流参数：10 次 / 10 分钟 / 互斥锁')

// ---- 可选：在线负向断言（服务运行时）----
const deviceBase = process.argv[2]
if (deviceBase) {
  const base = deviceBase.replace(/\/+$/, '')
  const post = async (p, body) => {
    const res = await fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let data = null
    try { data = await res.json() } catch { /* ignore */ }
    return { status: res.status, data }
  }
  const start = await post('/api/pair/start')
  assert.equal(start.status, 403, `设备端口 pair/start 应 403，实际 ${start.status}`)
  assert.equal(start.data?.code, 'GATEWAY_ONLY', '拒绝码应为 GATEWAY_ONLY')
  ok('[在线] 设备端口匿名 pair/start → 403 GATEWAY_ONLY')

  // 连续错误兑换触发 429（前 10 次 403，第 11 次起 429）
  const statuses = []
  for (let i = 0; i < 12; i++) {
    const r = await post('/api/pair', { code: '000000', name: 'brute-guard' })
    statuses.push(r.status)
  }
  assert.ok(statuses.slice(0, 10).every((s) => s === 403), '前 10 次错误兑换应 403：' + statuses.join(','))
  assert.ok(statuses.slice(10).every((s) => s === 429), '第 11 次起应 429：' + statuses.join(','))
  ok('[在线] 6 位码爆破 10 次后触发 429')
}

console.log(`\n配对鉴权守卫：${passed} 项通过`)
