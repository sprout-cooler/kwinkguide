<script setup>
// 扩展设置页：方式一「NAS 账号授权登录」（推荐）/ 方式二「配对码」；设备直连地址管理。
import { ref, computed, onMounted } from 'vue'
import {
  pair, unpair, syncNow, getConfig, isConfigured,
  accountAuth, probeDevice, resolveDevice, recheckDevice,
  ensureOriginPermission, ensureDevicePermissions, hostOf, healthAt,
  describeSyncResult, conflictCount, listConflicts, resolveConflict, clearConflicts, mergeItem,
  loadMemorials, saveMemorials, getSetting, setSetting, loadGroups,
  probeSettingsHealth, setSettingErrorHandler, connState,
} from '../shared/sync.js'

const gwInput = ref('')        // 方式一：NAS 网页地址
const deviceName = ref('')     // 设备名
const origin = ref('')         // 方式二：设备直连地址（或网关地址）
const code = ref('')           // 方式二：6 位配对码
const manualOrigin = ref('')   // 手动补地址（授权成功但探测失败时）

const auth = ref(null)
const cursor = ref(0)
const lastSync = ref('')
const paired = ref(false)
const busy = ref(false)
const syncing = ref(false)
const conflicts = ref(0)
const conflictList = ref([])
const msg = ref('')
const msgOk = ref(false)
const pluginVersion = ref('')
const nasVersion = ref('')
const memorials = ref([])
const newMem = ref({ name: '', date: '', icon: '📌' })
const weatherEnabled = ref(false)
const weatherCity = ref('北京')
const autoIcons = ref(true)
const dockEnabled = ref(true)
// 以下设置此前只有 NAS 端有，插件里调不到（2026-10-19 补齐，元数据见 shared/settings-schema.js）
const groups = ref([])   // 启动默认分类要用
const engines = {
  bing: { name: '必应', url: 'https://www.bing.com/search?q=%s' },
  baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=%s' },
  google: { name: '谷歌', url: 'https://www.google.com/search?q=%s' },
}
const allEngines = computed(() => {
  const out = { ...engines }
  for (const e of engines_custom.value) out[e.id] = { name: e.name, url: e.url }
  return out
})
const wallpaper = ref(null)
const wallpaperUrl = ref('')
const startupGroup = ref('__all__')
const engines_custom = ref([])
const engine = ref('baidu')
const retainDays = ref(90)
const autoPrune = ref(false)
const pruneHour = ref(4)
const netMode = ref('auto')

// 设置写入统一包装：失败必须让用户看见
// ⚠️ 此前各 saveXxx 都是 `await setSetting(...)` 裸调用，NAS 不可达/令牌失效时
// Promise rejection 被静默吞掉 → 用户点开关"没反应"，误以为功能坏了。
let savingCount = 0
const nasReachable = ref(true)
// 读取失败的原因（用于横幅文案）：'auth' 需重新授权 / 'network' 查网络 / 'other' 看详情
const nasIssue = ref('')
// 任何一项设置读取失败都会走到这里：横幅立刻出现，不再"静默回落默认值"
function onSettingReadError(issue, detail, key) {
  nasReachable.value = false
  nasIssue.value = issue || 'other'
  lastReadError.value = detail || ''
  failedKeys.value = Array.from(new Set([...failedKeys.value, key])).slice(0, 6)
}
const lastReadError = ref('')
const failedKeys = ref([])
// 连接状态快照：把"有没有地址/有没有令牌/令牌长度"摊开给用户看
const conn = ref({ hasDirect: false, hasGateway: false, hasToken: false, tokenLen: 0, deviceId: '', username: '', lastSync: '' })
function refreshConn() {
  const c = getConfig()
  return c.then((cfg) => { conn.value = connState(cfg); return conn.value })
}

async function saveSetting(key, value, okMsg) {
  savingCount++
  try {
    await setSetting(key, value)
    nasReachable.value = true
    nasIssue.value = ''
    if (okMsg) say(okMsg, true)
    return true
  } catch (e) {
    nasReachable.value = false
    nasIssue.value = classifyErr(e)
    say('保存失败：' + (e && e.message ? e.message : String(e)) + '（请检查 NAS 是否可连、是否需要重新授权）', false)
    return false
  } finally {
    savingCount--
  }
}

function say(text, ok = false) {
  msg.value = text
  msgOk.value = ok
  setTimeout(() => { if (msg.value === text) msg.value = '' }, 8000)
}

// 直连地址是怎么找到的（排障时一眼看出走了哪条路）
function howText(via) {
  return {
    direct: '直连可用', 'gateway-hint': '经网关拿到服务端真实端口',
    scan: '端口扫描命中（服务端已自动换埠）', manual: '手动填写',
  }[via] || via || '未知'
}

