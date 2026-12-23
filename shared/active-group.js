// 「当前分类选中态」的校正规则（Web 端 / 插件端共用同一份，避免两端行为漂移）。
//
// 真实 bug（2026-12-23 用户报）：在分类 A 下编辑条目新增标签 → 推送到 NAS →
// 服务端广播变更 → 页面调用 loadSettings()，而它结束前**无条件**把 activeGroup
// 写成「启动分类」（默认 __all__）→ 页面从 A 跳回「全部」。
// 点「同步」按钮同理（doSync → loadSettings），两端同一个根因。
//
// 规则（两端必须一致）：
//   · 只有**首次加载**才应用「启动分类」（settings ui.startupGroup）；
//   · 之后的同步 / 刷新 / 设置重载都必须保留用户当前选中的分类；
//   · 仅当当前分类已被删除（别的端删了分类并同步过来）时复位为「全部」，
//     复位时调用方要一并清掉标签筛选（不同分类的标签集合不同）。

export const ALL_GROUPS = '__all__'

/**
 * 计算校正后的「当前分类」与「启动分类」。
 * @param {{current: string, startup: string, groupIds: string[], initialized: boolean}} p
 * @returns {{active: string, startup: string, changed: boolean}}
 *          active=校正后的当前分类；startup=校正后的启动分类（指向已删分类时回「全部」）；
 *          changed=当前分类是否被改动（true 时调用方需清空标签筛选）
 */
export function resolveActiveGroup({ current, startup, groupIds, initialized } = {}) {
  const ids = [ALL_GROUPS, ...(Array.isArray(groupIds) ? groupIds : [])]
  // 启动分类指向已不存在的分类时，偏好本身也要复位，否则设置页会一直显示一个幽灵分类
  const startupFixed = ids.includes(startup) ? startup : ALL_GROUPS
  let active = current
  if (!initialized) active = startupFixed
  else if (!ids.includes(current)) active = ALL_GROUPS
  return { active, startup: startupFixed, changed: active !== current }
}
