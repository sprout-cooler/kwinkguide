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
//      ⚠️ 从默认模式**首次**添加时，必须先把当前可见条目快照成基底
//      （dockBaselineIds / dockAddFromBaseline），否则"加一个书签"会让
//      原本自动收录的那一排容器全部消失。
//
// 【候选一律包含普通导航】2026-10-20 起 `dockCandidates` 不再按类型过滤：
// 新用户从未挑过东西时处于默认模式，若候选只列容器，就一个书签都看不到，
// 必须先乱挑一个容器才能"解锁"，与"添加现有导航"的需求直接冲突。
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
 *
 * 【2026-10-20 修正】此前默认模式只列容器（`custom ? list : list.filter(container)`），
 * 后果是：新用户从未挑过任何东西 → dock.items 为空 = 默认模式 → 候选区里
 * **一个普通导航项都看不到**，想加书签必须先随便挑个容器"进自定义模式"才找得到。
 * 这与"添加现有导航"的需求直接冲突，现改为**一律列出所有有地址的条目**，
 * 并带上类型标记（容器 / 链接）供 UI 区分。
 *
 * 候选一律要求：有地址（url 非空）且未被软删 —— 无地址的条目点了没反应，
 * 放进 Dock 只是占位置。
 */
export function dockCandidates(items = []) {
  return items
    .filter((i) => i && i.url && !i.deleted)
    .map((i) => ({ ...i, dockType: i.type === 'container' ? 'container' : 'link' }))
}

/**
 * 候选检索（标题 + 地址，大小写不敏感；空关键词返回全部）。
 * 与"添加容器"流程共用同一个候选数组，不另建数据源。
 */
export function searchDockCandidates(candidates = [], keyword = '') {
  const kw = String(keyword || '').trim().toLowerCase()
  if (!kw) return candidates
  return candidates.filter((i) =>
    String(i.title || '').toLowerCase().includes(kw) ||
    String(i.url || '').toLowerCase().includes(kw))
}

/**
 * 默认模式下的"当前可见条目 id"快照 —— **从默认模式首次添加时用作基底**。
 *
 * 【为什么必须有这个】默认模式（dock.items 为空）显示的是"全部容器"。
 * 如果用户此时只是点一个"加 GitHub"就直接把 dock.items 写成 ["GitHub的id"]，
 * 原本自动收录的那一排容器会**全部从 Dock 消失** —— 用户只想加一个书签，
 * 结果整排都没了，这是很典型的"改了 A 结果 B 也变了"。
 * 正确做法：首次挑中时先把当前可见条目按现有顺序**快照成基底**，
 * 再把新条目追加进去。这样"加一个"就真的只是"加一个"。
 */
export function dockBaselineIds(items = [], maxRaw = '') {
  return computeDockItems({ items, idsRaw: '', maxRaw }).map((i) => i.id)
}

/**
 * 从默认模式首次添加一个条目时，算出新的 dock.items 数组。
 * @param {string} id 要添加的条目 id
 * @param {Array} items 全部导航条目
 * @param {string} maxRaw dock.max 原始值
 * @returns {string[]} 有序 id 列表（新条目追加到末尾，不打断原有顺序）
 */
export function dockAddFromBaseline(id, items = [], maxRaw = '') {
  const base = dockBaselineIds(items, maxRaw)
  if (base.includes(id)) return base
  return [...base, id]
}

/** Dock 条目标题兜底：取首字（两端渲染字母头像用）。 */
export function dockInitial(title) {
  const s = String(title || '').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

/** 候选类型的中文标签（两端 UI 共用，避免各写一份文案）。 */
export function dockTypeLabel(type) {
  return type === 'container' ? '容器' : '链接'
}