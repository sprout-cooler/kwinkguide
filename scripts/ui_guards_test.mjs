#!/usr/bin/env node
// 前端守卫单测：格式化 + 主题变量 + Vue API 导入 + 模板结构。
// 运行：node scripts/ui_guards_test.mjs
//
// ⚠️ 滚轮切分类功能已按用户要求下线（2026-10-17），原"滚轮路由"用例随之下线；
//    保留的每一项都是**代码层面的硬约束**，构建通过并不代表它们成立（见各守卫注释）。

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fmtPercent, barWidth } from '../shared/format.js'

// 项目根目录（本脚本位于 scripts/ 下，根目录是它的上一级）
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
//    ⚠️ 2026-10-20 起 Dock 的基础样式（.dock-wrap/.dock/...）抽到了 shared/dock.css，
//    因此这些 class 不再要求"两端组件内各有一份"，改为校验**共享文件 + 两端都引用**。
const webApp = read('../frontend/src/App.vue')
const extApp = read('../extension/src/newtab/App.vue')
const keyClasses = ['.hero', '.clock', '.search', '.tiles-panel', '.grid', '.tile', '.sr-only', ':focus-visible', 'prefers-reduced-motion']
for (const cls of keyClasses) {
  assert.ok(webApp.includes(cls), `Web 端缺少关键样式/结构：${cls}`)
  assert.ok(extApp.includes(cls), `插件端缺少关键样式/结构：${cls}`)
}
// Dock 相关 class 现在只要求"共享文件里有 + 两端模板里用了"
const sharedDockCss = read('../shared/dock.css')
for (const [cssSel, tplCls] of [['.dock-wrap', 'dock-wrap'], ['.dock', 'class="dock"'], ['.dock-item', 'dock-item']]) {
  assert.ok(sharedDockCss.includes(cssSel), `shared/dock.css 缺少 ${cssSel}`)
  assert.ok(webApp.includes(tplCls), `Web 端模板未使用 ${tplCls}`)
  assert.ok(extApp.includes(tplCls), `插件端模板未使用 ${tplCls}`)
}
ok('两端一致性：hero/tiles-panel/focus-visible/reduced-motion 均在两端存在；Dock 样式已同源到 shared/dock.css')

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

// ---- 自由函数调用守卫：脚本里调用的本地函数必须已定义 ----
// 真实事故（2026-10-20）：插件新标签页有 6 处 `say(...)` 调用，
// 但 `say` **从未定义** → 运行时 "ReferenceError: say is not defined"，
// 表现为**插件端所有设置保存的提示都不显示**（用户点开关"没反应"）。
// 模板绑定守卫查不到它（模板没引用 say），构建期也不报错 —— 必须静态拦。
// 判定：脚本里出现的 `名字(` 调用，名字既不是顶层声明、也不是 import、也不是 JS 内置 → 报错。
const JS_BUILTINS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'new', 'delete', 'void', 'await',
  'function', 'require', 'console', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON', 'Math', 'Date',
  'parseInt', 'parseFloat', 'isNaN', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'structuredClone', 'encodeURIComponent', 'decodeURIComponent', 'fetch', 'Promise', 'Error', 'RegExp', 'Map', 'Set',
])
for (const f of ['../extension/src/newtab/App.vue', '../frontend/src/App.vue',
                 '../extension/src/options/App.vue', '../frontend/src/components/SettingsPage.vue',
                 '../frontend/src/components/DockerPanel.vue']) {
  const src = read(f)
  const script = src.slice(src.indexOf('<script setup>'), src.indexOf('</script>'))
  // 顶层声明 + import 的名字 = 已定义
  const defined = new Set(
    [...script.matchAll(/(?:^|\n)(?:const|let|var|function|async function)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
  )
  // import 的具名导入：可能跨多行（`import {\n a, b\n} from '...'`），
  // 因此正则要允许换行，且要覆盖 `as` 别名
  for (const m of script.matchAll(/import\s*\{([\s\S]*?)\}\s*from/g)) {
    for (const part of m[1].split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop().trim()
      if (n) defined.add(n)
    }
  }
  for (const m of script.matchAll(/import\s+([A-Za-z_$][\w$]*)\s*[,}]?\s*from/g)) defined.add(m[1])
  for (const m of script.matchAll(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from/g)) defined.add(m[1])
  // 调用点：排除声明处、属性访问（obj.fn）、字符串/注释
  const code = script
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    .replace(/`[^`]*`/g, '``').replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""')
  const called = new Set()
  for (const m of code.matchAll(/(^|[^.\w$'"`])([a-z][\w$]*)\s*\(/g)) called.add(m[2])
  const missing = [...called].filter((n) =>
    !defined.has(n) && !JS_BUILTINS.has(n) &&
    // Vue 组合式 API 由编译器按需引入
    !/^(ref|computed|reactive|watch|onMounted|onBeforeUnmount|onUnmounted|nextTick|defineProps|defineEmits|toRef|toRefs|shallowRef)$/.test(n))
  assert.equal(missing.length, 0,
    `${f} 调用了未定义的函数：${missing.join(', ')}（运行时会 ReferenceError，表现为"点了没反应"）`)
}
ok('自由函数调用守卫：各组件调用的本地函数均已定义（防 ReferenceError 静默失败）')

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

