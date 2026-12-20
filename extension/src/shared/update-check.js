// 「检查更新」共用实现：background（扩展图标右键菜单）与新标签页胶囊共用同一套规则。
//
// ⚠️ 为什么不能直接比发行版 tag（实测 2026-12-20 取 Gitee releases/latest）：
//   本项目发行版 tag 是**应用**版本（tag_name=v0.5.63），插件 zip 只是该发行版的附件
//   （kwinkguide-ext-0.4.54-chrome_20261218.zip）。直接拿 tag 与插件版本比，会把应用版本
//   当成「插件有新版本」（0.5.63 > 0.4.54），每次都误报。因此插件最新版本从**附件名**取。
//
// 版本比较规则与应用端 app/server/update_check.go 的 compareVer 一致：
// 只看前三段数字，忽略 v 前缀与后缀；任一侧解析不出就当「无更新」，避免误报。

export const GITEE_OWNER = 'cool_fashion_palace_2514978304'
export const GITEE_REPO = 'kwink-guide'
export const REPO_URL = `https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}`
export const RELEASES_URL = REPO_URL + '/releases'
export const LATEST_API = `https://gitee.com/api/v5/repos/${GITEE_OWNER}/${GITEE_REPO}/releases/latest`
// 只申请 gitee.com 这一个源（manifest 的 optional_host_permissions 已含 https://*/*，
// 这里申请的是它的子集，不需要新增/扩大任何声明，安装时也不会多出权限警告）。
export const GITEE_ORIGIN = 'https://gitee.com/*'

export function parseVer(v) {
  const s = String(v || '').trim().replace(/^[vV]/, '')
  if (!s) return null
  const out = [0, 0, 0]
  const fields = s.split('.')
  for (let i = 0; i < fields.length && i < 3; i++) {
    const m = /^\d+/.exec(fields[i])
    if (!m) break
    out[i] = Number(m[0])
  }
  return out
}

export function compareVer(a, b) {
  const pa = parseVer(a)
  const pb = parseVer(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

// 插件包附件名：kwinkguide-ext-<版本>-<目标>_<日期>.zip
export function pluginVersionOfAsset(name) {
  const m = /^kwinkguide-ext-(\d+\.\d+\.\d+)-(?:chrome|edge|firefox)_/.exec(String(name || ''))
  return m ? m[1] : ''
}

async function fetchJson(url, ms) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : 0
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined,
    })
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status)
      err.status = res.status
      throw err
    }
    return await res.json()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 查最新插件版本。永不抛异常：任何失败都折叠成 { ok:false, reason, message }，
 * 让调用方一律能给出「暂时无法检查更新，可直接去仓库查看」的降级提示。
 * reason: no-asset（最新发行版里没有插件包）/ no-release（404）/ network（含超时、非 JSON）
 */
export async function checkLatest(current, timeoutMs = 8000) {
  const cur = String(current || '')
  try {
    const rel = await fetchJson(LATEST_API, timeoutMs)
    let best = ''
    for (const a of (rel && rel.assets) || []) {
      const ver = pluginVersionOfAsset(a.name)
      if (ver && (!best || compareVer(ver, best) > 0)) best = ver
    }
    if (!best) {
      return {
        ok: false,
        current: cur,
        reason: 'no-asset',
        message: '更新源的最新发行版里没有找到插件包。',
        releaseUrl: RELEASES_URL,
      }
    }
    // 地址只认「tag 与插件版本同名」的发行版；否则退回发行版列表页，
    // 避免把用户带到应用版本的发行版页面（那里下载到的是 fpk）。
    const tag = String((rel && rel.tag_name) || '').replace(/^[vV]/, '')
    return {
      ok: true,
      current: cur,
      latest: best,
      hasUpdate: compareVer(best, cur) > 0,
      releaseUrl: tag === best ? String(rel.html_url || `${RELEASES_URL}/tag/v${best}`) : RELEASES_URL,
      notes: String((rel && rel.body) || ''),
      publishedAt: String((rel && (rel.created_at || rel.released_at)) || ''),
    }
  } catch (e) {
    const notFound = e && e.status === 404
    return {
      ok: false,
      current: cur,
      reason: notFound ? 'no-release' : 'network',
      message: notFound
        ? '更新源上还没有正式发布记录。'
        : `无法连接更新服务（${(e && e.message) || '未知错误'}）。`,
      releaseUrl: RELEASES_URL,
    }
  }
}

