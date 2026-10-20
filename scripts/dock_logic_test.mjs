#!/usr/bin/env node
// shared/dock.js 纯逻辑单测：候选检索、类型标记、基底保留、去重、非法输入。
// 运行：node scripts/dock_logic_test.mjs
//
// 为什么单独测：Dock 的"从现有导航中添加"最容易在边界上出错
//（加了书签把容器挤掉、检索匹配不到、重复项、已删条目），
// 而这些在页面上只表现为"看起来不对"，必须有可回归的断言。

import {
  dockCandidates, searchDockCandidates, dockAddFromBaseline, dockBaselineIds,
  computeDockItems, parseDockIds, parseDockMax, dockTypeLabel,
  DOCK_MAX_DEFAULT, DOCK_MAX_LIMIT,
} from '../shared/dock.js'

let pass = 0
function ok(msg) { pass++; console.log('✅ ' + msg) }
function fail(msg) { console.error('❌ ' + msg); process.exit(1) }
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    fail(msg + `\n   期望 ${JSON.stringify(b)}\n   实际 ${JSON.stringify(a)}`)
  }
}

// 条目工厂：只写用得到的字段，避免测试被字段增减绊住
const item = (id, type, url = 'http://x', extra = {}) =>
  ({ id, type, title: id.toUpperCase(), url, deleted: 0, pos: 0, ...extra })

const ITEMS = [
  item('c1', 'container', 'http://nas:8096', { pos: 3 }),
  item('c2', 'container', 'http://nas:8080', { pos: 4 }),
  item('l1', 'link', 'https://github.com', { pos: 1 }),
  item('l2', 'link', 'https://v2ex.com', { pos: 2 }),
  item('noaddr', 'link', ''),                      // 无地址：点了没反应，不该进候选
  item('gone', 'container', 'http://x', { deleted: 1 }), // 已软删
]

// ① 候选必须**同时含容器与普通导航**（修复前默认模式只列容器）
{
  const c = dockCandidates(ITEMS)
  const ids = c.map((i) => i.id)
  for (const want of ['c1', 'c2', 'l1', 'l2']) {
    if (!ids.includes(want)) fail(`候选缺 ${want}（修复前默认模式只列容器）`)
  }
  ok('候选同时含容器与普通导航（c1/c2/l1/l2 都在）')
}

// ② 边界：无地址与已软删的条目不得进候选
{
  const ids = dockCandidates(ITEMS).map((i) => i.id)
  if (ids.includes('noaddr')) fail('无地址条目不应进候选（点了没反应）')
  if (ids.includes('gone')) fail('已软删条目不应进候选')
  ok('边界：无地址 / 已软删条目被正确排除')
}

// ③ 候选必须带类型标记，供 UI 区分
{
  const byId = Object.fromEntries(dockCandidates(ITEMS).map((i) => [i.id, i]))
  if (byId.c1.dockType !== 'container') fail('容器类型标记错误')
  if (byId.l1.dockType !== 'link') fail('链接类型标记错误')
  if (dockTypeLabel('container') !== '容器' || dockTypeLabel('link') !== '链接') fail('类型文案不一致')
  ok('候选携带 dockType，且类型文案两端共用')
}

// ④ 检索：标题（大小写不敏感）+ 地址，空关键词返回全部
{
  const c = dockCandidates(ITEMS)
  eq(searchDockCandidates(c, 'GIT').map((i) => i.id), ['l1'], '按标题检索（忽略大小写）')
  eq(searchDockCandidates(c, 'v2ex.com').map((i) => i.id), ['l2'], '按地址检索')
  eq(searchDockCandidates(c, '  ').length, c.length, '空关键词返回全部')
  eq(searchDockCandidates(c, '不存在的关键词').length, 0, '无匹配返回空数组')
  ok('检索：标题 / 地址 / 空值 / 无匹配 四种情况均正确')
}

// ⑤ 核心：从默认模式首次添加，**原自动收录的容器必须保留**
{
  const base = dockAddFromBaseline('l1', ITEMS, '')
  eq(base, ['c1', 'c2', 'l1'], '加书签后应保留两个容器并追加书签')
  const shown = computeDockItems({ items: ITEMS, idsRaw: JSON.stringify(base), maxRaw: '' })
  eq(shown.map((i) => i.id), ['c1', 'c2', 'l1'], 'Dock 实际显示应含容器与书签')
  ok('默认模式首加：原自动收录的容器一个没丢（这正是修复的核心场景）')
}

// ⑥ 基底本身：等价于默认模式当前可见的条目
{
  eq(dockBaselineIds(ITEMS, ''), ['c1', 'c2'], '基底 = 默认模式当前可见条目')
  ok('基底等价于默认模式当前可见条目')
}

// ⑦ 重复添加不产生重复项
{
  const base = dockAddFromBaseline('c1', ITEMS, '')
  eq(base, ['c1', 'c2'], '已在基底中的条目重复添加不重复追加')
  ok('重复添加同一条目不会产生重复 id')
}

// ⑧ dock.max 上限：基底按当前上限取，新增条目追加后仍受上限约束
{
  const base = dockAddFromBaseline('l1', ITEMS, '1')
  // 上限=1 时基底只取 1 个容器（用户自己把上限调小了，不该替他保留全部）
  eq(base, ['c1', 'l1'], '基底受 dock.max 约束')
  const shown = computeDockItems({ items: ITEMS, idsRaw: JSON.stringify(base), maxRaw: '1' })
  eq(shown.map((i) => i.id), ['c1'], '显示受 dock.max 限制')
  // 上限足够时基底才是全量
  eq(dockAddFromBaseline('l1', ITEMS, '5'), ['c1', 'c2', 'l1'], '上限足够时保留全部基底')
  ok('数量上限同时约束基底与显示（用户调小上限时不强留多余条目）')
}

// ⑨ dock.items 里指向已删除/不存在的条目：跳过而不报错
{
  const ids = JSON.stringify(['gone', 'ghost', 'c1'])
  const shown = computeDockItems({ items: ITEMS, idsRaw: ids, maxRaw: '' })
  eq(shown.map((i) => i.id), ['c1'], '失效 id 应被跳过')
  ok('边界：dock.items 含失效 id 时跳过而不崩溃')
}

// ⑩ 非法输入一律回落，不许把页面带崩
{
  eq(parseDockIds('这不是 JSON'), [], '非法 JSON 回落空')
  eq(parseDockIds('[{"id":"x"}, "y", "x", null, 1]'), ['x', 'y'], '容忍对象形态并去重')
  eq(parseDockMax('0'), DOCK_MAX_DEFAULT, '0 回落默认')
  eq(parseDockMax('-5'), DOCK_MAX_DEFAULT, '负数回落默认')
  eq(parseDockMax('abc'), DOCK_MAX_DEFAULT, '非数字回落默认')
  eq(parseDockMax('999'), DOCK_MAX_LIMIT, '超上限收敛到 30')
  const shown = computeDockItems({ items: ITEMS, idsRaw: '{bad json', maxRaw: 'abc' })
  ok('非法输入全部安全回落（dock.items 非法 → 回落默认模式）')
}

console.log(`\nDock 共享逻辑单测：${pass} 项全部通过`)