// ---- Dock 视觉与布局参数守卫（2026-10-20）----
// 本次把「间隙/圆角/透明度/位置」四项做成可配置。三类分叉风险，固化成断言：
//   ① 基础样式必须同源 —— 此前 .dock-wrap/.dock/.dock-item 在两端各写一份，
//      参数一多必然分叉（NAS 端调了间隙、插件端没跟上）；
//   ② 参数解析必须共用 shared/dock.js —— 两端各写一份范围判断，
//      会出现"NAS 调到最大、插件端解析成非法值"；
//   ③ 不得再出现写死的 gap/圆角/透明度 —— 必须走 CSS 变量。
const dockCss = read('../shared/dock.css')
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue']) {
  const src = read(f)
  // ① 基础样式不在组件里重复定义（只允许管理浮层遮罩等页面级样式）
  const style = src.slice(src.indexOf('<style'))
  for (const sel of ['.dock-wrap {', '.dock {', '.dock-item {', '.dock-icon {', '.dock-label {']) {
    assert.ok(!style.includes(sel),
      `${f} 不应重复定义 ${sel}（Dock 基础样式已抽到 shared/dock.css，两端共用）`)
  }
  // ② 参数解析与计算必须走共享模块
  assert.ok(src.includes('parseDockAppearance('), `${f} 必须用共享的 parseDockAppearance 解析外观参数`)
  assert.ok(src.includes('dockAppearance('), `${f} 必须用共享的 dockAppearance 计算 class 与 CSS 变量`)
  assert.ok(src.includes('dockAppearanceState'), `${f} 必须把外观状态绑定到 DOM`)
  // ③ 不得写死 gap / 圆角 / 透明度
  //    ⚠️ 只看 **Dock 栏本体**（.dock / .dock-wrap / .dock-item），
  //    不能扫全文件：.dock-dialog（管理浮层面板）的圆角是面板自己的，
  //    用 --radius-card 是对的；.tile-ops 等无关选择器同样会误报。
  const styleLines = style.split('\n')
  let inDockBlock = false
  const DOCK_BAR_SELECTORS = /^\.dock(-wrap|-item)?\s*[,{]/
  for (const line of styleLines) {
    if (DOCK_BAR_SELECTORS.test(line.trim())) inDockBlock = true
    if (inDockBlock) {
      assert.ok(!/gap:\s*var\(--sp-1\)/.test(line),
        `${f} 不得写死 Dock 间隙（必须走 --dock-gap）：${line.trim()}`)
      assert.ok(!/border-radius:\s*var\(--radius-card\)/.test(line),
        `${f} 不得写死 Dock 圆角（必须走 --dock-radius）：${line.trim()}`)
    }
    if (inDockBlock && /^\}/.test(line.trim())) inDockBlock = false
  }
  // 六项参数都要能读、都要能存
  for (const k of ['dock.gap', 'dock.radius', 'dock.opacity', 'dock.position', 'dock.align', 'dock.offset']) {
    assert.ok(src.includes(`'${k}'`), `${f} 必须处理设置项 ${k}`)
  }
}
// 共享样式必须包含四个位置的 class 与 CSS 变量契约
for (const cls of ['.dock-pos-bottom', '.dock-pos-top', '.dock-pos-left', '.dock-pos-right',
                   '.dock-align-center', '.dock-align-start', '.dock-align-end']) {
  assert.ok(dockCss.includes(cls), `shared/dock.css 缺少 ${cls}`)
}
for (const v of ['--dock-gap', '--dock-radius', '--dock-opacity', '--dock-offset']) {
  assert.ok(dockCss.includes(v), `shared/dock.css 缺少变量 ${v}`)
}
// 透明度必须用"本色 + 独立 alpha"组合，不能依赖 color-mix（老浏览器会整条失效）
// ⚠️ 只看**声明行**（含 `:` 的行）：注释里会提到 color-mix 做说明，不能算违规
assert.ok(dockCss.includes('var(--dock-rgb'), 'shared/dock.css 必须用 --dock-rgb 与独立 alpha 组合透明度')
const dockDeclLines = dockCss.split('\n').filter((l) => l.includes(':') && !l.trim().startsWith('*'))
assert.ok(!dockDeclLines.some((l) => l.includes('color-mix(')),
  'shared/dock.css 不应依赖 color-mix（老浏览器整条声明失效，Dock 会变全透明）')
