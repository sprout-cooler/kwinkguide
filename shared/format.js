// 前后端共用的展示格式化工具（Web 与插件端**同一份**）。
//
// 为什么独立成文件：这些函数涉及"数值 → 字符串"的收敛规则，
// 两处各写一遍迟早会分叉（历史上出现过同一指标两端显示不同位数）。
// ⚠️ 任何新增的展示格式化都加到这里，两端自动保持一致。
//
// 【2026-12-18 收敛】此前 frontend/src/format.js 与 extension/src/shared/format.js
// 是两份**逐字相同**的副本（连注释都写着"各一份，内容必须一致"），
// 已合并为本文件：两端都从这里 import，从源头消除分叉可能。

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
