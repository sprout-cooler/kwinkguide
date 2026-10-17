#!/usr/bin/env node
// 插件持久化单测：验证"刷新页面后数据能自动恢复"的语义。
// 运行：node scripts/plugin_persist_test.mjs
// 不依赖浏览器与 IndexedDB：snapshot.js 的核心逻辑是纯函数，
// 这里用假存储对象驱动，覆盖条目快照、合并兜底、设置缓存、卡片缓存 TTL。

import assert from 'node:assert'
import {
  buildSnapshot, mergeWithSnapshot, snapshotFromStorage,
  getSettingCached, readCardCache, SNAPSHOT_KEY, MAX_SNAPSHOT_ROWS,
} from '../extension/src/shared/snapshot.js'

let passed = 0
const ok = (m) => { console.log('✅ ' + m); passed++ }

// ---- 假 chrome.storage.local ----
function fakeStorage(initial = {}) {
  const data = { ...initial }
  return {
    data,
    async get(key) {
      if (typeof key === 'string') return { [key]: data[key] }
      if (Array.isArray(key)) {
        const out = {}
        for (const k of key) if (k in data) out[k] = data[k]
        return out
      }
      return { ...data }
    },
    async set(obj) { Object.assign(data, obj) },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k] },
  }
}

const row = (id, over = {}) => ({
  id, type: 'link', title: 'T' + id, url: 'http://' + id, lan_url: '', wan_url: '',
  icon: '', group_id: 'g1', pos: 1, container_id: '', rev: 3, updated_at: '', deleted: 0, dirty: 0,
  ...over,
})

// ---- ① 条目快照 ----
const rows = [
  row('a', { pos: 3 }),
  row('b', { pos: 1 }),
  row('c', { pos: 2 }),
  row('gone', { deleted: 1 }),          // 已删除的不进快照
  row('offline', { dirty: 1, pos: 9 }), // 本地未推送，必须保留
]
const snap = buildSnapshot(rows, 1000)
assert.equal(snap.at, 1000)
assert.equal(snap.rows.length, 4, '已删除条目不进快照')
assert.ok(!snap.rows.some((r) => r.id === 'gone'), '快照里不应有已删除项')
assert.equal(snap.rows[0].id, 'offline', 'dirty 行优先保留（离线写入不能丢）')
assert.ok(snap.rows.some((r) => r.id === 'a' && r.pos === 3), '字段完整保留')
ok('① 快照：过滤已删除、dirty 优先、字段完整')

// 截断保护
const many = Array.from({ length: MAX_SNAPSHOT_ROWS + 50 }, (_, i) => row('i' + i, { pos: i }))
const big = buildSnapshot(many, 1)
assert.equal(big.rows.length, MAX_SNAPSHOT_ROWS, '快照有上限，避免撑爆 storage 配额')
assert.equal(big.truncated, true, '被截断要有标记')
ok('② 快照：超量截断并标记（保护 storage.local 配额）')

// ---- ③ 快照落盘/读取往返 ----
const storage = fakeStorage()
await storage.set({ [SNAPSHOT_KEY]: snap })
const got = storage.data[SNAPSHOT_KEY]
const parsed = snapshotFromStorage(got)
assert.equal(parsed.rows.length, 4, '写入后能原样读回（刷新页面时的数据来源）')
assert.equal(snapshotFromStorage(null), null, '空值安全')
assert.equal(snapshotFromStorage({ rows: 'x' }), null, '结构不合法安全返回 null')
ok('③ 快照往返：写入 chrome.storage 后可原样读回')

// ---- ④ 本地库缺失时用快照兜底（本次修复的核心场景）----
const onlySnapshot = mergeWithSnapshot([], snap)
assert.equal(onlySnapshot.rows.length, 4, '本地库为空时应由快照补齐')
assert.equal(onlySnapshot.fromSnapshot, 4)
assert.ok(onlySnapshot.rows.every((r) => r.fromSnapshot), '补齐的行带标记，便于提示用户')
ok('④ 兜底：IndexedDB 为空 → 快照补齐全部条目')

// 本地库有数据时以本地为准，快照只补缺
const merged = mergeWithSnapshot([row('a', { title: '本地更新', pos: 3 })], snap)
assert.equal(merged.rows.length, 4, '不产生重复')
assert.equal(merged.rows.find((r) => r.id === 'a').title, '本地更新', '同一 id 以本地库为准')
assert.equal(merged.fromSnapshot, 3, '只补齐缺失的 3 条')
assert.deepEqual(merged.rows.map((r) => r.pos).sort((x, y) => x - y), [1, 2, 3, 9], '合并后整体按 pos 有序')
assert.equal(merged.rows.find((r) => r.id === 'a').pos, 3, '同 id 的 pos 也以本地库为准')
ok('⑤ 合并：本地优先、只补缺失、不重复')

// ---- ⑥ 设置读取：服务端优先，失败回落缓存（不再回落默认值）----
let serverCalls = 0
let serverOK = true
const st2 = fakeStorage()
const srvOk = async () => { serverCalls++; return { value: '["g1"]' } }
const srvFail = async () => { serverCalls++; throw new Error('NAS 不可达') }

let v = await getSettingCached(st2, srvOk, 'nav.groups', '[]')
assert.equal(v, '["g1"]', '服务端可用时返回服务端值')
assert.ok(st2.data['cache.setting.nav.groups'], '服务端值应写入本地缓存')

v = await getSettingCached(st2, srvFail, 'nav.groups', '[]')
assert.equal(v, '["g1"]', '服务端不可达时应回落到缓存（分类看起来被重置的老问题）')
assert.equal(serverCalls, 2)

const st3 = fakeStorage()
v = await getSettingCached(st3, srvFail, 'nav.groups', '[]')
assert.equal(v, '[]', '既无服务端又无缓存时才回落默认值')
ok('⑥ 设置缓存：服务端优先 → 失败回落缓存 → 都没有才用默认值')

// ---- ⑦ 卡片数据缓存 TTL ----
const now = 100000
assert.equal(readCardCache({ at: now - 1000, data: { x: 1 } }, 60000, now).x, 1, 'TTL 内可用')
assert.equal(readCardCache({ at: now - 120000, data: { x: 1 } }, 60000, now), null, '超 TTL 视为无效')
assert.equal(readCardCache(null, 60000, now), null)
assert.equal(readCardCache({ data: { x: 1 } }, 60000, now), null, '缺时间戳视为无效（避免脏缓存长期生效）')
ok('⑦ 卡片缓存：TTL 内可兜底，过期/结构不合法一律视为无缓存')

console.log(`\n插件持久化单测：${passed} 项全部通过`)