async function load() {
  setSettingErrorHandler(onSettingReadError)
  const c = await getConfig()
  conn.value = connState(c)
  try { gwInput.value = c.gatewayBase ? new URL(c.gatewayBase).origin : gwInput.value } catch { /* keep */ }
  origin.value = c.nasOrigin || origin.value
  manualOrigin.value = c.nasOrigin || manualOrigin.value
  auth.value = c.auth
  cursor.value = c.cursor
  lastSync.value = c.lastSync
  paired.value = await isConfigured()
  // 探测 NAS 是否真的可用：读一次 health，失败就亮横幅（避免"页面看着正常、设置其实没读到"）
  if (paired.value) {
    const h = await probeSettingsHealth()
    if (!h.ok) { nasReachable.value = false; nasIssue.value = h.issue; lastReadError.value = h.detail || '' }
    else if (!failedKeys.value.length) { nasReachable.value = true; nasIssue.value = '' }
  }
  conflicts.value = await conflictCount()
  conflictList.value = await listConflicts()
  pluginVersion.value = chrome.runtime.getManifest().version
  // 组件配置（与 Web 端共用 settings）
  memorials.value = await loadMemorials()
  weatherEnabled.value = (await getSetting('weather.enabled', '0')) === '1'
  weatherCity.value = await getSetting('weather.city', '北京')
  autoIcons.value = (await getSetting('icons.auto', '1')) === '1'
  dockEnabled.value = (await getSetting('dock.enabled', '1')) !== '0'
  groups.value = await loadGroups()
  // 补齐项：默认值统一取自 shared/settings-schema.js，两端一致
  startupGroup.value = await getSetting('ui.startupGroup', '__all__')
  engine.value = await getSetting('search.engine', 'baidu')
  retainDays.value = Number(await getSetting('oplog.retainDays', '90')) || 90
  autoPrune.value = (await getSetting('oplog.autoPrune', '0')) === '1'
  pruneHour.value = Number(await getSetting('oplog.pruneHour', '4')) || 0
  try {
    const raw = await getSetting('wallpaper', '')
    const w = raw ? JSON.parse(raw) : null
    wallpaper.value = w
    wallpaperUrl.value = w && w.type === 'url' ? w.value : ''
  } catch { wallpaper.value = null }
  try {
    const raw = await getSetting('search.engines', '[]')
    const list = raw ? JSON.parse(raw) : []
    engines.value = Array.isArray(list) ? list : []
  } catch { engines.value = [] }
  netMode.value = await getSetting('net.mode', 'auto')
  // NAS 服务版本（/api/health 公开接口）：直连优先，网关兜底（需带 fnOS 会话 cookie）
  nasVersion.value = ''
  for (const base of [c.nasOrigin, c.gatewayBase].filter(Boolean)) {
    try {
      const res = await fetch(base.replace(/\/+$/, '') + '/api/health', { credentials: 'include' })
      const ct = res.headers.get('content-type') || ''
      if (!res.ok || !ct.includes('json')) continue
      const d = await res.json().catch(() => null)
      if (d && d.version) { nasVersion.value = d.version; break }
    } catch { /* 试下一个入口 */ }
  }
}

// ---- 方式一：NAS 账号授权登录 ----
async function doAccountAuth() {
  msg.value = ''
  busy.value = true
  say('① 正在打开授权窗口，请在弹窗中登录飞牛账号并点「授权」…', true)
  try {
    const name = (deviceName.value || '').trim() || '浏览器插件'
    const r = await accountAuth(gwInput.value, name)
    await load()
    if (r.picked) {
      say(`② 令牌已获取 → ③ 已连通 ${r.picked}（${howText(r.via)}）`, true)
      // 换了令牌/地址：让后台立刻用新配置重连实时通道（旧连接带着旧 token）
      chrome.runtime.sendMessage({ type: 'kw-realtime-start' }).catch(() => {})
      await syncNow()
      await load()
      say(`✅ 授权成功（${r.username || '已登录'}），数据已同步`, true)
    } else if (r.viaGateway) {
      // 直连端口不可达（典型：fnOS 注入的旧端口被同机应用占用——0.5.16 起服务端自动换埠兜底）
      say('② 令牌已获取 → ③ 直连端口暂不可达，已回退网关通道', true)
      const sync = await syncNow().catch(() => null)
      await load()
      if (sync && !sync.pull?.error && !sync.push?.error) {
        say('✅ 授权成功，正经网关通道同步（保持 fnOS 登录即可）；可在下方补填直连地址优化', true)
      } else {
        say('⚠️ 已授权但网关通道也未连通——请先点下方「登录 fnOS」在主浏览器登录一次（授权弹窗的登录态不会带到浏览器），再点「重新检查」', true)
      }
    } else {
      say('✅ NAS 账号已授权成功，但暂时连不上。请在下方「直连地址」手动填写后点「重新检查」', true)
    }
  } catch (e) {
    console.error('[kwinkguide:auth] 失败', e)
    say('❌ ' + (e.message || String(e)))
  }
  busy.value = false
}

// ---- 方式二：配对码 ----
async function doPair() {
  msg.value = ''
  const o = (origin.value || '').trim()
  const c = (code.value || '').trim()
  if (!o || !c) { say('请填写 NAS 地址与 6 位配对码'); return }
  // 权限申请必须在用户手势内最先执行
  let granted = false
  try { granted = await ensureOriginPermission(o) } catch (e) { say('权限申请失败：' + (e.message || e)); return }
  if (!granted) { say('未授予该站点的访问权限，无法同步'); return }
  busy.value = true
  try {
    const name = (deviceName.value || '').trim() || '浏览器插件'
    await pair(o, c, name)
    say('配对成功，正在首次同步…', true)
    const r = await syncNow()
    await load()
    code.value = ''
    say(describeSyncResult(r), !!r.ok)
  } catch (e) {
    say('❌ ' + (e.message || String(e)))
  }
  busy.value = false
}

