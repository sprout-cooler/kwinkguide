// 插件端"数据持久化"通用层：快照 + 设置缓存 + 卡片数据缓存。
//
// 【为什么需要】新标签页每次打开都是全新页面上下文，UI 状态全在内存里。
// 之前条目只有 IndexedDB 一个来源、设置项每次都打服务端，于是会出现两类丢数据：
//   ① IndexedDB 被浏览器回收/升级阻塞/读取失败 → 刷新后一片空白，必须手动同步才有；
//   ② NAS 暂时不可达 → getSetting 全部回落默认值 → 分类、纪念日、壁纸等"看起来被重置"。
//
// 【现在的做法】chrome.storage.local 作为**长期可读的二级副本**：
//   · 条目：每次同步/本地写入后写一份紧凑快照（items.snapshot）；
//     页面初始化时 IndexedDB 优先，快照兜底（或反过来按时间戳择新）。
//   · 设置：读服务端成功则写缓存；服务端不可达时回落缓存，而不是回落默认值。
//   · 卡片数据（热榜/资讯/系统）：写缓存并带 TTL，刷新后先渲染缓存再后台刷新。
//
// ⚠️ 快照只用于**显示与兜底**，权威仍是服务端/IndexedDB；快照过大或过期都不影响正确性，
//    因为下一次同步会用服务端数据覆盖它。

export const SNAPSHOT_KEY = 'items.snapshot'
export const SETTINGS_CACHE_PREFIX = 'cache.setting.'
export const CARD_CACHE_PREFIX = 'cache.card.'
export const MAX_SNAPSHOT_ROWS = 800
export const DEFAULT_CARD_TTL_MS = 30 * 60 * 1000

// ---- 条目快照 ----

/**
 * 构造快照：过滤已删除、dirty 行优先（本地未推送的绝不能丢）、按 pos 排序并截断。
 * @param {Array} rows IndexedDB 全部行
 * @param {number} at 时间戳（注入便于测试）
 */
export function buildSnapshot(rows, at) {
  const alive = (rows || []).filter((r) => r && r.id && !r.deleted)
  alive.sort((a, b) => {
    // dirty 在前：离线写入优先保住
    const d = (b.dirty ? 1 : 0) - (a.dirty ? 1 : 0)
    if (d) return d
    return (a.pos || 0) - (b.pos || 0)
  })
  const kept = alive.slice(0, MAX_SNAPSHOT_ROWS)
  return {
    at: at || Date.now(),
    truncated: alive.length > kept.length,
    rows: kept.map((r) => ({
      id: r.id, type: r.type || 'link', title: r.title || '', url: r.url || '',
      lan_url: r.lan_url || '', wan_url: r.wan_url || '', icon: r.icon || '',
      group_id: r.group_id || '', pos: r.pos || 0, container_id: r.container_id || '',
      rev: r.rev || 0, updated_at: r.updated_at || '', deleted: 0, dirty: r.dirty ? 1 : 0,
    })),
  }
}

/**
 * 合并 IndexedDB 行与快照：以 IndexedDB 为准，快照只补齐缺失的 id。
 * @returns {{rows: Array, fromSnapshot: number}} fromSnapshot = 快照补进来的条数
 */
export function mergeWithSnapshot(idbRows, snap) {
  const rows = (idbRows || []).filter((r) => r && r.id && !r.deleted)
  if (!snap || !Array.isArray(snap.rows) || !snap.rows.length) {
    return { rows, fromSnapshot: 0 }
  }
  const seen = new Set(rows.map((r) => r.id))
  let added = 0
  for (const s of snap.rows) {
    if (!s || !s.id || seen.has(s.id)) continue
    seen.add(s.id)
    rows.push({ ...s, fromSnapshot: true })
    added++
  }
  rows.sort((a, b) => (a.pos || 0) - (b.pos || 0))
  return { rows, fromSnapshot: added }
}

export function snapshotFromStorage(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.rows)) return null
  return raw
}

// ---- 设置缓存 ----

/**
 * 设置读取：服务端优先，失败回落本地缓存。
 * ⚠️ 回落缓存而不是默认值 —— 否则 NAS 一抖动，用户会看到分类/壁纸"被重置"。
 */
export async function getSettingCached(storage, reqFn, key, fallback = '') {
  const cacheKey = SETTINGS_CACHE_PREFIX + key
  try {
    const d = await reqFn(key)
    const value = d && d.value != null ? String(d.value) : ''
    if (storage) {
      try { await storage.set({ [cacheKey]: { value, at: Date.now() } }) } catch { /* 配额满等 */ }
    }
    return value || fallback
  } catch (e) {
    try {
      const got = await storage.get(cacheKey)
      const c = got && got[cacheKey]
      if (c && typeof c.value === 'string' && c.value !== '') return c.value
    } catch { /* ignore */ }
    console.warn('[kwinkguide:settings] %s 读取失败且无缓存，回落默认值', key)
    return fallback
  }
}

// ---- 卡片数据缓存（热榜/资讯/系统）------

export function readCardCache(raw, ttlMs = DEFAULT_CARD_TTL_MS, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || typeof raw.at !== 'number' || !raw.data) return null
  if (now - raw.at > ttlMs) return null
  return raw.data
}