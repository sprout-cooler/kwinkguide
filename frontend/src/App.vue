<script setup>
// 主页：侧栏分类（滚轮切换）+ 组件行（纪念日/今日资讯）+ 导航网格 + 设置中心
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { api, ensureAuth, selfPair, clearAuth, getAuth, pushDelete, pushUpsert, apiUrl } from './api.js'
import { installWheelRouter, canScrollRoot } from './scrollPanels.js'
import { uuidV7 } from './uuid.js'
import {
  loadGroups, saveGroups, loadMemorials,
  getServerSetting, setServerSetting, currentTheme, applyTheme,
} from './settings.js'
import Sidebar from './components/Sidebar.vue'
import WidgetRow from './components/WidgetRow.vue'
import SettingsPage from './components/SettingsPage.vue'
import ItemModal from './components/ItemModal.vue'
import DockerPanel from './components/DockerPanel.vue'
import {
  pullChanges, syncRefresh, describeSyncResult,
  setChangeApplier, initCursorFrom,
} from './sync.js'
import { setConflictRefresh } from './api.js'

// ---- 状态 ----
const items = ref([])
const groups = ref([])
const activeGroup = ref('__all__')
const memorials = ref([])
const newsEnabled = ref(false)
const newsSource = ref('sina')
const weatherEnabled = ref(false)
const weatherCity = ref('北京')
const loading = ref(true)
const syncing = ref(false)
// 访客只读分享（P2-6）：链接带 ?share=<token> 时进入只读视图——不配对、不写库、不给任何写入口
const shareToken = ref(new URLSearchParams(location.search).get('share') || '')
const shareLabel = ref('')
const readOnly = computed(() => !!shareToken.value)
// favicon 自动抓取（icons.auto）：条目没填图标时由 NAS 代理抓取并缓存；抓不到会静默回退字母头像
const autoIcons = ref(true)
function iconSrc(it) {
  if (it.icon) return it.icon
  if (!autoIcons.value || !it.url) return ''
  return apiUrl('/api/favicon?url=' + encodeURIComponent(it.url))
}
const toast = ref('')
const editing = ref(null)
const showDocker = ref(false)
const showSettings = ref(false)
const brokenIcons = reactive(new Set())
const mainArea = ref(null)
const appVersion = ref('')
const customEngines = ref([])

const engines = ref({
  bing: { name: '必应', url: 'https://www.bing.com/search?q=%s' },
  baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=%s' },
  google: { name: '谷歌', url: 'https://www.google.com/search?q=%s' },
})
// 自定义引擎（settings search.engines）与内置合并
const allEngines = computed(() => {
  const out = { ...engines.value }
  for (const e of customEngines.value) out[e.id] = { name: e.name, url: e.url }
  return out
})
const engine = ref(localStorage.getItem('kwinkguide.engine') || 'bing')
const keyword = ref('')

// ---- 时钟 ----
const now = ref(new Date())
let clockTimer = 0
let toastTimer = 0
const timeText = computed(() => {
  const d = now.value
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})
const dateText = computed(() => {
  const d = now.value
  const wd = '日一二三四五六'[d.getDay()]
  return `${d.getMonth() + 1}月${d.getDate()}日 周${wd}`
})

function showToast(msg) {
  toast.value = msg
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = ''), 3200)
}

// ---- 数据加载 ----
async function loadItems() {
  if (readOnly.value) {
    const d = await api.shareData(shareToken.value)
    items.value = d.items || []
    groups.value = d.groups || []
    shareLabel.value = d.label || ''
    return
  }
  const data = await api.items()
  items.value = data.items || []
  // 全量加载后把增量游标推到服务端当前 seq：之后只拉更新的变更，不重放整个 op_log
  initCursorFrom(data.max_seq)
}