// ---- 直连地址管理：自动解析优先，手动补地址为兜底 ----
// 三条路：① 已存地址 ② 问网关拿服务端真实端口 ③ 并发扫描候选端口
// （服务端在端口被占用时会自动换埠，插件不该假设固定端口）
async function doRecheck() {
  busy.value = true
  try {
    const manual = (manualOrigin.value || '').trim().replace(/\/+$/, '')
    let res = { picked: '', via: 'none', tried: [] }
    if (manual) {
      const ok = await probeDevice([manual])   // 手动地址同样要先验证确系本服务
      if (ok) res = { picked: ok, via: 'manual', tried: [manual] }
    }
    if (!res.picked) {
      const c = await getConfig()
      try { await ensureDevicePermissions(hostOf(c.gatewayBase) || hostOf(c.nasOrigin)) } catch { /* 缺权限也不阻断 */ }
      res = await resolveDevice({ forceScan: true })
    }
    if (res.picked) {
      await chrome.storage.local.set({ nasOrigin: res.picked })
      chrome.runtime.sendMessage({ type: 'kw-realtime-start' }).catch(() => {})
      await load()
      const how = {
        direct: '沿用已存地址', 'gateway-hint': '经网关拿到服务端真实端口',
        scan: '端口扫描命中（服务端已自动换埠）', manual: '手动地址',
      }[res.via] || res.via
      say(`✅ 已连通 ${res.picked} — ${how}`, true)
      await syncNow()
      await load()
    } else {
      await load()
      say(`❌ 仍未连通。已试：${(res.tried || []).join(' ｜ ') || '无可用线索'}。请在浏览器打开 NAS 的 KwinkGuide 网页确认服务在运行，并在主浏览器登录 fnOS 后重试（网关通道会告诉我们真实端口）`, true)
    }
  } catch (e) {
    say('❌ ' + (e.message || String(e)))
  }
  busy.value = false
}

// 手动校验：直接在浏览器打开 health（出现含 service=kwinkguide 的 JSON 即端口通）
function openHealth() {
  const base = (origin.value || manualOrigin.value || gwInput.value || '').trim().replace(/\/+$/, '')
  if (!base) { say('先填入 NAS 地址'); return }
  window.open(base + '/api/health', '_blank')
}

// ---- 手动同步刷新（与 Web 端按钮同一套措辞/状态）----
// syncNow 内部单飞：连点不会发起第二次请求；超时/失败统一走 describeSyncResult 文案。
async function doSync() {
  if (syncing.value) return // 防重复点击（单飞已兜底，这里提前拦截避免状态抖动）
  syncing.value = true
  try {
    const r = await syncNow()
    await load()
    say(describeSyncResult(r), !!r.ok)
  } catch (e) {
    say('❌ ' + (e.message || String(e)))
  } finally {
    syncing.value = false
  }
}

async function doUnpair() {
  if (!window.confirm('清除本机配对/授权信息？NAS 端设备记录不会自动吊销。')) return
  await unpair()
  await load()
  say('已清除', true)
}

// ---- 冲突字段级合并：逐字段选本地或 NAS ----
// 只展示"两侧都有差异且有值"的字段，避免一屏七八行没变化的内容。
const mergeOpen = ref('')
const mergeTake = ref({})
const mergeFields = [
  { k: 'title', n: '标题' }, { k: 'url', n: '主地址' }, { k: 'lan_url', n: '内网' },
  { k: 'wan_url', n: '外网' }, { k: 'icon', n: '图标' }, { k: 'group_id', n: '分类' },
]
function fieldVal(rec, key) {
  if (!rec) return ''
  const map = { title: 'title', url: 'url', lan_url: 'lan_url', wan_url: 'wan_url', icon: 'icon', group_id: 'group_id' }
  return String(rec[map[key]] ?? '')
}
function shortOf(key, rec) {
  const v = fieldVal(rec, key)
  if (!v) return '（空）'
  return v.length > 18 ? v.slice(0, 18) + '…' : v
}
function openMerge(c) {
  mergeOpen.value = c.id
  mergeTake.value = {}
  // 默认：与服务端不同的字段取本地，其余取 NAS（最小惊讶原则）
  for (const f of mergeFields) {
    const l = fieldVal(c.local, f.k)
    const s = fieldVal(c.server, f.k)
    mergeTake.value[f.k] = !!l && l !== s
  }
}
function setTake(id, key, val) {
  mergeTake.value = { ...mergeTake.value, [key]: val }
}
async function doMerge(c) {
  busy.value = true
  try {
    const local = {}
    const server = {}
    for (const f of mergeFields) {
      local[f.k] = fieldVal(c.local, f.k)
      server[f.k] = fieldVal(c.server, f.k)
    }
    const r = await mergeItem(c.id, local, server, mergeTake.value)
    await load()
    mergeOpen.value = ''
    say(`已按字段合并（服务端 rev ${r.rev}），点「同步刷新」让各端对齐`, true)
  } catch (e) {
    say('❌ ' + (e.message || String(e)))
  } finally {
    busy.value = false
  }
}

// ---- 冲突副本处理：恢复本地版本 / 采用 NAS 版本 / 清空 ----
async function resolveOne(id, keepLocal) {
  busy.value = true
  try {
    const r = await resolveConflict(id, keepLocal)
    await load()
    if (r.action === 'local') {
      say(`已恢复本地版本（将以 rev ${r.rev} + 1 重新提交），点「同步刷新」生效`, true)
    } else {
      say('已采用 NAS 版本', true)
    }
  } catch (e) {
    say('❌ ' + (e.message || String(e)))
  } finally {
    busy.value = false
  }
}
async function clearAllConflicts() {
  if (!window.confirm('清空全部冲突副本？本地版本将不再保留。')) return
  busy.value = true
  try {
    await clearConflicts()
    await load()
    say('已清空冲突副本', true)
  } catch (e) {
    say('❌ ' + (e.message || String(e)))
  } finally {
    busy.value = false
  }
}

