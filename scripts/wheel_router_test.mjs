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

// ---- 主题变量守卫：两端必须引用同一份 shared/theme.css ----
// 历史事故：插件端从未定义 --card/--border/--shadow，卡片样式全部落空，整页"一片平"。
import { readFileSync } from 'node:fs'
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const theme = read('../shared/theme.css')
const webStyle = read('../frontend/src/style.css')
const extMain = read('../extension/src/newtab/main.js')

assert.ok(theme.includes(':root'), '共享主题必须有 :root 定义')
for (const v of ['--card:', '--card-border:', '--card-shadow:', '--card-divider:', '--text:', '--text-dim:', '--accent:', '--border:', '--shadow:', '--radius:']) {
  assert.ok(theme.includes(v), `共享主题缺少变量 ${v}`)
}
assert.ok(webStyle.includes("shared/theme.css"), 'Web 端必须从 shared/theme.css 引入变量')
assert.ok(extMain.includes('shared/theme.css'), '插件端必须从 shared/theme.css 引入变量')
assert.ok(!/:root \{/.test(extMain), '插件端不得再自带 :root 定义（会与共享文件分叉）')
// 深色主题同样要定义卡片变量，否则深色下又变平
const darkBlock = theme.slice(theme.indexOf('prefers-color-scheme: dark'))
for (const v of ['--card-border:', '--card-shadow:', '--card-divider:']) {
  assert.ok(darkBlock.includes(v), `深色主题缺少 ${v}`)
}
ok('主题守卫：两端共用 shared/theme.css，卡片变量在深浅两套主题下都齐全')

console.log(`\n滚轮路由 + 主题守卫：${passed} 项全部通过`)

// ---- 运行时守卫：onMounted 里用到的 Vue API 必须已导入 ----
// 真实事故：插件新标签页 onMounted 用了 nextTick 却漏了 import →
// 挂载时抛 "nextTick is not defined" → 初始化整条链断掉（页面空白、必须手动同步）。
// 构建期不报错、运行时才炸，所以必须有这道静态守卫。
import { readFileSync as _rf } from 'node:fs'
const vueApiUsed = ['ref', 'computed', 'reactive', 'onMounted', 'onBeforeUnmount', 'nextTick', 'watch']
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue',
                 '../frontend/src/components/WidgetRow.vue', '../extension/src/newtab/components/WidgetRow.vue']) {
  const src = _rf(new URL(f, import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('<script setup>'))
  const importLine = (body.match(/import \{([^}]*)\} from 'vue'/) || ['', ''])[1]
  const imported = new Set(importLine.split(',').map((x) => x.trim()).filter(Boolean))
  const used = vueApiUsed.filter((api) => new RegExp('\\b' + api + '\\s*\\(').test(body))
  const missing = used.filter((api) => !imported.has(api))
  assert.equal(missing.length, 0, `${f} 使用了未导入的 Vue API：${missing.join(', ')}`)
}
ok('Vue API 导入守卫：所有组件用到的 API 均已从 vue 导入')

// ---- 结构守卫：组件卡片不得互相嵌套 ----
// 真实事故：插入"系统状态"卡时落在笔记卡未闭合的位置 → 卡片被套进另一张卡里，
// 视觉上像"一个卡片里还有一张小卡片"。模板结构错了编译器不会报错，只能静态校验。
// 只判定"嵌套"这一件事：开卡片时若仍在某张卡片内 → 判定嵌套。
function checkNoNestedWidgets(file) {
  const src = read(file)
  const begin = src.indexOf('<div class="widget-row">')
  // 组件内部还有嵌套 <template v-if>（天气卡），不能用 indexOf('</template>') 截断
  const finish = src.lastIndexOf('</template>')
  if (begin < 0 || finish < begin) return `${file}: 找不到组件行模板区间`
  const tags = src.slice(begin, finish).match(/<div\b[^>]*>|<\/div>/g) || []
  let depth = 0
  const stack = []   // 当前打开的 .widget 所在深度
  for (const t of tags) {
    if (t === '</div>') {
      depth--
      while (stack.length && depth <= stack[stack.length - 1]) stack.pop()
    } else {
      // 排除容器 .widget-row（它是网格，不是卡片）
      if (/^<div class="widget(\s|")/.test(t)) {
        if (stack.length) {
          return `${file}: 组件卡嵌套——「${stack[stack.length - 1]}」尚未闭合就开了「${t.slice(13, -1).trim()}」`
        }
        stack.push(depth)
      }
      depth++
    }
  }
  return stack.length ? `${file}: 有 ${stack.length} 张卡片未闭合` : null
}
for (const f of ['../extension/src/newtab/components/WidgetRow.vue', '../frontend/src/components/WidgetRow.vue']) {
  const err = checkNoNestedWidgets(f)
  assert.equal(err, null, err || '')
}
ok('结构守卫：组件卡片无嵌套（每张卡独立）')

console.log(`\n全部守卫（滚轮 + 主题 + Vue 导入 + 结构）：${passed} 项通过`)
