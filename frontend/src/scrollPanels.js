// 全局滚轮路由：让"组件内外"的滚动行为遵循同一条规则。
//
// 【为什么需要它】导航页的滚轮有两个用途：滚动内容 + 到达边缘后切换分类。
// 组件行里有若干内部可滚动面板（热榜、待办…）。原来的实现只看页面容器自身能否滚动，
// 于是鼠标悬停在面板上时会出现两种异常：
//   ① 面板把滚轮吃掉，页面不滚、切分类也失效（"全局滚动没了"）；
//   ② 面板在滚的同时页面又切了分类（一心二用，更糟）。
//
// 【统一规则】指针下的内部面板若在该方向还能滚 → 面板滚，事件不再向下传播（页面不响应）；
// 面板到边界或压根没有面板 → 事件交回页面，由页面决定"继续滚"还是"切换分类"。
// 所有可滚动面板只需加 data-scroll-panel 标记，不要各自写 wheel 监听。
//
// 【实现要点】
//   · 在 root 上用 **捕获阶段** 监听：这样无论面板内部怎么嵌套都能第一时间判断；
//   · 只用 stopPropagation 不用 preventDefault —— 面板的原生滚动交给浏览器，
//     既保留了触摸板/滚轮的原生手感，也避免 passive 监听报错。

export const SCROLL_PANEL_ATTR = 'data-scroll-panel'

/** 给元素打上"内部可滚动面板"标记（模板里直接写 data-scroll-panel 亦可）。 */
export function markScrollPanel(el) {
  if (el && el.setAttribute) el.setAttribute(SCROLL_PANEL_ATTR, '')
}

/** 该面板在 deltaY 方向上是否还能继续滚动。 */
export function canScrollPanel(el, deltaY) {
  if (!el) return false
  const { scrollHeight, clientHeight, scrollTop } = el
  // 内容不溢出 → 不是滚动容器，滚轮应当交给页面
  if (scrollHeight <= clientHeight + 4) return false
  const EPS = 4
  if (deltaY > 0) return scrollTop + clientHeight < scrollHeight - EPS
  if (deltaY < 0) return scrollTop > EPS
  return false
}

/** 找到事件目标所属的内部滚动面板（可能多层嵌套，取最内层）。 */
export function findScrollPanel(target) {
  if (!target || typeof target.closest !== 'function') return null
  return target.closest(`[${SCROLL_PANEL_ATTR}]`)
}

/**
 * 安装滚轮路由。
 * @param {HTMLElement} root 页面滚动容器
 * @param {{onFallback?: (e: WheelEvent) => void, canPageScroll?: (e: WheelEvent) => boolean}} opts
 *        onFallback —— 面板到边界（或没有面板）时由页面接管；返回值表示页面是否消费了这次滚轮。
 * @returns {() => void} 卸载函数
 */
export function installWheelRouter(root, opts = {}) {
  if (!root || !root.addEventListener) return () => {}
  const handler = (e) => {
    const panel = findScrollPanel(e.target)
    if (canScrollPanel(panel, e.deltaY)) {
      // 面板自己在滚：页面不要再响应（避免"卡片在滚、页面也切分类"）
      e.stopPropagation()
      return
    }
    if (typeof opts.onFallback === 'function') opts.onFallback(e)
  }
  root.addEventListener('wheel', handler, { capture: true, passive: true })
  return () => root.removeEventListener('wheel', handler, { capture: true })
}

/** 页面容器在 deltaY 方向上是否还能继续滚动（供页面接管时判断）。 */
export function canScrollRoot(el, deltaY) {
  if (!el) return false
  const { scrollHeight, clientHeight, scrollTop } = el
  if (scrollHeight <= clientHeight + 4) return false
  const EPS = 4
  if (deltaY > 0) return scrollTop + clientHeight < scrollHeight - EPS
  if (deltaY < 0) return scrollTop > EPS
  return false
}

/**
 * 百分比格式化：**固定**一位小数。
 * ① 收敛精度：CPU 由两次 /proc/stat 相减会得到 22.78350515463997 这类长小数，
 *    直接渲染会撑破卡片列宽、出现文字重叠；
 * ② 固定宽度：位数不固定时数值一变，卡片内容宽度就跳动（视觉上像"闪"）。
 */
export function fmtPercent(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return '0.0%'
  return `${(Math.round(n * 10) / 10).toFixed(1)}%`
}

/** 进度条宽度：夹到 0–100 并返回 CSS 百分比，避免非法宽度把条撑出卡片。 */
export function barWidth(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return '0%'
  return `${Math.min(100, Math.max(0, n))}%`
}