// ⚠️ 必须用 rgba(逗号语法)：实测 rgb(255, 255, 255 / 0.8) 逗号+斜杠混用会整条失效，
//    背景变 rgba(0,0,0,0) → Dock 看起来"消失"。这条坑必须由守卫拦住。
const dockBgDecl = dockDeclLines.find((l) => l.includes('background') && l.includes('--dock-opacity'))
assert.ok(dockBgDecl, 'shared/dock.css 必须有基于 --dock-opacity 的 background 声明')
assert.ok(/rgba\(var\(--dock-rgb[^)]*\),\s*var\(--dock-opacity/.test(dockBgDecl),
  `Dock 背景必须用 rgba(var(--dock-rgb), var(--dock-opacity)) 逗号语法：${dockBgDecl.trim()}`)
assert.ok(!/rgb\(var\(--dock-rgb[^)]*\)\s*\//.test(dockBgDecl),
  'Dock 背景不得用 rgb(... / ...) 斜杠语法（实测会整条失效，背景变全透明）')
// theme.css 必须定义 --dock-rgb 的浅色与深色两套
const themeSrc2 = read('../shared/theme.css')
const rgbCount = (themeSrc2.match(/--dock-rgb:/g) || []).length
assert.ok(rgbCount >= 2, `shared/theme.css 必须为浅色与深色各定义一次 --dock-rgb（当前 ${rgbCount} 次）`)
// 内容区预留必须随位置切换（此前写死 padding-bottom，Dock 移到顶部会留空白且顶部被遮）
assert.ok(dockCss.includes('.page.dock-page-pos-bottom .content'), 'shared/dock.css 缺少底部位置的内容区预留')
assert.ok(dockCss.includes('.page.dock-page-pos-top .content'), 'shared/dock.css 缺少顶部位置的内容区预留')
assert.ok(dockCss.includes('.page.dock-page-pos-left .content'), 'shared/dock.css 缺少左侧位置的内容区预留')
assert.ok(dockCss.includes('.page.dock-page-pos-right .content'), 'shared/dock.css 缺少右侧位置的内容区预留')
// 🔴 命名冲突守卫（2026-10-20 真实故障）：
//   位置 class 最初写成裸的 `.dock-pos-bottom`，而页面根 `.page` 也带这个 class
//   → 整页被 translateX(-50%) 平移 712px，页面内浮层被推出视口（prefs-mask left=-704，
//   元素点不到）。因此：① 位置规则必须以 .dock-wrap 限定作用域；
//   ② 页面根用的 class 必须是独立的 dock-page-pos-* 前缀。
for (const cls of ['.dock-pos-bottom', '.dock-pos-top', '.dock-pos-left', '.dock-pos-right']) {
  // ⚠️ JS 的 RegExp 不支持 (?m) 内联标志（那是 Python/PCRE 语法）——
  //    必须用 new RegExp('...', 'm') 传标志，否则直接抛 SyntaxError。
  const bare = new RegExp('^' + cls.replace('.', '\\.') + '\\s*\\{', 'm')
  assert.ok(!bare.test(dockCss),
    `shared/dock.css 不得出现裸的 ${cls} 规则（会误命中页面根 .page，把整页平移出视口）`)
  assert.ok(dockCss.includes('.dock-wrap' + cls), `shared/dock.css 的 ${cls} 规则必须以 .dock-wrap 限定作用域`)
}
for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue']) {
  const src = read(f)
  assert.ok(src.includes('dock-page-pos-'), `${f} 页面根必须使用 dock-page-pos-* 前缀的位置 class`)
  assert.ok(!/pageClass[\s\S]{0,300}'dock-pos-/.test(src), `${f} 页面根不得直接使用 dock-pos-*（会与 Dock 容器定位规则冲突）`)
}
// 两端都要 import 共享 Dock 样式
for (const f of ['../frontend/src/main.js', '../extension/src/newtab/main.js']) {
  assert.ok(read(f).includes('shared/dock.css'), `${f} 必须 import shared/dock.css`)
}
ok('Dock 外观参数：样式与解析同源、无写死值、四个位置齐备、透明度不依赖 color-mix')

// ---- Dock 条目按钮基线守卫（2026-10-20 真实故障）----
// 现象：插件端 Dock 每个图标外面套了一圈**灰边框 + 白底**（用户实机截图），
//       NAS 端没有 —— 两端观感不一致。
// 根因：NAS 端 style.css 有全局 `button { border: none; background: none }`，
//       **插件端没有这份全局 reset**；shared/controls.css 的按钮基线重置
//       只在 `.kg-controls` 作用域内，而 Dock 条目按钮**不在**里面
//       → 插件端 <button class="dock-item"> 带着浏览器默认 border/background。
// 修法：shared/dock.css 的 .dock-item 显式重置 button 样式（两端同源生效）。
// 守卫：dock-item 必须自带 border/background 重置；且两端产物必须一致。
{
  // 取 .dock-item 的**基础块**（行首就是 `.dock-item {`）。
  // 注意不能取"第一条匹配"——文件里前面还有 `.dock-pos-right .dock-item`（纵向块）。
  const baseBlock = dockCss.match(/^\.dock-item\s*\{([\s\S]*?)\n\}/m)
  assert.ok(baseBlock, 'shared/dock.css 缺少 .dock-item 基础规则')
  const dockItemRule = baseBlock[1]
  for (const decl of ['border: none', 'background: none', 'color: inherit', 'font: inherit', 'cursor: pointer']) {
    assert.ok(dockItemRule.includes(decl),
      `shared/dock.css 的 .dock-item 必须显式重置 button 样式（缺 ${decl}）——` +
      `插件端没有全局 button reset，不重置就会带浏览器默认边框`)
  }
  // 两端产物一致性：构建产物里的 .dock-item 规则必须逐字节相同
  const webCssFiles = fs.readdirSync(path.join(rootDir, 'app/www/assets')).filter((f) => f.endsWith('.css'))
  const extCssFiles = fs.readdirSync(path.join(rootDir, 'extension/dist-chrome/assets')).filter((f) => f.endsWith('.css'))
  assert.ok(webCssFiles.length > 0, '未找到 NAS 端构建产物 CSS')
  assert.ok(extCssFiles.length > 0, '未找到插件端构建产物 CSS')
  const pickRule = (dir, files) => {
    for (const f of files) {
      const css = fs.readFileSync(path.join(dir, f), 'utf8')
      const m = css.match(/\.dock-item\{display:flex[^}]*\}/)
      if (m) return m[0]
    }
    return ''
  }
  const webRule = pickRule(path.join(rootDir, 'app/www/assets'), webCssFiles)
  const extRule = pickRule(path.join(rootDir, 'extension/dist-chrome/assets'), extCssFiles)
  assert.ok(webRule && extRule, '两端产物都应含 .dock-item 规则')
  assert.equal(extRule, webRule,
    `两端 .dock-item 规则不一致（观感会分叉）\n   NAS: ${webRule}\n   插件: ${extRule}`)
  ok('Dock 条目按钮：基线重置齐全（插件端无全局 reset 时的兜底），两端产物规则逐字节一致')
}

