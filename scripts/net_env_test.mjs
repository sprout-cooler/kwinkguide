#!/usr/bin/env node
// shared/net-env.js 纯逻辑单测：内外网地址选择、单地址短路、探测失败兜底、混合内容拦截。
// 运行：node scripts/net_env_test.mjs
//
// 为什么单独测：这段判断是"点导航条目到底跳到哪个地址"的唯一入口，两端共用。
// 规则错一位的表现是"某类条目点了打不开 / 打开错的地址"，在页面上很难复现定位，
// 必须有可回归的断言（探测用注入的假函数，不依赖真实网络）。

import {
  parseNetMode, isPrivateHost, originOf, sameUrl, pageIsOnLan,
  detectNetEnv, resolveNavUrl, probeReachable, PROBE_TIMEOUT, NET_TIP_NO_URL,
} from '../shared/net-env.js'

let pass = 0
function ok(msg) { pass++; console.log('✅ ' + msg) }
function fail(msg) { console.error('❌ ' + msg); process.exit(1) }
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    fail(msg + `\n   期望 ${JSON.stringify(b)}\n   实际 ${JSON.stringify(a)}`)
  }
}

// 假探测：记录被探测的地址，按预设结果返回
function fakeProbe(result) {
  const calls = []
  const fn = async (url) => { calls.push(url); return result }
  fn.calls = calls
  return fn
}

// 条目工厂：只写用得到的三个地址字段
const item = (url, lan, wan) => ({ id: 'x', type: 'link', title: 'T', url, lan_url: lan, wan_url: wan })

const LAN = 'http://192.168.1.10:8096'
const WAN = 'https://jellyfin.example.com'

