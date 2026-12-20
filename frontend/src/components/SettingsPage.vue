<script setup>
// 设置中心（整页）：常规 / 外观 / 组件 / 关于
// 数据：服务端 settings（跨端同步）；主题为每浏览器偏好（localStorage）。
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import {
  getServerSetting, setServerSetting,
  loadGroups, loadMemorials, saveMemorials,
  currentTheme, setTheme,
} from '../settings.js'

const emit = defineEmits(['close', 'changed'])
const props = defineProps({
  // 深链可指定初始标签：?settings=1&tab=devices 直接落到「设备」
  initialTab: { type: String, default: '' },
  // 分类增/改名/删（由 App 注入）：走与侧栏「＋」、条目弹窗完全相同的
  // handleGroupChange（nav.groups + saveGroups，删除时条目迁回「默认」）。
  changeGroups: { type: Function, default: null },
})

const serverVersion = ref('')
const devices = ref([])
const whoami = ref({})
const WALLPAPER_PRESETS = {
  sky: '晨空', dawn: '晨曦', mint: '薄荷', violet: '紫罗兰', sakura: '樱粉', midnight: '午夜',
}
const wallpaper = ref(null)
const wallpaperUrl = ref('')
// 站点图标自动获取（跨端同步；关闭 = 不产生任何外网请求）
const autoIcons = ref(true)
// 底部容器 Dock（默认开；关闭后页面底部不再出现容器快捷栏）
const dockEnabled = ref(true)
async function saveDockEnabled() {
  await setServerSetting('dock.enabled', dockEnabled.value ? '1' : '0')
  say(dockEnabled.value ? '已显示底部容器 Dock' : '已隐藏底部容器 Dock', true)
}
async function saveAutoIcons() {
  await setServerSetting('icons.auto', autoIcons.value ? '1' : '0')
  say(autoIcons.value ? '已开启站点图标自动获取' : '已关闭，仅使用已填图标', true)
  emit('changed')
}

// 标签白名单：非法值一律回落到「常规」，避免深链把界面切到不存在的标签
const TAB_IDS = ['general', 'groups', 'appearance', 'widgets', 'search', 'devices', 'about']
const tab = ref(TAB_IDS.includes(props.initialTab) ? props.initialTab : 'general')
const tabs = [
  { id: 'general', name: '常规', icon: '⚙️' },
  // 分类管理独立成页（与插件端同名同图标同序：常规 → 分类 → 外观 …）
  { id: 'groups', name: '分类', icon: '🗂️' },
  { id: 'appearance', name: '外观', icon: '🎨' },
  { id: 'widgets', name: '组件', icon: '🧩' },
  { id: 'search', name: '搜索', icon: '🔍' },
  { id: 'devices', name: '设备', icon: '📱' },
  { id: 'about', name: '关于', icon: 'ℹ️' },
]

const engine = ref('bing')
const startupGroup = ref('__all__')
const netMode = ref('auto')
const groups = ref([])
const theme = ref(currentTheme())

// ---- 插件直连端口的监听范围（飞牛应用中心 2026-12-20 审核整改）----
// lan（默认）：只绑本机与局域网私网 IPv4，不监听公网 IPv6；
// all：用户主动开启全部地址（含公网 IPv6），界面必须给出风险提示；
// off：不监听设备直连端口，只保留 NAS 网页端（统一网关）。
const deviceListen = ref('lan')
const deviceListenInfo = ref({ mode: 'lan', port: '', addrs: [], forced_off: false })
async function loadDeviceListen() {
  try {
    const d = await api.deviceListen()
    deviceListen.value = d.mode || 'lan'
    deviceListenInfo.value = d
  } catch { /* 设备直连不可用时保持默认展示 */ }
}
async function saveDeviceListen() {
  try {
    const d = await api.setDeviceListen(deviceListen.value)
    deviceListenInfo.value = d
    if (deviceListen.value === 'all') {
      say('已开启全部地址监听（含公网 IPv6），请确认 NAS 未把该端口暴露到公网', true)
    } else if (deviceListen.value === 'off') {
      say('已关闭设备直连端口，插件将无法直连同步（NAS 网页端不受影响）', true)
    } else {
      say('已改为仅监听本机与局域网地址', true)
    }
  } catch (e) {
    say(e.message || '切换失败', false)
    await loadDeviceListen()
  }
}

const memorials = ref([])
const weatherEnabled = ref(false)
const weatherCity = ref('北京')

const engines = ref({ bing: '必应', baidu: '百度', google: '谷歌' })
const customEngines = ref([]) // [{id,name,url}] url 含 %s 占位
const newEngine = ref({ name: '', url: '' })

function say(text, ok = true) {
  msg.value = text
  msgOk.value = ok
  setTimeout(() => { msg.value = '' }, 4000)
}
const msg = ref('')
const msgOk = ref(false)

async function loadAll() {
  engine.value = await getServerSetting('search.engine', localStorage.getItem('kwinkguide.engine') || 'bing')
  startupGroup.value = await getServerSetting('ui.startupGroup', '__all__')
  netMode.value = await getServerSetting('net.mode', 'auto')
  groups.value = await loadGroups()
  memorials.value = await loadMemorials()
  weatherEnabled.value = (await getServerSetting('weather.enabled', '0')) === '1'
  weatherCity.value = await getServerSetting('weather.city', '北京')
  autoIcons.value = (await getServerSetting('icons.auto', '1')) === '1'
  dockEnabled.value = (await getServerSetting('dock.enabled', '1')) !== '0'
  try {
    const raw = await getServerSetting('wallpaper', '')
    wallpaper.value = raw ? JSON.parse(raw) : null
  } catch { wallpaper.value = null }
  // 自定义搜索引擎（search.engines: [{id,name,url}]，url 含 %s 占位符）
  try {
    const raw = await getServerSetting('search.engines', '[]')
    const list = JSON.parse(raw)
    customEngines.value = Array.isArray(list) ? list : []
  } catch { customEngines.value = [] }
}

