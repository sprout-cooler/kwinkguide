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
  newsEnabled: Boolean,
  newsSource: String,
})

const serverVersion = ref('')
const devices = ref([])
const whoami = ref({})
const WALLPAPER_PRESETS = {
  sky: 'linear-gradient(160deg, #eaf1fb 0%, #e3ebf6 55%, #dfe9f5 100%)',
  dawn: 'linear-gradient(160deg, #fdeee0 0%, #f9dfd3 100%)',
  mint: 'linear-gradient(160deg, #e0f2ec 0%, #d3e9dd 100%)',
  violet: 'linear-gradient(160deg, #ece9f7 0%, #ddd7f0 100%)',
  sakura: 'linear-gradient(160deg, #fbe9ee 0%, #f5dbe4 100%)',
  midnight: 'linear-gradient(160deg, #131c2b 0%, #0d1420 100%)',
}
const wallpaper = ref(null)
const wallpaperUrl = ref('')
// 站点图标自动获取（跨端同步；关闭 = 不产生任何外网请求）
const autoIcons = ref(true)
async function saveAutoIcons() {
  await setServerSetting('icons.auto', autoIcons.value ? '1' : '0')
  say(autoIcons.value ? '已开启站点图标自动获取' : '已关闭，仅使用已填图标', true)
  emit('changed')
}

