#!/usr/bin/env node
// 全局滚轮路由单测：验证"悬停位置不影响页面滚动"这条规则。
// 运行：node scripts/wheel_router_test.mjs
// 不依赖浏览器：用一个极简 DOM 替身（scrollTop/clientHeight/scrollHeight/closest）驱动路由函数。

import assert from 'node:assert'
import { installWheelRouter, canScrollPanel, canScrollRoot, findScrollPanel, fmtPercent }
  from '../frontend/src/scrollPanels.js'

let passed = 0
const ok = (m) => { console.log('✅ ' + m); passed++ }

// ---- 极简元素替身 ----
function el({ top = 0, client = 100, content = 100, panel = false } = {}) {
  const attrs = new Set(panel ? ['data-scroll-panel'] : [])
  return {
    scrollTop: top,
    clientHeight: client,
    scrollHeight: content,
    setAttribute: (k) => attrs.add(k),
    getAttribute: (k) => (attrs.has(k) ? '' : null),
    closest(sel) {
      const want = sel.replace(/^\[|\]$/g, '')
      return attrs.has(want) ? this : null
    },
  }
}
function wheel(target, deltaY) {
  let stopped = false
  return {
    target,
    deltaY,
    stopPropagation() { stopped = true },
    get stopped() { return stopped },
  }
}

// ---- canScrollPanel 判定 ----
const midPanel = el({ top: 100, client: 100, content: 500, panel: true })
assert.equal(canScrollPanel(midPanel, 100), true, '面板中段向下应还能滚')
assert.equal(canScrollPanel(midPanel, -100), true, '面板中段向上仍能滚（top=100 远离顶部）')
assert.equal(canScrollPanel(el({ top: 0, client: 100, content: 500, panel: true }), -100), false,
  '面板在顶部再往上 → 交给页面')
assert.equal(canScrollPanel(el({ top: 0, client: 100, content: 100, panel: true }), 100), false,
  '内容不溢出的面板不算滚动容器 → 滚轮交给页面')
assert.equal(canScrollPanel(el({ top: 400, client: 100, content: 500, panel: true }), 100), false,
  '面板底部再往下 → 交给页面')
assert.equal(canScrollPanel(null, 100), false, '没有面板 → 交给页面')
ok('canScrollPanel：面板可滚方向判定正确（含边界与不溢出）')

// ---- canScrollRoot 判定 ----
assert.equal(canScrollRoot(el({ top: 0, client: 100, content: 800 }), 100), true, '页面中段向下能滚')
assert.equal(canScrollRoot(el({ top: 700, client: 100, content: 800 }), 100), false, '页面到底 → 交给切分类')
assert.equal(canScrollRoot(el({ top: 0, client: 400, content: 400 }), 100), false, '页面不可滚 → 可切分类')
ok('canScrollRoot：页面自身可滚判定正确')

// ---- 路由行为：不同悬停位置下的三种情形 ----
const root = {
  handlers: [],
  addEventListener(_t, fn) { this.handlers.push(fn) },
  removeEventListener(_t, fn) { this.handlers = this.handlers.filter((h) => h !== fn) },
  fire(e) { this.handlers.forEach((h) => h(e)) },
}
let fallbackCalls = 0
const uninstall = installWheelRouter(root, { onFallback: () => { fallbackCalls++ } })
const route = root.fire.bind(root)

// ① 悬停在"还能滚"的面板上 → 面板滚，页面不响应
fallbackCalls = 0
let e1 = wheel(midPanel, 100)
route(e1)
assert.equal(e1.stopped, true, '面板可滚时应拦截冒泡')
assert.equal(fallbackCalls, 0, '面板在滚时页面不得再响应（否则会出现卡片在滚、页面也切分类）')
ok('情形① 悬停在可滚面板：面板滚、页面不响应')

// ② 面板已到底 → 交回页面（全局滚动恢复）
const bottomPanel = el({ top: 400, client: 100, content: 500, panel: true })
let e2 = wheel(bottomPanel, 100)
route(e2)
assert.equal(e2.stopped, false, '面板到底不应拦截')
assert.equal(fallbackCalls, 1, '应交回页面处理（切分类/滚页面）')
ok('情形② 面板到边界：滚轮交回页面，全局滚动恢复')

// ③ 悬停在普通区域 → 直接由页面处理
const plain = el({ top: 0, client: 100, content: 100 })
let e3 = wheel(plain, -100)
route(e3)
assert.equal(e3.stopped, false)
assert.equal(fallbackCalls, 2, '普通区域应直接走页面逻辑')
ok('情形③ 悬停在普通区域：直接走页面逻辑')

// ④ 不在面板内的长列表元素（未标记）→ 同样是页面逻辑，防止漏标记导致异常
const unmarked = el({ top: 0, client: 100, content: 900 })
let e4 = wheel(unmarked, 100)
route(e4)
assert.equal(fallbackCalls, 3, '未标记的可滚动元素不应被特殊对待')
ok('情形④ 未标记元素：与普通区域一致（规则不因悬停位置而变）')

// ⑤ 卸载后不再响应
uninstall()
let e5 = wheel(plain, 100)
route(e5)
assert.equal(fallbackCalls, 3, '卸载后不应再有回调（避免组件卸载后仍切分类）')
ok('卸载：监听器已解绑，无泄漏')

// ---- findScrollPanel ----
assert.equal(findScrollPanel(midPanel), midPanel, '应找到最近的滚动面板')
assert.equal(findScrollPanel(plain), null, '普通元素不应命中面板')
assert.equal(findScrollPanel(null), null, '空目标安全返回')
ok('findScrollPanel：面板查找健壮（空目标不抛错）')

// ---- 百分比格式化（系统状态卡片错位根因）----
assert.equal(fmtPercent(22.78350515463997), '22.8%', '长小数必须收敛到 1 位')
assert.equal(fmtPercent(0), '0.0%')
assert.equal(fmtPercent(undefined), '0.0%', '空值不应显示 NaN')
assert.equal(fmtPercent(NaN), '0.0%')
assert.equal(fmtPercent(103.456), '103.5%', '格式化本身不夹取（夹取在 barWidth）')
ok('fmtPercent：长小数收敛、空值兜底，不出现 NaN/长串')

console.log(`\n滚轮路由单测：${passed} 项全部通过`)
