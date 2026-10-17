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

function open() {
  return new Promise((resolve, reject) => {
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
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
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
export async function allRows() {
  const db = await open()
  return req(txr(db), 'getAll')
}
export async function allItems() {
  return (await allRows()).filter((i) => !i.deleted).sort((a, b) => (a.pos || 0) - (b.pos || 0))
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
