// 条目标签：Web 端与插件端共用的规整规则（单一来源，避免两端行为漂移）。
//
// ⚠️ 必须与 app/server/tags.go 的 normalizeTags 保持一致：
// 去首尾空白与前置 #、去空、去重（保序）、每个标签最多 24 字符、最多 8 个。
// 服务端仍会再做一次规整（客户端不可信），这里的作用是让两端展示与输入体验一致。

export const MAX_TAGS = 8
export const MAX_TAG_LEN = 24

// parseTagInput 把输入框文本切成标签数组：逗号（中英文）、顿号、分号、空白都算分隔符。
export function parseTagInput(text) {
  return String(text ?? '')
    .split(/[,，、;；\s]+/)
    .filter(Boolean)
}

// normalizeTags 接受数组或原始文本，返回规整后的标签数组。
export function normalizeTags(input) {
  const arr = Array.isArray(input) ? input : parseTagInput(input)
  const out = []
  const seen = new Set()
  for (const raw of arr) {
    let t = String(raw ?? '').trim().replace(/^[#＃]+/, '').trim()
    if (!t) continue
    const chars = Array.from(t)
    if (chars.length > MAX_TAG_LEN) t = chars.slice(0, MAX_TAG_LEN).join('').trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= MAX_TAGS) break
  }
  return out
}

// tagsOf 读取条目的标签数组（旧数据没有该字段时返回空数组，不报错）。
export function tagsOf(item) {
  const t = item && item.tags
  return Array.isArray(t) ? t : []
}