// ---- 组件配置（纪念日，与 Web 端共用 settings） ----
function openNasLogin() {
  const base = (gwInput.value || '').trim() || 'http://' + '192.168.31.204:5666'
  window.open(base.replace(/\/+$/, '') + '/', '_blank')
}
function memKind(date) { return /^\d{4}-/.test(date) ? '周年计数' : '年度倒数' }
async function addMemorial() {
  const name = (newMem.value.name || '').trim()
  const date = (newMem.value.date || '').trim()
  if (!name || !date) { say('名称与日期必填'); return }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) && !/^\d{2}-\d{2}$/.test(date)) {
    say('日期格式：MM-DD（年度）或 YYYY-MM-DD（周年）'); return
  }
  memorials.value.push({ id: Date.now().toString(36), name, date, icon: newMem.value.icon || '📌' })
  await saveMemorials(memorials.value)
  newMem.value = { name: '', date: '', icon: '📌' }
  say('纪念日已添加（Web 端同步生效）', true)
}
async function removeMemorial(id) {
  memorials.value = memorials.value.filter((m) => m.id !== id)
  await saveMemorials(memorials.value)
  say('已删除', true)
}
async function saveNetMode() {
  await saveSetting('net.mode', netMode.value)
  say('网络环境已保存', true)
}
async function saveWeather() {
  await saveSetting('weather.enabled', weatherEnabled.value ? '1' : '0')
  await saveSetting('weather.city', weatherCity.value || '北京')
  say('天气组件设置已保存', true)
}
// ---- 外观：壁纸 / 启动默认分类 ----
async function saveWallpaperPreset(e) {
  const v = (e && e.target && e.target.value) || ''
  await saveSetting('wallpaper', v ? JSON.stringify({ type: 'preset', value: v }) : '')
  say(v ? '壁纸已更新' : '壁纸已恢复默认', true)
}
async function saveWallpaperUrl() {
  const u = wallpaperUrl.value.trim()
  await saveSetting('wallpaper', u ? JSON.stringify({ type: 'url', value: u }) : '')
  say(u ? '自定义壁纸已更新' : '已清除自定义壁纸', true)
}
async function saveStartupGroup() {
  await saveSetting('ui.startupGroup', startupGroup.value || '__all__')
  const g = startupGroup.value === '__all__' ? '全部' : (groups.value.find((x) => x.id === startupGroup.value)?.name || '全部分类')
  say('打开时默认显示「' + g + '」', true)
}

// ---- 搜索：默认引擎 + 自定义引擎列表 ----
async function saveEngine() {
  await saveSetting('search.engine', engine.value)
  say('默认搜索引擎已更新', true)
}
async function addEngine() {
  const name = (window.prompt('搜索引擎名称', '自定义') || '').trim()
  if (!name) return
  const url = (window.prompt('搜索地址（用 %s 代表关键词）', 'https://www.example.com/search?q=%s') || '').trim()
  if (!url || !url.includes('%s')) { say('地址必须包含 %s', false); return }
  engines_custom.value.push({ id: 'c' + Date.now().toString(36), name, url })
  await saveEngines()
}
async function removeEngine(idx) {
  engines_custom.value.splice(idx, 1)
  await saveEngines()
}
async function saveEngines() {
  await saveSetting('search.engines', JSON.stringify(engines_custom.value))
  say('搜索引擎列表已保存', true)
}

// ---- 存储与同步：变更历史回收策略（与 NAS 端同一套 settings）----
async function savePrunePolicy() {
  const ok1 = await saveSetting('oplog.retainDays', String(Math.max(7, retainDays.value | 0)))
  const ok2 = await saveSetting('oplog.autoPrune', autoPrune.value ? '1' : '0')
  const ok3 = await saveSetting('oplog.pruneHour', String(pruneHour.value | 0))
  if (ok1 && ok2 && ok3) say('回收策略已保存', true)
}

async function saveDockEnabled() {
  await saveSetting('dock.enabled', dockEnabled.value ? '1' : '0')
  say(dockEnabled.value ? '已显示底部容器 Dock' : '已隐藏底部容器 Dock', true)
}
async function saveAutoIcons() {
  await saveSetting('icons.auto', autoIcons.value ? '1' : '0')
  say(autoIcons.value ? '已开启站点图标自动获取' : '已关闭，仅使用已填图标', true)
}

onMounted(load)
</script>