async function saveEngine() {
  await setServerSetting('search.engine', engine.value)
  localStorage.setItem('kwinkguide.engine', engine.value)
  emit('changed')
  say('默认搜索引擎已保存')
}

// ---- 自定义搜索引擎 ----
function allEngines() {
  return { ...engines.value, ...Object.fromEntries(customEngines.value.map((e) => [e.id, e.name])) }
}
async function addEngine() {
  const name = (newEngine.value.name || '').trim()
  let url = (newEngine.value.url || '').trim()
  if (!name || !url) { say('名称与地址必填', false); return }
  if (!url.includes('%s')) { say('地址必须包含 %s 占位符（搜索词位置）', false); return }
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url
  const id = 'e' + Date.now().toString(36)
  customEngines.value.push({ id, name, url })
  await setServerSetting('search.engines', JSON.stringify(customEngines.value))
  newEngine.value = { name: '', url: '' }
  emit('changed')
  say('搜索引擎已添加')
}
async function removeEngine(id) {
  customEngines.value = customEngines.value.filter((e) => e.id !== id)
  await setServerSetting('search.engines', JSON.stringify(customEngines.value))
  if (engine.value === id) { engine.value = 'bing'; await saveEngine() }
  emit('changed')
  say('已删除')
}
async function saveStartupGroup() {
  await setServerSetting('ui.startupGroup', startupGroup.value)
  emit('changed')
  say('启动分类已保存')
}
async function saveNetMode() {
  await setServerSetting('net.mode', netMode.value)
  emit('changed')
  say('网络环境已保存（条目打开时按此选择内网/外网地址）')
}
function pickTheme(m) {
  theme.value = m
  setTheme(m)
  say('主题已应用（每浏览器生效）')
}

// ---- 分类管理 ----
// 落库统一交给 App 的 handleGroupChange（与侧栏「＋」/条目弹窗同一条路径），
// 本页只负责把结果重新读回来，保证侧栏、编辑弹窗、设置页三处展示同步。
const newGroupName = ref('')
async function runGroupOp(e) {
  if (!props.changeGroups) return
  await props.changeGroups(e)
  groups.value = await loadGroups()
  emit('changed')
}
async function addGroup() {
  const name = newGroupName.value.trim()
  if (!name) { say('请输入分类名称', false); return }
  if (groups.value.some((g) => g.name === name)) { say(`分类「${name}」已存在`, false); return }
  await runGroupOp({ op: 'add', name })
  newGroupName.value = ''
  say(`已新建分类「${name}」`)
}
async function renameGroup(g) {
  const name = window.prompt(`重命名「${g.name}」：`, g.name)
  if (!name || !name.trim() || name.trim() === g.name) return
  await runGroupOp({ op: 'rename', id: g.id, name: name.trim(), icon: g.icon })
  say('分类已重命名')
}
async function reiconGroup(g) {
  const icon = window.prompt(`「${g.name}」图标（输入一个 emoji）：`, g.icon || '📁')
  if (!icon) return
  await runGroupOp({ op: 'rename', id: g.id, name: g.name, icon: icon.slice(0, 4) })
  say('分类图标已更新')
}
async function removeGroup(g) {
  if (!window.confirm(`删除分类「${g.name}」？其下条目将移到「默认」`)) return
  await runGroupOp({ op: 'remove', id: g.id })
  // 启动分类指向被删的分类时一并复位，避免每次开页都回落到「全部」
  if (startupGroup.value === g.id) {
    startupGroup.value = '__all__'
    await setServerSetting('ui.startupGroup', '__all__')
  }
  say(`已删除分类「${g.name}」，其下条目已移到「默认」`)
}

// ---- 壁纸（跨端同步） ----
async function setWallpaper(w) {
  wallpaper.value = w
  if (w) {
    await setServerSetting('wallpaper', JSON.stringify(w))
  } else {
    await setServerSetting('wallpaper', '')
  }
  emit('changed')
}
async function applyWallpaperUrl() {
  const u = (wallpaperUrl.value || '').trim()
  if (!u) { say('请填写图片地址', false); return }
  await setWallpaper({ type: 'url', value: u })
  say('壁纸已设置', true)
}
async function clearWallpaper() {
  wallpaperUrl.value = ''
  await setWallpaper(null)
  say('已恢复默认背景', true)
}

// ---- 纪念日管理 ----
const newMem = ref({ name: '', date: '', icon: '📌' })
function memKind(date) { return /^\d{4}-/.test(date) ? '周年计数' : '年度倒数' }
async function addMemorial() {
  const name = newMem.value.name.trim()
  const date = newMem.value.date.trim()
  if (!name || !date) { say('名称与日期必填', false); return }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) && !/^\d{2}-\d{2}$/.test(date)) {
    say('日期格式：MM-DD（年度）或 YYYY-MM-DD（周年）', false); return
  }
  memorials.value.push({ id: Date.now().toString(36), name, date, icon: newMem.value.icon || '📌' })
  await saveMemorials(memorials.value)
  newMem.value = { name: '', date: '', icon: '📌' }
  emit('changed')
  say('纪念日已添加')
}
async function removeMemorial(id) {
  memorials.value = memorials.value.filter((m) => m.id !== id)
  await saveMemorials(memorials.value)
  emit('changed')
  say('已删除')
}

