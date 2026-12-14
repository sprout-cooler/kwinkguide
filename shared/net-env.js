// 内外网环境判断与「该打开哪个地址」的单一来源（NAS Web 端 + 浏览器插件端共用）
//
// 【为什么抽出来】条目从 2026-12-13 起有 `url`（主地址）/ `lan_url`（内网）/ `wan_url`（外网）
// 三个地址字段，点开时到底用哪个是**同一套规则**。此前两端各自内联了
// `probeUrl` / `pickUrl`（NAS 端 frontend/src/App.vue、插件端 extension/src/newtab/App.vue
// 两份几乎逐字重复的代码），规则一旦分叉就会出现"NAS 上能打开、插件里打开错的地址"
// 这类极难查的问题 —— 所以判断逻辑全部收敛到本文件，两端只负责把 netMode 传进来。
//
// 【最终口径（用户 2026-12-15 明确）】
//   1. 同时填了内网 + 外网地址 → 判断当前环境：内网跳内网地址，外网跳外网地址；
//   2. 只有一个网址的条目（只有内网 / 只有外网 / 内网外网填成同一个）→
//      **不做任何检测**，直接打开那一个，保持原有体验、且不白等探测超时；
//   3. 判断失败（探测不通 / 被浏览器策略拦住）→ 回落到外网地址，
//      绝不出现"点了打不开"或"点了没反应"。
//
// 【为什么"只有一个网址"要单独判】编辑弹窗历史上会把空的内网/外网**回填成主地址**
//   （frontend/src/components/ItemModal.vue、extension/src/newtab/App.vue 的 save()），
//   所以"只填了内网地址"的条目在库里长得像"内外网都填了、而且一模一样"。
//   这类条目拿去探测纯属浪费 1.5 秒，且探测结果毫无意义 —— 用 sameUrl 判定后直接短路。
//
// 【环境怎么判】能拿到的信号只有两个，按可靠性从高到低用：
//   ① 页面自身所在主机的类型（仅 http/https 页面适用）：
//      NAS 端页面就是 NAS 自己服务的，若 `location.hostname` 是私网地址 / localhost / *.local，
//      那当前**必然**在内网 —— 免探测、零延迟，这是最常见的场景（http://192.168.x.x:5666）；
//   ② 探测条目的内网地址能否连上：能被浏览器连上（哪怕是 401/404）就说明这台私网主机
//      在当前网络里可达 → 内网；连不上 → 外网。
//      ⚠️ https 页面探测 http 目标会被混合内容策略直接拦掉（这不是"内网不可达"，是"测不了"），
//      这种情况返回 unknown，由 resolveNavUrl 按第 3 条口径回落外网。
//   插件新标签页的 origin 是 chrome-extension://，① 不适用（协议不是 http/https），直接走 ②。

/** 地址模式枚举（与设置项 net.mode 的取值一一对应）。 */
export const NET_MODES = ['auto', 'lan', 'wan']
export const NET_MODE_DEFAULT = 'auto'

/** 解析 net.mode：非法值一律回落 auto（绝不把未知值当成"强制内网/外网"）。 */
export function parseNetMode(raw) {
  const v = String(raw || '').trim().toLowerCase()
  return NET_MODES.includes(v) ? v : NET_MODE_DEFAULT
}

/** 条目一个地址都没填时的提示（两端同一句文案）。 */
export const NET_TIP_NO_URL = '该条目未设置地址，请编辑补充'

/** 探测内网可达性的默认超时（ms）：太短会在正常内网里误判，太长点击像卡住。 */
export const PROBE_TIMEOUT = 1500
/** 探测结果缓存时长（ms）：同一主机短时间内反复点击不重复探测。 */
export const PROBE_TTL = 60000

/**
 * 私网 / 本机主机名判断。
 * 只做**字符串层面**的判断（不做 DNS 解析）：内网地址按定义就是私网 IP 或本机名。
 */
export function isPrivateHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
  if (!h) return false
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0') return true
  // mDNS / 常见内网后缀
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true
  // IPv4 私网段 + 回环 + 链路本地
  return /^(?:10\.|127\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)
}

/** 取地址的 origin（scheme://host:port），非法/空返回 ''。探测只需要 origin 粒度。 */
export function originOf(url) {
  const s = String(url || '').trim()
  if (!s) return ''
  try {
    return new URL(s).origin
  } catch {
    return ''
  }
}

/** 地址归一化后的比较键（忽略 scheme/主机大小写、末尾斜杠、锚点）。 */
function urlKey(url) {
  const s = String(url || '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase()
  } catch {
    return s.replace(/\/+$/, '').toLowerCase()
  }
}

/** 两个地址是否指向同一个位置（用于识别"内外网地址被回填成同一个"）。 */
export function sameUrl(a, b) {
  const ka = urlKey(a)
  return !!ka && ka === urlKey(b)
}