<template>
  <div class="wrap">
    <h1>KwinkGuide 扩展设置</h1>

    <!-- 连通性横幅：NAS 不可达时设置写不进去，必须明说而不是让用户对着开关干瞪眼 -->
    <div v-if="!paired" class="banner warn">
      尚未授权：本页的设置需要先完成「NAS 账号授权登录」或「配对码」连接，未连接前改动不会保存。
    </div>
    <div v-else-if="!nasReachable" class="banner warn">
      <template v-if="nasIssue === 'auth'">
        <b>设备令牌已失效</b>：NAS 拒绝了当前令牌，点下方「重新授权 / 配对」重新连接后再改设置。
      </template>
      <template v-else-if="nasIssue === 'network'">
        <b>连不上 NAS</b>：请确认应用已启动、当前网络能访问 NAS（在家可用内网地址），
        恢复后再点一次保存。
      </template>
      <template v-else>
        <b>读取/保存设置失败</b>：请查看扩展控制台里的具体报错。
      </template>
      <div v-if="failedKeys.length" class="banner-hint">
        未能读取：{{ failedKeys.join('、') }}<span v-if="lastReadError">（{{ lastReadError }}）</span>
      </div>
    </div>

    <!-- 连接状态明细：把"缺什么"直接写出来（不再让用户猜） -->
    <div class="conn-card">
      <div class="conn-row">
        <span>直连地址</span>
        <b :class="conn.hasDirect ? 'ok' : 'miss'">{{ conn.hasDirect ? '已配置' : '未配置' }}</b>
      </div>
      <div class="conn-row">
        <span>网关地址</span>
        <b :class="conn.hasGateway ? 'ok' : 'miss'">{{ conn.hasGateway ? '已配置' : '未配置' }}</b>
      </div>
      <div class="conn-row">
        <span>设备令牌</span>
        <b :class="conn.hasToken ? 'ok' : 'miss'">{{ conn.hasToken ? '已保存（' + conn.tokenLen + ' 字符）' : '缺失' }}</b>
      </div>
      <div class="conn-row">
        <span>上次同步</span>
        <b>{{ conn.lastSync || '从未同步' }}</b>
      </div>
      <div v-if="!conn.hasToken" class="conn-note">
        令牌缺失时，只有网关通道可用（需浏览器保持 fnOS 登录态）。若网关也不通，请重新授权。
      </div>
    </div>

    <!-- 已连接：状态卡 -->
    <section v-if="paired" class="card">
      <div class="sec-title">连接状态</div>
      <div class="kv"><span>直连地址</span><b class="mono">{{ origin || '统一网关（兜底通道）' }}</b></div>
      <div class="kv"><span>账号</span><b>{{ auth?.username || '—' }}</b></div>
      <div class="kv"><span>设备 ID</span><b class="mono">{{ auth?.device_id?.slice(0, 18) }}…</b></div>
      <div class="kv"><span>插件版本</span><b class="mono">v{{ pluginVersion }}</b></div>
      <div class="kv"><span>NAS 服务版本</span><b class="mono">{{ nasVersion ? 'v' + nasVersion : '—' }}</b></div>
      <div class="kv"><span>同步游标</span><b class="mono">{{ cursor }}</b></div>
      <div class="kv"><span>上次同步</span><b>{{ lastSync ? new Date(lastSync).toLocaleString() : '—' }}</b></div>
      <div class="kv" v-if="conflicts"><span>冲突副本</span><b class="mono">{{ conflicts }} 条（已保留本地版本，以 NAS 为准）</b></div>
      <div class="row-btns">
        <button class="btn primary" :disabled="syncing || busy" @click="doSync">{{ syncing ? '同步中…' : '同步刷新' }}</button>
        <button class="btn" :disabled="busy" @click="doRecheck">{{ busy ? '解析中…' : '重新解析直连地址' }}</button>
        <button class="btn" @click="openHealth">health 校验</button>
        <button class="btn" @click="doUnpair">清除本机授权</button>
      </div>
      <!-- 直连地址优化（网关兜底已可用时作为可选项） -->
      <div v-if="!origin" class="opt-direct">
        <div class="dim">当前经「统一网关」通道同步（需浏览器保持 fnOS 登录）。如已放行设备直连端口，可填写地址优化为直连：</div>
        <div class="mem-add">
          <input v-model="manualOrigin" class="sp-input" type="text" placeholder="例如：http://192.168.31.204:39232" />
          <button class="btn" :disabled="busy" @click="doRecheck">{{ busy ? '检查中…' : '重新检查' }}</button>
          <button class="btn" @click="openNasLogin">登录 fnOS</button>
        </div>
      </div>
      <p v-if="msg" class="msg" :class="{ ok: msgOk }">{{ msg }}</p>
    </section>

    <!-- 冲突副本：服务端胜出，但本地版本必须可见、可恢复（不静默丢写） -->
    <section v-if="paired && conflictList.length" class="card">
      <div class="sec-title">冲突副本（{{ conflictList.length }}）</div>
      <p class="dim">
        同一条目被两端同时修改时，以 NAS 版本为准，你本地的改动已完整保存在这里。
        可选择「恢复本地版本」（下次同步会重新提交）或「采用 NAS 版本」。
      </p>
      <div class="mem-list">
        <div v-for="c in conflictList" :key="c.id" class="mem-row conflict-row">
          <div class="conflict-main">
            <span class="conflict-title">{{ c.local?.title || '（无标题）' }}</span>
            <span class="mem-date">
              本地「{{ c.local?.title || '—' }}」/ NAS「{{ c.server?.Title || c.server?.Title || '—' }}」
            </span>
            <span class="mem-date">{{ c.at ? new Date(c.at).toLocaleString() : '' }}</span>
          </div>
          <span class="conflict-ops">
            <button class="mini-btn" :disabled="busy" @click="openMerge(c)">逐字段合并</button>
            <button class="mini-btn" :disabled="busy" @click="resolveOne(c.id, true)">恢复本地</button>
            <button class="mini-btn" :disabled="busy" @click="resolveOne(c.id, false)">采用 NAS</button>
          </span>
          <div v-if="mergeOpen === c.id" class="merge-box">
            <div v-for="f in mergeFields" :key="f.k" class="merge-row">
              <span class="merge-label">{{ f.n }}</span>
              <label class="merge-opt">
                <input type="radio" :name="'m' + c.id" :checked="mergeTake[f.k]" @change="setTake(c.id, f.k, true)" />
                本地：{{ shortOf(f.k, c.local) }}
              </label>
              <label class="merge-opt">
                <input type="radio" :name="'m' + c.id" :checked="!mergeTake[f.k]" @change="setTake(c.id, f.k, false)" />
                NAS：{{ shortOf(f.k, c.server) }}
              </label>
            </div>
            <div class="conflict-ops">
              <button class="btn" @click="mergeOpen = ''">取消</button>
              <button class="btn" :disabled="busy" @click="doMerge(c)">应用合并</button>
            </div>
          </div>
        </div>
      </div>
      <div class="mem-add">
        <button class="btn" :disabled="busy" @click="clearAllConflicts">全部清空</button>
      </div>
    </section>

    <!-- 组件配置（与 Web 端共用 settings） -->
    <section v-if="paired" class="card">
      <div class="sec-title">打开偏好</div>
      <div class="row">
        <div class="row-info"><div class="row-name">网络环境</div>
          <div class="dim">条目同时填了内网/外网地址时按此选择；「自动」探测内网可达性</div></div>
        <select v-model="netMode" class="sp-select" @change="saveNetMode">
          <option value="auto">自动（探测）</option>
          <option value="lan">内网优先</option>
          <option value="wan">外网优先</option>
        </select>
      </div>
    </section>

