// 分类（nav.groups）操作的单一实现：新标签页侧栏与「设置 → 分类」页共用。
//
// 【为什么抽出来】这两处此前各写了一整套 新建/重命名/换图标/删除（共 8 个函数），
// 逻辑几乎逐字重复，只有 UI 反馈不同（侧栏 emit 给 App、设置页写 ref + toast）。
// 本项目已多次因"同一动作两端各写一份、改一端忘另一端"出现分叉，
// 因此把**数据变换**与"条目迁回默认"收敛到这里；保存后的反馈留在各自调用点。
//
// ⚠️ 本文件只做纯数据变换 + 一个数据副作用（条目 group_id 置空），
//    不负责 toast / emit / 选中态 —— 那些是两侧 UI 的差异，强行合并会改变交互。

import { pickGroupIcon, localUpsert } from './sync.js'
import * as db from './db.js'

/** 分类图标兜底（图标输入框默认值 / 缺图标时的占位）。 */
export const DEFAULT_GROUP_ICON = '📁'

/** 图标取值规范化：取前 4 个 UTF-16 单元（与两端原有 `icon.slice(0, 4)` 完全一致）。 */
export function normalizeGroupIcon(raw) {
  return String(raw).slice(0, 4)
}

/**
 * 新建分类对象（**不落库**，由调用方 saveGroups）。
 * name 按两端原有口径 trim；图标从预设里随机取（shared/sync.js 的 GROUP_ICONS）。
 */
export function makeGroup(name) {
  return { id: crypto.randomUUID(), name: String(name || '').trim(), icon: pickGroupIcon() }
}

/** 重命名（纯函数，返回新数组，不改原数组）。name 由调用方 trim 后传入。 */
export function renameGroupIn(list, id, name) {
  return list.map((x) => (x.id === id ? { ...x, name } : x))
}

/** 换图标（纯函数）：按 normalizeGroupIcon 截断。 */
export function reiconGroupIn(list, id, icon) {
  return list.map((x) => (x.id === id ? { ...x, icon: normalizeGroupIcon(icon) } : x))
}

/** 删除分类（纯函数）：只从列表摘掉；其下条目迁移见 detachGroupItems。 */
export function removeGroupFrom(list, id) {
  return list.filter((x) => x.id !== id)
}

/**
 * 把该分类下的条目迁回「默认」：group_id 置空，本地置脏后随同步推送到 NAS。
 * 返回迁移条数（调用方目前不依赖，仅供日志/测试断言）。
 */
export async function detachGroupItems(groupId) {
  const rows = (await db.allItems()).filter((i) => i.group_id === groupId)
  for (const it of rows) await localUpsert({ id: it.id, group_id: '' })
  return rows.length
}
