// 同步协议冒烟测试（本地起服务后运行）：
//   node scripts/sync_smoke_test.mjs [baseUrl]
//
// 覆盖 2026-10-17 审计修复的关键语义，防止回归：
//   ① 推送回传权威 rev（客户端据此校准，避免之后每次推送都误判 conflict）
//   ② (id, rev) 幂等去重 → ignored 且 rev 仍为服务端真值
//   ③ 过期 rev 推送 → conflict + 服务端版本副本
//   ④ 删除为 tombstone，增量里 upsert 携带 deleted 态（防"复活"）
//   ⑤ maxSeq 广播 + 游标超前可被客户端识别（服务端数据回滚场景）
//   ⑥ 设置乐观锁 if_rev：不匹配 409 + 服务端现值，匹配则成功
//
// 依赖：先以 dev 模式跑起来，例如
//   DEVICE_PORT=39232 DEV_PORT=8099 DATA_DIR=<tmp> SOCKET_PATH= ./kg.exe
import { strict as assert } from 'node:assert'

const BASE = (process.argv[2] || 'http://127.0.0.1:8099').replace(/\/+$/, '')
let passed = 0
const fail = (msg, extra) => { console.error('❌', msg, extra ?? ''); process.exitCode = 1 }
const ok = (msg) => { passed++; console.log('✅', msg) }

async function jreq(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* keep null */ }
  if (data === null) {
    console.error('  ↳ 非 JSON 响应', res.status, path, text.slice(0, 200))
  }
  return { status: res.status, data, text }
}

// ---- 配对拿令牌（Web/插件同一通道）----
const start = await jreq('/api/pair/start', { method: 'POST' })
assert.equal(start.status, 200, 'pair/start 应成功')
const pair = await jreq('/api/pair', {
  method: 'POST',
  body: JSON.stringify({ code: start.data.code, name: 'smoke' }),
})
assert.equal(pair.status, 200, 'pair 兑换应成功')
const TOKEN = pair.data.token
const H = { Authorization: 'Bearer ' + TOKEN }
ok(`配对成功 device=${pair.data.device_id.slice(0, 8)}…`)

// 每轮用全新 id：脚本可对同一个服务反复跑（不必清库）
const ID = 'smoke-' + Date.now().toString(36)
const item = (extra = {}) => ({
  ID: ID, Type: 'link', Title: '冒烟条目', URL: 'http://example.com',
  LanURL: '', WanURL: '', Icon: '', GroupID: '', Pos: 1, ContainerID: '', Payload: '{}', ...extra,
})

// ---- ① 首次推送：applied + 回传 rev ----
let r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'upsert', rev: 1, updated_at: new Date().toISOString(), origin: 'smoke', item: item() }] }),
})
assert.equal(r.status, 200)
assert.equal(r.data.results[0].status, 'applied')
assert.equal(r.data.results[0].rev, 1, '首次推送 rev 应为 1')
ok('① 推送 applied，服务端回传 rev=1')

// ---- ② 网络重试：同 id + 同 rev + 同内容 → 幂等 ignored，且仍回传真值 rev ----
r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'upsert', rev: 1, updated_at: new Date().toISOString(), origin: 'smoke', item: item() }] }),
})
assert.equal(r.data.results[0].status, 'ignored', '同 (id,rev,内容) 应幂等忽略')
assert.equal(r.data.results[0].rev, 1, 'ignored 也要回传权威 rev')
ok('② 重复提交幂等 ignored（不产生重复 op_log），rev 仍为 1')

// ---- ③ 服务端抬升后的 rev：客户端必须能采用 ----
r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'upsert', rev: 5, updated_at: new Date().toISOString(), origin: 'smoke', item: item({ Title: '版本5' }) }] }),
})
assert.equal(r.data.results[0].status, 'applied')
assert.equal(r.data.results[0].rev, 5, 'rev=5 应被采用')
ok('③ 推送 rev=5 被采用，服务端回传 rev=5')

// ---- ③b 客户端版本号回退（重装插件/换设备）后重推同号 rev ----
// 必须是 conflict 而不是 ignored：否则这次编辑会被静默丢弃（用户"改了却没反应"）
r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'upsert', rev: 5, updated_at: new Date().toISOString(), origin: 'other-dev', item: item({ Title: '同号不同来源' }) }] }),
})
assert.equal(r.data.results[0].status, 'conflict', '同 rev 但来源不同不应被当成重试忽略')
assert.equal(r.data.results[0].rev, 5)
ok('③b 同 rev 的不同来源推送判 conflict（不再被 (id,rev) 去重静默吞掉）')