// ---- 增量同步：把一条 op_log change 应用到本地列表（含 tombstone）----
// ⚠️ 字段名有两套，别混：change.item 走 Go 字段名（ID/LanURL/Deleted…），
//    /api/items 全量走 MarshalItem 的小写蛇形（id/lan_url/deleted…）。
// ⚠️ 必须按 Deleted 判定 tombstone：该 id 当前已删除时要从列表移除，
//    否则已删除的条目会在 Web 端"复活"，用户还能拿陈旧 rev 把它写回服务端。
function applyChange(c) {
  const idx = items.value.findIndex((i) => i.id === c.id)
  if (c.op === 'delete') {
    if (idx >= 0) items.value.splice(idx, 1)
    return
  }
  const it = c.item
  if (!it) return
  if (it.Deleted) {
    if (idx >= 0) items.value.splice(idx, 1)
    return
  }
  let payload = it.Payload
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload) } catch { payload = {} }
  }
  const row = {
    id: it.ID, type: it.Type || 'link', title: it.Title || '', url: it.URL || '',
    lan_url: it.LanURL || '', wan_url: it.WanURL || '', icon: it.Icon || '',
    group_id: it.GroupID || '', pos: it.Pos || 0, container_id: it.ContainerID || '',
    payload: payload || {}, rev: it.Rev || c.rev || 0, updated_at: it.UpdatedAt || c.updated_at || '',
    origin: it.Origin || '',
  }
  if (idx >= 0) items.value[idx] = row
  else items.value.push(row)
}
setChangeApplier(applyChange)

// 推送撞冲突时：先拉一次增量，再把该 id 的最新条目交还给 api.js 重试
setConflictRefresh(async (id) => {
  await pullChanges()
  return items.value.find((i) => i.id === id)
})

// ---- 手动「同步刷新」（与插件端同一套措辞/状态）----
async function doSync() {
  if (syncing.value) return // 防重复点击
  syncing.value = true
  try {
    const r = await syncRefresh()
    await loadSettings().catch(() => {})
    showToast(describeSyncResult(r))
  } catch (e) {
    showToast('同步失败：' + (e.message || String(e)))
  } finally {
    syncing.value = false
  }
}
async function loadSettings() {
  groups.value = await loadGroups()
  memorials.value = await loadMemorials()
  newsEnabled.value = (await getServerSetting('news.enabled', '0')) === '1'
  newsSource.value = await getServerSetting('news.source', 'sina')
  weatherEnabled.value = (await getServerSetting('weather.enabled', '0')) === '1'
  weatherCity.value = await getServerSetting('weather.city', '北京')
  const savedEngine = await getServerSetting('search.engine', '')
  if (savedEngine && engines.value[savedEngine]) {
    engine.value = savedEngine
    localStorage.setItem('kwinkguide.engine', savedEngine)
  }
  try {
    const raw = await getServerSetting('search.engines', '[]')
    const list = JSON.parse(raw)
    customEngines.value = Array.isArray(list) ? list : []
  } catch { customEngines.value = [] }
  netMode.value = await getServerSetting('net.mode', 'auto')
  autoIcons.value = (await getServerSetting('icons.auto', '1')) === '1'
  try {
    const raw = await getServerSetting('wallpaper', '')
    wallpaper.value = raw ? JSON.parse(raw) : null
  } catch { wallpaper.value = null }
  const startup = await getServerSetting('ui.startupGroup', '__all__')
  const list = ['__all__', ...groups.value.map((g) => g.id)]
  if (list.includes(startup)) activeGroup.value = startup
}

// ---- 分类 ----
const visibleItems = computed(() => {
  if (activeGroup.value === '__all__') return items.value
  return items.value.filter((i) => i.group_id === activeGroup.value)
})
const activeGroupName = computed(() => {
  if (activeGroup.value === '__all__') return '全部'
  return groups.value.find((g) => g.id === activeGroup.value)?.name || ''
})