async function saveWeather() {
  await setServerSetting('weather.enabled', weatherEnabled.value ? '1' : '0')
  await setServerSetting('weather.city', weatherCity.value || '北京')
  emit('changed')
  say('天气组件设置已保存')
}

onMounted(() => {
  api.health().then((h) => { if (h && h.version) serverVersion.value = h.version }).catch(() => {})
  api.whoami().then((d) => { whoami.value = d || {} }).catch(() => {})
  loadDevices()
  loadShares()
  loadOwners()
  loadChangeStats()
  loadPrunePolicy()
  loadDeviceListen()
  loadAll()
})

// ---- 多用户归属总览（2.7 管理界面）----
const owners = ref([])
const isAdmin = ref(false)
async function loadOwners() {
  try {
    const d = await api.owners()
    owners.value = d.owners || []
    isAdmin.value = !!d.admin
  } catch { owners.value = [] }
}

// ---- 访客只读分享（P2-6）----
const shareList = ref([])
const shareLabel = ref('')
const shareTTL = ref(30)
const sharing = ref(false)
function shareLink(token) {
  return location.origin + location.pathname + '?share=' + token
}
async function loadShares() {
  try {
    const d = await api.shares()
    shareList.value = d.shares || []
  } catch { shareList.value = [] }
}
async function createShare() {
  sharing.value = true
  try {
    await api.createShare(shareLabel.value.trim(), Number(shareTTL.value))
    shareLabel.value = ''
    await loadShares()
    say('分享链接已生成', true)
  } catch (e) {
    say('生成失败：' + e.message, false)
  } finally {
    sharing.value = false
  }
}
async function copyShare(token) {
  const url = shareLink(token)
  try {
    await navigator.clipboard.writeText(url)
    say('已复制到剪贴板', true)
  } catch {
    window.prompt('复制下面的链接：', url)
  }
}
async function revokeShare(sh) {
  if (!window.confirm(`撤销「${sh.label || '未命名分享'}」？该链接将立即失效。`)) return
  try {
    await api.revokeShare(sh.token)
    await loadShares()
    say('已撤销', true)
  } catch (e) {
    say('撤销失败：' + e.message, false)
  }
}

const changeStats = ref({})
const pruning = ref(false)
// 回收策略（服务端 settings，可跨端配置；保留期下限 7 天由服务端兜底）
const retainDays = ref(90)
const autoPrune = ref(false)
const pruneHour = ref(4)
async function loadPrunePolicy() {
  retainDays.value = Number(await getServerSetting('oplog.retainDays', '90')) || 90
  autoPrune.value = (await getServerSetting('oplog.autoPrune', '0')) === '1'
  pruneHour.value = Number(await getServerSetting('oplog.pruneHour', '4')) || 0
}
async function savePrunePolicy() {
  await setServerSetting('oplog.retainDays', String(Math.max(7, retainDays.value | 0)))
  await setServerSetting('oplog.autoPrune', autoPrune.value ? '1' : '0')
  await setServerSetting('oplog.pruneHour', String(pruneHour.value | 0))
  await loadChangeStats()
  say('回收策略已保存', true)
}
// 书签导入：先选文件（不自动上传），确认后再执行导入/预览，避免误传大文件
const importInput = ref(null)
const importFile = ref(null)
const importing = ref(false)
const importResult = ref('')
function pickImportFile() { importInput.value?.click() }
function onImportPicked(e) {
  importFile.value = e.target.files?.[0] || null
  importResult.value = importFile.value ? `已选择：${importFile.value.name}` : ''
}
async function doImport(dryRun) {
  if (!importFile.value) { say('请先选择书签文件', false); return }
  importing.value = true
  importResult.value = dryRun ? '正在解析…' : '正在导入…'
  try {
    const r = await api.importBookmarks(importFile.value, dryRun)
    const parts = []
    if (dryRun) parts.push(`可导入 ${r.total} 条`)
    else parts.push(`导入 ${r.imported} 条`)
    if (r.skipped) parts.push(`跳过重复 ${r.skipped} 条`)
    if (r.groupsNew) parts.push(`新建分类 ${r.groupsNew} 个`)
    if (r.truncated) parts.push('超过 2000 条已截断')
    if (r.notes?.length) parts.push(r.notes.join('；'))
    importResult.value = parts.join(' · ')
    say(dryRun ? '解析完成（未写入）' : `导入完成：新增 ${r.imported} 条`, true)
    if (!dryRun) {
      importFile.value = null
      if (importInput.value) importInput.value.value = ''
      emit('changed')
    }
  } catch (e) {
    importResult.value = '失败：' + e.message
    say('导入失败：' + e.message, false)
  } finally {
    importing.value = false
  }
}
async function loadChangeStats() {
  try {
    changeStats.value = await api.changesStats()
  } catch { changeStats.value = {} }
}
async function pruneChanges() {
  if (!window.confirm(`清理 ${changeStats.value.prunable} 条历史变更记录？（仅限已超过保留期且所有活跃设备都同步过的部分）`)) return
  pruning.value = true
  try {
    const r = await api.pruneChanges()
    await loadChangeStats()
    say(`已清理 ${r.deleted} 条历史变更记录`, true)
  } catch (e) {
    say('清理失败：' + e.message, false)
  } finally {
    pruning.value = false
  }
}

