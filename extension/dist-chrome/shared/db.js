// IndexedDB 离线库：items 单仓。
// 行结构（与服务端字段对齐，camelCase 仅 dirty/deleted 为本地态）：
//   { id, type, title, url, lan_url, wan_url, icon, group_id, pos,
//     container_id, rev, updated_at, deleted: 0|1, dirty: 0|1 }
// dirty=1 表示本地有未推送的变更（离线写入），下次同步先推后拉。

const DB_NAME = 'kwinkguide'
const STORE = 'items'

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1)
    r.onupgradeneeded = () => {
      const db = r.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' })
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
function txr(db) { return db.transaction(STORE, 'readonly').objectStore(STORE) }
function txw(db) { return db.transaction(STORE, 'readwrite').objectStore(STORE) }