// ---- ④ 过期 rev → conflict + 服务端版本副本 ----
r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'upsert', rev: 3, updated_at: new Date().toISOString(), origin: 'smoke', item: item({ Title: '过期版本' }) }] }),
})
assert.equal(r.data.results[0].status, 'conflict', '过期 rev 应判冲突')
assert.equal(r.data.results[0].rev, 5, '冲突结果应回传服务端当前 rev')
assert.ok(r.data.results[0].conflict && r.data.results[0].conflict.Title === '版本5', '冲突应带回服务端版本副本')
ok('④ 过期推送判 conflict，并带回服务端版本副本（rev=5）')

// ---- ⑤ 删除 → tombstone；增量 upsert 必须携带 deleted ----
r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'delete', rev: 6, updated_at: new Date().toISOString(), origin: 'smoke' }] }),
})
assert.equal(r.data.results[0].status, 'applied')
assert.equal(r.data.results[0].rev, 6)

// 同一 rev 换操作类型（delete 已占用 rev=6，再来 upsert rev=6）→ conflict，不是 ignored
r = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: ID, op: 'upsert', rev: 6, updated_at: new Date().toISOString(), origin: 'smoke', item: item({ Title: '复活尝试' }) }] }),
})
assert.equal(r.data.results[0].status, 'conflict', 'delete/upsert 同 rev 相冲应判冲突（不得静默吞掉）')
assert.equal(r.data.results[0].conflict.Deleted, 1, '冲突副本应带出服务端删除态')
ok('⑤b 同 rev 的 upsert 与 delete 相冲 → conflict（客户端据此以服务端为准）')

const pull = await jreq('/api/changes?cursor=0&limit=200', { headers: H })
assert.equal(pull.status, 200)
const del = pull.data.changes.find((c) => c.op === 'delete' && c.id === ID)
assert.ok(del, '增量里应有 delete')
const ups = pull.data.changes.find((c) => c.op === 'upsert' && c.id === ID)
assert.ok(ups && ups.item, '增量里应有 upsert 且携带完整条目')
// change.item 走 Go 字段名（与插件/Web 客户端读取的字段名一致，见 db.go itemRow 的 json tag）
assert.equal(ups.item.Deleted, 1, '该 id 当前是 tombstone，upsert 的 item.Deleted 必须为 1（防客户端复活）')
assert.ok(typeof pull.data.maxSeq === 'number' && pull.data.maxSeq >= del.seq, '响应应带 maxSeq')
ok('⑤ 删除为 tombstone；增量 upsert 携带 Deleted=1；响应带 maxSeq')

// ---- ⑥ 游标超前：服务端数据回滚场景可被识别 ----
const ahead = await jreq(`/api/changes?cursor=${pull.data.maxSeq + 100}&limit=200`, { headers: H })
assert.equal(ahead.data.changes.length, 0, '超前后不应有增量')
assert.equal(ahead.data.hasMore, false)
assert.ok(ahead.data.maxSeq < pull.data.maxSeq + 100, 'maxSeq 小于游标 → 客户端可识别回滚并重置')
ok('⑥ 游标超前时返回空增量 + maxSeq < cursor（客户端据此重置补拉）')

