// Dock 逻辑单一来源（两端共用：NAS Web 前端 + 浏览器扩展新标签页）
//
// 【为什么抽出来】Dock 的"显示哪些、按什么顺序、几个"是一组纯展示规则，
// 此前两端各写一份内联 computed（只取容器 + 按 pos 排序 + 硬编码 12 个）。
// 规则一旦分叉就会出现"NAS 上排好的顺序到插件里不对"这类难查的问题，
// 所以解析、规范化、筛选全部收敛到这里，两端只负责渲染。
//
// 【两种模式】
//   1. 默认模式（dock.items 为空）：自动收录**所有有地址的容器条目**，
//      按条目 pos 升序，取前 dock.max 个。这是历史行为，保证老用户零变化。
//   2. 自定义模式（dock.items 非空）：**完全按用户挑选的条目与顺序**显示，
//      不限容器类型（常用书签也能进 Dock），同样受 dock.max 上限约束。
//      用户一旦手动挑过就不再回退默认，否则"我刚拖的顺序又被打乱"。
//
// 【为什么属于个人偏好】Dock 决定的是"这台设备页面底部摆什么"，
// 不触碰 NAS 上任何进程、不改数据归属，纯粹是本机展示偏好 → 应双端同步。

/** Dock 默认最多显示多少个（设置项 dock.max 的兜底默认值）。 */
export const DOCK_MAX_DEFAULT = 12

/** Dock 条目上限（防止设置被手改成几百个导致底部条撑破视口）。 */
export const DOCK_MAX_LIMIT = 30

/**
 * 解析 dock.items（存的是 JSON 字符串，可能为空/非法/非数组）。
 * @returns {string[]} 有序、去重、剔空的条目 id 列表
 */
export function parseDockIds(raw) {
  if (!raw) return []
  let data = raw
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s || s === '[]') return []
    try {
      data = JSON.parse(s)
    } catch {
      // 设置被手改成非法 JSON：按"没配过"处理，绝不让整个页面崩在 computed 里
      return []
    }
  }
  if (!Array.isArray(data)) return []
  const out = []
  const seen = new Set()
  for (const v of data) {
    const id = typeof v === 'string' ? v.trim() : (v && typeof v === 'object' ? String(v.id || '').trim() : '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * 解析 dock.max（存的是字符串）。非法/超范围一律回落到默认 12，
 * 避免有人把设置写成 999 导致底部 Dock 横跨整屏。
 */
export function parseDockMax(raw) {
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n) || n <= 0) return DOCK_MAX_DEFAULT
  return Math.min(n, DOCK_MAX_LIMIT)
}

/**
 * 计算最终要显示的 Dock 条目。这是两端唯一的计算入口。
 * @param {object} o
 * @param {Array}  o.items      全部导航条目
 * @param {boolean} o.enabled   dock.enabled
 * @param {boolean} o.available Docker 是否可用（不可用时整体隐藏）
 * @param {boolean} o.readOnly  只读访客视图（Web 端分享链接）
 * @param {string} o.idsRaw     dock.items 原始值
 * @param {string} o.maxRaw     dock.max 原始值
 * @returns {Array} 已排序、已截断的条目
 */
export function computeDockItems({ items = [], enabled = true, available = true, readOnly = false, idsRaw = '', maxRaw = '' } = {}) {
  // 只读访客视图不显示 Dock：访客是来看导航的，底部再挂一排按钮是干扰
  if (!enabled || !available || readOnly) return []

  const max = parseDockMax(maxRaw)
  const picked = parseDockIds(idsRaw)

  // 自定义模式：按用户顺序取，跳过已被删除/无地址的条目
  if (picked.length) {
    const byId = new Map(items.filter((i) => i && i.id).map((i) => [i.id, i]))
    const out = []
    for (const id of picked) {
      const it = byId.get(id)
      if (!it || !it.url || it.deleted) continue
      out.push(it)
      if (out.length >= max) break
    }
    return out
  }

  // 默认模式：全部有地址的容器，按 pos 升序
  return items
    .filter((i) => i && i.type === 'container' && i.url && !i.deleted)
    .sort((a, b) => (a.pos || 0) - (b.pos || 0))
    .slice(0, max)
}

/**
 * Dock 管理面板用：可勾选的候选条目。
 * 默认模式只列容器（与默认行为一致），自定义模式下把有地址的条目全列出来，
 * 否则用户想"加个常用书签进 Dock"却根本看不到候选。
 */
export function dockCandidates(items = [], custom = false) {
  const list = items.filter((i) => i && i.url && !i.deleted)
  return custom ? list : list.filter((i) => i.type === 'container')
}

/** Dock 条目标题兜底：取首字（两端渲染字母头像用）。 */
export function dockInitial(title) {
  const s = String(title || '').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}