// 探测结果缓存：origin → { ok, ts }。同一台内网主机多次点击只探测一次。
const probeCache = new Map()

/** 清空探测缓存（设置变化 / 调试用；正常流程不需要调用）。 */
export function clearProbeCache() {
  probeCache.clear()
}

/**
 * 当前页面自身是否就在内网（仅 http/https 页面有意义）。
 * 插件页 origin 是 chrome-extension:// —— 直接返回 false，交给地址探测去判断。
 */
export function pageIsOnLan() {
  if (typeof location === 'undefined' || !location) return false
  const proto = String(location.protocol || '')
  if (proto !== 'http:' && proto !== 'https:') return false
  return isPrivateHost(location.hostname)
}

/** https 页面探测 http 目标会被混合内容策略拦掉（localhost/127.0.0.1 例外）。 */
function probeBlockedByMixedContent(origin) {
  if (typeof location === 'undefined' || !location) return false
  if (String(location.protocol || '') !== 'https:') return false
  try {
    const u = new URL(origin)
    if (u.protocol !== 'http:') return false
    return !(u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
  } catch {
    return false
  }
}

/**
 * 探测某个地址所在主机当前是否可达（只判断"连得上"，不读响应内容）。
 *
 * 用 `mode:'no-cors'` + 只看 fetch 是否抛错：
 *   · 连上（含 401/404/重定向）→ 不抛错 → 可达；
 *   · 域名解析失败 / 连接超时 / 目标主机不存在 → 抛 TypeError → 不可达。
 * 探测目标取 origin（scheme://host:port），不带条目路径 —— 只要主机通，路径对不对不影响判断。
 *
 * @param {string} url 要探测的地址（取它的 origin）
 * @param {{timeout?:number, ttl?:number, now?:() => number}} [opts]
 * @returns {Promise<boolean>}
 */
export async function probeReachable(url, opts = {}) {
  const origin = originOf(url)
  if (!origin) return false
  const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : PROBE_TIMEOUT
  const ttl = Number(opts.ttl) >= 0 ? Number(opts.ttl) : PROBE_TTL
  const now = typeof opts.now === 'function' ? opts.now : Date.now

  const hit = probeCache.get(origin)
  if (hit && now() - hit.ts < ttl) return hit.ok

  let ok = false
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = setTimeout(() => {
    try { if (ctrl) ctrl.abort() } catch { /* 忽略：只是为了不悬挂 */ }
  }, timeout)
  try {
    await fetch(origin, {
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      signal: ctrl ? ctrl.signal : undefined,
    })
    ok = true
  } catch {
    ok = false
  } finally {
    clearTimeout(timer)
  }
  probeCache.set(origin, { ok, ts: now() })
  return ok
}

/**
 * 判断当前网络环境。
 * @param {{mode?:string, lanUrl?:string, probe?:Function}} o
 * @returns {Promise<'lan'|'wan'|'unknown'>}
 */
export async function detectNetEnv(o = {}) {
  const mode = parseNetMode(o.mode)
  // 强制模式直接返回，不探测（这是设置里给用户的显式开关）
  if (mode === 'lan' || mode === 'wan') return mode
  // ① 页面自己就在内网（私网 IP / localhost / *.local）—— 免探测，零延迟
  if (pageIsOnLan()) return 'lan'
  // ② 探测条目自己的内网地址
  const origin = originOf(o.lanUrl)
  if (!origin) return 'unknown'
  if (probeBlockedByMixedContent(origin)) return 'unknown'
  const probe = typeof o.probe === 'function' ? o.probe : probeReachable
  return (await probe(o.lanUrl)) ? 'lan' : 'wan'
}

/**
 * 解析条目此刻该打开的地址 —— **两端唯一入口**。
 *
 * 口径见文件头：单地址不探测；双地址按环境择优；判断不出环境时回落外网。
 *
 * @param {object} item 导航条目（含 url / lan_url / wan_url）
 * @param {{mode?:string, probe?:Function}} [opts] mode=设置项 net.mode；probe 供单测注入
 * @returns {Promise<{url:string, env:'lan'|'wan'|'single'}>} url 为空表示该条目没配任何地址
 */
export async function resolveNavUrl(item, opts = {}) {
  const it = item || {}
  const url = String(it.url || '').trim()
  const lan = String(it.lan_url || '').trim()
  const wan = String(it.wan_url || '').trim()

  // 规则 2：只有一个可用地址（或内外网被回填成同一个）→ 不检测，直接打开
  if (!lan || !wan || sameUrl(lan, wan)) {
    return { url: url || lan || wan, env: 'single' }
  }

  // 规则 1：内外网都有 → 按环境择优
  const env = await detectNetEnv({ mode: opts.mode, lanUrl: lan, probe: opts.probe })
  if (env === 'lan') return { url: lan, env: 'lan' }
  // 规则 3：wan 与 unknown 都走外网地址（判断失败也要点得开）
  return { url: wan, env: 'wan' }
}
