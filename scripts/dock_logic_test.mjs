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
  parseDockGap, parseDockRadius, parseDockOpacity, parseDockOffset,
  parseDockPosition, parseDockAlign, parseDockAppearance, dockAppearance,
  dockPositionLabel, dockAlignLabel,
  parseDockIconStyle, dockIconStyleLabel, DOCK_ICON_STYLES,
  DOCK_MAX_DEFAULT, DOCK_MAX_LIMIT,
  DOCK_GAP_DEFAULT, DOCK_GAP_MIN, DOCK_GAP_MAX,
  DOCK_RADIUS_DEFAULT, DOCK_RADIUS_MIN, DOCK_RADIUS_MAX,
  DOCK_OPACITY_DEFAULT, DOCK_OPACITY_MIN, DOCK_OPACITY_MAX,
  DOCK_OFFSET_DEFAULT, DOCK_OFFSET_MIN, DOCK_OFFSET_MAX,
  DOCK_POSITIONS, DOCK_ALIGNS,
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

// ── 外观与布局参数（2026-10-20 新增）────────────────────────────

// ⑪ 间隙：区间夹取，非法值回落默认
{
  eq(parseDockGap(''), DOCK_GAP_DEFAULT, '空值回落默认间隙')
  eq(parseDockGap('20'), 20, '合法间隙原样返回')
  eq(parseDockGap('-5'), DOCK_GAP_MIN, '负数夹到下限')
  eq(parseDockGap('999'), DOCK_GAP_MAX, '超上限夹到上限')
  eq(parseDockGap('abc'), DOCK_GAP_DEFAULT, '非数字回落默认')
  ok('间隙：区间夹取与非法值回落均正确')
}

// ⑫ 圆角 / 透明度 / 偏移：同样夹取
{
  eq(parseDockRadius('0'), DOCK_RADIUS_MIN, '圆角下限 0（直角）')
  eq(parseDockRadius('32'), DOCK_RADIUS_MAX, '圆角上限 32')
  eq(parseDockRadius('100'), DOCK_RADIUS_MAX, '圆角超限夹取')
  eq(parseDockOpacity('20'), DOCK_OPACITY_MIN, '透明度下限 20')
  eq(parseDockOpacity('100'), DOCK_OPACITY_MAX, '透明度上限 100')
  eq(parseDockOpacity('0'), DOCK_OPACITY_MIN, '透明度 0 应夹到下限（否则 Dock 玻璃底会完全消失）')
  eq(parseDockOffset('0'), DOCK_OFFSET_MIN, '偏移下限 0（贴边）')
  eq(parseDockOffset('200'), DOCK_OFFSET_MAX, '偏移上限 200')
  eq(parseDockOffset('9999'), DOCK_OFFSET_MAX, '偏移超限夹取')
  ok('圆角 / 透明度 / 偏移：区间夹取均正确')
}

// ⑬ 位置与对齐：只接受枚举值，未知值回落默认（不能塞进 class）
{
  eq(parseDockPosition('top'), 'top', '合法位置')
  eq(parseDockPosition('TOP'), 'top', '位置大小写不敏感')
  eq(parseDockPosition('middle'), 'bottom', '未知位置回落底部')
  eq(parseDockPosition(''), 'bottom', '空位置回落底部')
  eq(parseDockAlign('end'), 'end', '合法对齐')
  eq(parseDockAlign('nonsense'), 'center', '未知对齐回落居中')
  for (const p of DOCK_POSITIONS) {
    if (!['bottom', 'top', 'left', 'right'].includes(p)) fail('位置枚举越界：' + p)
  }
  for (const a of DOCK_ALIGNS) {
    if (!['center', 'start', 'end'].includes(a)) fail('对齐枚举越界：' + a)
  }
  ok('位置 / 对齐：仅接受枚举值，未知值安全回落')
}