<!-- 外观：壁纸 + 启动默认分类（与 NAS 端同一套 settings，跨端同步） -->
    <section v-if="paired" class="card">
      <div class="sec-title">外观</div>
      <div class="row">
        <div class="row-info"><div class="row-name">壁纸</div>
          <div class="dim">预设渐变或自定义图片地址；与 NAS 网页端共用同一份设置，改一处两端都生效</div></div>
        <select class="sp-select" :value="wallpaper && wallpaper.type === 'preset' ? wallpaper.value : ''" @change="saveWallpaperPreset">
          <option value="">默认</option>
          <option value="sky">晨空</option>
          <option value="dawn">晨曦</option>
          <option value="mint">薄荷</option>
          <option value="violet">紫罗兰</option>
          <option value="sakura">樱粉</option>
          <option value="midnight">午夜</option>
        </select>
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">自定义壁纸地址</div>
          <div class="dim">填写图片 URL 覆盖预设；留空并保存即恢复预设</div></div>
        <div style="display:flex;gap:8px;align-items:center">
          <input v-model="wallpaperUrl" class="sp-input" type="text" placeholder="https://…/wallpaper.jpg" />
          <button class="btn" @click="saveWallpaperUrl">保存</button>
        </div>
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">启动默认分类</div>
          <div class="dim">打开新标签页时默认停在哪个分类</div></div>
        <select v-model="startupGroup" class="sp-select" @change="saveStartupGroup">
          <option value="__all__">全部</option>
          <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.icon || '📁' }} {{ g.name }}</option>
        </select>
      </div>
    </section>

    <!-- 搜索：默认引擎 + 自定义引擎列表 -->
    <section v-if="paired" class="card">
      <div class="sec-title">搜索</div>
      <div class="row">
        <div class="row-info"><div class="row-name">默认搜索引擎</div>
          <div class="dim">搜索框左侧默认选中的引擎</div></div>
        <select v-model="engine" class="sp-select" @change="saveEngine">
          <option v-for="e in allEngines" :key="e.id" :value="e.id">{{ e.name }}</option>
        </select>
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">自定义搜索引擎</div>
          <div class="dim">地址里的 %s 会被替换成关键词；与 NAS 端共用列表</div></div>
        <button class="btn" @click="addEngine">添加</button>
      </div>
      <div v-if="engines_custom.length" class="row" style="flex-direction:column;align-items:stretch;gap:6px">
        <div v-for="(e, i) in engines_custom" :key="e.id" class="dev-row" style="justify-content:space-between">
          <span class="dev-name">{{ e.name }}<span class="dev-meta"> {{ e.url }}</span></span>
          <button class="mini-btn" @click="removeEngine(i)">删除</button>
        </div>
      </div>
    </section>

    <!-- 存储与同步：变更历史回收策略（与 NAS 端同一套 settings） -->
    <section v-if="paired" class="card">
      <div class="sec-title">存储与同步</div>
      <div class="row">
        <div class="row-info"><div class="row-name">变更历史保留天数</div>
          <div class="dim">下限 7 天；只清理所有活跃设备都已同步过的部分</div></div>
        <input v-model.number="retainDays" class="sp-input num" type="number" min="7" max="3650" style="width:96px" />
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">每日定时自动清理</div>
          <div class="dim">不可撤销，默认关闭；开启后按下面时刻清理过期历史</div></div>
        <label class="switch">
          <input type="checkbox" v-model="autoPrune" @change="savePrunePolicy" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">自动清理时刻</div>
          <div class="dim">NAS 端按此时钟执行</div></div>
        <select v-model.number="pruneHour" class="sp-select" :disabled="!autoPrune" @change="savePrunePolicy">
          <option v-for="h in 24" :key="h" :value="h - 1">{{ String(h - 1).padStart(2, '0') }}:00</option>
        </select>
      </div>
      <div class="row">
        <div class="row-name" style="font-size:12px">⚠️ 自动清理默认关闭。开启后每天 {{ String(pruneHour).padStart(2, '0') }}:00
          清理超过 {{ Math.max(7, retainDays | 0) }} 天的历史，不可撤销。</div>
        <button class="btn" @click="savePrunePolicy">保存</button>
      </div>
    </section>

    <section v-if="paired" class="card">
      <div class="sec-title">组件（纪念日）</div>
      <div class="mem-list">
        <div v-for="m in memorials" :key="m.id" class="mem-row">
          <span>{{ m.icon }} {{ m.name }}</span>
          <span class="mem-date">{{ m.date }}（{{ memKind(m.date) }}）</span>
          <button class="mini-btn" @click="removeMemorial(m.id)">删除</button>
        </div>
        <div v-if="!memorials.length" class="dim">还没有纪念日，添加一个吧</div>
      </div>
      <div class="mem-add">
        <input v-model="newMem.icon" class="sp-input icon" type="text" placeholder="📌" maxlength="4" />
        <input v-model="newMem.name" class="sp-input" type="text" placeholder="名称（如：与酱结婚）" />
        <input v-model="newMem.date" class="sp-input" type="text" placeholder="MM-DD 或 YYYY-MM-DD" />
        <button class="btn" @click="addMemorial">添加</button>
      </div>
      <div class="row" style="margin-top:10px">
        <div class="row-info"><div class="row-name">站点图标自动获取</div>
          <div class="dim">未填图标的条目用 NAS 抓取的 favicon（同站点只抓一次、全端共用）；抓不到回退首字母色块。关闭后不产生外网请求</div></div>
        <label class="switch">
          <input type="checkbox" v-model="autoIcons" @change="saveAutoIcons" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">底部容器 Dock</div>
          <div class="dim">页面底部居中的容器快捷栏，点击直达容器地址（最多 12 个）</div></div>
        <label class="switch">
          <input type="checkbox" v-model="dockEnabled" @change="saveDockEnabled" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row">
        <div class="row-info"><div class="row-name">天气</div>
          <div class="dim">NAS 侧代理公开天气源（30 分钟缓存），无需 API Key</div></div>
        <label class="switch">
          <input type="checkbox" v-model="weatherEnabled" @change="saveWeather" />
          <span class="slider"></span>
        </label>
      </div>
      <div v-if="weatherEnabled" class="row">
        <div class="row-info"><div class="row-name">城市</div></div>
        <input v-model="weatherCity" class="sp-input" type="text" placeholder="北京" @change="saveWeather" />
      </div>
    </section>

    <!-- 未连接：两种方式 -->
    <template v-if="!paired">
      <section class="card">
        <div class="sec-title">方式一：NAS 账号授权登录（推荐）</div>
        <label class="field"><span>NAS 网页地址（fnOS 门户，含端口）</span>
          <input v-model="gwInput" type="text" placeholder="例如：http://192.168.31.204:5666" />
        </label>
        <label class="field"><span>设备名称（可选）</span>
          <input v-model="deviceName" type="text" placeholder="例如：我的 Chrome" />
        </label>
        <button class="btn primary" :disabled="busy" @click="doAccountAuth">
          {{ busy ? '处理中…' : '使用飞牛账号授权' }}
        </button>
        <p class="dim">
          弹出窗口中登录飞牛 NAS 账号并点「授权」，即可获得本机设备令牌——无需配对码。
        </p>
      </section>

      <section class="card">
        <div class="sec-title">方式二：配对码</div>
        <label class="field"><span>NAS 设备直连地址（或网关地址）</span>
          <input v-model="origin" type="text" placeholder="例如：http://192.168.31.204:39232" />
        </label>
        <label class="field"><span>6 位配对码（Web 端 KwinkGuide → 设置 → 生成配对码）</span>
          <input v-model="code" type="text" inputmode="numeric" maxlength="6" placeholder="000000" />
        </label>
        <button class="btn" :disabled="busy" @click="doPair">{{ busy ? '配对中…' : '配对' }}</button>
        <p class="dim">配对码 10 分钟内有效。</p>
      </section>

      <!-- 授权成功但直连未连通：手动补地址 -->
      <section v-if="auth && !origin" class="card">
        <div class="sec-title">直连地址（手动补填）</div>
        <label class="field"><span>设备直连地址（含 39232 端口，不带 /app/ 前缀）</span>
          <input v-model="manualOrigin" type="text" placeholder="例如：http://192.168.31.204:39232" />
        </label>
        <button class="btn" :disabled="busy" @click="doRecheck">{{ busy ? '检查中…' : '重新检查' }}</button>
        <p class="dim">兜底通道：正常情况授权后会自动连通，无需手动填写。仅在自动探测失败时使用。</p>
      </section>
    </template>

    <p v-if="msg && paired" class="msg" :class="{ ok: msgOk }">{{ msg }}</p>

    <section class="card">
      <div class="sec-title">说明</div>
      <p class="dim">
        · 新标签页数据保存在本机 IndexedDB，离线可用；改动以脏标记方式排队，联网后自动推送到 NAS。<br />
        · 后台每 5 分钟自动增量同步；打开新标签页、本地写入后也会即时同步。<br />
        · 同步走设备直连端口（Bearer 令牌），不依赖浏览器里的 fnOS 登录态。<br />
        · 直连端口由服务端决定：若 fnOS 注入的端口被占用，服务端会自动换到下一个可用端口，
          插件通过「问网关 / 端口扫描」自动找到它，无需手动填写地址。<br />
        · 冲突策略：以最新修订为准，被覆盖的一方在服务端保留冲突副本（基础版）。
      </p>
    </section>
  </div>