// ---- 设备管理（P2-1） ----
async function loadDevices() {
  try {
    const d = await api.devices()
    devices.value = d.devices || []
  } catch { devices.value = [] }
}
async function revokeDevice(dev) {
  if (!window.confirm(`吊销设备「${dev.name || dev.device_id.slice(0, 8)}」？该设备需重新授权/配对后才能同步。`)) return
  try {
    await api.revokeDevice(dev.device_id)
    await loadDevices()
    say('设备已吊销', true)
  } catch (e) {
    say('吊销失败：' + e.message, false)
  }
}
function deviceSeen(iso) {
  if (!iso) return '—'
  try { return new Date(iso).toLocaleString() } catch { return iso }
}
</script>

<template>
  <div class="settings-mask">
    <div class="settings-page kg-controls">
      <aside class="sp-side">
        <div class="sp-brand">
          <span class="sp-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="17" height="17">
              <rect x="6" y="4" width="12" height="12.6" rx="2.8" fill="none" stroke="currentColor" stroke-width="1.7" />
              <rect x="7.5" y="6.4" width="9" height="4.4" rx="1.4" fill="currentColor" />
              <circle cx="9.2" cy="14" r="1.3" fill="currentColor" />
              <circle cx="14.8" cy="14" r="1.3" fill="currentColor" />
              <circle cx="9.2" cy="18.7" r="1.9" fill="currentColor" />
              <circle cx="14.8" cy="18.7" r="1.9" fill="currentColor" />
              <path d="M4.6 21.2h6.2M13.2 21.2h6.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
            </svg>
          </span>
          <span class="sp-brand-text">
            <span class="sp-kicker">CONFIG CONSOLE</span>
            <span class="sp-brand-name">设置中心</span>
          </span>
        </div>
        <button
          v-for="t in tabs" :key="t.id"
          class="sp-tab" :class="{ active: tab === t.id }"
          @click="tab = t.id"
        >
          <span>{{ t.icon }}</span><span>{{ t.name }}</span>
        </button>
        <button class="sp-close" @click="emit('close')">← 返回主页</button>
      </aside>

      <main class="sp-main">
        <header class="sp-head">
          <div class="sp-head-main">
            <span class="sp-head-kicker">SETTINGS · {{ serverVersion ? 'v' + serverVersion : 'NAS' }}</span>
            <h1>设置中心</h1>
          </div>
          <span class="sp-head-note">改动即时保存 · 跨端同步</span>
        </header>

        <!-- 常规 -->
        <section v-show="tab === 'general'">
          <div class="sec-head"><span class="sec-kicker">GENERAL</span><h2>常规</h2></div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">默认搜索引擎</div>
              <div class="row-desc">新标签搜索框与地址栏使用的引擎</div>
            </div>
            <select v-model="engine" class="sp-select" @change="saveEngine">
              <option v-for="(n, k) in engines" :key="k" :value="k">{{ n }}</option>
            </select>
          </div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">启动分类</div>
              <div class="row-desc">打开主页时默认展示的分类</div>
            </div>
            <select v-model="startupGroup" class="sp-select" @change="saveStartupGroup">
              <option value="__all__">全部</option>
              <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.icon }} {{ g.name }}</option>
            </select>
          </div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">网络环境</div>
              <div class="row-desc">条目同时填了内网/外网地址时按此选择；「自动」按当前网络环境选（内网开内网地址、外网开外网地址），只有一个地址的条目不检测</div>
            </div>
            <select v-model="netMode" class="sp-select" @change="saveNetMode">
              <option value="auto">自动（探测）</option>
              <option value="lan">内网优先</option>
              <option value="wan">外网优先</option>
            </select>
          </div>
        </section>

        <!-- 分类：分类管理的独立页（与插件端同名同图标同序） -->
        <section v-show="tab === 'groups'">
          <div class="sec-head"><span class="sec-kicker">GROUPS</span><h2>分类</h2></div>
          <div class="row col">
            <div class="row-info">
              <div class="row-name">分类列表</div>
              <div class="row-desc">与左侧分类栏、条目编辑弹窗完全同步；删除分类后它下面的条目会自动移到「默认」分类</div>
            </div>
            <div class="dev-list">
              <div v-for="g in groups" :key="g.id" class="dev-row">
                <span class="dev-name">{{ g.icon || '📁' }} {{ g.name }}</span>
                <button class="mini-btn" @click="renameGroup(g)">重命名</button>
                <button class="mini-btn" @click="reiconGroup(g)">换图标</button>
                <button class="mini-btn" @click="removeGroup(g)">删除</button>
              </div>
              <div v-if="!groups.length" class="dim">还没有分类，先新建一个</div>
            </div>
            <div class="mem-add">
              <input
                v-model="newGroupName"
                class="sp-input"
                type="text"
                placeholder="新分类名称"
                @keyup.enter="addGroup"
              />
              <button class="btn" @click="addGroup">新建分类</button>
            </div>
          </div>
        </section>

        <!-- 外观 -->
        <section v-show="tab === 'appearance'">
          <div class="sec-head"><span class="sec-kicker">APPEARANCE</span><h2>外观</h2></div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">主题模式</div>
              <div class="row-desc">跟随系统 / 强制浅色 / 强制深色（每浏览器生效）</div>
            </div>
            <div class="seg">
              <button v-for="m in [{id:'auto',n:'跟随系统'},{id:'light',n:'浅色'},{id:'dark',n:'深色'}]"
                :key="m.id" class="seg-btn" :class="{ active: theme === m.id }" @click="pickTheme(m.id)">
                {{ m.n }}
              </button>
            </div>
          </div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">站点图标自动获取</div>
              <div class="row-desc">
                未填图标的条目由 NAS 抓取站点 favicon 并缓存（同一站点只抓一次，所有端共用）；
                抓不到或站点无图标时回退首字母色块。关闭后完全不使用外网请求。
              </div>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="autoIcons" @change="saveAutoIcons" />
              <span class="slider"></span>
            </label>
          </div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">底部容器 Dock</div>
              <div class="row-desc">
                页面底部居中的容器快捷栏，点击直达容器地址（最多 12 个，无地址的容器不显示）。
              </div>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="dockEnabled" @change="saveDockEnabled" />
              <span class="slider"></span>
            </label>
          </div>
          <div class="row col">
            <div class="row-info">
              <div class="row-name">壁纸</div>
              <div class="row-desc">预设渐变或自定义图片地址（跨端同步；不填恢复默认）</div>
            </div>
            <div class="wp-grid">
              <button v-for="(name, k) in WALLPAPER_PRESETS" :key="k" class="wp-chip"
                :class="['wp-' + k, { active: wallpaper && wallpaper.type === 'preset' && wallpaper.value === k }]"
                :title="name" @click="setWallpaper({ type: 'preset', value: k })"></button>
            </div>
            <div class="mem-add">
              <input v-model="wallpaperUrl" class="sp-input" type="text" placeholder="自定义图片 URL（https://...）" />
              <button class="btn" @click="applyWallpaperUrl">应用</button>
              <button class="btn" @click="clearWallpaper">恢复默认</button>
            </div>
          </div>
        </section>

        <!-- 组件 -->
        <section v-show="tab === 'widgets'">
          <div class="sec-head"><span class="sec-kicker">WIDGETS</span><h2>组件</h2></div>

          <div class="row col">
            <div class="row-info">
              <div class="row-name">纪念日</div>
              <div class="row-desc">周年计数用 YYYY-MM-DD；节日倒数用 MM-DD。展示最近的一条。</div>
            </div>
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
              <button class="btn primary" @click="addMemorial">添加</button>
            </div>
          </div>

          <div class="row">
            <div class="row-info">
              <div class="row-name">天气</div>
              <div class="row-desc">NAS 侧代理公开天气源（wttr.in，30 分钟缓存），无需 API Key</div>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="weatherEnabled" @change="saveWeather" />
              <span class="slider"></span>
            </label>
          </div>
          <div class="row" v-if="weatherEnabled">
            <div class="row-info">
              <div class="row-name">城市</div>
              <div class="row-desc">支持中文城市名（如：北京/上海/深圳）</div>
            </div>
            <input v-model="weatherCity" class="sp-input" type="text" placeholder="北京" @change="saveWeather" />
          </div>
        </section>

        <!-- 搜索 -->
        <section v-show="tab === 'search'">
          <div class="sec-head"><span class="sec-kicker">SEARCH</span><h2>搜索</h2></div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">默认搜索引擎</div>
              <div class="row-desc">新标签搜索框默认使用的引擎</div>
            </div>
            <select v-model="engine" class="sp-select" @change="saveEngine">
              <option v-for="(n, k) in allEngines()" :key="k" :value="k">{{ n }}</option>
            </select>
          </div>
          <div class="row col">
            <div class="row-info">
              <div class="row-name">自定义搜索引擎</div>
              <div class="row-desc">地址中的 %s 为搜索词占位符，例如 https://x.com/search?q=%s</div>
            </div>
            <div class="eng-list">
              <div v-for="e in customEngines" :key="e.id" class="eng-row">
                <span class="eng-name">{{ e.name }}</span>
                <span class="eng-url">{{ e.url }}</span>
                <button class="mini-btn" @click="removeEngine(e.id)">删除</button>
              </div>
              <div v-if="!customEngines.length" class="dim">只有内置三引擎，添加一个自定义的吧</div>
            </div>
            <div class="mem-add">
              <input v-model="newEngine.name" class="sp-input" type="text" placeholder="名称（如：GitHub）" />
              <input v-model="newEngine.url" class="sp-input" type="text" placeholder="https://github.com/search?q=%s" />
              <button class="btn primary" @click="addEngine">添加</button>
            </div>
          </div>
        </section>

        <!-- 设备 -->
        <section v-show="tab === 'devices'">
          <div class="sec-head"><span class="sec-kicker">DEVICES</span><h2>设备</h2></div>

          <!-- 插件直连端口的监听范围（飞牛应用中心 2026-12-20 审核整改） -->
          <div class="row">
            <div class="row-info">
              <div class="row-name">插件直连端口监听范围</div>
              <div class="row-desc">
                浏览器插件通过 <code>{{ deviceListenInfo.port || '39232' }}</code> 端口直连 NAS 同步数据。
                默认只监听本机与局域网私网地址，<b>不监听公网 IPv6</b>；NAS 网页端走统一网关，不受此设置影响。
                <span v-if="deviceListenInfo.addrs && deviceListenInfo.addrs.length">
                  当前监听：<code>{{ deviceListenInfo.addrs.join(' , ') }}</code>。
                </span>
                <span v-if="deviceListenInfo.forced_off">当前部署配置（DEVICE_PORT=0）已关闭设备直连端口。</span>
              </div>
            </div>
            <select v-model="deviceListen" class="sp-select" :disabled="deviceListenInfo.forced_off" @change="saveDeviceListen">
              <option value="lan">仅本机与局域网（推荐）</option>
              <option value="all">全部地址（含公网 IPv6）</option>
              <option value="off">关闭设备直连（仅网页端）</option>
            </select>
          </div>
          <div class="row col" v-if="deviceListen === 'all'">
            <div class="row-info">
              <div class="row-name">⚠️ 已开启全部地址监听</div>
              <div class="row-desc">
                设备直连端口将监听所有地址（含公网 IPv6），任何能访问该端口的人都能向它发起请求。
                接口本身仍要求设备令牌，但公网暴露的端口会被持续扫描；请确认 NAS 未把该端口映射/放行到公网。
                仅当确有跨网络直连需求时才保持开启，否则请改回「仅本机与局域网」。
              </div>
            </div>
          </div>

          <div class="row col">
            <div class="row-info">
              <div class="row-name">已授权设备</div>
              <div class="row-desc">浏览器插件等设备经账号授权/配对码接入；吊销后令牌立即失效</div>
            </div>
            <div class="dev-list">
              <div v-for="d in devices" :key="d.device_id" class="dev-row">
                <span class="dev-name">{{ d.name || '未命名设备' }}
                  <span v-if="d.current" class="dev-cur">本机</span>
                </span>
                <span class="dev-meta">{{ d.device_id.slice(0, 12) }}… · {{ deviceSeen(d.last_seen) }}</span>
                <button class="mini-btn" :disabled="d.current" @click="revokeDevice(d)">吊销</button>
              </div>
              <div v-if="!devices.length" class="dim">暂无其他设备</div>
            </div>
            <button class="btn" @click="loadDevices">刷新列表</button>
          </div>

          <!-- 多用户归属总览（2.7）：家庭成员各登录各的飞牛账号 = 各一套导航 -->
          <div class="row col">
            <div class="row-info">
              <div class="row-name">数据归属{{ isAdmin ? '（全部用户）' : '' }}</div>
              <div class="row-desc">
                家庭成员各自登录自己的飞牛账号即各有一套导航，互不干扰；浏览器插件用同一个账号授权即可与网页互通。
                这里只显示**统计**，不提供跨用户查看/修改内容的能力——数据归属是同步模型的底线。
              </div>
            </div>
            <div class="dev-list">
              <div v-for="o in owners" :key="o.owner" class="dev-row">
                <span class="dev-name">{{ o.username || o.owner }}
                  <span v-if="o.isSelf" class="dev-cur">本机账号</span>
                </span>
                <span class="dev-meta">{{ o.items }} 条导航 · {{ o.devices }} 台设备 · {{ o.shares }} 条分享</span>
              </div>
              <div v-if="!owners.length" class="dim">暂无数据</div>
            </div>
            <button class="btn" @click="loadOwners">刷新</button>
          </div>

          <!-- 访客只读分享（P2-6）：令牌即凭证，可设有效期、可随时撤销 -->
          <div class="row col">
            <div class="row-info">
              <div class="row-name">只读分享链接</div>
              <div class="row-desc">
                生成一条只读链接，发给家人/同事在任意浏览器打开即可查看导航（不能编辑、不含你的账号信息）。
                令牌 256 位随机、不可枚举；到期或撤销后立即失效。⚠️ 链接本身就是凭证，请只发给可信的人。
              </div>
            </div>
            <div class="mem-add">
              <input v-model="shareLabel" class="sp-input" type="text" placeholder="备注（可选，如：给爸妈）" />
              <select v-model="shareTTL" class="sp-select">
                <option :value="1">1 天</option>
                <option :value="7">7 天</option>
                <option :value="30">30 天</option>
                <option :value="365">1 年</option>
                <option :value="0">永久</option>
              </select>
              <button class="btn primary" :disabled="sharing" @click="createShare">{{ sharing ? '生成中…' : '生成链接' }}</button>
            </div>
            <div v-if="shareList.length" class="dev-list">
              <div v-for="sh in shareList" :key="sh.token" class="dev-row">
                <span class="dev-name">
                  {{ sh.label || '未命名分享' }}
                  <span v-if="sh.revoked" class="dev-cur">已撤销</span>
                  <span v-else-if="sh.expired" class="dev-cur">已过期</span>
                </span>
                <span class="dev-meta">{{ shareLink(sh.token) }}</span>
                <button class="mini-btn" @click="copyShare(sh.token)">复制</button>
                <button v-if="!sh.revoked" class="mini-btn" @click="revokeShare(sh)">撤销</button>
              </div>
            </div>
          </div>

          <!-- 书签导入：从 Chrome/Edge 导出的 .html 或 WeTab 等 .json 一次导入，文件夹自动并入分类 -->
          <div class="row col">
            <div class="row-info">
              <div class="row-name">书签导入</div>
              <div class="row-desc">
                支持 Chrome/Edge/Firefox 导出的书签 HTML（<code>书签管理器 → 导出书签</code>）与 WeTab 等导出的 JSON。
                文件夹会并入分类；按网址判重，重复导入不会产生第二份。导入后各端点「同步刷新」即可看到。
              </div>
            </div>
            <div class="mem-add">
              <input ref="importInput" class="sp-input" type="file" accept=".html,.htm,.json,text/html,application/json" @change="onImportPicked" />
              <button class="btn" :disabled="importing" @click="pickImportFile">{{ importing ? '导入中…' : '选择文件' }}</button>
              <button class="btn" :disabled="importing || !importFile" @click="doImport(false)">导入</button>
              <button class="btn" :disabled="importing || !importFile" @click="doImport(true)">仅预览</button>
            </div>
            <div v-if="importResult" class="dim">{{ importResult }}</div>
          </div>

          <!-- 存储与同步：变更历史（op_log）会随使用增长，手工清理可控 -->
          <div class="row col">
            <div class="row-info">
              <div class="row-name">变更历史记录</div>
              <div class="row-desc">
                每次增删改都会留下一条历史，供其他设备按游标增量同步。
                共 {{ changeStats.total ?? '—' }} 条{{ changeStats.prunable ? `，其中 ${changeStats.prunable} 条可清理` : '' }}。
                清理只删「已超过 {{ changeStats.retainDays || 90 }} 天」且「所有活跃设备都已同步过」的记录——
                这样离线设备回来也不会把删掉的条目复活。
              </div>
            </div>
            <div v-if="changeStats.activeDevices === 0" class="dim">
              暂无可依据的活跃设备（最近 7 天内无设备同步），为安全起见不提供清理。
            </div>
            <div class="mem-add">
              <label class="sp-label">保留天数</label>
              <input v-model.number="retainDays" class="sp-input num" type="number" min="7" max="3650" />
              <label class="switch">
                <input type="checkbox" v-model="autoPrune" />
                <span class="slider"></span>
              </label>
              <span class="dim">每日定时自动清理</span>
              <select v-model.number="pruneHour" class="sp-select" :disabled="!autoPrune">
                <option v-for="h in 24" :key="h" :value="h - 1">{{ String(h - 1).padStart(2, '0') }}:00</option>
              </select>
            </div>
            <div class="dim">
              ⚠️ 自动清理默认关闭。开启后每天 {{ String(pruneHour).padStart(2, '0') }}:00 清理超过
              {{ Math.max(7, retainDays | 0) }} 天、且所有活跃设备都已同步过的历史记录；不可撤销。
            </div>
            <div class="row-btns">
              <button class="btn" @click="loadChangeStats">刷新统计</button>
              <button
                class="btn danger"
                :disabled="pruning || !changeStats.prunable"
                @click="pruneChanges"
              >{{ pruning ? '清理中…' : '清理可回收的历史' }}</button>
              <button class="btn" @click="savePrunePolicy">保存回收策略</button>
            </div>
          </div>
        </section>

        <!-- 关于 -->
        <section v-show="tab === 'about'">
          <div class="sec-head"><span class="sec-kicker">ABOUT</span><h2>关于</h2></div>
          <div class="row"><div class="row-info"><div class="row-name">KwinkGuide <span class="ver">v{{ serverVersion || '…' }}</span></div>
            <div class="row-desc">个人导航 · NAS 权威副本 · 多端增量同步。自托管于你的飞牛 NAS，数据不出家门。</div></div></div>
          <div class="row">
            <div class="row-info">
              <div class="row-name">当前账号</div>
              <div class="row-desc">数据归属：<b>{{ whoami.username || whoami.uid || '本地模式' }}</b>。家庭成员各登录各的飞牛账号，即各自一套导航、互不干扰；浏览器插件用同一个飞牛账号授权，数据与网页互通。</div>
            </div>
          </div>
          <div class="row"><div class="row-info"><div class="row-name">项目地址</div>
            <div class="row-desc"><a href="https://gitee.com/cool_fashion_palace_2514978304/kwink-guide" target="_blank" rel="noopener">gitee.com/cool_fashion_palace_2514978304/kwink-guide</a></div></div></div>
          <div class="row"><div class="row-info"><div class="row-name">设计说明</div>
            <div class="row-desc">界面与功能为独立实现，参考了主流导航产品的产品形态，未使用其任何素材、代码或商标。</div></div></div>
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped>
/* 设置中心（管理界面）—— HUD 控制台风格（2026-12-14 重做布局与观感）
 * 左：玻璃竖栏导航（分组 + 返回）；右：分节卡片（同一时间只显示一节）。
 * 控件规格仍走 shared/controls.css（.kg-controls），这里只管版面与导航。
 * 只改样式与版式，设置读写、校验与提示逻辑一行未动。 */