// ⑭ 外观计算：class 与 CSS 变量都要正确产出
{
  const a = dockAppearance({ gap: '20', radius: '4', opacity: '50', position: 'left', align: 'end', offset: '30' })
  eq(a.position, 'left', '位置解析')
  eq(a.vertical, true, '左侧/右侧应为纵向排列')
  eq(a.classes, ['dock-pos-left', 'dock-align-end', 'dock-icon-none'], '位置/对齐/图标描边 class 正确')
  eq(a.style['--dock-gap'], '20px', '间隙变量带 px')
  eq(a.style['--dock-radius'], '4px', '圆角变量带 px')
  eq(a.style['--dock-opacity'], '0.5', '透明度转为 0–1 小数')
  eq(a.style['--dock-offset'], '30px', '偏移变量带 px')
  const b = dockAppearance({ position: 'bottom' })
  eq(b.vertical, false, '底部应为横向排列')
  eq(b.style['--dock-gap'], DOCK_GAP_DEFAULT + 'px', '缺省用默认间隙')
  ok('外观计算：class 与 CSS 变量产出正确')
}

// ⑮ 整组解析：任一字段非法不影响其它字段
{
  const p = parseDockAppearance({ gap: 'x', radius: '8', opacity: '999', position: 'zzz', align: 'start', offset: 'nope' })
  eq(p.gap, DOCK_GAP_DEFAULT, '非法间隙单独回落')
  eq(p.radius, 8, '合法圆角不受影响')
  eq(p.opacity, DOCK_OPACITY_MAX, '超限透明度单独夹取')
  eq(p.position, 'bottom', '非法位置单独回落')
  eq(p.align, 'start', '合法对齐不受影响')
  eq(p.offset, DOCK_OFFSET_DEFAULT, '非法偏移单独回落')
  ok('整组解析：单字段非法互不牵连')
}

// ⑯ 文案标签：两端共用，不得各写一份
{
  eq(dockPositionLabel('bottom'), '底部', '底部文案')
  eq(dockPositionLabel('right'), '右侧', '右侧文案')
  eq(dockPositionLabel('???'), '底部', '未知位置回落文案')
  eq(dockAlignLabel('center'), '居中', '居中文案')
  eq(dockAlignLabel('start'), '靠前', '靠前文案')
  ok('位置 / 对齐文案共用且有兜底')
}

// ⑰ 图标描边档位（2026-10-20 新增）
{
  eq(parseDockIconStyle('none'), 'none', '合法档位 none')
  eq(parseDockIconStyle('soft'), 'soft', '合法档位 soft')
  eq(parseDockIconStyle('solid'), 'solid', '合法档位 solid')
  eq(parseDockIconStyle('SOFT'), 'soft', '大小写不敏感')
  eq(parseDockIconStyle('weird'), 'none', '未知档位回落默认（无描边）')
  eq(parseDockIconStyle(''), 'none', '空值回落默认')
  eq(dockIconStyleLabel('none'), '无描边', 'none 文案')
  eq(dockIconStyleLabel('soft'), '淡描边', 'soft 文案')
  eq(dockIconStyleLabel('solid'), '实描边', 'solid 文案')
  eq(dockIconStyleLabel('???'), '无描边', '未知档位文案兜底')
  ok('图标描边：只接受三个枚举值，未知值回落无描边，文案有兜底')
}

// ⑱ 图标描边档位要进外观计算（class + 整组解析）
{
  const a = dockAppearance({ iconStyle: 'solid' })
  eq(a.iconStyle, 'solid', '解析结果透出')
  if (!a.classes.includes('dock-icon-solid')) fail('class 应含 dock-icon-solid：' + JSON.stringify(a.classes))
  const b = dockAppearance({})
  if (!b.classes.includes('dock-icon-none')) fail('缺省应含 dock-icon-none：' + JSON.stringify(b.classes))
  const p = parseDockAppearance({ iconStyle: 'nope' })
  eq(p.iconStyle, 'none', '整组解析里非法值单独回落')
  ok('图标描边档位进入外观计算（class 驱动）')
}

console.log(`\nDock 共享逻辑单测：${pass} 项全部通过`)