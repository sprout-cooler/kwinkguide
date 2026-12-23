#!/usr/bin/env node
// 「分类选中态」回归测试（Web 端 / 插件端共用 shared/active-group.js）
//
// 运行：node scripts/active_group_test.mjs
//
// 为什么需要这道守卫：
//   2026-12-23 用户报「在分类 A 下改条目加标签 → 触发同步 → 页面跳回全部」。
//   根因是 loadSettings() 结束前**无条件**把 activeGroup 写成「启动分类」，
//   而 doSync() 与 WebSocket 变更回调都会调 loadSettings()。
//   这里的断言把「同步/刷新必须保留当前分类选中态」冻结成契约，
//   并检查两端组件确实接进了这条规则（只改 shared 而组件没接 = 守卫落空）。

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveActiveGroup, ALL_GROUPS } from '../shared/active-group.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')

let passed = 0
const ok = (m) => { console.log('✅ ' + m); passed++ }

const ids = ['g1', 'g2']

// ---- 1. 首次加载：应用「启动分类」 ----
assert.deepEqual(
  resolveActiveGroup({ current: ALL_GROUPS, startup: 'g2', groupIds: ids, initialized: false }),
  { active: 'g2', startup: 'g2', changed: true },
)
ok('首次加载：按「启动分类」进入 g2')

assert.deepEqual(
  resolveActiveGroup({ current: ALL_GROUPS, startup: 'ghost', groupIds: ids, initialized: false }),
  { active: ALL_GROUPS, startup: ALL_GROUPS, changed: false },
)
ok('首次加载：启动分类已不存在 → 回落「全部」')

// ---- 2. 同步/刷新（已初始化）：保留当前选中，不许跳走 ----
// 这就是用户报的那个 bug：在 g1 下改条目加标签 → 同步 → 曾经跳回全部
assert.deepEqual(
  resolveActiveGroup({ current: 'g1', startup: ALL_GROUPS, groupIds: ids, initialized: true }),
  { active: 'g1', startup: ALL_GROUPS, changed: false },
)
ok('同步刷新：当前分类 g1 保留（不被启动分类「全部」抢走）')

assert.deepEqual(
  resolveActiveGroup({ current: 'g1', startup: 'g2', groupIds: ids, initialized: true }),
  { active: 'g1', startup: 'g2', changed: false },
)
ok('同步刷新：启动分类是 g2 也不会把用户从 g1 拉走')

assert.deepEqual(
  resolveActiveGroup({ current: ALL_GROUPS, startup: 'g2', groupIds: ids, initialized: true }),
  { active: ALL_GROUPS, startup: 'g2', changed: false },
)
ok('同步刷新：用户在「全部」时也不会被启动分类拉进某个分类')

// ---- 3. 当前分类已被删除：复位「全部」并通知调用方清标签筛选 ----
assert.deepEqual(
  resolveActiveGroup({ current: 'gone', startup: 'g2', groupIds: ids, initialized: true }),
  { active: ALL_GROUPS, startup: 'g2', changed: true },
)
ok('分类被删（同步到别端的删除）：复位「全部」且 changed=true（清标签筛选）')

assert.deepEqual(
  resolveActiveGroup({ current: 'gone', startup: 'gone', groupIds: ids, initialized: true }),
  { active: ALL_GROUPS, startup: ALL_GROUPS, changed: true },
)
ok('分类被删且它就是启动分类：当前与启动分类一起复位「全部」')

// ---- 4. 脏输入兜底 ----
assert.equal(resolveActiveGroup({ current: '', startup: '', groupIds: [], initialized: true }).active, ALL_GROUPS)
assert.equal(resolveActiveGroup({}).active, ALL_GROUPS)
assert.equal(resolveActiveGroup().active, ALL_GROUPS)
ok('空/缺参兜底：一律「全部」，不产生 undefined 选中态')

// ---- 5. 两端组件必须真的接进这条规则（静态守卫）----
const web = read('frontend/src/App.vue')
const ext = read('extension/src/newtab/App.vue')
for (const [name, src, rel] of [
  ['Web 端', web, '../../shared/active-group.js'],
  ['插件端', ext, '../../../shared/active-group.js'],
]) {
  assert.ok(src.includes(rel), `${name} 必须 import ${rel}`)
  assert.ok(src.includes('initialized: groupInitialized'), `${name} 必须把 groupInitialized 传给 resolveActiveGroup`)
  // 原来的 bug 写法：无条件把 activeGroup 写成「启动分类」
  assert.ok(
    !/activeGroup\.value\s*=\s*startup\b/.test(src),
    `${name} 不得再把 activeGroup 无条件赋成启动分类（同步后会跳分类）`,
  )
}
ok('两端组件接入守卫：import 共用规则 + 带 groupInitialized + 无「无条件赋启动分类」写法')

// 「首次加载」这个标记只能有一处被置为 true 的入口（防止有人在别处重置导致再次跳分类）
for (const [name, src] of [['Web 端', web], ['插件端', ext]]) {
  const hits = src.match(/groupInitialized\s*=\s*true/g) || []
  assert.equal(hits.length, 1, `${name} 的 groupInitialized 只应有 1 处置 true，实际 ${hits.length} 处`)
}
ok('groupInitialized 只在 loadSettings 内被置 true（一次加载只应用一次启动分类）')

console.log(`\n全部通过：${passed} 项`)
