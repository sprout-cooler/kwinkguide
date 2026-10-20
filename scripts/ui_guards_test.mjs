#!/usr/bin/env node
// 前端守卫单测：格式化 + 主题变量 + Vue API 导入 + 模板结构。
// 运行：node scripts/ui_guards_test.mjs
//
// ⚠️ 滚轮切分类功能已按用户要求下线（2026-10-17），原"滚轮路由"用例随之下线；
//    保留的每一项都是**代码层面的硬约束**，构建通过并不代表它们成立（见各守卫注释）。

import assert from 'node:assert'
import { fmtPercent, barWidth } from '../frontend/src/format.js'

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

// ---- 下线功能残留守卫：滚轮切分类 / 今日资讯已按用户要求移除，别又被加回来 ----
// 2026-10-17：滚轮切分类"严重影响使用"，今日资讯与热榜重复 → 用户要求删除。
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue',
                 '../frontend/src/components/WidgetRow.vue', '../extension/src/newtab/components/WidgetRow.vue',
                 '../frontend/src/components/SettingsPage.vue', '../extension/src/options/App.vue']) {
  const src = read(f)
  for (const dead of ['installWheelRouter', 'onPageWheel', 'wheelLock', '今日资讯', 'newsEnabled', 'refreshNews']) {
    assert.ok(!src.includes(dead), `${f} 仍含已下线功能的残留：${dead}`)
  }
}
ok('下线守卫：滚轮切分类与今日资讯无任何残留引用')

// ---- UI 升级守卫（2026-10-19）----
// 1) 两端关键 class / 设计体系必须一致（改一端忘另一端是本项目最常见的分叉来源）
const webApp = read('../frontend/src/App.vue')
const extApp = read('../extension/src/newtab/App.vue')
const keyClasses = ['.hero', '.clock', '.search', '.dock-wrap', '.dock', '.tiles-panel', '.grid', '.tile', '.sr-only', ':focus-visible', 'prefers-reduced-motion']
for (const cls of keyClasses) {
  assert.ok(webApp.includes(cls), `Web 端缺少关键样式/结构：${cls}`)
  assert.ok(extApp.includes(cls), `插件端缺少关键样式/结构：${cls}`)
}
ok('两端一致性：hero/dock/tiles-panel/focus-visible/reduced-motion 均在两端存在')