</template>

<style scoped>
.wrap { max-width: 560px; margin: 40px auto; padding: 0 20px; font-family: 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
h1 { font-size: 20px; color: #1f2d3d; margin-bottom: 18px; }
.card { background: #fff; border: 1px solid rgba(15,40,80,.08); border-radius: 14px;
  box-shadow: 0 6px 24px rgba(31,60,105,.08); padding: 20px 22px; margin-bottom: 16px; }
.sec-title { font-size: 13px; color: #6b7a90; margin-bottom: 12px; letter-spacing: .5px; }
.field { display: block; margin-bottom: 12px; }
.field span { display: block; font-size: 12px; color: #6b7a90; margin-bottom: 5px; }
.field input { width: 100%; padding: 9px 12px; border: 1px solid rgba(15,40,80,.14); border-radius: 10px;
  outline: none; font-size: 14px; background: #fbfcfe; color: #1f2d3d; box-sizing: border-box; }
.field input:focus { border-color: #3d7bff; }
.kv { display: flex; justify-content: space-between; font-size: 14px; color: #1f2d3d; padding: 4px 0; }
.mono { font-family: Consolas, monospace; font-size: 13px; word-break: break-all; text-align: right; }
.row-btns { display: flex; gap: 10px; margin-top: 12px; }
.btn { padding: 8px 18px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14); background: #fff;
  color: #1f2d3d; cursor: pointer; font-size: 14px; }
.btn.primary { background: #3d7bff; color: #fff; border-color: #3d7bff; }
.btn.primary:disabled { opacity: .6; }
.btn:disabled { opacity: .6; }
.dim { color: #6b7a90; font-size: 12px; line-height: 1.8; }
.mem-list { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 10px; }
.mem-row { display: flex; align-items: center; gap: 12px; font-size: 13.5px;
  background: #fbfcfe; border-radius: 10px; padding: 8px 12px; }
.mem-date { flex: 1; color: #6b7a90; font-size: 12px; text-align: right; }
.mini-btn { font-size: 12px; color: #e5484d; }
.mem-add { display: flex; gap: 8px; align-items: center; }
/* 冲突副本行：左侧信息可换行，右侧操作按钮固定 */
.conflict-row { align-items: flex-start; border: 1px solid rgba(229,72,77,.25); background: #fff8f8; }
.conflict-main { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.conflict-title { font-weight: 600; color: #1f2d3d; }
.conflict-main .mem-date { text-align: left; }
.conflict-ops { display: flex; gap: 6px; flex-shrink: 0; }
.conflict-ops .mini-btn { color: var(--accent, #2f6fed); background: #fff;
  border: 1px solid rgba(15,40,80,.14); border-radius: 8px; padding: 4px 10px; }
.conflict-ops .mini-btn:hover { border-color: #2f6fed; }
/* 字段级合并面板 */
.merge-box { flex-basis: 100%; margin-top: 8px; padding: 10px; border-radius: 10px;
  background: #fff; border: 1px dashed rgba(15,40,80,.18); }
.merge-row { display: flex; align-items: center; gap: 10px; padding: 4px 0; font-size: 12.5px; flex-wrap: wrap; }
.merge-label { width: 52px; color: var(--text-dim); flex-shrink: 0; }
.merge-opt { display: flex; align-items: center; gap: 4px; color: var(--text); cursor: pointer; }
.sp-input { padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14);
  outline: none; font-size: 13px; background: #fbfcfe; color: #1f2d3d; }
.sp-input.icon { width: 52px; text-align: center; }
.mem-add .sp-input:not(.icon) { flex: 1; }
.sp-select { padding: 8px 12px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14);
  background: #fbfcfe; color: #1f2d3d; outline: none; }
.switch { position: relative; width: 44px; height: 24px; flex-shrink: 0; }
.switch input { opacity: 0; width: 0; height: 0; }
.slider { position: absolute; inset: 0; border-radius: 999px; background: rgba(15,40,80,.14);
  transition: .2s; cursor: pointer; }
.slider::before { content: ''; position: absolute; width: 18px; height: 18px; left: 3px; top: 3px;
  border-radius: 50%; background: #fff; transition: .2s; }
.switch input:checked + .slider { background: #3d7bff; }
.switch input:checked + .slider::before { transform: translateX(20px); }
.opt-direct { margin-top: 12px; padding-top: 12px; border-top: 1px dashed rgba(15,40,80,.12); }
.opt-direct .mem-add { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.sp-input { flex: 1; padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14);
  outline: none; font-size: 13px; background: #fbfcfe; color: #1f2d3d; }
.msg { margin-top: 12px; font-size: 13px; color: #e5484d; word-break: break-all; }
.msg.ok { color: #2fa96e; }

/* 连接状态明细卡片 */
.conn-card {
  margin: 0 0 12px; padding: 10px 14px; border-radius: 10px;
  background: var(--card, rgba(255,255,255,.7)); border: 1px solid var(--border, rgba(0,0,0,.08));
  font-size: 12.5px; line-height: 1.8;
}
.conn-row { display: flex; justify-content: space-between; gap: 12px; }
.conn-row b { font-weight: 600; }
.conn-row b.ok { color: var(--ok, #1f9d63); }
.conn-row b.miss { color: var(--danger, #d64545); }
.conn-note { margin-top: 6px; color: var(--text-dim, #6b7a90); font-size: 11.5px; line-height: 1.6; }

/* 连通性横幅 */
.banner { margin: 0 0 12px; padding: 10px 12px; border-radius: 10px; font-size: 12.5px; line-height: 1.6; }
.banner-hint { margin-top: 6px; font-size: 11.5px; opacity: .9; }
.banner.warn { background: var(--notice-bg); color: var(--notice-text); border: 1px solid var(--notice-border); }
</style>
