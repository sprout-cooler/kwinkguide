#!/usr/bin/env node
// 分类（group）动作单测 —— 对应 extension/src/shared/group-ops.js
// 运行：node scripts/group_ops_test.mjs
//
// 【为什么有这个测试】新标签页侧栏与「设置 → 分类」页原先各写了一整套
// 新建 / 重命名 / 换图标 / 删除（共 8 个函数，逻辑逐字重复）。2026-12-18 收敛为
// shared/group-ops.js。本测试把**重构前的内联写法**原样写在断言右侧，
// 与新实现逐一对比 —— "内部重构、外部行为不变"必须是可验证的，而不是口头承诺。
//
// 纯函数 + 内存数据，不需要浏览器/NAS。

import assert from 'node:assert'
import {
  DEFAULT_GROUP_ICON, normalizeGroupIcon, makeGroup,
  renameGroupIn, reiconGroupIn, removeGroupFrom,
} from '../extension/src/shared/group-ops.js'
import { GROUP_ICONS } from '../extension/src/shared/sync.js'

let passed = 0
const ok = (m) => { console.log('✅ ' + m); passed++ }

// ---- ① 新建分类：等价于旧的 { id: crypto.randomUUID(), name: String(name||'').trim(), icon: pickGroupIcon() } ----
for (const name of ['  收藏  ', '工作', '', '   ', 'a b']) {
  const g = makeGroup(name)
  assert.equal(g.name, String(name || '').trim(), `名称必须按旧口径 trim（输入 ${JSON.stringify(name)}）`)
  assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(g.id),
    `id 必须是 randomUUID 形状（实际 ${g.id}）`)
  assert.ok(GROUP_ICONS.includes(g.icon), `图标必须取自 GROUP_ICONS（实际 ${g.icon}）`)
  assert.deepEqual(Object.keys(g).sort(), ['icon', 'id', 'name'], '分类对象只应有 id/name/icon 三个字段')
}
assert.notEqual(makeGroup('x').id, makeGroup('x').id, '两次新建必须得到不同 id')
ok('makeGroup：名称 trim、id 唯一、图标取自预设、字段与旧实现一致')

// ---- ② 重命名：等价于旧的 list.map(x => x.id === id ? {...x, name} : x)，且不改原数组 ----
const base = [
  { id: 'a', name: 'A', icon: '📁' },
  { id: 'b', name: 'B', icon: '⭐' },
]
const snapshot = JSON.parse(JSON.stringify(base))
const renamed = renameGroupIn(base, 'b', 'B2')
assert.deepEqual(renamed, base.map((x) => (x.id === 'b' ? { ...x, name: 'B2' } : x)), '结果必须与旧内联写法逐字一致')
assert.deepEqual(base, snapshot, '不得原地修改传入的数组（父组件 props 会被 Vue 警告）')
assert.notEqual(renamed, base, '必须返回新数组')
assert.equal(renamed[0].icon, '📁', '未命中的分类必须原样保留（含图标）')
// 名称由调用方 trim 后传入：模块不得再自行 trim，否则两端会出现"多删/少删空格"的差异
assert.equal(renameGroupIn(base, 'a', '  X  ')[0].name, '  X  ', '模块不得二次 trim（trim 责任在调用点，与旧实现一致）')
ok('renameGroupIn：与旧内联写法一致、返回新数组、不改原数组、不二次 trim')

// ---- ③ 换图标：等价于旧的 icon.slice(0, 4) ----
for (const icon of ['🎮', '📁📁📁', 'ab', '🔥🔥🔥🔥🔥', '🚀导航']) {
  assert.equal(normalizeGroupIcon(icon), icon.slice(0, 4), `normalizeGroupIcon 必须等于旧 icon.slice(0, 4)（输入 ${icon}）`)
  const out = reiconGroupIn(base, 'a', icon)
  assert.equal(out[0].icon, icon.slice(0, 4), '换图标结果必须与旧实现一致')
  assert.equal(out[1], base[1], '未命中的分类对象应原样复用引用（与旧 map 行为一致）')
}
ok('reiconGroupIn / normalizeGroupIcon：截断口径与旧 icon.slice(0, 4) 完全一致')

// ---- ④ 删除：等价于旧的 list.filter(x => x.id !== id)，保持顺序 ----
const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
assert.deepEqual(removeGroupFrom(list, 'b'), [{ id: 'a' }, { id: 'c' }], '删除结果必须与旧 filter 一致且保持顺序')
assert.deepEqual(removeGroupFrom(list, 'zzz'), list, '删不存在的 id 时列表不变')
assert.equal(list.length, 3, '不得原地修改传入的数组')
ok('removeGroupFrom：与旧 filter 一致、保持顺序、不改原数组')

// ---- ⑤ 图标兜底：两端"缺图标时的占位"是同一个字符 ----
assert.equal(DEFAULT_GROUP_ICON, '📁', '默认图标必须是 📁（两端侧栏/设置页的兜底占位）')
assert.ok(GROUP_ICONS.length >= 8, `图标预设数量异常（${GROUP_ICONS.length}）`)
ok('DEFAULT_GROUP_ICON / GROUP_ICONS：兜底字符与预设列表齐全')

console.log(`\n分类动作单测（group-ops.js）：${passed} 项全部通过`)