// ---- ⑦ 设置乐观锁 ----
let s = await jreq('/api/settings?key=smoke.key', { headers: H })
assert.equal(s.data.rev, 0, '不存在的设置 rev=0')
s = await jreq('/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ key: 'smoke.key', value: 'v1' }) })
assert.equal(s.status, 200)
assert.equal(s.data.rev, 1, '首次写入 rev=1')
s = await jreq('/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ key: 'smoke.key', value: 'v2', if_rev: 99 }) })
assert.equal(s.status, 409, 'if_rev 不匹配应 409')
assert.equal(s.data.current.value, 'v1', '409 应带回服务端现值')
s = await jreq('/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ key: 'smoke.key', value: 'v2', if_rev: 1 }) })
assert.equal(s.status, 200)
assert.equal(s.data.rev, 2, 'if_rev 匹配应写入并返回新 rev')
ok('⑦ 设置乐观锁：不匹配 409 + 现值，匹配则写入并回传新 rev')

// ---- ⑧ 变更历史统计 / 清理的安全边界 ----
let st = await jreq('/api/changes/stats', { headers: H })
assert.equal(st.status, 200, '应能读取变更历史统计')
assert.equal(typeof st.data.total, 'number')
assert.equal(st.data.activeDevices, 1, '本轮配对的设备应算活跃')
assert.equal(st.data.retainDays, 90, '默认保留 90 天')
assert.equal(st.data.minCursor, pull.data.maxSeq, 'minCursor 应回写为刚拉取到的游标')
// 刚产生的记录都是"当天"，远未到保留期 → 可清理数必须为 0
assert.equal(st.data.prunable, 0, '未到保留期的记录不可清理')

let pr = await jreq('/api/changes/prune?days=7', { method: 'POST', headers: H })
assert.equal(pr.status, 200)
assert.equal(pr.data.deleted, 0, '保留期内的记录一条都不该删')
assert.equal(pr.data.retain_days, 7, 'days 参数应生效（下限 7 天）')

// 保留天数传 1 应被抬到下限 7，绝不允许"一键删光"
pr = await jreq('/api/changes/prune?days=1', { method: 'POST', headers: H })
assert.equal(pr.data.retain_days, 7, 'days 小于下限应被兜底为 7')
assert.equal(pr.data.deleted, 0)

const after = await jreq('/api/changes?cursor=0&limit=200', { headers: H })
assert.ok(after.data.changes.length >= del.seq, '清理不得影响未过保留期的历史')
ok('⑧ 变更历史：统计正确、未过保留期不清理、days 有 7 天下限保护')

// ---- ⑨ favicon 代理的安全边界（不依赖外网，可离线断言）----
for (const [raw, why] of [
  ['', '缺 url'],
  ['javascript:alert(1)', 'javascript: 伪协议'],
  ['http://user:pass@example.com', 'URL 内嵌凭据'],
  ['data:image/png;base64,AAAA', 'data: 协议'],
]) {
  const res = await jreq('/api/favicon?url=' + encodeURIComponent(raw))
  assert.equal(res.status, 400, `${why} 应被拒绝（400），实际 ${res.status}`)
}
// 抓不到的站点必须 404（前端据此静默回退首字母色块），且不影响其他接口
const miss = await jreq('/api/favicon?url=' + encodeURIComponent('http://127.0.0.1:1/nope'))
assert.equal(miss.status, 404, '抓不到图标应 404')
const stillOK = await jreq('/api/health')
assert.equal(stillOK.status, 200, 'favicon 失败不应影响其他接口')
ok('⑨ favicon：非法协议/凭据一律 400，抓不到 404 且不影响其他接口')

// ---- ⑩ 书签导入（Chrome Netscape HTML + 判重 + 预览）----
const netscape = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1" LAST_MODIFIED="1" PERSONAL_TOOLBAR_FOLDER="true">书签栏</H3>
    <DL><p>
        <DT><A HREF="https://github.com/" ADD_DATE="1">GitHub &amp; Co</A>
        <DT><H3 ADD_DATE="2">开发</H3>
        <DL><p>
            <DT><A HREF="https://go.dev/" ADD_DATE="3">Go 官网</A>
            <DT><A HREF="https://golang.org/#doc" ADD_DATE="4">文档</A>
        </DL><p>
    </DL><p>
    <DT><H3>影音</H3>
    <DL><p>
        <DT><A HREF="http://nas.local:8096/">Jellyfin</A>
    </DL><p>
</DL><p>`

async function postFile(path, filename, content, contentType = 'text/html') {
  const fd = new FormData()
  fd.append('file', new Blob([content], { type: contentType }), filename)
  return fetch(BASE + path, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: fd })
}

// 预览：只统计不落库（imported 字段的含义是"将导入多少"）
const beforeItems = await jreq('/api/items', { headers: H })
let pv = await (await postFile('/api/import/bookmarks?dry_run=1', 'b.html', netscape)).json()
assert.equal(pv.dryRun, true)
assert.equal(pv.total, 4, '应解析出 4 条书签（书签栏内的条目 + 嵌套两文件夹）')
assert.equal(pv.imported, 4, '预览应给出"将导入 4 条"')
const afterPreview = await jreq('/api/items', { headers: H })
assert.equal(afterPreview.data.items.length, beforeItems.data.items.length,
  '预览模式绝不能写入任何条目')
ok('⑩a 书签导入预览：解析 4 条、可导入 4 条，且 items 表零变化')

// 正式导入
let imp = await (await postFile('/api/import/bookmarks', 'b.html', netscape)).json()
assert.equal(imp.imported, 4, '应导入 4 条')
assert.equal(imp.groupsNew, 2, '应新建「开发」「影音」两个分类（顶层「书签栏」不算分类）')
ok('⑩b 正式导入：4 条入账 + 文件夹并入分类')

// 重复导入同一份文件 → 全部判重跳过（不产生第二份）
let again = await (await postFile('/api/import/bookmarks', 'b.html', netscape)).json()
assert.equal(again.imported, 0, '重复导入不得新增')
assert.equal(again.skipped, 4, '4 条都应判为重复')
ok('⑩c 重复导入：全部判重跳过（幂等）')

// URL 归一化：尾斜杠/大小写 host/fragment 变化也算重复
let norm = await (await postFile('/api/import/bookmarks', 'b2.html',
  netscape.replace('https://go.dev/', 'https://GO.dev/#install'))).json()
assert.equal(norm.imported, 0, 'URL 归一化后应判为重复')
ok('⑩d URL 归一化：host 大小写 / 尾斜杠 / fragment 不影响判重')

// 条目确实落到 items 表且带上了分类与标题实体还原
const itemsNow = await jreq('/api/items', { headers: H })
const titles = itemsNow.data.items.map((i) => i.title)
assert.ok(titles.includes('GitHub & Co'), '标题里的 HTML 实体应被还原')
const goItem = itemsNow.data.items.find((i) => i.url === 'https://go.dev/')
assert.ok(goItem && goItem.group_id, '导入条目应带上分类 group_id')
const groupsRaw = await jreq('/api/settings?key=nav.groups', { headers: H })
const groups = JSON.parse(groupsRaw.data.value || '[]')
assert.ok(groups.some((g) => g.name === '开发'), 'nav.groups 应新增「开发」分类')
ok('⑩e 落库校验：标题实体还原、group_id 正确、分类写入 nav.groups')

// 非书签内容不应误导入
const junk = await (await postFile('/api/import/bookmarks', 'x.txt', 'just some text')).json()
assert.equal(junk.total, 0, '非书签文件应解析为 0 条')
assert.ok((junk.notes || []).length > 0, '应给出提示而不是静默')
ok('⑩f 非法文件：解析 0 条并给出提示')

// ---- ⑪ 访客只读分享（P2-6）：只读 + 令牌即凭证 + 可撤销 ----
let sh = await jreq('/api/shares', {
  method: 'POST', headers: H, body: JSON.stringify({ label: '给爸妈', ttl_days: 30 }),
})
assert.equal(sh.status, 200, '应能创建分享')
assert.equal(typeof sh.data.token, 'string')
assert.ok(sh.data.token.length >= 48, '令牌熵要足够（至少 24 字节十六进制）')
assert.ok(sh.data.expiresAt, '30 天有效期应写入 expires_at')

// 分享数据公开可读（不带任何鉴权头）
const shared = await jreq('/api/share/' + sh.data.token)
assert.equal(shared.status, 200, '分享数据应可公开读取')
assert.equal(shared.data.shared, true)
assert.ok(Array.isArray(shared.data.items), '应返回 items 数组')
const bodyText = JSON.stringify(shared.data)
assert.ok(!/owner_uid|"uid"|username|device_id/.test(bodyText), '分享数据不得泄漏身份信息')

// 伪造令牌 → 404
const fake = await jreq('/api/share/' + 'f'.repeat(64))
assert.equal(fake.status, 404, '伪造令牌必须 404')

// 撤销后立即失效
let rv = await jreq('/api/shares/' + sh.data.token, { method: 'DELETE', headers: H })
assert.equal(rv.status, 200, '撤销应成功')
const afterRevoke = await jreq('/api/share/' + sh.data.token)
assert.equal(afterRevoke.status, 404, '撤销后链接必须立刻失效')

// 列表里应标记为已撤销
const list = await jreq('/api/shares', { headers: H })
const found = list.data.shares.find((x) => x.token === sh.data.token)
assert.ok(found && found.revoked === true, '列表应标记已撤销')
ok('⑪ 访客只读分享：只读公开读取、令牌高熵、无身份泄漏、撤销即失效、伪造令牌 404')

// ---- ⑫ 热榜聚合（P2-5）：结构 + 缓存字段（源可能不可达，只断言结构与降级语义）----
const hot = await jreq('/api/hot', { headers: H })
assert.equal(hot.status, 200, '热榜接口需鉴权且可访问')
assert.ok(Array.isArray(hot.data.sources), 'sources 必须是数组')
assert.equal(typeof hot.data.ttlSec, 'number')
assert.ok(hot.data.ttlSec >= 600, '缓存 TTL 至少 10 分钟，禁止每次访问都抓源')
assert.ok('fetchedAt' in hot.data && 'stale' in hot.data && 'empty' in hot.data)
if (!hot.data.empty) {
  const src = hot.data.sources[0]
  assert.ok(src.items.length > 0, '有数据时源内必须有条目')
  const first = src.items[0]
  assert.ok(first.title && first.url, '条目必须有标题与链接')
}
// 未鉴权访问必须被拒（热榜不公开，避免被当作公共代理）
const hotNoAuth = await jreq('/api/hot')
assert.equal(hotNoAuth.status, 401, '热榜接口不应公开')
ok('⑫ 热榜聚合：结构完整、TTL≥10min、源失败可降级、接口不公开')

// ---- ⑬ 冲突字段级合并（P2 收尾）：逐字段挑选 + rev 自增 ----
const mergeID = 'merge-' + Date.now().toString(36)
let seed = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: mergeID, op: 'upsert', rev: 1, updated_at: new Date().toISOString(), origin: 'smoke',
    item: { ID: mergeID, Type: 'link', Title: '服务端标题', URL: 'http://server', LanURL: 'http://lan-server', WanURL: '', Icon: '', GroupID: '', Pos: 1, ContainerID: '', Payload: '{}' } }] }),
})
assert.equal(seed.data.results[0].status, 'applied')
let mg = await jreq('/api/items/' + mergeID + '/merge', {
  method: 'POST', headers: H,
  body: JSON.stringify({
    local: { title: '本地标题', url: 'http://local', lan_url: 'http://lan-local', icon: '', group_id: '' },
    server: { title: '服务端标题', url: 'http://server', lan_url: 'http://lan-server', icon: '', group_id: '' },
    take: { title: true, url: false, lan_url: true }, // 标题/内网取本地，主地址取服务端
  }),
})
assert.equal(mg.status, 200, '合并接口应成功')
assert.equal(mg.data.rev, 2, '合并应以服务端 rev+1 写入（天然满足同步协议）')
assert.equal(mg.data.merged.title, '本地标题')
assert.equal(mg.data.merged.url, 'http://server')
assert.equal(mg.data.merged.lan_url, 'http://lan-local')
ok('⑬ 字段级合并：按字段取值、以 rev+1 写入、不撞 conflict')

// 合并结果要能被正常拉取（说明真的写进了 items/op_log）
const afterMerge = await jreq('/api/changes?cursor=0&limit=300', { headers: H })
const mergedOp = afterMerge.data.changes.filter((c) => c.id === mergeID).pop()
assert.ok(mergedOp && mergedOp.item && mergedOp.item.Title === '本地标题', '合并结果应出现在增量流里')
ok('⑬b 合并结果进入增量流，其他端可正常拉到')

// 合并不允许改 rev / 归属（越权字段被忽略）
let mgBad = await jreq('/api/items/' + mergeID + '/merge', {
  method: 'POST', headers: H,
  body: JSON.stringify({ local: { rev: 999, owner_uid: 'hacker', title: 'x' }, server: {}, take: { rev: true } }),
})
assert.equal(mgBad.status, 200)
const check = await jreq('/api/items', { headers: H })
const row = check.data.items.find((i) => i.id === mergeID)
assert.ok(row.rev <= 5, 'rev 由服务端掌控，客户端无法通过合并提权')
ok('⑬c 合并接口拒绝提权字段（rev/归属仍由服务端掌控）')

// ---- ⑭ 多用户归属总览（2.7）：仅统计、非管理员只见自己 ----
const ow = await jreq('/api/owners', { headers: H })
assert.equal(ow.status, 200)
assert.ok(Array.isArray(ow.data.owners))
assert.ok(ow.data.owners.some((o) => o.isSelf), '当前用户必须出现在列表里（哪怕没数据）')
assert.equal(ow.data.admin, false, '设备令牌不是管理员')
ok('⑭ 多用户归属总览：仅统计、含自己、非管理员不返回他人')

// ---- ⑮ 设备清单（P2-1）：必须列出已授权设备，且需鉴权 ----
// 事故：列表按 owner_uid 过滤，而授权设备 owner=fnOS uid、自配对 owner=local，
// 两者不同 → Web 端"已授权设备列表"恒空。现改为单租户全量列出。
const selfPair = await (await fetch(BASE + '/api/pair/start', { method: 'POST' })).json()
const redeemed = await (await fetch(BASE + '/api/pair', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ code: selfPair.code, name: '冒烟设备' }),
})).json()
const devTok = redeemed.token
const devList = await jreq('/api/devices', { headers: { Authorization: 'Bearer ' + devTok } })
assert.equal(devList.status, 200, '设备列表需鉴权且可访问')
assert.ok(Array.isArray(devList.data.devices) && devList.data.devices.length >= 1,
  '刚配对的设备必须出现在列表里（这正是之前查不到的用例）')
const self = devList.data.devices.find((d) => d.current)
assert.ok(self, '应能标记出"本机"设备')
const noAuthDev = await jreq('/api/devices')
assert.equal(noAuthDev.status, 401, '设备清单必须要求鉴权（此前挂在裸路由上等于公开）')
ok('⑮ 设备清单：列出已授权设备、标记本机、需鉴权')

// ---- ⑯ 标签：随条目同步；旧客户端缺省 Tags 不抹掉已有标签 ----
// 数据契约：change.item 里是 Go 字段名 Tags（数组），/api/items 全量里是小写 tags。
// 兼容：Tags 缺省（旧端）= 保留；显式 []（新端清空）= 清空。
const TAG_ID = 'smoke-tags-' + Date.now().toString(36)
const tagItem = (extra = {}) => ({
  ID: TAG_ID, Type: 'link', Title: '标签条目', URL: 'http://example.com',
  LanURL: '', WanURL: '', Icon: '', GroupID: '', Tags: ['工作', '#常用'],
  Pos: 1, ContainerID: '', Payload: '{}', ...extra,
})
let tr = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: TAG_ID, op: 'upsert', rev: 1, updated_at: new Date().toISOString(), origin: 'smoke', item: tagItem() }] }),
})
assert.equal(tr.data.results[0].status, 'applied')
let all = await jreq('/api/items', { headers: H })
let tagsRow = (all.data.items || []).find((x) => x.id === TAG_ID)
assert.ok(tagsRow, '带标签的条目必须出现在全量列表')
assert.deepEqual(tagsRow.tags, ['工作', '常用'], '全量接口应下发规整后的标签数组（去 #）')

// 增量：change.item 必须带 Tags
const ch = await jreq('/api/changes?cursor=0&limit=200', { headers: H })
const tagChange = (ch.data.changes || []).find((c) => c.id === TAG_ID && c.op === 'upsert')
assert.ok(tagChange && Array.isArray(tagChange.item?.Tags), '增量 upsert 必须携带 Tags 数组')
assert.deepEqual(tagChange.item.Tags, ['工作', '常用'])

// 旧客户端：Tags 字段缺省 → 保留已有标签
const legacy = tagItem({ Title: '标签条目-旧端改标题' })
delete legacy.Tags
tr = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: TAG_ID, op: 'upsert', rev: 2, updated_at: new Date().toISOString(), origin: 'smoke', item: legacy }] }),
})
assert.equal(tr.data.results[0].status, 'applied')
all = await jreq('/api/items', { headers: H })
tagsRow = (all.data.items || []).find((x) => x.id === TAG_ID)
assert.deepEqual(tagsRow.tags, ['工作', '常用'], '旧客户端缺省 Tags 时不得抹掉已有标签')

// 新客户端：显式 [] → 清空
tr = await jreq('/api/changes', {
  method: 'POST', headers: H,
  body: JSON.stringify({ changes: [{ id: TAG_ID, op: 'upsert', rev: 3, updated_at: new Date().toISOString(), origin: 'smoke', item: tagItem({ Tags: [] }) }] }),
})
assert.equal(tr.data.results[0].status, 'applied')
all = await jreq('/api/items', { headers: H })
tagsRow = (all.data.items || []).find((x) => x.id === TAG_ID)
assert.deepEqual(tagsRow.tags, [], '显式空数组必须清空标签')
ok('⑯ 标签同步：全量/增量均携带；旧端缺省保留、新端 [] 清空')

console.log(`\n同步协议冒烟测试：${passed} 项全部通过`)