async function handleGroupChange(e) {
  try {
    if (e.op === 'add') {
      const g = { id: uuidV7(), name: e.name, icon: e.icon }
      groups.value.push(g)
      await saveGroups(groups.value)
      activeGroup.value = g.id
    } else if (e.op === 'rename') {
      const g = groups.value.find((x) => x.id === e.id)
      if (g) { g.name = e.name; g.icon = e.icon; await saveGroups(groups.value) }
    } else if (e.op === 'remove') {
      // 该分类下条目迁回「默认」（走同步通道，其他端跟随）
      const moved = items.value.filter((i) => i.group_id === e.id)
      for (const it of moved) {
        await pushUpsert({
          ID: it.id, Type: it.type || 'link', Title: it.title || '', URL: it.url || '',
          LanURL: it.lan_url || '', WanURL: it.wan_url || '', Icon: it.icon || '',
          GroupID: '', Pos: it.pos || 0, ContainerID: it.container_id || '', Payload: '{}',
        }, (it.rev || 0) + 1)
      }
      groups.value = groups.value.filter((x) => x.id !== e.id)
      await saveGroups(groups.value)
      if (activeGroup.value === e.id) activeGroup.value = '__all__'
      await loadItems()
    }
  } catch (err) {
    showToast('分类操作失败：' + err.message)
  }
}

// ---- 全局滚轮：统一由 scrollPanels 路由，悬停位置不影响页面滚动 ----
// 规则：指针下有内部滚动面板且该方向还能滚 → 面板滚（页面不响应）；
// 否则页面接管：先滚页面，页面到边缘才切分类（节流 500ms）。
let wheelLock = 0
let uninstallWheel = null
function onPageWheel(e) {
  const el = mainArea.value
  if (!el) return
  // 页面自身还能滚 → 让页面滚，不切分类
  if (canScrollRoot(el, e.deltaY)) return
  const t = Date.now()
  if (t - wheelLock < 500 || Math.abs(e.deltaY) < 25) return
  wheelLock = t
  const list = ['__all__', ...groups.value.map((g) => g.id)]
  const idx = list.indexOf(activeGroup.value)
  const next = e.deltaY > 0 ? Math.min(idx + 1, list.length - 1) : Math.max(idx - 1, 0)
  if (next !== idx) {
    activeGroup.value = list[next]
    const g = next === 0 ? '全部' : groups.value[next - 1]?.name || ''
    showToast(`已切换到「${g}」`)
  }
}

// ---- 数据操作 ----
async function removeItem(it) {
  if (readOnly.value) { showToast('只读分享链接不可修改'); return }
  if (!window.confirm(`删除「${it.title}」？`)) return
  try {
    await pushDelete(it.id, (it.rev || 0) + 1)
    await loadItems()
    showToast('已删除')
  } catch (e) {
    showToast('删除失败：' + e.message)
  }
}

function onSaved() {
  editing.value = null
  loadItems().catch((e) => showToast('刷新失败：' + e.message))
}

async function onDockerChanged() {
  showDocker.value = false
  await loadItems().catch(() => {})
  showToast('容器已收录')
}

function onSettingsChanged() {
  loadSettings().catch(() => {})
}