.settings-mask {
  position: fixed; inset: 0; z-index: 70;
  overflow: auto;
  background: var(--bg-grad) fixed;
}
.settings-page {
  display: flex; align-items: stretch;
  min-height: 100%;
  max-width: 1180px; margin: 0 auto;
}

/* ── 左侧导航 ─────────────────────────────────────────────────── */
.sp-side {
  width: 224px; flex-shrink: 0;
  position: sticky; top: 0; height: 100vh;
  display: flex; flex-direction: column; gap: 2px;
  padding: 16px 12px;
  background: var(--glass-bg);
  border-right: 1px solid var(--glass-border);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
.sp-brand {
  display: flex; align-items: center; gap: 10px;
  padding: 4px 8px 14px; margin-bottom: 8px;
  border-bottom: 1px solid var(--kg-hairline-soft, var(--divider));
}
.sp-logo {
  width: 32px; height: 32px; flex-shrink: 0; border-radius: 10px;
  background: var(--accent); color: var(--on-accent);
  display: flex; align-items: center; justify-content: center;
  box-shadow: inset 0 1px 0 var(--kg-inset, transparent), 0 8px 18px var(--accent-weak);
}
.sp-brand-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
.sp-kicker {
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 8.5px; letter-spacing: .2em; text-transform: uppercase;
  color: var(--text-dim);
}
.sp-brand-name { font-size: 14px; font-weight: 700; letter-spacing: .01em; }

.sp-tab {
  display: flex; align-items: center; gap: 10px;
  position: relative;
  padding: 10px 12px; border-radius: 9px;
  font-size: 13.5px; color: var(--text); text-align: left;
  transition: background .15s, color .15s;
}
.sp-tab:hover { background: var(--kg-plate-strong, var(--accent-weak)); }
.sp-tab.active {
  background: var(--accent-weak); color: var(--accent); font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--kg-accent-line, var(--accent-weak));
}
.sp-tab.active::before {
  content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%);
  width: 3px; height: 16px; border-radius: 0 3px 3px 0; background: var(--accent);
}
.sp-close {
  margin-top: auto; height: 36px;
  padding: 0 12px; border-radius: 9px;
  font-size: var(--fs-label); color: var(--text-dim);
  background: var(--kg-plate, var(--input-bg));
  border: 1px solid var(--kg-hairline, var(--border));
  transition: color .15s, border-color .15s;
}
.sp-close:hover { color: var(--accent); border-color: var(--accent); }

