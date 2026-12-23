#!/usr/bin/env node
// 标签功能单测 + 契约守卫（Web 端 / 插件端 / 服务端三处规则必须一致）
//
// 运行：node scripts/tags_test.mjs
//
// 为什么需要守卫：标签的规整规则同时存在于 shared/tags.js（两端共用）与 app/server/tags.go
// （不可信输入兜底）。两边上限一旦漂移，就会出现「界面能存 10 个、服务端只收 8 个」这类
// 静默截断，必须用断言冻结。

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  normalizeTags, parseTagInput, tagsOf, MAX_TAGS, MAX_TAG_LEN,
} from '../shared/tags.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')

let passed = 0
const ok = (m) => { console.log('✅ ' + m); passed++ }

// ---- 1. 规整规则 ----
assert.deepEqual(normalizeTags([' 工作 ', '#常用', '工作', '', '  ', '＃影视']), ['工作', '常用', '影视'])
ok('规整：去空白 / 去前置 # / 去空 / 去重（保序）')

assert.deepEqual(parseTagInput('工作，常用、影视; 娱乐'), ['工作', '常用', '影视', '娱乐'])
ok('输入切分：中英文逗号、顿号、分号、空白都当分隔符')

const long = '标'.repeat(MAX_TAG_LEN + 10)
const gotLong = normalizeTags([long])
assert.equal([...gotLong[0]].length, MAX_TAG_LEN)
ok(`超长标签截断到 ${MAX_TAG_LEN} 个字符`)

const many = Array.from({ length: MAX_TAGS + 5 }, (_, i) => 't' + i)
assert.equal(normalizeTags(many).length, MAX_TAGS)
ok(`标签数量限制为 ${MAX_TAGS} 个`)

assert.deepEqual(tagsOf({}), [])
assert.deepEqual(tagsOf({ tags: null }), [])
assert.deepEqual(tagsOf({ tags: ['a'] }), ['a'])
ok('tagsOf：旧数据没有 tags 字段/为 null 时回落空数组，不报错')

// ---- 2. 与服务端上限保持一致（漂移即失败）----
const js = read('shared/tags.js')
const go = read('app/server/tags.go')
assert.ok(js.includes(`MAX_TAGS = ${MAX_TAGS}`), 'shared/tags.js 的 MAX_TAGS 常量丢失')
assert.ok(js.includes(`MAX_TAG_LEN = ${MAX_TAG_LEN}`), 'shared/tags.js 的 MAX_TAG_LEN 常量丢失')
assert.ok(go.includes(`maxTagCount = ${MAX_TAGS}`), `app/server/tags.go 的 maxTagCount 必须等于 ${MAX_TAGS}`)
assert.ok(go.includes(`maxTagRunes = ${MAX_TAG_LEN}`), `app/server/tags.go 的 maxTagRunes 必须等于 ${MAX_TAG_LEN}`)
ok('两端上限一致：shared/tags.js 与 app/server/tags.go 的标签数量/长度常量相同')

// ---- 3. 单一实现：两端都必须从 shared/tags.js 取规则，不能各写一份 ----
for (const f of ['frontend/src/App.vue', 'frontend/src/components/ItemModal.vue', 'extension/src/newtab/App.vue']) {
  const src = read(f)
  assert.ok(src.includes("shared/tags.js"), `${f} 必须从 shared/tags.js 引入标签规则`)
}
ok('单一实现：Web 与插件端都从 shared/tags.js 引入（不存在两份规整逻辑）')

// ---- 4. 服务端数据契约：items 表有 tags 列、旧库会补列、旧客户端缺省不抹标签 ----
const dbGo = read('app/server/db.go')
assert.ok(dbGo.includes('tags TEXT NOT NULL DEFAULT'), 'items 表必须有 tags 列（默认 []）')
assert.ok(dbGo.includes('ensureColumn(db, "items", "tags"'), '旧库必须自动补 tags 列')
assert.ok(dbGo.includes('resolveTags'), '旧客户端缺省 Tags 时必须保留已有标签')
ok('服务端契约：tags 列 + 旧库迁移 + 旧客户端兼容（缺省=保留，显式 [] =清空）')

// ---- 5. 两端交互能力：标签筛选 / 移动到分类 / 侧栏拖拽 ----
for (const f of ['frontend/src/App.vue', 'extension/src/newtab/App.vue']) {
  const src = read(f)
  assert.ok(src.includes('tagOptions') && src.includes('shownItems'), `${f} 缺少标签筛选`)
  assert.ok(src.includes('移动到分类'), `${f} 缺少「移动到分类」入口`)
  assert.ok(src.includes('onTileDrag'), `${f} 缺少磁贴拖拽`)
}
for (const f of ['frontend/src/components/Sidebar.vue', 'extension/src/newtab/components/Sidebar.vue']) {
  const src = read(f)
  assert.ok(src.includes('drop-target') && src.includes('onDrop'), `${f} 缺少分类拖拽落点`)
  assert.ok(src.includes('scrollbar-width: thin'), `${f} 分类滚动条必须可见（快速滑动）`)
}
ok('交互齐备：两端标签筛选 + 移动到分类 + 磁贴拖拽到侧栏分类 + 可见滚动条')

console.log(`\n标签功能测试：${passed} 组全部通过`)