async function main() {
  // ── 基础解析 ──────────────────────────────────────────────
  eq(parseNetMode('LAN'), 'lan', 'parseNetMode 大小写不敏感')
  eq(parseNetMode('xxx'), 'auto', 'parseNetMode 非法值回落 auto（绝不能当成强制内网/外网）')
  eq(parseNetMode(''), 'auto', 'parseNetMode 空值回落 auto')
  ok('parseNetMode：auto / lan / wan + 非法值兜底')

  // ── 私网主机判断 ──────────────────────────────────────────
  for (const h of ['192.168.1.10', '10.0.0.5', '172.16.3.9', '172.31.0.1', '127.0.0.1',
    'localhost', 'nas.local', 'nas.lan', '::1']) {
    if (!isPrivateHost(h)) fail(`isPrivateHost 应判定为私网：${h}`)
  }
  for (const h of ['8.8.8.8', 'jellyfin.example.com', '172.32.0.1', '172.15.0.1', '']) {
    if (isPrivateHost(h)) fail(`isPrivateHost 不应判定为私网：${h}`)
  }
  ok('isPrivateHost：私网段 / 本机名 / 公网地址区分正确')

  // ── origin / 同地址判定 ───────────────────────────────────
  eq(originOf('http://192.168.1.10:8096/path?x=1'), 'http://192.168.1.10:8096', 'originOf 取 scheme://host:port')
  eq(originOf(''), '', 'originOf 空地址返回空串')
  eq(originOf('not a url'), '', 'originOf 非法地址返回空串')
  if (!sameUrl('http://192.168.1.10:8096/', 'http://192.168.1.10:8096')) fail('sameUrl 应忽略末尾斜杠')
  if (sameUrl(LAN, WAN)) fail('sameUrl 不应把不同地址判成同一个')
  ok('originOf / sameUrl：用于"内外网被回填成同一个"的识别')

  // ── 规则 2：只有一个地址 → 不检测，直接打开 ────────────────
  {
    const p = fakeProbe(true)
    const r = await resolveNavUrl(item('', LAN, ''), { probe: p })
    eq(r, { url: LAN, env: 'single' }, '只填内网地址 → 直接开内网地址')
    eq(p.calls, [], '只填内网地址时不得发起探测（否则白等超时）')
  }
  {
    const p = fakeProbe(false)
    const r = await resolveNavUrl(item('', '', WAN), { probe: p })
    eq(r, { url: WAN, env: 'single' }, '只填外网地址 → 直接开外网地址')
    eq(p.calls, [], '只填外网地址时不得发起探测')
  }
  {
    // 历史数据：编辑弹窗把空的内网/外网回填成主地址 → 三个字段一模一样
    const p = fakeProbe(true)
    const r = await resolveNavUrl(item(LAN, LAN, LAN), { probe: p })
    eq(r, { url: LAN, env: 'single' }, '内外网被回填成同一地址 → 视为单地址，不检测')
    eq(p.calls, [], '回填成同一地址时不得发起探测')
  }
  {
    const r = await resolveNavUrl(item('https://a.com', '', ''), { probe: fakeProbe(true) })
    eq(r, { url: 'https://a.com', env: 'single' }, '只填主地址 → 直接开主地址')
  }
  {
    const r = await resolveNavUrl(item('', '', ''), { probe: fakeProbe(true) })
    eq(r, { url: '', env: 'single' }, '一个地址都没填 → url 为空（由调用方提示）')
    if (!NET_TIP_NO_URL) fail('必须导出"未设置地址"的提示文案')
  }
  ok('规则 2：单地址条目（含回填成同一地址）不探测、直接打开')

  // ── 规则 1：内外网都有 → 按环境择优 ───────────────────────
  {
    const p = fakeProbe(true)
    const r = await resolveNavUrl(item('', LAN, WAN), { probe: p })
    eq(r, { url: LAN, env: 'lan' }, '内网地址可达 → 开内网地址')
    eq(p.calls, [LAN], '探测目标应是内网地址')
  }
  {
    const p = fakeProbe(false)
    const r = await resolveNavUrl(item('', LAN, WAN), { probe: p })
    eq(r, { url: WAN, env: 'wan' }, '内网地址不可达 → 开外网地址')
  }
  {
    const p = fakeProbe(true)
    const r = await resolveNavUrl(item('https://main.example.com', LAN, WAN), { probe: p })
    eq(r, { url: LAN, env: 'lan' }, '内外网齐全时主地址不参与选择（内网环境）')
  }
  ok('规则 1：内外网都填 → 内网可达走内网，不可达走外网')

  // ── 强制模式 ──────────────────────────────────────────────
  {
    const p = fakeProbe(true)
    const r = await resolveNavUrl(item('', LAN, WAN), { mode: 'wan', probe: p })
    eq(r, { url: WAN, env: 'wan' }, '强制外网 → 即使内网可达也走外网')
    eq(p.calls, [], '强制模式不得探测')
  }
  {
    const p = fakeProbe(false)
    const r = await resolveNavUrl(item('', LAN, WAN), { mode: 'lan', probe: p })
    eq(r, { url: LAN, env: 'lan' }, '强制内网 → 走内网地址')
    eq(p.calls, [], '强制模式不得探测')
  }
  ok('强制模式：lan / wan 直接生效且不探测')

  // ── 规则 3：判断失败兜底 ──────────────────────────────────
  {
    // 真实探测函数遇到非法地址必须自己吞掉、返回"不可达"，绝不能把异常抛给点击流程
    let threw = false
    let r1 = null
    try {
      r1 = await probeReachable('not a url', { timeout: 50 })
    } catch { threw = true }
    if (threw) fail('probeReachable 遇到非法地址不应抛错')
    eq(r1, false, 'probeReachable 非法地址 → 不可达')

    const p = fakeProbe(false)
    const r = await resolveNavUrl(item('', LAN, WAN), { probe: p })
    eq(r, { url: WAN, env: 'wan' }, '探测不通 → 回落外网地址（保证点得开）')
  }
  ok('规则 3：探测失败不抛错，回落外网地址')

  // ── 页面自身就在内网 → 免探测（NAS 端最常见场景） ─────────
  {
    const prev = globalThis.location
    globalThis.location = { protocol: 'http:', hostname: '192.168.1.10' }
    try {
      pageIsOnLan() || fail('http 页面在私网 IP 上时应判定为内网')
      const p = fakeProbe(false)
      const r = await resolveNavUrl(item('', LAN, WAN), { probe: p })
      eq(r, { url: LAN, env: 'lan' }, '页面本身在私网 → 直接开内网地址')
      eq(p.calls, [], '页面本身在私网时不得再探测（零延迟）')
    } finally {
      globalThis.location = prev
    }
  }
  {
    const prev = globalThis.location
    globalThis.location = { protocol: 'http:', hostname: 'nas.example.com' }
    try {
      pageIsOnLan() && fail('公网域名的 http 页面不应判定为内网')
    } finally {
      globalThis.location = prev
    }
  }
  ok('页面主机快路径：私网 IP → 免探测直判内网；公网域名不误判')

  // ── 插件页（chrome-extension://）不适用页面快路径 ─────────
  {
    const prev = globalThis.location
    globalThis.location = { protocol: 'chrome-extension:', hostname: 'abcdefghijklmnop' }
    try {
      pageIsOnLan() && fail('插件页 origin 不是 http/https，不应走页面快路径')
      const p = fakeProbe(true)
      const r = await resolveNavUrl(item('', LAN, WAN), { probe: p })
      eq(r, { url: LAN, env: 'lan' }, '插件页 → 靠探测内网地址判断环境')
    } finally {
      globalThis.location = prev
    }
  }
  ok('插件页：chrome-extension:// 走地址探测，不误用页面快路径')

  // ── 混合内容：https 页面探测 http 目标 → 测不了，按失败兜底 ─
  {
    const prev = globalThis.location
    globalThis.location = { protocol: 'https:', hostname: 'nas.example.com' }
    try {
      const p = fakeProbe(true)
      const r = await resolveNavUrl(item('', LAN, WAN), { probe: p })
      eq(r, { url: WAN, env: 'wan' }, 'https 页面 + http 内网地址 → 无法探测，回落外网')
      eq(p.calls, [], '混合内容会被浏览器拦掉，不必发起探测')
      const env = await detectNetEnv({ mode: 'auto', lanUrl: LAN, probe: p })
      eq(env, 'unknown', 'detectNetEnv 在混合内容场景返回 unknown（测不了 ≠ 内网不可达）')
    } finally {
      globalThis.location = prev
    }
  }
  {
    const prev = globalThis.location
    globalThis.location = { protocol: 'https:', hostname: 'nas.example.com' }
    try {
      const p = fakeProbe(true)
      const r = await resolveNavUrl(item('', 'http://127.0.0.1:8096', WAN), { probe: p })
      eq(r, { url: 'http://127.0.0.1:8096', env: 'lan' }, 'https 页面探测 127.0.0.1 不算混合内容（浏览器允许）')
    } finally {
      globalThis.location = prev
    }
  }
  ok('混合内容：https→http 私网地址不探测、回落外网；localhost 仍可探测')

  // ── 无内网地址时 detectNetEnv 返回 unknown（由调用方兜底） ─
  {
    const env = await detectNetEnv({ mode: 'auto', lanUrl: '', probe: fakeProbe(true) })
    eq(env, 'unknown', '没有内网地址可探 → unknown')
  }
  eq(PROBE_TIMEOUT, 1500, '探测超时默认 1500ms（太短误判、太长点击像卡住）')
  ok('边界：无内网地址 → unknown；探测超时值锁定 1500ms')

  console.log(`\n🎉 net-env 全部通过（${pass} 组）`)
}

main().catch((e) => { console.error('❌ 测试异常：', e); process.exit(1) })