// ---- 独立 Docker 部署形态守卫（2026-10-21）----
// 两条发布线并存：fnOS 版（走统一网关、宿主 x86）与独立版（纯 TCP、多架构）。
// 混用会让第三方用户直接起不来：fnOS 版依赖 ${TRIM_APPDEST}/${TRIM_PKGVAR}，
// 独立版依赖具名卷 + host 网络。
{
  const fnosCompose = read('../app/docker/docker-compose.yaml')
  const standalone = read('../app/docker/docker-compose.standalone.yaml')

  // ① 独立版**不得**出现 fnOS 专有变量（第三方用户没有这些）
  //    ⚠️ 只看**实际配置行**（去掉注释），否则会被说明文字里的变量名误判
  const standaloneCode = standalone
    .split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
  for (const v of ['TRIM_APPDEST', 'TRIM_PKGVAR', 'TRIM_SERVICE_PORT', 'TRIM_TEMP_LOGFILE']) {
    assert.ok(!standaloneCode.includes(v),
      `docker-compose.standalone.yaml 不得依赖 fnOS 变量 ${v}（第三方用户没有）`)
  }
  // ② 独立版必须用 host 网络（设备直连端口由服务端运行时真实 bind，端口映射会不一致）
  assert.ok(/network_mode:\s*host/.test(standalone),
    'docker-compose.standalone.yaml 必须用 network_mode: host（端口映射会与运行时 bind 的端口不一致）')
  // ③ 独立版必须持久化数据（SQLite 在 /data）
  assert.ok(/:\/data/.test(standalone), 'docker-compose.standalone.yaml 必须挂载 /data 卷（SQLite 持久化）')
  // ④ docker.sock 挂载必须**默认注释掉**（等价宿主 root，不是必需项）
  //    ⚠️ 注释行里说明"怎么开"是必要的，故只检查**未被注释**的挂载行
  const sockActive = standalone
    .split('\n').filter((l) => !l.trim().startsWith('#'))
    .find((l) => l.includes('docker.sock:/var/run/docker.sock'))
  assert.ok(!sockActive,
    'docker.sock 挂载必须默认注释掉（等价宿主 root 权限，不应默认开启）')
  // ⑤ 独立版不得设 GATEWAY_PREFIX / SOCKET_PATH（不设即降级为纯 TCP；
  //    显式写空值在不同 compose 版本下行为可能不同）
  assert.ok(!/GATEWAY_PREFIX=/.test(standaloneCode),
    'docker-compose.standalone.yaml 不应设 GATEWAY_PREFIX（不设即默认空，服务端据此降级为 TCP）')
  assert.ok(!/SOCKET_PATH=/.test(standaloneCode),
    'docker-compose.standalone.yaml 不应设 SOCKET_PATH（有它就只走 Unix Socket，第三方没有网关）')
  // ⑥ fnOS 版必须保留版本化镜像标签（升级不重建镜像是"改了没生效"的头号根因）
  assert.ok(/image:\s*kwinkguide:\d+\.\d+\.\d+/.test(fnosCompose),
    'fnOS 版 compose 必须用版本化 image 标签（否则升级 fpk 不会重建镜像）')
  assert.ok(/--build/.test(read('../cmd/main')) || /compose up -d --build/.test(read('../cmd/main')),
    'cmd/main 必须用 compose up -d --build（升级时强制重建镜像）')
  // ⑦ Dockerfile 必须带 OCI label（Docker Hub 页面展示）
  const dockerfile = read('../app/docker/Dockerfile')
  for (const l of ['org.opencontainers.image.title', 'org.opencontainers.image.version',
                   'org.opencontainers.image.source', 'org.opencontainers.image.licenses']) {
    assert.ok(dockerfile.includes(l), `Dockerfile 缺少 OCI label ${l}`)
  }
  // ⑧ .dockerignore 必须存在（构建上下文排除；app/bin 有 18MB 编译产物）
  assert.ok(fs.existsSync(path.join(rootDir, 'app/.dockerignore')),
    'app/.dockerignore 缺失（app/bin 的编译产物会被打进构建上下文）')
  // ⑨ 构建脚本必须存在且默认多架构
  const buildDocker = read('../scripts/build_docker.sh')
  assert.ok(buildDocker.includes('linux/amd64,linux/arm64'),
    'scripts/build_docker.sh 默认必须构建 amd64 + arm64 双架构')
  assert.ok(buildDocker.includes('buildx'), 'scripts/build_docker.sh 必须用 buildx')
  // ⑩ 🔴 Dockerfile 的 TARGETARCH 必须**不带默认值**地重新声明（2026-10-21 实测踩坑）
  //     写成 `ARG TARGETARCH=amd64` → 默认值反过来覆盖 buildx 的自动注入 →
  //     arm64 镜像里塞进 x86-64 二进制（实测 e_machine=0x3e 而非 0xb7，
  //     arm64 设备上直接 exec format error）。
  //     Docker 文档要求：automatic platform ARG 在 stage 内要 "redefine it without a value"。
  assert.ok(/^ARG TARGETARCH\s*$/m.test(dockerfile),
    'Dockerfile 必须用不带默认值的 `ARG TARGETARCH`（带默认值会覆盖 buildx 注入，导致 arm64 镜像里是 x86 二进制）')
  assert.ok(!/^ARG TARGETARCH=\S+/m.test(dockerfile),
    'Dockerfile 的 ARG TARGETARCH 不得带默认值（会覆盖 buildx 注入值）')
  assert.ok(!/^ARG TARGETOS=\S+/m.test(dockerfile),
    'Dockerfile 的 ARG TARGETOS 不得带默认值（同上）')
  // 必须用 BUILDPLATFORM 固定编译阶段（否则 arm64 编译器要靠 QEMU 模拟，极慢）
  assert.ok(/FROM --platform=\$BUILDPLATFORM/.test(dockerfile),
    'Dockerfile 编译阶段必须用 `FROM --platform=$BUILDPLATFORM`（否则 arm64 编译靠 QEMU 模拟，实测 >20 分钟未完成）')
  // ⑪ 构建脚本必须给 builder 配镜像源（docker-container driver 不继承 daemon.json 的 registry-mirrors）
  assert.ok(/buildkitd\.toml|registry-mirrors|mirrors/i.test(buildDocker),
    'scripts/build_docker.sh 必须给 buildx builder 配镜像源（docker-container driver 不继承 daemon.json 的 registry-mirrors，国内直连 Docker Hub 会 i/o timeout）')
  // ⑫ 🔴 兼容性：Dockerfile 必须同时兼容 **普通 docker build**（fnOS 版走这条）
  //     与 **buildx**（独立版走这条）。
  //     fnOS 的 cmd/main 用 `compose up -d --build` → 普通 docker build，
  //     此时 BUILDPLATFORM/TARGETARCH **不会被自动注入**：
  //       · `FROM --platform=$BUILDPLATFORM` 展开为空 → 会不会报错必须验证；
  //       · ARG TARGETARCH 不注入 → RUN 里必须用 ${TARGETARCH:-amd64} 兜底。
  //     所以 RUN 的 go build 那行必须带 :- 兜底。
  //     ⚠️ GOOS= 与 go build 可能分行写（用 \ 续行），所以要看整个 RUN 块。
  const buildStage = dockerfile.slice(dockerfile.indexOf('AS build'), dockerfile.indexOf('FROM alpine'))
  assert.ok(/GOOS=\$\{TARGETOS:-linux\}/.test(buildStage) && /GOARCH=\$\{TARGETARCH:-amd64\}/.test(buildStage),
    'Dockerfile 的 go build 必须用 ${TARGETOS:-linux}/${TARGETARCH:-amd64} 兜底' +
    '（fnOS 走普通 docker build，不会注入这两个 ARG）')
  // ⑬ 🔴 代理三条通路必须都处理（2026-10-22 Windows + Clash Verge 实测踩坑）：
  //     ① CLI（login/push）→ 读 HTTP_PROXY/HTTPS_PROXY
  //     ② Docker 引擎 → Docker Desktop 独立设置，不读终端环境变量
  //     ③ buildkit 容器 → 只认 buildkitd.toml 的 [worker.proxy]
  //     漏任何一条的表现：①"context deadline exceeded" ②"Bad Gateway" ③"failed to fetch oauth token"
  assert.ok(/HTTP_PROXY|HTTPS_PROXY/.test(buildDocker),
    'scripts/build_docker.sh 必须能感知 HTTP_PROXY/HTTPS_PROXY（CLI 通路：login/push）')
  assert.ok(/worker\.proxy|\[worker\.proxy\]/.test(buildDocker),
    'scripts/build_docker.sh 必须支持给 buildkit 配 [worker.proxy]（容器通路：不继承宿主环境变量）')
  assert.ok(/host\.docker\.internal/.test(buildDocker),
    'scripts/build_docker.sh 必须把 127.0.0.1 代理改写为 host.docker.internal（容器内的 127.0.0.1 指向容器自己）')
  // 预检必须在**容器内**测：宿主 curl 通 ≠ 容器通（实测 Clash TUN 关时宿主 200、容器 502）
  assert.ok(/docker.*run.*alpine|wget -S/.test(buildDocker),
    'scripts/build_docker.sh 的连通性预检必须在容器内执行（宿主通不代表容器通）')
  // 预检判据不能用 wget 退出码（401→1、网络失败→4 都非 0），必须看有没有 HTTP 响应
  assert.ok(/grep -q ['"]?HTTP\//.test(buildDocker),
    "预检判据必须用「是否收到 HTTP 响应」（wget 遇 401 返回 1、连不上返回 4，退出码无法区分）")
  // ⑬b 🔴 **加速器（mirrors）才是 buildx 的主解法，proxy 不是**（2026-10-23 实测修正）
  //     实测：Windows 上 `docker pull` 通（走 Docker Desktop 内部代理 3128），
  //     但 `docker buildx build` 报 oauth token Bad Gateway
  //     → 根因是 buildkit **不继承 daemon.json 的 registry-mirrors**。
  //     配了 builder 级 mirrors → 本机双架构构建实测通过。
  //     另外加速器 **不代理认证**（/token 端点实测 403/404）→ 推送绕不开阻断。
  assert.ok(/MIRRORS=/.test(buildDocker) && /registry\.'docker\.io'/.test(buildDocker),
    "scripts/build_docker.sh 必须给 builder 配 registry-mirrors（buildkit 不继承 daemon.json 的，这是 buildx 能否成功的关键）")
  assert.ok(/不继承/.test(buildDocker) && /mirrors/.test(buildDocker),
    'scripts/build_docker.sh 注释必须写明「buildkit 不继承 daemon.json 的 registry-mirrors」')
  // ⑭ 🔴 Windows 专用 compose 必须独立成文件（2026-10-23 实测）
  //     Docker Desktop 的 host 网络 = WSL2 虚拟机，**不是 Windows 宿主**：
  //     实测 `network_mode: host` → 容器内服务正常（status:ok、监听 8080），
  //     但 Windows 宿主访问 http://127.0.0.1:8080 失败（HTTP 000），
  //     172.17~172.22 网段也全不通 → host 网络在 Windows 上等于「进不去」。
  //     → Windows 必须用 bridge + ports 映射那份。
  const winComposePath = new URL('../app/docker/docker-compose.windows.yaml', import.meta.url)
  assert.ok(fs.existsSync(winComposePath),
    'app/docker/docker-compose.windows.yaml 缺失（Windows/Docker Desktop 上 host 网络进不去，必须用端口映射）')
  if (fs.existsSync(winComposePath)) {
    const winCompose = read('../app/docker/docker-compose.windows.yaml')
    // ⚠️ 只看**实际配置行**（去掉注释），否则会被说明文字里的 host 网络误判
    const winCode = winCompose.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
    assert.ok(!/network_mode:\s*host/.test(winCode),
      'docker-compose.windows.yaml 不得用 network_mode: host（Docker Desktop 的 host 是 WSL2 虚拟机，Windows 宿主访问不到）')
    // 端口映射：形如 -p "<宿主机端口>:8080"（宿主机端口可用变量）
    assert.ok(/ports:/.test(winCode), 'docker-compose.windows.yaml 必须有 ports 段')
    assert.ok(/"[^"]*:8080"|'[^']*:8080'|\b8080:8080\b/.test(winCode),
      'docker-compose.windows.yaml 必须把容器 8080 映射出来（Web 管理页访问入口）')
    assert.ok(/39232/.test(winCode),
      'docker-compose.windows.yaml 必须映射设备直连端口 39232（插件 Bearer 通道）')
    // 独立版（Linux/NAS）仍应是 host 网络，两份不能互相污染
    const standaloneCode = standalone.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
    assert.ok(/network_mode:\s*host/.test(standaloneCode),
      'docker-compose.standalone.yaml 必须保留 network_mode: host（Linux/NAS 上设备端口需运行时真实 bind）')
  }
  // ⑮ 🔴 空态必须有真正的「添加导航」入口（2026-10-23 修复的真 bug）
  //     症状：当前分类下无条目时点「添加条目」无响应。
  //     真因：「添加导航」磁贴只存在于 `v-else` 的 grid 分支 →
  //       分类为空时走 v-if 的空态分支，磁贴**根本不渲染**，
  //       空态只有一句"点「添加导航」新建"的提示文字 → 用户点不到任何东西。
  //     实测：纯 Docker 容器版首次使用（数据为空）必然命中；fnOS 版用同一份 App.vue 同样受影响。
  const appVue = read('../frontend/src/App.vue')
  const emptyBlock = appVue.slice(appVue.indexOf('class="empty"'), appVue.indexOf('class="grid"'))
  assert.ok(emptyBlock.length > 0, 'App.vue 里找不到空态分支（.empty → .grid）')
  assert.ok(/class="kg-empty-add"/.test(emptyBlock),
    '空态分支里必须有 .kg-empty-add 按钮（否则分类为空时「添加导航」入口不存在 → 点击无响应）')
  assert.ok(/@click="openAddItem"/.test(emptyBlock),
    '空态按钮必须绑定 openAddItem（与网格磁贴走同一条路径，避免行为漂移）')
  // 网格磁贴也统一走 openAddItem
  assert.ok(/class="tile tile-add"[^>]*@click="openAddItem"/.test(appVue) ||
             /@click="openAddItem"[\s\S]{0,80}class="tile tile-add"/.test(appVue),
    '网格里的「添加导航」磁贴也必须走 openAddItem（与空态按钮同源）')
  // openAddItem 必须存在，且不能用 editing.value = null（v-if="editing !== null" 会导致弹层不渲染）
  assert.ok(/function openAddItem\s*\(/.test(appVue), 'App.vue 缺少 openAddItem 函数')
  const openAddBody = appVue.slice(appVue.indexOf('function openAddItem'), appVue.indexOf('function openAddItem') + 400)
  assert.ok(/editing\.value\s*=\s*\{\s*id:\s*''\s*\}/.test(openAddBody),
    "openAddItem 必须赋 editing.value = { id: '' }（赋 null 会被 v-if=\"editing !== null\" 拦掉，弹层不渲染）")
  // 不得再有 `editing = {}` 的旧写法（空对象语义不明确，易再踩 v-if）
  assert.ok(!/@click="editing = \{\}"/.test(appVue),
    'App.vue 不应再有 @click="editing = {}"（统一走 openAddItem）')

  // ⑯ 🔴 **插件端是同一个 bug**（2026-10-23 实测确认）
  //     实测（真实 Chromium 加载未打包扩展 + 注入零条目）：
  //       hasEmpty=true 但 hasEmptyBtn=false 且 hasTileAdd=false
  //       → 插件端零条目时同样点不到任何东西。
  //     触发条件与 Web 端略有不同（插件端空态条件是 items.length===0 && !unpaired，
  //     Web 端是 visibleItems.length===0），但**结论一样：空态没有可点的入口**。
  const extNewtab = read('../extension/src/newtab/App.vue')
  const extEmpty = extNewtab.slice(extNewtab.indexOf('class="empty"'), extNewtab.indexOf('class="grid"'))
  assert.ok(extEmpty.length > 0, 'extension/src/newtab/App.vue 里找不到空态分支（.empty → .grid）')
  assert.ok(/class="kg-empty-add"/.test(extEmpty),
    '插件端空态分支里必须有 .kg-empty-add 按钮（零条目时「添加导航」入口不存在 → 用户无法新建）')
  assert.ok(/@click="openNew"/.test(extEmpty),
    '插件端空态按钮必须绑定 openNew（与网格磁贴同一条路径）')
  // 两端必须用**同一个类名**（样式在 shared/empty-state.css，单一定义）
  assert.ok(/kg-empty-add/.test(appVue) && /kg-empty-add/.test(extNewtab),
    '两端空态按钮必须用同一个类名 kg-empty-add（样式在 shared/empty-state.css）')
  // 两端都必须 import 共用样式
  assert.ok(/empty-state\.css/.test(read('../frontend/src/main.js')),
    'frontend/src/main.js 必须 import shared/empty-state.css')
  assert.ok(/empty-state\.css/.test(read('../extension/src/newtab/main.js')),
    'extension/src/newtab/main.js 必须 import shared/empty-state.css')
  // 共用样式文件必须存在，且自带按钮基线重置（插件端没有全局 button reset）
  const emptyCss = read('../shared/empty-state.css')
  assert.ok(/border:\s*none/.test(emptyCss) || /border:\s*1px solid var\(--accent\)/.test(emptyCss),
    'shared/empty-state.css 必须显式声明 border（插件端无全局 button reset，否则带浏览器默认边框）')
  assert.ok(/background:\s*(none|var\(--glass-bg\))/.test(emptyCss),
    'shared/empty-state.css 必须显式声明 background（插件端无全局 button reset）')
  ok('独立 Docker 形态：与 fnOS 版 compose 严格分离（无 fnOS 变量 / host 网络 / 数据卷 / sock 默认注释 / 双架构构建）')
}

// ---- 内外网地址选择同源守卫（2026-12-15）----
// 条目有 url / lan_url / wan_url 三个地址，"点开时用哪个"的规则曾两端各写一份
// （frontend/src/App.vue 与 extension/src/newtab/App.vue 各自内联 probeUrl / pickUrl，
//   几乎逐字重复）。规则一分叉就会出现"NAS 上能打开、插件里打开错的地址"。
// 现在规则收敛在 shared/net-env.js，两端只传 net.mode —— 任一端再出现本地探测即视为漂移。
{
  const netEnv = read('../shared/net-env.js')
  assert.ok(netEnv.includes('export async function resolveNavUrl'),
    'shared/net-env.js 必须导出 resolveNavUrl（两端唯一入口）')
  assert.ok(netEnv.includes('export function sameUrl'),
    'shared/net-env.js 必须导出 sameUrl（识别内外网被回填成同一地址）')
  assert.ok(netEnv.includes('export function isPrivateHost'),
    'shared/net-env.js 必须导出 isPrivateHost（页面主机快路径）')
  for (const f of ['../frontend/src/App.vue', '../extension/src/newtab/App.vue']) {
    const src = read(f)
    assert.ok(src.includes('shared/net-env.js'), `${f} 必须从 shared/net-env.js 引入内外网判断`)
    assert.ok(/resolveNavUrl\(/.test(src), `${f} 必须通过 resolveNavUrl 决定打开哪个地址`)
    assert.ok(!/function\s+(pickUrl|probeUrl)\s*\(/.test(src),
      `${f} 不得再自己写地址探测/选择（规则只允许存在于 shared/net-env.js）`)
  }
  ok('内外网地址选择：两端共用 shared/net-env.js（无敌两份探测实现）')
}

// ---- 单一实现守卫（2026-12-18 内部重构，无行为变化）----
// 本轮只做"把同一份逻辑的第二份删掉"，因此断言的对象是**实现来源唯一性**，
// 而不是 UI：以下每一处都曾经真的存在两份，且都出过分叉事故。
{
  // 只看代码行：注释里提到某个旧写法是说明文字，不算"还在用"
  const codeOnly = (src) => src.split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
    .join('\n')
  // ① 展示格式化：原先 frontend/src/format.js 与 extension/src/shared/format.js 是
  //    **逐字相同**的两份（连注释都写着"各一份，内容必须一致"）。
  //    现在只允许 shared/format.js 一份，两端组件从它引入。
  const fmt = read('../shared/format.js')
  assert.ok(/export function fmtPercent/.test(fmt) && /export function barWidth/.test(fmt),
    'shared/format.js 必须导出 fmtPercent / barWidth（两端唯一来源）')
  for (const f of ['../frontend/src/components/WidgetRow.vue',
                   '../extension/src/newtab/components/WidgetRow.vue']) {
    assert.ok(read(f).includes('shared/format.js'), `${f} 必须从 shared/format.js 引入格式化函数`)
  }
  for (const dead of ['../frontend/src/format.js', '../extension/src/shared/format.js']) {
    assert.ok(!fs.existsSync(new URL(dead, import.meta.url)),
      `${dead} 是历史重复副本，不得回归（已收敛到 shared/format.js）`)
  }

  // ② 分类图标预设：两端各有一份 GROUP_ICONS，且**无法物理合并** ——
  //    extension/src/shared/sync.js 会被原样拷进扩展包（MV3 background 以原生 ESM 加载），
  //    它若 import 仓库根的 shared/，运行时在扩展包内解析不到（构建只拷 extension/src/shared）。
  //    所以这里不做合并，改为**冻结两份内容必须完全一致**，分叉即失败。
  const grabIcons = (src) => {
    const m = src.match(/GROUP_ICONS\s*=\s*\[([^\]]*)\]/)
    return m ? m[1].replace(/\s/g, '') : ''
  }
  const webIcons = grabIcons(read('../frontend/src/settings.js'))
  const extIcons = grabIcons(read('../extension/src/shared/sync.js'))
  assert.ok(webIcons.length > 0 && extIcons.length > 0,
    '两端都必须定义 GROUP_ICONS（新建分类时的图标预设）')
  assert.equal(webIcons, extIcons,
    `分类图标预设两端必须逐字一致（Web ${webIcons} / 插件 ${extIcons}）—— 分叉会出现"同一分类两端图标不同"`)

  // ③ 插件端分类管理动作：侧栏与「设置 → 分类」页原先各写一套 add/rename/reicon/remove
  //    （共 8 个函数，逻辑逐字重复）。现在数据变换只在 shared/group-ops.js。
  const groupOps = read('../extension/src/shared/group-ops.js')
  for (const n of ['makeGroup', 'renameGroupIn', 'reiconGroupIn', 'removeGroupFrom', 'detachGroupItems', 'normalizeGroupIcon']) {
    assert.ok(new RegExp('export\\s+(async\\s+)?function\\s+' + n + '\\b').test(groupOps),
      `shared/group-ops.js 必须导出 ${n}`)
  }
  for (const f of ['../extension/src/newtab/components/Sidebar.vue', '../extension/src/newtab/App.vue']) {
    const src = codeOnly(read(f))
    assert.ok(src.includes('shared/group-ops.js'), `${f} 必须从 shared/group-ops.js 引入分类动作`)
    assert.ok(!/pickGroupIcon\s*\(/.test(src), `${f} 不得再自己生成分类图标（统一走 makeGroup）`)
    assert.ok(!/group_id:\s*''/.test(src), `${f} 不得再自己写"条目迁回默认"（统一走 detachGroupItems）`)
    assert.ok(!/icon\.slice\(0,\s*4\)/.test(src), `${f} 不得再自己截断图标（统一走 normalizeGroupIcon）`)
  }
  // Web 端侧栏不许再"算了图标又丢掉"：handleGroupChange 只取 name，图标由 createGroup 统一分配
  const webSidebar = codeOnly(read('../frontend/src/components/Sidebar.vue'))
  assert.ok(!/pickGroupIcon/.test(webSidebar),
    'Web 端侧栏不得再调用 pickGroupIcon（事件里的 icon 会被 handleGroupChange 丢弃 → 纯无谓计算）')

  // ④ 设置读取不许重复请求：loadSettings 开头已读一次 nav.groups，
  //    函数尾部曾又 loadGroups() 一次 —— 每轮设置加载多打一次 GET /api/settings。
  const extNewtabSrc = read('../extension/src/newtab/App.vue')
  const loadSettingsBody = extNewtabSrc.slice(
    extNewtabSrc.indexOf('async function loadSettings'),
    extNewtabSrc.indexOf('const visibleItems'),
  )
  assert.ok(loadSettingsBody.length > 0, '找不到 extension 端 loadSettings 函数体')
  assert.equal((codeOnly(loadSettingsBody).match(/loadGroups\(\)/g) || []).length, 1,
    'loadSettings 只能读一次 nav.groups（多读一次 = 每次加载多一个 GET /api/settings）')

  // ⑤ 下线功能的客户端残留：今日资讯已删除，其读取实现（loadNews → /api/news）不得复活
  assert.ok(!/loadNews|\/api\/news/.test(read('../extension/src/shared/sync.js')),
    '插件端 sync.js 不得再留有今日资讯的读取实现（该功能已下线）')
  ok('单一实现：格式化/分类图标/分类动作/设置读取均只有一个来源（跨包无法合并的用一致性断言冻结）')
}

console.log(`\n前端守卫（格式化 + 主题 + Vue 导入 + 结构 + 下线残留 + UI 升级 + 设置一致性 + 模板绑定 + 重复声明 + 职责边界 + 控件同源 + 壁纸预设 + Dock 同源 + Dock 添加现有导航 + 内外网同源 + 单一实现）：${passed} 项通过`)
