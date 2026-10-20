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

// ── 视觉与布局参数（2026-10-20）───────────────────────────────
// Dock 的"间隙 / 圆角 / 背景透明度 / 位置"提取为可配置项。
// ⚠️ 全部收敛在本文件，两端不得各写一份范围判断 —— 取值范围一旦分叉，
//    就会出现"NAS 上调到最大、插件端解析成非法值"这类难查的问题。
//
// 为什么用**数值 + 固定档位**而不是任意自由值：
//   · 间隙：连续 px，过大 Dock 会撑出视口 → 限定 0–32
//   · 圆角：连续 px，过大会变成"药丸"失去边界感 → 限定 0–32
//   · 透明度：百分比 0–100；过低玻璃底会消失、过高会盖住内容 → 限定 20–100
//   · 位置：固定枚举（bottom/top/left/right）+ 偏移量 + 对齐方式
// 偏移量：限定 0–200 px（贴边但不越界）。

/** 间隙默认值（px）：比原先 --sp-1(4px) 明显更松，视觉上各组件更独立。 */
export const DOCK_GAP_DEFAULT = 12
export const DOCK_GAP_MIN = 0
export const DOCK_GAP_MAX = 32

/** 圆角默认值（px）：0=直角，32=完全药丸。 */
export const DOCK_RADIUS_DEFAULT = 16
export const DOCK_RADIUS_MIN = 0
export const DOCK_RADIUS_MAX = 32

/** 背景透明度默认值（%）：对应原 --glass-bg-strong 的 0.80。 */
export const DOCK_OPACITY_DEFAULT = 80
export const DOCK_OPACITY_MIN = 20
export const DOCK_OPACITY_MAX = 100

/** 位置枚举：bottom=底部（默认，历史行为）/ top=顶部 / left=左侧 / right=右侧。 */
export const DOCK_POSITIONS = ['bottom', 'top', 'left', 'right']
export const DOCK_POSITION_DEFAULT = 'bottom'

/** 对齐方式：主轴方向上的对齐（底部/顶部时=左右，左侧/右侧时=上下）。 */
export const DOCK_ALIGNS = ['center', 'start', 'end']
export const DOCK_ALIGN_DEFAULT = 'center'

/** 距离视口边缘的偏移量（px）默认值与范围。 */
export const DOCK_OFFSET_DEFAULT = 16
export const DOCK_OFFSET_MIN = 0
export const DOCK_OFFSET_MAX = 200

// ── 图标外观（2026-10-20）─────────────────────────────────────
// 起因：插件端 Dock 图标外面套了一圈灰边框（用户实机截图），
// 根因是**插件端没有 NAS 端那份全局 button reset**，
// `<button class="dock-item">` 带着浏览器默认 border/background。
// 处理分两步：
//   ① shared/dock.css 里显式重置 button 样式 → 两端观感一致（这是"修 bug"）；
//   ② 再把「图标是否要描边」做成可配置项（这是"给用户的选择"）。
//
// 图标描边档位：
//   none   = 不描边（与 NAS 端一致，图标直接铺满）
//   soft   = 极淡描边（1px 主题分隔色，弱边界）
//   solid  = 明显描边（1px 主题边框色 + 轻微阴影）

/** 图标描边档位枚举。 */
export const DOCK_ICON_STYLES = ['none', 'soft', 'solid']
export const DOCK_ICON_STYLE_DEFAULT = 'none'

/** 解析 dock.iconStyle（非枚举值回落默认）。 */
export function parseDockIconStyle(raw) {
  const v = String(raw || '').trim().toLowerCase()
  return DOCK_ICON_STYLES.includes(v) ? v : DOCK_ICON_STYLE_DEFAULT
}

/** 图标描边档位的中文标签（两端共用文案）。 */
export function dockIconStyleLabel(style) {
  const map = { none: '无描边', soft: '淡描边', solid: '实描边' }
  return map[style] || map[DOCK_ICON_STYLE_DEFAULT]
}

