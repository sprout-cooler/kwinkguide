// IndexedDB 离线库：items 单仓 + conflicts 冲突副本仓。
// 行结构（与服务端字段对齐，camelCase 仅 dirty/deleted 为本地态）：
//   { id, type, title, url, lan_url, wan_url, icon, group_id, pos,
//     container_id, rev, updated_at, deleted: 0|1, dirty: 0|1 }
// dirty=1 表示本地有未推送的变更（离线写入），同步时先拉后推。
//
// conflicts 仓（v2）：推送被服务端 LWW 压过的本地版本。
// ⚠️ 永不静默丢弃用户的写：冲突时本地版本入库留证，UI 可显示"已保留 N 份冲突副本"。
const DB_NAME = 'kwinkguide'
const STORE = 'items'
const CONFLICTS = 'conflicts'

// ⚠️ 连接只开一次并复用：旧实现每次操作都 open() 且从不 close()，
// 长时间使用会累积大量连接；连接堆积会让版本升级请求被阻塞（onblocked 无回调 →
// 表现为"刷新后读取一直转圈、必须手动同步才有数据"）。这里缓存连接句柄，
// 遇到 blocked/closed 时丢弃句柄，下次重新打开。
let dbPromise = null

function open() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    let settled = false
    const r = indexedDB.open(DB_NAME, 2)
    r.onupgradeneeded = (ev) => {
      const db = r.result
      const old = ev.oldVersion || 0
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' })
      }
      if (old < 2 && !db.objectStoreNames.contains(CONFLICTS)) {
        // keyPath id：同一 id 的多次冲突只保留最后一份副本（避免无限堆积）
        db.createObjectStore(CONFLICTS, { keyPath: 'id' })
      }
    }
    r.onsuccess = () => {
      const db = r.result
      db.onclose = () => { dbPromise = null }
      db.onversionchange = () => { try { db.close() } catch { /* ignore */ } dbPromise = null }
      settled = true
      resolve(db)
    }
    r.onerror = () => {
      dbPromise = null
      if (!settled) reject(r.error || new Error('IndexedDB 打开失败'))
    }
    // 有旧连接占用（例如另一标签页正开着旧版本库）时主动让路，而不是永远挂起
    r.onblocked = () => { console.warn('[kwinkguide:db] 版本升级被旧连接阻塞，稍后重试') }
  })
  // 失败必须把缓存的 Promise 清掉，否则后续所有读取都复用同一个 rejected Promise
  dbPromise.catch(() => { dbPromise = null })
  return dbPromise
}

// withTimeout：IndexedDB 偶发卡死时不让 UI 一直等（调用方据此走快照兜底）
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
    promise.then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e) },
    )
  })
}

function req(store, method, ...args) {
  return new Promise((resolve, reject) => {
    const rq = store[method](...args)
    rq.onsuccess = () => resolve(rq.result)
    rq.onerror = () => reject(rq.error)
  })
}

function txr(db, store = STORE) { return db.transaction(store, 'readonly').objectStore(store) }
function txw(db, store = STORE) { return db.transaction(store, 'readwrite').objectStore(store) }

export async function getItem(id) {
  const db = await open()
  return req(txr(db), 'get', id)
}
export async function putItem(it) {
  const db = await open()
  return req(txw(db), 'put', it)
}
export async function allRows(timeoutMs = 4000) {
  const db = await open()
  return withTimeout(req(txr(db), 'getAll'), timeoutMs, '读取本地库')
}
export async function allItems(timeoutMs = 4000) {
  const rows = await allRows(timeoutMs)
  return rows.filter((i) => !i.deleted).sort((a, b) => (a.pos || 0) - (b.pos || 0))
}
export async function dirtyRows() {
  return (await allRows()).filter((i) => i.dirty)
}
export async function clearDirty(id, newRev) {
  const it = await getItem(id)
  if (!it) return
  it.dirty = 0
  if (newRev != null) it.rev = newRev
  await putItem(it)
}

// ---- 冲突副本 ----
export async function putConflict(rec) {
  const db = await open()
  return req(txw(db, CONFLICTS), 'put', rec)
}
export async function allConflicts() {
  const db = await open()
  return req(txr(db, CONFLICTS), 'getAll')
}
export async function conflictCount() {
  return (await allConflicts()).length
}
export async function clearConflict(id) {
  const db = await open()
  return req(txw(db, CONFLICTS), 'delete', id)
}
export async function clearConflicts() {
  const db = await open()
  return req(txw(db, CONFLICTS), 'clear')
}