// ---- 壁纸（settings wallpaper: {type:'preset'|'url', value}，跨端同步） ----
const WALLPAPER_PRESETS = {
  sky: 'linear-gradient(160deg, #eaf1fb 0%, #e3ebf6 55%, #dfe9f5 100%)',
  dawn: 'linear-gradient(160deg, #fdeee0 0%, #f9dfd3 100%)',
  mint: 'linear-gradient(160deg, #e0f2ec 0%, #d3e9dd 100%)',
  violet: 'linear-gradient(160deg, #ece9f7 0%, #ddd7f0 100%)',
  sakura: 'linear-gradient(160deg, #fbe9ee 0%, #f5dbe4 100%)',
  midnight: 'linear-gradient(160deg, #131c2b 0%, #0d1420 100%)',
}
const wallpaper = ref(null)
const pageStyle = computed(() => {
  const w = wallpaper.value
  if (!w) return {}
  if (w.type === 'url' && w.value) return { background: `url("${w.value}") center/cover fixed no-repeat` }
  if (w.type === 'preset' && WALLPAPER_PRESETS[w.value]) return { background: WALLPAPER_PRESETS[w.value] }
  return {}
})
function hue(str) {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
  return h % 360
}
function initial(title) {
  return (title || '?').trim().slice(0, 1).toUpperCase()
}
// 打开优先级：按网络环境（net.mode: auto/lan/wan）选择地址；
// auto 且内外网地址都填时，探测内网可达（no-cors，1.5s 超时，60s 缓存）。
const netMode = ref('auto')
const probeCache = new Map()
async function probeUrl(url) {
  const hit = probeCache.get(url)
  if (hit && Date.now() - hit.ts < 60000) return hit.ok
  let ok = false
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 1500)
  try {
    await fetch(url, { mode: 'no-cors', signal: ctrl.signal })
    ok = true
  } catch { ok = false }
  clearTimeout(timer)
  probeCache.set(url, { ok, ts: Date.now() })
  return ok
}
async function pickUrl(it) {
  const url = it.url || ''
  const lan = it.lan_url || ''
  const wan = it.wan_url || ''
  if (netMode.value === 'lan') return lan || url
  if (netMode.value === 'wan') return wan || url
  if (lan && wan) return (await probeUrl(lan)) ? lan : wan
  return url || lan || wan
}
async function openItem(it) {
  const u = await pickUrl(it)
  if (!u) {
    showToast('该条目未设置地址，请编辑补充')
    return
  }
  window.open(u, '_blank')
}
function setEngine(e) {
  engine.value = e
  localStorage.setItem('kwinkguide.engine', e)
  setServerSetting('search.engine', e).catch(() => {})
}
function search() {
  const q = keyword.value.trim()
  if (!q) return
  const tpl = (allEngines.value[engine.value] || allEngines.value.bing).url
  window.open(tpl.replace('%s', encodeURIComponent(q)), '_blank')
}

// ---- 重新配对（设置面板触发） ----
const auth = ref(getAuth())
async function rePair() {
  if (!window.confirm('重新配对将生成新设备令牌，旧令牌仍有效。继续？')) return
  clearAuth()
  await selfPair()
  auth.value = getAuth()
  await loadItems()
  showToast('已重新配对')
}

// 启动时应用本地主题偏好
applyTheme(currentTheme())

// ---- WebSocket 实时通道（1.2）：变更广播 → 静默增量同步；连不上退避重试，轮询兜底 ----
let wsConn = null
let wsRetry = 0
let wsTimer = 0
function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const seg = location.pathname.split('/').filter(Boolean)
  const prefix = seg[0] === 'app' && seg[1] ? `/${seg[0]}/${seg[1]}` : ''
  const token = getAuth()?.token || ''
  if (!token) return ''
  return `${proto}//${location.host}${prefix}/api/ws?token=${encodeURIComponent(token)}`
}
function wsSchedule() {
  wsRetry++
  clearTimeout(wsTimer)
  const delay = Math.min(60000, Math.round(5000 * Math.pow(1.6, wsRetry - 1)))
  wsTimer = setTimeout(wsConnect, delay)
}
function wsConnect() {
  const url = wsUrl()
  if (!url) return
  try {
    wsConn = new WebSocket(url)
  } catch {
    wsSchedule()
    return
  }
  wsConn.onopen = () => { wsRetry = 0 }
  wsConn.onmessage = (e) => {
    try {
      const d = JSON.parse(e.data)
      // 服务端广播"有变更"（条目推送 / 设置写入 / 容器收录）：按游标拉增量，
      // 不重载整页。⚠️ 早期版本这里调用未定义的 syncNow()，ReferenceError 被
      // catch 静默吞掉 → Web 端实时通道等于不存在。
      if (d && d.type === 'change') {
        pullChanges()
          .then(() => loadSettings().catch(() => {}))
          .catch(() => {})
      }
    } catch { /* ignore */ }
  }
  wsConn.onclose = () => wsSchedule()
  wsConn.onerror = () => { try { wsConn && wsConn.close() } catch { /* ignore */ } }
}