/**
 * 通用整数解析 + 区间夹取。非法/越界一律回落默认值，
 * 绝不让一个手改坏的设置把 Dock 撑爆或消失。
 */
function clampInt(raw, min, max, def) {
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, n))
}

/** 解析 dock.gap（px）。 */
export function parseDockGap(raw) {
  return clampInt(raw, DOCK_GAP_MIN, DOCK_GAP_MAX, DOCK_GAP_DEFAULT)
}

/** 解析 dock.radius（px）。 */
export function parseDockRadius(raw) {
  return clampInt(raw, DOCK_RADIUS_MIN, DOCK_RADIUS_MAX, DOCK_RADIUS_DEFAULT)
}

/** 解析 dock.opacity（%）。 */
export function parseDockOpacity(raw) {
  return clampInt(raw, DOCK_OPACITY_MIN, DOCK_OPACITY_MAX, DOCK_OPACITY_DEFAULT)
}

/** 解析 dock.offset（px）。 */
export function parseDockOffset(raw) {
  return clampInt(raw, DOCK_OFFSET_MIN, DOCK_OFFSET_MAX, DOCK_OFFSET_DEFAULT)
}

/** 解析 dock.position（非枚举值回落默认，绝不把未知位置塞进 class）。 */
export function parseDockPosition(raw) {
  const v = String(raw || '').trim().toLowerCase()
  return DOCK_POSITIONS.includes(v) ? v : DOCK_POSITION_DEFAULT
}

/** 解析 dock.align（非枚举值回落默认）。 */
export function parseDockAlign(raw) {
  const v = String(raw || '').trim().toLowerCase()
  return DOCK_ALIGNS.includes(v) ? v : DOCK_ALIGN_DEFAULT
}

/**
 * 把一组原始设置值解析成完整的 Dock 视觉/布局参数对象。
 * 两端都用它，保证"同一份 settings 在两端解析出同样的结果"。
 */
export function parseDockAppearance(o = {}) {
  return {
    gap: parseDockGap(o.gap),
    radius: parseDockRadius(o.radius),
    opacity: parseDockOpacity(o.opacity),
    position: parseDockPosition(o.position),
    align: parseDockAlign(o.align),
    offset: parseDockOffset(o.offset),
    iconStyle: parseDockIconStyle(o.iconStyle),
  }
}

/**
 * 由参数算出 Dock 容器的 class 列表与内联 CSS 变量。
 *
 * 【为什么用 class + CSS 变量而不是纯内联 style】
 *   · 位置差异（底部/顶部/左侧/右侧）涉及 flex 主轴方向、换行、
 *     贴边方式等成套规则，用 class 表达才能复用媒体查询与主题；
 *   · 内联只承担"数值"（gap/radius/alpha/offset），避免样式分叉。
 */
export function dockAppearance(a = {}) {
  const p = parseDockAppearance(a)
  const pos = p.position
  const vertical = pos === 'left' || pos === 'right'
  return {
    position: pos,
    align: p.align,
    iconStyle: p.iconStyle,
    vertical,
    classes: ['dock-pos-' + pos, 'dock-align-' + p.align, 'dock-icon-' + p.iconStyle],
    style: {
      '--dock-gap': p.gap + 'px',
      '--dock-radius': p.radius + 'px',
      '--dock-opacity': String(p.opacity / 100),
      '--dock-offset': p.offset + 'px',
    },
  }
}

/** 位置的中文标签（两端共用文案）。 */
export function dockPositionLabel(pos) {
  const map = { bottom: '底部', top: '顶部', left: '左侧', right: '右侧' }
  return map[pos] || map[DOCK_POSITION_DEFAULT]
}

/** 对齐方式的中文标签。 */
export function dockAlignLabel(align) {
  const map = { center: '居中', start: '靠前', end: '靠后' }
  return map[align] || map[DOCK_ALIGN_DEFAULT]
}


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