/* ── 右侧内容：页头 + 分节卡片 ─────────────────────────────────── */
.sp-main { flex: 1; min-width: 0; max-width: 920px; padding: 26px 32px 72px; }
.sp-head {
  display: flex; align-items: flex-end; justify-content: space-between; gap: var(--sp-4);
  padding-bottom: 14px; margin-bottom: var(--sp-4);
  border-bottom: 1px solid var(--kg-hairline-soft, var(--divider));
}
.sp-head-main { min-width: 0; }
.sp-head-kicker {
  display: block; margin-bottom: 4px;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 9.5px; letter-spacing: .2em; text-transform: uppercase;
  color: var(--text-dim);
}
.sp-head h1 { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: .01em; }
.sp-head-note {
  flex-shrink: 0; white-space: nowrap;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10px; letter-spacing: .04em; color: var(--text-dim);
}

section {
  padding: var(--sp-4) var(--sp-5) var(--sp-5);
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-card);
  box-shadow: var(--card-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
.sec-head { display: flex; flex-direction: column; gap: 3px; margin-bottom: var(--sp-3); }
.sec-kicker {
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 9px; letter-spacing: .2em; text-transform: uppercase;
  color: var(--text-dim);
}
section h2 {
  display: flex; align-items: center; gap: var(--sp-2);
  margin: 0; font-size: 17px; font-weight: 650;
}
section h2::before {
  content: ''; width: 3px; height: 15px; border-radius: 2px; background: var(--accent);
}

/* 行、输入框、开关、按钮的规格统一由 shared/controls.css 提供 */

.ver {
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 11px; font-weight: 600; color: var(--accent);
  background: var(--accent-weak); border-radius: 6px; padding: 2px 8px; margin-left: 6px;
  font-variant-numeric: tabular-nums;
}

/* 分段选择器（主题模式） */
.seg { display: flex; background: var(--input-bg); border-radius: var(--radius-control); padding: 3px; gap: 2px; }
.seg-btn {
  padding: 7px 14px; border-radius: 7px; font-size: 13px; color: var(--text-dim);
  transition: background .15s, color .15s;
}
.seg-btn:hover { color: var(--text); }
.seg-btn.active { background: var(--accent); color: var(--on-accent); font-weight: 600; }

/* 列表行（纪念日 / 引擎 / 设备 / 分享） */
.mem-list, .eng-list, .dev-list { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
.dev-list { width: 100%; }
.mem-row, .eng-row, .dev-row {
  display: flex; align-items: center; gap: 12px; font-size: 13.5px;
  background: var(--input-bg); border-radius: var(--radius-control); padding: 8px 12px;
  border: 1px solid var(--kg-hairline-soft, transparent);
}
.mem-date { flex: 1; color: var(--text-dim); font-size: 12px; text-align: right; }
.eng-name { font-weight: 600; flex-shrink: 0; }
.eng-url {
  flex: 1; color: var(--text-dim); font-size: 12px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: right;
}
.dev-name { font-weight: 600; flex-shrink: 0; }
.dev-cur {
  font-size: 10.5px; background: var(--accent-weak); color: var(--accent);
  border-radius: 6px; padding: 1px 6px; margin-left: 6px; font-weight: 400;
}
.dev-meta { flex: 1; color: var(--text-dim); font-size: 12px; text-align: right; }
.mem-add { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.mem-add .sp-input { flex: 1; }
.mini-btn { font-size: 12px; color: var(--danger); }
.mini-btn:disabled { color: var(--text-dim); cursor: not-allowed; }
.dim { color: var(--text-dim); font-size: 12.5px; }

/* 壁纸缩略图：色值一律走 class（shared/theme.css 的 .wp-*） */
.wp-grid { display: flex; flex-wrap: wrap; gap: 10px; margin: 10px 0; }
.wp-chip {
  width: 64px; height: 40px; border-radius: var(--radius-control); cursor: pointer;
  border: 2px solid transparent;
  box-shadow: inset 0 0 0 1px var(--border);
  transition: border-color .15s, transform .15s;
}
.wp-chip:hover { transform: translateY(-1px); }
.wp-chip.active { border-color: var(--accent); }

a { color: var(--accent); }

/* 响应式：窄屏侧栏横向化，内容占满 */
@media (max-width: 760px) {
  .settings-page { flex-direction: column; }
  .sp-side {
    width: 100%; height: auto; position: static;
    flex-direction: row; align-items: center; gap: 4px;
    overflow-x: auto; padding: 10px;
  }
  .sp-brand { padding: 0 10px 0 4px; margin-bottom: 0; border-bottom: 0; white-space: nowrap; }
  .sp-tab { white-space: nowrap; }
  .sp-tab.active::before { display: none; }
  .sp-close { margin-top: 0; margin-left: auto; white-space: nowrap; }
  .sp-main { max-width: none; padding: 18px 16px 48px; }
  .sp-head { flex-direction: column; align-items: flex-start; gap: 4px; }
  .sp-head-note { white-space: normal; }
  .row { flex-direction: column; align-items: flex-start; gap: 8px; }
  .kg-controls .row { align-items: stretch; } /* 窄屏控件占满整行，避免被压成一条 */
  section { padding: var(--sp-3) var(--sp-4) var(--sp-4); }
}
</style>