onMounted(async () => {
  clockTimer = setInterval(() => (now.value = new Date()), 1000)
  // 滚轮路由挂在页面容器上（捕获阶段），组件内外行为一致
  await nextTick()
  uninstallWheel = installWheelRouter(mainArea.value, { onFallback: onPageWheel })
  try {
    if (readOnly.value) {
      // 只读访客：不需要登录态，也不建立任何设备授权
      await loadItems()
      loading.value = false
      document.title = (shareLabel.value ? shareLabel.value + ' · ' : '') + 'KwinkGuide（只读分享）'
      return
    }
    await ensureAuth()
    auth.value = getAuth()
    api.health().then((h) => { if (h && h.version) appVersion.value = h.version }).catch(() => {})
    await Promise.all([loadItems(), loadSettings()])
    // 实时通道：必须在 ensureAuth 之后启动（wsUrl 需要设备令牌）。
    // ⚠️ 早期版本漏了这行调用 → Web 端 WS 从未连接，服务端广播永远送不到。
    wsConnect()
  } catch (e) {
    showToast('初始化失败：' + e.message)
  } finally {
    loading.value = false
  }
})
onBeforeUnmount(() => {
  clearInterval(clockTimer)
  clearTimeout(wsTimer)
  uninstallWheel?.()
  try { if (wsConn) wsConn.close() } catch { /* ignore */ }
})
</script>