const tab = ref('general')
const tabs = [
  { id: 'general', name: '常规', icon: '⚙️' },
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

const memorials = ref([])
const newsEnabled = ref(props.newsEnabled)
const newsSource = ref(props.newsSource || 'sina')
const weatherEnabled = ref(false)
const weatherCity = ref('北京')

const engines = ref({ bing: '必应', baidu: '百度', google: '谷歌' })
const customEngines = ref([]) // [{id,name,url}] url 含 %s 占位
const newEngine = ref({ name: '', url: '' })
const newsSources = { sina: '新浪滚动新闻', '36kr': '36氪快讯' }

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
  newsEnabled.value = (await getServerSetting('news.enabled', props.newsEnabled ? '1' : '0')) === '1'
  newsSource.value = await getServerSetting('news.source', props.newsSource || 'sina')
  weatherEnabled.value = (await getServerSetting('weather.enabled', '0')) === '1'
  weatherCity.value = await getServerSetting('weather.city', '北京')
  autoIcons.value = (await getServerSetting('icons.auto', '1')) === '1'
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

async function saveNews() {
  await setServerSetting('news.enabled', newsEnabled.value ? '1' : '0')
  await setServerSetting('news.source', newsSource.value)
  emit('changed')
  say('资讯组件设置已保存')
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
    <div class="settings-page">
      <aside class="sp-side">
        <div class="sp-brand">
          <span class="sp-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="17" height="17">
              <rect x="6" y="4" width="12" height="12.6" rx="2.8" fill="none" stroke="#fff" stroke-width="1.7" />
              <rect x="7.5" y="6.4" width="9" height="4.4" rx="1.4" fill="#fff" />
              <circle cx="9.2" cy="14" r="1.3" fill="#fff" />
              <circle cx="14.8" cy="14" r="1.3" fill="#fff" />
              <circle cx="9.2" cy="18.7" r="1.9" fill="#fff" />
              <circle cx="14.8" cy="18.7" r="1.9" fill="#fff" />
              <path d="M4.6 21.2h6.2M13.2 21.2h6.2" stroke="#fff" stroke-width="1.7" stroke-linecap="round" />
            </svg>
          </span>
          设置中心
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
        <!-- 常规 -->
        <section v-show="tab === 'general'">
          <h2>常规</h2>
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
              <div class="row-desc">条目同时填了内网/外网地址时按此选择；「自动」会探测内网可达性（1.5 秒超时）</div>
            </div>
            <select v-model="netMode" class="sp-select" @change="saveNetMode">
              <option value="auto">自动（探测）</option>
              <option value="lan">内网优先</option>
              <option value="wan">外网优先</option>
            </select>
          </div>
        </section>

        <!-- 外观 -->
        <section v-show="tab === 'appearance'">
          <h2>外观</h2>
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
          <div class="row col">
            <div class="row-info">
              <div class="row-name">壁纸</div>
              <div class="row-desc">预设渐变或自定义图片地址（跨端同步；不填恢复默认）</div>
            </div>
            <div class="wp-grid">
              <button v-for="(css, k) in WALLPAPER_PRESETS" :key="k" class="wp-chip"
                :style="{ background: css }"
                :class="{ active: wallpaper && wallpaper.type === 'preset' && wallpaper.value === k }"
                :title="k" @click="setWallpaper({ type: 'preset', value: k })"></button>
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
          <h2>组件</h2>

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
              <div class="row-name">今日资讯</div>
              <div class="row-desc">服务端定时抓取公开 RSS（30 分钟缓存），展示 6 条要闻</div>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="newsEnabled" @change="saveNews" />
              <span class="slider"></span>
            </label>
          </div>
          <div class="row" v-if="newsEnabled">
            <div class="row-info">
              <div class="row-name">资讯来源</div>
              <div class="row-desc">公开 RSS 源，后续可扩展</div>
            </div>
            <select v-model="newsSource" class="sp-select" @change="saveNews">
              <option v-for="(n, k) in newsSources" :key="k" :value="k">{{ n }}</option>
            </select>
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
          <h2>搜索</h2>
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
          <h2>设备</h2>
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
          <h2>关于</h2>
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
.settings-mask { position: fixed; inset: 0; z-index: 70; background: var(--bg-grad) fixed; overflow: auto; }
.settings-page { display: flex; min-height: 100%; }
.sp-side {
  width: 200px; flex-shrink: 0;
  background: var(--card); border-right: 1px solid var(--border);
  padding: 18px 10px;
  display: flex; flex-direction: column; gap: 4px;
  position: sticky; top: 0; height: 100vh;
}
.sp-brand { display: flex; align-items: center; gap: 8px; font-weight: 700; padding: 4px 10px 14px; }
.sp-logo { width: 28px; height: 28px; border-radius: 8px; background: linear-gradient(135deg, #3d7bff, #7a5cff);
  color: #fff; display: flex; align-items: center; justify-content: center; font-size: 14px; }
.sp-tab { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 10px;
  font-size: 13.5px; color: var(--text); text-align: left; }
.sp-tab:hover { background: var(--accent-weak); }
.sp-tab.active { background: var(--accent-weak); color: var(--accent); font-weight: 600; }
.sp-close { margin-top: auto; padding: 9px 12px; border-radius: 10px; font-size: 12.5px;
  color: var(--text-dim); border: 1px solid var(--border); }
.sp-close:hover { color: var(--accent); border-color: var(--accent); }

.sp-main { flex: 1; padding: 30px 40px; max-width: 860px; }
.sp-main h2 { font-size: 18px; margin-bottom: 16px; }
.row {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 14px 0; border-bottom: 1px solid var(--row-border);
}
.row.col { flex-direction: column; align-items: stretch; }
.row-info { flex: 1; }
.row-name { font-size: 14px; font-weight: 600; }
.ver {
  font-size: 11.5px; font-weight: 600; color: var(--accent);
  background: var(--accent-weak); border-radius: 6px; padding: 2px 8px; margin-left: 6px;
  font-variant-numeric: tabular-nums;
}
.row-desc { font-size: 12px; color: var(--text-dim); margin-top: 3px; line-height: 1.6; }
.sp-select { padding: 8px 12px; border-radius: 10px; border: 1px solid var(--input-border);
  background: var(--input-bg); color: var(--text); outline: none; }
.sp-input { padding: 8px 10px; border-radius: 10px; border: 1px solid var(--input-border);
  background: var(--input-bg); color: var(--text); outline: none; font-size: 13px; }
.sp-input.icon { width: 52px; text-align: center; }
.seg { display: flex; background: var(--input-bg); border-radius: 10px; padding: 3px; gap: 2px; }
.seg-btn { padding: 7px 14px; border-radius: 8px; font-size: 13px; color: var(--text-dim); }
.seg-btn.active { background: var(--accent); color: #fff; }
.mem-list { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
.mem-row { display: flex; align-items: center; gap: 12px; font-size: 13.5px;
  background: var(--input-bg); border-radius: 10px; padding: 8px 12px; }
.mem-date { flex: 1; color: var(--text-dim); font-size: 12px; text-align: right; }
.mini-btn { font-size: 12px; color: var(--danger); }
.mem-add { display: flex; gap: 8px; align-items: center; }
.mem-add .sp-input { flex: 1; }
.btn { padding: 8px 16px; border-radius: 10px; border: 1px solid var(--border-strong);
  background: var(--card-solid); color: var(--text); cursor: pointer; font-size: 13px; }
.btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
.btn.primary:hover { filter: brightness(1.08); }
/* 危险操作（清理历史记录）：红色描边，且未满足条件时置灰不可点 */
.btn.danger { color: var(--danger, #e5484d); border-color: var(--danger, #e5484d); background: transparent; }
.btn.danger:hover:not(:disabled) { background: var(--danger, #e5484d); color: #fff; }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.row-btns { display: flex; gap: 8px; flex-wrap: wrap; }
.sp-label { font-size: 13px; color: var(--text-dim); white-space: nowrap; }
.sp-input.num { width: 90px; }
.switch { position: relative; width: 44px; height: 24px; flex-shrink: 0; }
.switch input { opacity: 0; width: 0; height: 0; }
.slider { position: absolute; inset: 0; border-radius: 999px; background: var(--border-strong);
  transition: .2s; cursor: pointer; }
.slider::before { content: ''; position: absolute; width: 18px; height: 18px; left: 3px; top: 3px;
  border-radius: 50%; background: #fff; transition: .2s; }
.switch input:checked + .slider { background: var(--accent); }
.switch input:checked + .slider::before { transform: translateX(20px); }
.dim { color: var(--text-dim); font-size: 12.5px; }
.eng-list { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
.eng-row { display: flex; align-items: center; gap: 12px; font-size: 13.5px;
  background: var(--input-bg); border-radius: 10px; padding: 8px 12px; }
.eng-name { font-weight: 600; flex-shrink: 0; }
.eng-url { flex: 1; color: var(--text-dim); font-size: 12px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: right; }
.wp-grid { display: flex; flex-wrap: wrap; gap: 10px; margin: 10px 0; }
.wp-chip {
  width: 64px; height: 40px; border-radius: 10px; cursor: pointer;
  border: 2px solid transparent; box-shadow: inset 0 0 0 1px rgba(15,40,80,.08);
}
.wp-chip.active { border-color: var(--accent); }

/* 响应式（1.8）：窄屏设置中心侧栏横向化 */
@media (max-width: 760px) {
  .settings-page { flex-direction: column; }
  .sp-side { width: 100%; height: auto; position: static;
    flex-direction: row; align-items: center; overflow-x: auto; padding: 10px; }
  .sp-brand { padding: 0 10px 0 4px; white-space: nowrap; }
  .sp-tab { white-space: nowrap; }
  .sp-close { margin-top: 0; margin-left: auto; white-space: nowrap; }
  .sp-main { padding: 18px 16px 40px; }
  .row { flex-direction: column; align-items: flex-start; gap: 8px; }
}
.dev-list { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; width: 100%; }
.dev-row { display: flex; align-items: center; gap: 12px; font-size: 13.5px;
  background: var(--input-bg); border-radius: 10px; padding: 8px 12px; }
.dev-name { font-weight: 600; flex-shrink: 0; }
.dev-cur { font-size: 10.5px; background: var(--accent-weak); color: var(--accent);
  border-radius: 6px; padding: 1px 6px; margin-left: 6px; font-weight: 400; }
.dev-meta { flex: 1; color: var(--text-dim); font-size: 12px; text-align: right; }
.mini-btn { font-size: 12px; color: var(--danger); }
.mini-btn:disabled { color: var(--text-dim); cursor: not-allowed; }
a { color: var(--accent); }
</style>