/**
 * 申请 gitee.com 的可选主机权限（扩展图标右键点击的用户手势里调用）。
 * 返回值仅用于诊断日志：granted / already / denied / unsupported / error:<原文>。
 * 失败**不阻塞**检查 —— 网络请求本身可能不需要该权限（Gitee 回 ACAO:*），
 * 拿不到权限时由 checkLatest 的失败分支降级提示。
 */
export async function ensureGiteePermission() {
  const api = globalThis.chrome ?? globalThis.browser
  const p = api && api.permissions
  if (!p || !p.request || !p.contains) return 'unsupported'
  try {
    if (await p.contains({ origins: [GITEE_ORIGIN] })) return 'already'
    const ok = await p.request({ origins: [GITEE_ORIGIN] })
    return ok ? 'granted' : 'denied'
  } catch (e) {
    return 'error:' + String((e && e.message) || e)
  }
}

/** 用扩展内页面展示结果：独立小窗口优先，被策略拦下时退回新标签页 */
export function openUpdateResultPage(result) {
  const api = globalThis.chrome ?? globalThis.browser
  const q = new URLSearchParams()
  q.set('state', result.ok ? (result.hasUpdate ? 'available' : 'latest') : 'failed')
  q.set('current', String(result.current || ''))
  if (result.latest) q.set('latest', String(result.latest))
  q.set('url', String(result.releaseUrl || RELEASES_URL))
  if (!result.ok) {
    q.set('reason', String(result.reason || 'network'))
    q.set('message', String(result.message || ''))
  }
  const page = api.runtime.getURL('update.html') + '?' + q.toString()
  try {
    api.windows.create({ url: page, type: 'popup', width: 460, height: 400, focused: true }, (win) => {
      if (api.runtime.lastError || !win) api.tabs.create({ url: page })
    })
  } catch {
    api.tabs.create({ url: page })
  }
}

/** 右键「检查更新」的完整链路：取最新版 → 失败时才申请可选权限并重试一次 → 开结果页。
 *
 * 为什么不是「先申请权限再请求」（2026-12-20 实测，Chromium 143 + 本插件解包加载）：
 *   ① 扩展 SW 直接 fetch Gitee releases/latest **不需要**任何 host 权限就成功
 *      （HTTP 200 / 4894 字节；Gitee 该接口回 `Access-Control-Allow-Origin: *`）；
 *   ② 无用户手势时 `chrome.permissions.request` 抛
 *      "This function must be called during a user gesture"；
 *   ③ manifest 只写 `optional_host_permissions` 的安装警告实测为 `[]`（可选权限不产生安装警告），
 *      若改成静态 `host_permissions: ["https://gitee.com/*"]` 会多出
 *      「读取和更改您在 gitee.com 上的数据」。
 *   所以正常路径不打扰用户；只有请求真失败了（网络/跨域策略变化）才在这一次点击的手势里申请
 *   权限并重试一次，仍然失败就降级展示，不弹无意义的授权框。
 */
export async function runUpdateCheck() {
  const api = globalThis.chrome ?? globalThis.browser
  const current = api.runtime.getManifest().version
  let result = await checkLatest(current)
  let perm = 'skipped'
  if (!result.ok && result.reason === 'network') {
    perm = await ensureGiteePermission()
    if (perm === 'granted') {
      const retry = await checkLatest(current)
      if (retry.ok) result = retry
    }
  }
  try {
    console.log(`[kwinkguide] 检查更新：current=${current} latest=${result.latest || '-'} ` +
      `ok=${result.ok} reason=${result.reason || '-'} permission=${perm}`)
  } catch { /* 日志失败不影响结果展示 */ }
  openUpdateResultPage(result)
  return { perm, result }
}