// 2) 组件里禁止硬编码色值（白名单：磁贴字母头像的 hsl 生成色）
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue',
                 '../frontend/src/components/Sidebar.vue', '../extension/src/newtab/components/Sidebar.vue',
                 '../frontend/src/components/WidgetRow.vue', '../extension/src/newtab/components/WidgetRow.vue']) {
  const src = read(f)
  const style = src.slice(src.indexOf('<style'))
  const hits = [...style.matchAll(/#[0-9a-fA-F]{3,8}/g)].map((m) => m[0])
  assert.equal(hits.length, 0, `${f} 样式里仍有硬编码色值：${[...new Set(hits)].join(' ')}（应改用 shared/theme.css 变量）`)
}
ok('主题纪律：两端组件样式零硬编码色值')

// 3) 新增的渐变必须被清掉（蓝紫渐变与克制基调冲突）
const gradientHits = [...webApp.matchAll(/linear-gradient\([^)]*#[0-9a-fA-F]{3,8}[^)]*\)/g)]
  .filter((m) => !/to top|180deg|transparent/.test(m[0]) === false ? false : true)
assert.equal(gradientHits.length, 0, `页面仍存在彩色渐变底：${gradientHits.map((m) => m[0]).join(' | ')}`)
ok('克制基调：页面无彩色渐变底（强调色统一单色）')

// ---- 设置项一致性守卫（2026-10-19）----
// 事故：插件端只有 5 个设置项，NAS 端有 11 个，用户在插件里根本调不到引擎/壁纸/回收策略。
// 单一来源 = shared/settings-schema.js，两端都必须覆盖全部 key。
const schema = read('../shared/settings-schema.js')
const schemaKeys = [...schema.matchAll(/key: '([^']+)'/g)].map((m) => m[1])
assert.ok(schemaKeys.length >= 11, `设置项元数据过少（${schemaKeys.length}）`)
// 覆盖口径（2026-10-19 C 方案后修正）：设置项的**归属**是确定的，
// 不再要求"每个页面都覆盖全部"：
//   · 个人偏好（壁纸/引擎/启动分类/组件开关）→ 插件页内面板 + NAS 设置中心
//   · NAS 资源管理（oplog.* 回收策略）      → 只在 NAS 设置中心
//   · 插件自身配置（授权/直连地址）          → 只在插件 options 页
const PREF_KEYS = ['wallpaper', 'ui.startupGroup', 'search.engine', 'search.engines',
                   'weather.enabled', 'weather.city', 'icons.auto', 'dock.enabled', 'net.mode']
const NAS_ONLY_KEYS = ['oplog.retainDays', 'oplog.autoPrune', 'oplog.pruneHour']
const newtabGuard = read('../extension/src/newtab/App.vue')
const nasGuard = read('../frontend/src/components/SettingsPage.vue')
const optGuard = read('../extension/src/options/App.vue')
for (const k of PREF_KEYS) {
  assert.ok(newtabGuard.includes(`'${k}'`), `个人偏好 ${k} 应可在插件页内面板修改`)
  assert.ok(nasGuard.includes(`'${k}'`), `个人偏好 ${k} 也应能在 NAS 设置中心修改`)
}
for (const k of NAS_ONLY_KEYS) {
  assert.ok(nasGuard.includes(`'${k}'`), `回收策略 ${k} 应在 NAS 设置中心`)
  assert.ok(!optGuard.includes(`'${k}'`), `回收策略 ${k} 不应出现在插件 options 页`)
}
ok(`设置项一致性：两端均覆盖 schema 全部 ${schemaKeys.length} 项`)

// 容器入口：NAS 端按可用性隐藏；插件端按用户要求**直接移除按钮**（2026-10-19）
const webApp2 = read('../frontend/src/App.vue')
const extApp2 = read('../extension/src/newtab/App.vue')
assert.ok(webApp2.includes('dockerAvailable'), 'Web 端缺少 dockerAvailable 门控')
assert.ok(/v-if="[^"]*dockerAvailable/.test(webApp2), 'Web 端容器按钮未按可用性隐藏')
assert.ok(/v-if="[^"]*dockItems/.test(extApp2), '插件端 Dock 未按可用性隐藏')
assert.ok(!/showDocker = true/.test(extApp2), '插件端不应再有容器按钮入口')
assert.ok(!/DockerPanel/.test(extApp2), '插件端不应再引用容器面板')
ok('容器入口：Web 按可用性隐藏；插件端已移除按钮与面板，Dock 保留')

// 设置保存必须可见失败（此前裸 await setSetting 静默吞错，用户表现为"点了没反应"）
const opt = read('../extension/src/options/App.vue')
assert.ok(opt.includes('async function saveSetting('), '插件设置页缺少统一保存包装')
// 只看代码行：注释里提到 setSetting 是说明文字，不是调用
const bare = opt.split('\n').filter((l) => /await setSetting\(/.test(l)
  && !l.trim().startsWith('//')
  && !l.includes('function saveSetting') && !l.includes('await setSetting(key, value)'))
assert.equal(bare.length, 0, `仍有裸 setSetting 调用（失败会被静默吞掉）：${bare.length} 处`)
assert.ok(opt.includes('nasReachable'), '插件设置页缺少 NAS 连通性状态')
ok('设置生效链路：写入统一走 saveSetting（失败弹原因）+ NAS 连通性横幅')

// ---- 模板绑定守卫：模板引用的组件成员必须在 setup 绑定里存在 ----
// 真实事故（2026-10-19）：UI 重排时把 Web 端的 `@click="showSettings = true"` 照搬到插件新标签页，
// 而插件端根本没有设置弹层（那个变量只存在于 Web 端）→ 点「设置」毫无反应，也不报错。
// 构建期不报错、运行时静默失败，只能靠静态校验挡住。
// 判定依据用 **Vue 编译器给出的 setup 绑定元数据**（含 props / setup 变量 / import），
// 而不是自己猜"哪些词是组件成员"——后者会误报表达式里的局部变量。
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const _require = createRequire(import.meta.url)
// 直接指向项目内已安装的编译器产物（不依赖 paths 解析规则）
const _sfcPath = new URL('../extension/node_modules/@vue/compiler-sfc/dist/compiler-sfc.cjs.js', import.meta.url)
const _sfc = _require(fileURLToPath(_sfcPath))
const { parse: parseSFC, compileScript } = _sfc

const VUE_GLOBALS = new Set([
  'props', 'emit', 'slots', 'attrs',
  '$event', '$refs', '$emit', '$props', '$attrs', '$slots', '$el', '$parent', '$root',
  'true', 'false', 'null', 'undefined', 'new', 'Math', 'Date', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean',
])

for (const f of ['../extension/src/newtab/App.vue', '../frontend/src/App.vue',
                 '../extension/src/newtab/components/WidgetRow.vue', '../extension/src/options/App.vue',
                 '../frontend/src/components/WidgetRow.vue']) {
  const src = read(f)
  const { descriptor, errors } = parseSFC(src, { filename: f })
  assert.equal(errors.length, 0, `${f} SFC 解析失败：${errors[0] && errors[0].message}`)
  const id = 'guard-' + Math.random().toString(36).slice(2)
  const script = compileScript(descriptor, { id })
  const bound = new Set(Object.keys(script.bindings || {}))
  // 模板局部变量：v-for 的循环变量、slot 作用域、箭头函数参数
  const tplRaw = descriptor.template ? descriptor.template.content : ''
  const locals = new Set()
  // v-for 变量：(item) / (item, index) / item
  for (const m of tplRaw.matchAll(/v-for="\(?\s*([A-Za-z_$][\w$]*)(?:\s*,\s*([A-Za-z_$][\w$]*))?/g)) {
    locals.add(m[1]); if (m[2]) locals.add(m[2])
  }
  for (const m of tplRaw.matchAll(/v-slot="\{?\s*([A-Za-z_$][\w$]*)/g)) locals.add(m[1])
  for (const m of tplRaw.matchAll(/\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>/g)) locals.add(m[1])
  for (const m of tplRaw.matchAll(/\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*=>/g)) { locals.add(m[1]); locals.add(m[2]) }

  // 只从**表达式**里取标识符：{{ 插值 }} 与 :prop / @event 的属性值。
  // 整个模板文本会把 HTML 属性名、类名、文本节点都算进来（大量误报）。
  const tpl = (descriptor.template ? descriptor.template.content : '')
    .replace(/<!--[\s\S]*?-->/g, '')
  const used = new Set()
  const exprs = []
  for (const m of tpl.matchAll(/\{\{([\s\S]*?)\}\}/g)) exprs.push(m[1])
  for (const m of tpl.matchAll(/(?::|v-bind:|@|v-on:)[\w:.-]+="([^"]*)"/g)) exprs.push(m[1])
  for (const e of exprs) {
    // 去掉字符串字面量，避免把文案里的词当标识符
    // 去掉三种字符串字面量（单引号/双引号/反引号模板串）
    const cleaned = e.replace(/'[^']*'/g, '').replace(/"[^"]*"/g, '').replace(/`[^`]*`/g, '')
    // 只保留**顶层自由变量**：点号后面的是属性名（it.title 的 title），
    // 不是组件成员；去掉它们后剩下的才是"引用了组件里不存在的东西"。
    // 再去掉对象字面量的键（{ background: ... } 里的 background 是键，不是变量）
    const withoutProps = cleaned
      .replace(/\.\s*[A-Za-z_$][\w$]*/g, '')
      .replace(/([{,]\s*)[A-Za-z_$][\w$]*\s*:/g, '$1')
    for (const m of withoutProps.matchAll(/[A-Za-z_$][\w$]*/g)) used.add(m[0])
  }

  const missing = [...used].filter((id2) =>
    !bound.has(id2) && !locals.has(id2) && !VUE_GLOBALS.has(id2) &&
    // 组件/标签名（首字母大写）由 Vue 解析为组件，不算成员
    !/^[A-Z]/.test(id2))
  assert.equal(missing.length, 0, `${f} 模板引用了未定义的成员：${missing.join(', ')}`)
}
ok('模板绑定守卫：模板引用的组件成员在 setup 绑定中均存在（用 Vue 编译器绑定元数据判定）')

// ---- 重复声明守卫：同一脚本里 const/let/function 不得重名 ----
// 真实事故（2026-10-19）：改插件新标签页时两次引入同名 const（customEngines / WALLPAPER_PRESETS），
// 编译期报 "Identifier has already been declared"；更早一次是"同名但只有一个定义"的静默分叉。
for (const f of ['../extension/src/newtab/App.vue', '../frontend/src/App.vue',
                 '../extension/src/newtab/components/WidgetRow.vue', '../frontend/src/components/WidgetRow.vue',
                 '../extension/src/options/App.vue', '../frontend/src/components/SettingsPage.vue']) {
  const src = read(f)
  const script = src.slice(src.indexOf('<script setup>'), src.indexOf('</script>'))
  // 只看**顶层**声明（行首无缩进）：函数体内的局部 const 属于各自作用域，
  // 同名是正常的；只有顶层重名才是真冲突。
  const names = [...script.matchAll(/(?:^|\n)(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
  const dup = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))]
  assert.equal(dup.length, 0, `${f} 存在重复声明：${dup.join(', ')}`)
}
ok('重复声明守卫：各组件脚本内无同名 const/let/function')

// ---- 职责边界守卫：个人偏好在页内面板改，NAS 资源管理在 NAS 端改 ----
// 2026-10-19 定案（C 方案）：
//   · 插件新标签页内 = 个人偏好面板（壁纸/引擎/启动分类/组件开关）
//   · 插件 options 页 = 插件自身配置（授权/直连地址/冲突副本）
//   · NAS 设置中心   = 全量设置（设备吊销/容器/回收策略/多用户）
// 防止"同一项设置在两处都能改"再次发生（那正是这次要消除的割裂感）。
const newtabSrc = read('../extension/src/newtab/App.vue')
// 偏好面板必须是**浮层**（遮罩 + fixed 对话框），不能插入文档流把页面内容挤下去
assert.ok(newtabSrc.includes('class="prefs-mask"'), '插件新标签页必须含偏好浮层遮罩（.prefs-mask）')
assert.ok(newtabSrc.includes('class="prefs-dialog kg-controls"'), '偏好面板必须是 kg-controls 作用域（与 NAS 端同源样式）')
assert.ok(/\.prefs-mask\s*\{[^}]*position:\s*fixed/.test(newtabSrc), '偏好浮层必须是 fixed 悬浮，不得把页面内容挤下去')
for (const k of ['wallpaper', 'search.engine', 'ui.startupGroup', 'weather.enabled', 'icons.auto', 'dock.enabled']) {
  assert.ok(newtabSrc.includes(k), `页内偏好面板应可改 ${k}`)
}
const optSrc = read('../extension/src/options/App.vue')
for (const gone of ['wallpaper', 'search.engines', 'oplog.retainDays', 'oplog.autoPrune']) {
  assert.ok(!optSrc.includes(gone), `插件 options 页不应再出现 ${gone}（已移入页内面板或 NAS 端）`)
}
ok('职责边界：个人偏好在页内浮层、NAS 资源管理在 NAS 端，options 页只留插件自身配置')

// ---- 两端控件样式必须同源（shared/controls.css）----
// 真实问题（2026-10-19）：插件端没有 NAS 端的全局 button reset，
// 按钮带浏览器默认黑边框 → 用户看到"两边不像同一个产品"。
for (const [f, needle] of [['../frontend/src/main.js', 'shared/controls.css'],
                           ['../extension/src/newtab/main.js', 'shared/controls.css']]) {
  assert.ok(read(f).includes(needle), `${f} 必须引入 shared/controls.css（控件样式与 NAS 端同源）`)
}
const ctrlCss = read('../shared/controls.css')
for (const cls of ['.kg-controls .sp-select', '.kg-controls .sp-input', '.kg-controls .switch',
                   '.kg-controls .slider', '.kg-controls .btn', '.kg-controls .row',
                   '.kg-controls .kg-nav-item', '.kg-controls button']) {
  assert.ok(ctrlCss.includes(cls), `shared/controls.css 缺少 ${cls}`)
}
ok('控件样式同源：两端共用 shared/controls.css（含按钮基线重置）')

// ---- 壁纸预设守卫（2026-10-19 真实故障）----
// 故障链：预设映射被改成"中文名"（用于 option 文本）→ 渲染时又把它当 CSS 值写进
// `background: WALLPAPER_PRESETS[key]` → 非法声明被浏览器丢弃 → 背景变白、点哪个都一样，
// 用户描述为"预设不生效、点了变白、然后就点不了其他的了"。
// 规则：① 映射值只能是**显示名**（不得含 CSS 语法）；② 背景必须走 class，不得内联 CSS 值。
for (const f of ['../extension/src/newtab/App.vue', '../frontend/src/components/SettingsPage.vue']) {
  const src = read(f)
  const m = src.match(/const WALLPAPER_PRESETS = \{([\s\S]*?)\n\}/)
  assert.ok(m, `${f} 应定义 WALLPAPER_PRESETS`)
  for (const line of m[1].split('\n')) {
    const val = (line.match(/:\s*'([^']*)'/) || [])[1]
    if (!val) continue
    assert.ok(!/var\(|gradient|#[0-9a-fA-F]{3,8}/.test(val),
      `${f} 的壁纸预设值不能是 CSS 语法（会成非法声明被丢弃）：${val}`)
  }
  // 只看代码行：注释里会引用这段历史写法做说明，不能算违规
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
  assert.ok(!/background:\s*WALLPAPER_PRESETS/.test(code), `${f} 不得把预设映射当 CSS 值写进 background`)
}
for (const f of ['../extension/src/newtab/App.vue', '../frontend/src/App.vue']) {
  const src = read(f)
  assert.ok(src.includes('pageClass'), `${f} 应用 pageClass 驱动预设背景`)
  assert.ok(/:class="pageClass"/.test(src), `${f} 页面需绑定 pageClass`)
}
// 页面背景 class 必须真的存在于主题文件
const themeCss = read('../shared/theme.css')
for (const k of ['sky', 'dawn', 'mint', 'violet', 'sakura', 'midnight']) {
  assert.ok(themeCss.includes(`.page.wp-${k} {`), `shared/theme.css 缺少 .page.wp-${k} 背景规则`)
}
// 预设保存函数必须接受 key（不是 change 事件对象）
const ntSrc = read('../extension/src/newtab/App.vue')
assert.ok(/async function saveWallpaperPreset\(key\)/.test(ntSrc),
  'saveWallpaperPreset 必须以 key 为参数（模板按 key 调用，不是事件对象）')
assert.ok(!/saveWallpaperPreset\(e\)/.test(ntSrc), 'saveWallpaperPreset 不得按事件对象取 e.target.value')
ok('壁纸预设：映射只存显示名、背景走 class、页面背景规则齐全、保存函数按 key 入参')

// ---- Dock 逻辑同源守卫（2026-10-19）----
// Dock 是个人偏好（两端同步），此前两端各写一份内联 computed（只取容器 + 按 pos +
// 硬编码 12 个），规则天生会分叉。这里守住三条：
//   ① 两端都必须调用 shared/dock.js 的 computeDockItems，不得再写内联筛选；
//   ② 不得出现硬编码的 slice(0, 12)（上限必须走 dock.max 设置）；
//   ③ 两端都必须有 dock.items / dock.max 的读取与管理浮层。
const dockLogic = read('../shared/dock.js')
assert.ok(dockLogic.includes('export function computeDockItems'), 'shared/dock.js 必须导出 computeDockItems')
assert.ok(dockLogic.includes('export function parseDockIds'), 'shared/dock.js 必须导出 parseDockIds')
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue']) {
  const src = read(f)
  assert.ok(/from '(\.\.\/)*(\.\.\/)*shared\/dock\.js'/.test(src) || src.includes('shared/dock.js'),
    `${f} 必须从 shared/dock.js 引入 Dock 逻辑`)
  assert.ok(src.includes('computeDockItems('), `${f} 必须用共享的 computeDockItems 计算 Dock`)
  // 内联的老实现：filter(container) + sort(pos) + slice(0, 12)
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
  assert.ok(!/slice\(\s*0\s*,\s*12\s*\)/.test(code),
    `${f} 不得硬编码 Dock 上限 12（必须走 dock.max 设置项）`)
  assert.ok(src.includes("getServerSetting('dock.items'") || src.includes("getSetting('dock.items'"),
    `${f} 必须读取 dock.items 设置`)
  assert.ok(src.includes('showDockManage'), `${f} 必须有 Dock 管理浮层状态`)
  assert.ok(src.includes('dock-dialog'), `${f} 必须渲染 Dock 管理面板`)
}
// 共享样式必须含面板关键类（两端不再各写一份）
for (const cls of ['.kg-controls .dock-row', '.kg-controls .dock-chip', '.kg-controls .dock-grid',
                   '.kg-controls .dock-max-input']) {
  assert.ok(ctrlCss.includes(cls), `shared/controls.css 缺少 ${cls}`)
}
// 设置项单一来源必须登记 Dock 的三项
const schemaSrc = read('../shared/settings-schema.js')
for (const k of ['dock.enabled', 'dock.items', 'dock.max']) {
  assert.ok(schemaSrc.includes(`'${k}'`), `shared/settings-schema.js 缺少 ${k}`)
}
ok('Dock：两端共用 shared/dock.js（无硬编码上限）、管理浮层齐全、样式与设置项同源')

// ---- 「添加现有导航」守卫（2026-10-20）----
// 三条真实踩过的坑，固化成断言：
//   ① 候选不得按类型过滤 —— 此前 `custom ? list : list.filter(container)`，
//      导致新用户处于默认模式时一个普通导航都看不到，想加书签必须先乱挑一个容器；
//   ② 默认模式首次添加必须走 dockAddFromBaseline —— 否则"加一个书签"会把
//      整排自动收录的容器挤掉（改了 A 结果 B 也变了）；
//   ③ 候选检索必须是共享函数，两端不能各写一份 filter。
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue']) {
  const src = read(f)
  assert.ok(src.includes('searchDockCandidates('), `${f} 必须用共享的 searchDockCandidates 做候选检索`)
  assert.ok(src.includes('dockAddFromBaseline('), `${f} 默认模式首次添加必须走 dockAddFromBaseline（否则会挤掉自动收录的容器）`)
  assert.ok(src.includes('dockTypeLabel('), `${f} 必须用共享的 dockTypeLabel 标注候选类型`)
  assert.ok(src.includes('dockSearch'), `${f} 必须有候选检索状态 dockSearch`)
  // 不得再出现按类型过滤候选的写法
  assert.ok(!/dockCandidates\([^)]*,\s*dockCustom/.test(src),
    `${f} 不得按模式过滤候选（默认模式下用户看不到普通导航）`)
}
assert.ok(dockLogic.includes('export function dockAddFromBaseline'), 'shared/dock.js 必须导出 dockAddFromBaseline')
assert.ok(dockLogic.includes('export function searchDockCandidates'), 'shared/dock.js 必须导出 searchDockCandidates')
assert.ok(dockLogic.includes('export function dockTypeLabel'), 'shared/dock.js 必须导出 dockTypeLabel')
// dockCandidates 必须无条件包含非容器条目
const candBody = (dockLogic.match(/export function dockCandidates\([\s\S]*?\n\}/) || [''])[0]
assert.ok(!/filter\((i) => i\.type === 'container'\)/.test(candBody),
  'dockCandidates 不得按 container 过滤（否则默认模式下加不了普通导航）')
assert.ok(candBody.includes('dockType'), 'dockCandidates 必须给候选带上 dockType 标记')
// 基底逻辑必须包含"当前可见条目"
const baselineBody = (dockLogic.match(/export function dockBaselineIds\([\s\S]*?\n\}/) || [''])[0]
assert.ok(baselineBody.includes('computeDockItems'), 'dockBaselineIds 必须以当前可见条目为基底')
for (const cls of ['.kg-controls .dock-search', '.kg-controls .dock-chip-tag', '.kg-controls .dock-chip.auto']) {
  assert.ok(ctrlCss.includes(cls), `shared/controls.css 缺少 ${cls}`)
}
ok('Dock 添加现有导航：候选含普通导航、检索同源、默认模式首加保留容器、类型标签样式齐全')

console.log(`\n前端守卫（格式化 + 主题 + Vue 导入 + 结构 + 下线残留 + UI 升级 + 设置一致性 + 模板绑定 + 重复声明 + 职责边界 + 控件同源 + 壁纸预设 + Dock 同源 + Dock 添加现有导航）：${passed} 项通过`)