<template>
  <div class="page" :style="pageStyle">
    <Sidebar
      :groups="groups"
      :active="activeGroup"
      :version="appVersion"
      @select="activeGroup = $event"
      @change="handleGroupChange"
    />

    <div class="main-area" ref="mainArea">
      <header class="topbar">
        <div class="brand">
          <!-- 火车标记（与应用图标同一意象；inline SVG 以便跟随主题缩放） -->
          <div class="logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20">
              <rect x="6" y="4" width="12" height="12.6" rx="2.8" fill="none" stroke="#fff" stroke-width="1.7" />
              <rect x="7.5" y="6.4" width="9" height="4.4" rx="1.4" fill="#fff" />
              <circle cx="9.2" cy="14" r="1.3" fill="#fff" />
              <circle cx="14.8" cy="14" r="1.3" fill="#fff" />
              <circle cx="9.2" cy="18.7" r="1.9" fill="#fff" />
              <circle cx="14.8" cy="18.7" r="1.9" fill="#fff" />
              <path d="M4.6 21.2h6.2M13.2 21.2h6.2" stroke="#fff" stroke-width="1.7" stroke-linecap="round" />
            </svg>
          </div>
          <span class="brand-name">{{ activeGroupName }}</span>
        </div>

        <div class="search">
          <select class="search-engine" :value="engine" @change="setEngine($event.target.value)">
            <option v-for="(e, k) in allEngines" :key="k" :value="k">{{ e.name }}</option>
          </select>
          <input
            v-model="keyword"
            class="search-input"
            type="text"
            placeholder="搜索一下…"
            @keydown.enter="search"
          />
          <button class="search-btn" @click="search">搜索</button>
        </div>

        <div class="top-right">
          <div class="clock">
            <div class="clock-time">{{ timeText }}</div>
            <div class="clock-date">{{ dateText }}</div>
          </div>
          <button v-if="!readOnly" class="ghost-btn" :disabled="syncing" @click="doSync">{{ syncing ? '同步中…' : '同步刷新' }}</button>
          <button v-if="!readOnly" class="ghost-btn" @click="showDocker = true">容器</button>
          <button v-if="!readOnly" class="ghost-btn" @click="showSettings = true">设置</button>
          <span v-else class="ro-badge">只读分享</span>
        </div>
      </header>

      <main class="content">
        <div v-if="loading" class="hint">加载中…</div>
        <template v-else>
          <WidgetRow
            :memorials="memorials"
            :news-enabled="newsEnabled"
            :news-source="newsSource"
            :weather-enabled="weatherEnabled"
            :weather-city="weatherCity"
            @open-settings="readOnly ? null : (showSettings = true)"
          />

          <div v-if="visibleItems.length === 0" class="empty">
            <div class="empty-icon">+</div>
            <p>这个分类还没有条目</p>
            <p class="dim">点下方「添加导航」，滚轮上下滚动可切换分类</p>
          </div>
          <div v-else class="grid">
            <div
              v-for="it in visibleItems"
              :key="it.id"
              class="tile"
              :title="it.url"
              @click="openItem(it)"
            >
              <div class="tile-icon">
                <img
                  v-if="iconSrc(it) && !brokenIcons.has(it.id)"
                  :src="iconSrc(it)"
                  alt=""
                  @error="brokenIcons.add(it.id)"
                />
                <span
                  v-else
                  class="tile-letter"
                  :style="{ background: `hsl(${hue(it.title || it.id)} 68% 55%)` }"
                >{{ initial(it.title) }}</span>
              </div>
              <div class="tile-title">{{ it.title || '未命名' }}</div>
              <span v-if="it.type === 'container'" class="badge">容器</span>
              <div v-if="!readOnly" class="tile-ops">
                <button class="op" title="编辑" @click.stop="editing = it">编</button>
                <button class="op op-danger" title="删除" @click.stop="removeItem(it)">删</button>
              </div>
            </div>

            <div v-if="!readOnly" class="tile tile-add" @click="editing = {}">
              <div class="tile-icon"><span class="plus">＋</span></div>
              <div class="tile-title dim">添加导航</div>
            </div>
          </div>
        </template>
      </main>
    </div>

    <!-- 弹层 -->
    <ItemModal
      v-if="editing !== null"
      :item="editing.id ? editing : null"
      :items="items"
      :groups="groups"
      :default-group="activeGroup === '__all__' ? '' : activeGroup"
      @close="editing = null"
      @saved="onSaved"
    />
    <DockerPanel v-if="showDocker" @close="showDocker = false" @changed="onDockerChanged" />
    <SettingsPage
      v-if="showSettings"
      :news-enabled="newsEnabled"
      :news-source="newsSource"
      @close="showSettings = false"
      @changed="onSettingsChanged"
    />

    <!-- 轻提示 -->
    <transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
  display: flex;
}
.main-area {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* 顶栏 */
.topbar {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 18px 28px 6px;
}
.brand { display: flex; align-items: center; gap: 10px; flex-shrink: 0; min-width: 120px; }
.logo {
  width: 34px; height: 34px;
  border-radius: 10px;
  background: linear-gradient(135deg, #3d7bff, #7a5cff);
  color: #fff; font-weight: 700; font-size: 18px;
  display: flex; align-items: center; justify-content: center;
}
.brand-name { font-weight: 700; font-size: 16px; letter-spacing: 0.3px; }

.search {
  flex: 1;
  max-width: 560px;
  display: flex;
  align-items: center;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 4px 6px 4px 4px;
  box-shadow: var(--shadow);
}
.search-engine {
  border: none; background: var(--accent-weak); color: var(--accent);
  border-radius: 999px; padding: 7px 10px; font-size: 13px; outline: none;
}
.search-input {
  flex: 1; border: none; background: transparent; outline: none;
  padding: 8px 14px; font-size: 14px;
}
.search-btn {
  background: var(--accent); color: #fff;
  border-radius: 999px; padding: 8px 18px; font-size: 13px;
}
.search-btn:hover { filter: brightness(1.08); }

.top-right { display: flex; align-items: center; gap: 10px; margin-left: auto; flex-shrink: 0; }
.clock { text-align: right; margin-right: 6px; }
.clock-time { font-size: 20px; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
.clock-date { font-size: 12px; color: var(--text-dim); }
.ghost-btn {
  background: var(--card); border: 1px solid var(--border);
  border-radius: 10px; padding: 8px 14px; font-size: 13px;
}
.ghost-btn:hover { border-color: var(--accent); color: var(--accent); }

/* 内容区 */
.content { flex: 1; padding: 14px 34px 60px; }
.hint, .empty { text-align: center; color: var(--text-dim); padding-top: 80px; }
.empty-icon {
  width: 64px; height: 64px; margin: 0 auto 14px;
  border-radius: 18px; background: var(--card);
  display: flex; align-items: center; justify-content: center;
  font-size: 30px; color: var(--accent);
  border: 1px dashed var(--accent);
}
.dim { color: var(--text-dim); }

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 18px;
  max-width: 1080px;
  margin: 0 auto;
}
.tile {
  position: relative;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px 10px 12px;
  text-align: center;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s;
}
.tile:hover { transform: translateY(-3px); box-shadow: var(--shadow); }
.tile-icon {
  width: 52px; height: 52px;
  margin: 0 auto 8px;
  border-radius: 14px;
  overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  background: var(--tile-icon-bg);
}
.tile-icon img { width: 100%; height: 100%; object-fit: cover; }
.tile-letter { color: #fff; font-size: 24px; font-weight: 700; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.tile-title {
  font-size: 13px; line-height: 1.35;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.badge {
  position: absolute; top: 8px; left: 8px;
  font-size: 10px; padding: 2px 6px; border-radius: 6px;
  background: var(--accent-weak); color: var(--accent);
}
.tile-ops {
  position: absolute; top: 6px; right: 6px;
  display: none; gap: 4px;
}
.tile:hover .tile-ops { display: flex; }
.op {
  font-size: 11px; padding: 3px 7px; border-radius: 7px;
  background: var(--card-solid); border: 1px solid var(--border);
}
.op:hover { color: var(--accent); border-color: var(--accent); }
.op-danger:hover { color: var(--danger); border-color: var(--danger); }

.tile-add { border-style: dashed; opacity: 0.8; }
.tile-add:hover { border-color: var(--accent); opacity: 1; }
.plus { font-size: 26px; color: var(--accent); }

/* 轻提示 */
.toast {
  position: fixed; top: 22px; left: 50%; transform: translateX(-50%);
  background: var(--toast-bg); color: #fff;
  padding: 10px 20px; border-radius: 10px; font-size: 13px;
  z-index: 99; box-shadow: var(--shadow);
}
.fade-enter-active, .fade-leave-active { transition: opacity 0.25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

/* 响应式（1.8）：窄屏侧栏收窄、网格加密、顶栏换行 */
@media (max-width: 920px) {
  .topbar { flex-wrap: wrap; gap: 10px; padding: 14px 18px 4px; }
  .brand { min-width: auto; }
  .search { max-width: none; }
  .content { padding: 12px 18px 50px; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: 12px; }
}

/* 只读分享徽标 */
.ro-badge {
  align-self: center; font-size: 12px; color: #fff; padding: 4px 10px; border-radius: 999px;
  background: linear-gradient(135deg, #3d7bff, #7a5cff); letter-spacing: .5px; cursor: default;
}

/* 导航区（磁贴）整体卡片化：与上方组件卡片同风格，区块之间一眼可分 */
.tiles-panel {
  background: var(--card);
  border: 1px solid var(--card-border);
  border-radius: var(--radius);
  box-shadow: var(--card-shadow);
  padding: 16px 18px;
  max-width: 1080px;
  margin: 0 auto;
}
@media (max-width: 720px) { .tiles-panel { padding: 12px; } }
</style>
