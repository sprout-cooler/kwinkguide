<script setup>
// 新标签页（对齐 Web 端）：侧栏分类（滚轮切换）+ 组件行（纪念日/今日资讯）+ 导航网格
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import * as db from '../shared/db.js'
import {
  localUpsert, localDelete, syncNow, getConfig, isConfigured,
  describeSyncResult, apiBase, loadLocalRows, saveItemsSnapshot,
  loadGroups, loadMemorials, getSetting,
} from '../shared/sync.js'
import { installWheelRouter, canScrollRoot } from '../shared/scrollPanels.js'
import Sidebar from './components/Sidebar.vue'
import WidgetRow from './components/WidgetRow.vue'

const items = ref([])
const groups = ref([])
const activeGroup = ref('__all__')
const memorials = ref([])
const newsEnabled = ref(false)
const newsSource = ref('sina')
const weatherEnabled = ref(false)
const weatherCity = ref('北京')
const unpaired = ref(false)
const syncing = ref(false)
const toast = ref('')
// favicon 自动获取：条目没填图标时用 NAS 代理的地址；抓不到由 @error 回退色块字母
const autoIcons = ref(true)
const nasApiBase = ref('')
function iconSrc(it) {
  if (it.icon) return it.icon
  if (!autoIcons.value || !nasApiBase.value || !it.url) return ''
  return `${nasApiBase.value}/api/favicon?url=${encodeURIComponent(it.url)}`
}
const editing = ref(null)
const brokenIcons = reactive(new Set())
const mainArea = ref(null)
const lastSync = ref('')
const manifestVersion = chrome.runtime.getManifest().version

const engines = {
  bing: { name: '必应', url: 'https://www.bing.com/search?q=%s' },
  baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=%s' },
  google: { name: '谷歌', url: 'https://www.google.com/search?q=%s' },
}
const engine = ref(localStorage.getItem('kwinkguide.engine') || 'bing')
const keyword = ref('')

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
  toastTimer = setTimeout(() => (toast.value = ''), 3000)
}

// 数据来源提示：当本地库读不到而是用快照兜底时，在页面上明确告诉用户
const dataSource = ref('')   // '' | 'idb' | 'snapshot' | 'empty'
const lastLocalError = ref('')

// 页面初始化与同步后都走这里：IndexedDB 优先，快照兜底，
// 保证"刷新后立刻能看到上一次同步到的数据"，不必手动点同步。
async function loadItems() {
  try {
    const r = await loadLocalRows()
    items.value = r.rows
    dataSource.value = r.source
    lastLocalError.value = r.idbError || ''
    if (r.source === 'snapshot') {
      console.warn('[kwinkguide:local] 本地库不可用，已用快照恢复 %d 条', r.rows.length)
    }
  } catch (e) {
    // 兜底再兜底：连快照都读不到，至少不要把已渲染的数据清空
    lastLocalError.value = (e && e.message) || String(e)
    console.warn('[kwinkguide:local] 读取失败，保留当前画面', lastLocalError.value)
  }
}

async function loadSettings() {
  groups.value = await loadGroups()
  memorials.value = await loadMemorials()
  newsEnabled.value = (await getSetting('news.enabled', '0')) === '1'
  newsSource.value = await getSetting('news.source', 'sina')
  weatherEnabled.value = (await getSetting('weather.enabled', '0')) === '1'
  weatherCity.value = await getSetting('weather.city', '北京')
  netMode.value = await getSetting('net.mode', 'auto')
  autoIcons.value = (await getSetting('icons.auto', '1')) === '1'
  try {
    const raw = await getSetting('wallpaper', '')
    wallpaper.value = raw ? JSON.parse(raw) : null
  } catch { wallpaper.value = null }
}

const visibleItems = computed(() => {
  if (activeGroup.value === '__all__') return items.value
  return items.value.filter((i) => i.group_id === activeGroup.value)
})

function onGroupsChange(e) {
  groups.value = e.groups || []
  if (e.reloadItems) loadItems()
}

// ---- 全局滚轮：统一由 scrollPanels 路由，悬停位置不影响页面滚动 ----
// 规则：指针下有内部滚动面板且该方向还能滚 → 面板滚（页面不响应）；
// 否则页面接管：先滚页面，页面到边缘才切分类（节流 500ms）。
let wheelLock = 0
let uninstallWheel = null
function onPageWheel(e) {
  const el = mainArea.value
  if (!el) return
  if (canScrollRoot(el, e.deltaY)) return
  const t = Date.now()
  if (t - wheelLock < 500 || Math.abs(e.deltaY) < 25) return
  wheelLock = t
  const list = ['__all__', ...groups.value.map((g) => g.id)]
  const idx = list.indexOf(activeGroup.value)
  const next = e.deltaY > 0 ? Math.min(idx + 1, list.length - 1) : Math.max(idx - 1, 0)
  if (next !== idx) activeGroup.value = list[next]
}

// ---- 条目操作 ----
const netMode = ref('auto')
const probeCache = new Map()
// ---- 壁纸（与 Web 端共用 settings wallpaper） ----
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
  if (!u) { showToast('该条目未设置地址'); return }
  window.open(u, '_blank')
}
function setEngine(e) { engine.value = e; localStorage.setItem('kwinkguide.engine', e) }
function search() {
  const q = keyword.value.trim()
  if (!q) return
  const tpl = (engines[engine.value] || engines.bing).url
  window.open(tpl.replace('%s', encodeURIComponent(q)), '_blank')
}
function openNew() { editing.value = { _title: '', _url: '', _icon: '' } }
function openEdit(it) {
  editing.value = { id: it.id, _title: it.title || '', _url: it.url || '', _icon: it.icon || '' }
}
async function removeItem(it) {
  if (!window.confirm(`删除「${it.title}」？`)) return
  await localDelete(it.id)
  await loadItems()
  showToast('已删除（将同步到 NAS）')
}
async function save() {
  const e = editing.value
  const t = (e._title || '').trim()
  const u = (e._url || '').trim()
  if (!t || !u) { showToast('标题与地址必填'); return }
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : 'http://' + u
  const pos = e.id ? undefined : items.value.reduce((m, x) => Math.max(m, x.pos || 0), 0) + 1
  await localUpsert({
    id: e.id, title: t, url, icon: (e._icon || '').trim(), pos,
    group_id: e.id ? undefined : (activeGroup.value === '__all__' ? '' : activeGroup.value),
  })
  editing.value = null
  await loadItems()
  showToast('已保存（将同步到 NAS）')
}
function openOptions() { chrome.runtime.openOptionsPage() }

// ---- 手动同步刷新（与 Web 端/插件设置页同一套措辞与状态）----
// syncNow 内部单飞：连点/与后台轮询并发都不会发起第二次请求；12s 超时后报错可重试。
async function doSync() {
  if (syncing.value) return
  if (!(await isConfigured())) { showToast('尚未连接 NAS，请先在扩展设置里授权'); return }
  syncing.value = true
  try {
    const r = await syncNow()
    await Promise.all([loadItems(), loadSettings()])
    const c = await getConfig()
    lastSync.value = c.lastSync
    showToast(describeSyncResult(r))
  } catch (e) {
    showToast('同步失败：' + (e.message || String(e)))
  } finally {
    syncing.value = false
  }
}

function hue(str) {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
  return h % 360
}
function initial(t) { return (t || '?').trim().slice(0, 1).toUpperCase() }

onMounted(async () => {
  clockTimer = setInterval(() => (now.value = new Date()), 1000)
  await nextTick()
  uninstallWheel = installWheelRouter(mainArea.value, { onFallback: onPageWheel })

  // ① 先渲染本地数据（IndexedDB → 快照兜底）：这一步不依赖网络，刷新后立刻有内容
  await loadItems()

  // ② 再读连接信息；每步都独立 catch，任何一步失败都不影响已渲染的内容
  try {
    const c = await getConfig()
    lastSync.value = c.lastSync
    nasApiBase.value = await apiBase()
  } catch (e) {
    console.warn('[kwinkguide:init] 读取连接信息失败', e && e.message)
  }

  // ③ 未授权：给出提示即可，本地数据照常展示（离线可用）
  let configured = false
  try {
    configured = await isConfigured()
  } catch { configured = false }
  unpaired.value = !configured

  // ④ 设置与同步放后台：设置走"服务端优先 + 本地缓存"，NAS 不可达也不会清空分类等配置
  loadSettings().catch(() => {})
  if (configured) {
    await syncNow().catch(() => {})
    await Promise.all([loadItems(), loadSettings().catch(() => {})])
  }
})
onBeforeUnmount(() => { clearInterval(clockTimer); uninstallWheel?.() })
</script>

<template>
  <div class="page" :style="pageStyle">
    <Sidebar :groups="groups" :active="activeGroup" @select="activeGroup = $event" @change="onGroupsChange" />

    <div class="main-area" ref="mainArea">
      <header class="topbar">
        <div class="brand">
          <!-- 火车标记（与应用图标同一意象） -->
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
          <span class="brand-name">KwinkGuide</span>
        </div>
        <div class="search">
          <select class="search-engine" :value="engine" @change="setEngine($event.target.value)">
            <option v-for="(e, k) in engines" :key="k" :value="k">{{ e.name }}</option>
          </select>
          <input v-model="keyword" class="search-input" type="text" placeholder="搜索一下…" @keydown.enter="search" />
          <button class="search-btn" @click="search">搜索</button>
        </div>
        <div class="top-right">
          <div class="clock">
            <div class="clock-time">{{ timeText }}</div>
            <div class="clock-date">{{ dateText }}</div>
          </div>
          <button class="ghost-btn" :disabled="syncing" @click="doSync">{{ syncing ? '同步中…' : '同步刷新' }}</button>
          <button class="ghost-btn" @click="openOptions">设置</button>
        </div>
      </header>

      <main class="content">
        <div v-if="unpaired" class="notice">
          尚未与 NAS 配对——打开
          <a href="#" @click.prevent="openOptions">扩展设置</a>
          完成「飞牛账号授权」或「配对码」后自动同步。
        </div>

        <WidgetRow
          :memorials="memorials"
          :news-enabled="newsEnabled"
          :news-source="newsSource"
          :weather-enabled="weatherEnabled"
          :weather-city="weatherCity"
          @open-settings="openOptions"
        />

        <!-- 数据来源提示：本地库不可用而是用快照兜底时，明确告诉用户而不是静默 -->
        <div v-if="dataSource === 'snapshot'" class="source-tip">
          ⚠️ 本地缓存数据库暂时不可用，当前展示的是上次同步的快照（{{ items.length }} 条）；
          点「同步刷新」或重新授权可恢复。
        </div>

        <div class="tiles-panel">
        <div v-if="items.length === 0 && !unpaired" class="empty">
          <div class="empty-icon">+</div>
          <p>还没有导航条目</p>
          <p class="dim">点下方「添加导航」，滚轮上下滚动可切换分类</p>
        </div>
        <div v-else-if="visibleItems.length || items.length" class="grid">
          <div v-for="it in visibleItems" :key="it.id" class="tile" :title="it.url" @click="openItem(it)">
            <div class="tile-icon">
              <img v-if="iconSrc(it) && !brokenIcons.has(it.id)" :src="iconSrc(it)" alt="" @error="brokenIcons.add(it.id)" />
              <span v-else class="tile-letter" :style="{ background: `hsl(${hue(it.title || it.id)} 68% 55%)` }">{{ initial(it.title) }}</span>
            </div>
            <div class="tile-title">{{ it.title || '未命名' }}</div>
            <span v-if="it.type === 'container'" class="badge">容器</span>
            <div class="tile-ops">
              <button class="op" @click.stop="openEdit(it)">编</button>
              <button class="op op-danger" @click.stop="removeItem(it)">删</button>
            </div>
          </div>
          <div class="tile tile-add" @click="openNew">
            <div class="tile-icon"><span class="plus">＋</span></div>
            <div class="tile-title dim">添加导航</div>
          </div>
        </div>
        </div>
      </main>
    </div>

    <div v-if="editing !== null" class="modal-mask" @click.self="editing = null">
      <div class="modal">
        <h3>{{ editing.id ? '编辑导航' : '添加导航' }}</h3>
        <label class="field"><span>标题 *</span>
          <input v-model="editing._title" type="text" placeholder="例如：Jellyfin 影视" @keydown.enter="save" />
        </label>
        <label class="field"><span>地址 *</span>
          <input v-model="editing._url" type="text" placeholder="192.168.1.10:8096（自动补 http://）" @keydown.enter="save" />
        </label>
        <label class="field"><span>图标 URL（可选）</span>
          <input v-model="editing._icon" type="text" placeholder="留空显示首字母色块" @keydown.enter="save" />
        </label>
        <div class="actions">
          <button class="btn" @click="editing = null">取消</button>
          <button class="btn primary" @click="save">保存</button>
        </div>
      </div>
    </div>

    <transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
    <div v-if="lastSync" class="sync-meta">上次同步 {{ new Date(lastSync).toLocaleTimeString() }} · v{{ manifestVersion }}</div>
  </div>
</template>

<style scoped>
.page { min-height: 100vh; display: flex; flex-direction: row;
  background: linear-gradient(160deg, #eaf1fb 0%, #e3ebf6 55%, #dfe9f5 100%); }
@media (prefers-color-scheme: dark) {
  .page { background: linear-gradient(160deg, #131c2b, #0d1420); }
  .modal { background: #1b2438; }
  .modal h3, .tile-title, .brand-name, .clock-time { color: #e8eef7; }
  .dim { color: #93a3ba !important; }
  .field span { color: #93a3ba; }
  .field input { background: #141d30; border-color: rgba(255,255,255,.18); color: #e8eef7; }
}
.main-area { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.topbar { display: flex; align-items: center; gap: 18px; padding: 18px 28px; }
.brand { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.logo { width: 34px; height: 34px; border-radius: 10px; background: linear-gradient(135deg, #3d7bff, #7a5cff);
  color: #fff; font-weight: 700; font-size: 18px; display: flex; align-items: center; justify-content: center; }
.brand-name { font-weight: 700; font-size: 17px; }
.search { flex: 1; max-width: 560px; display: flex; align-items: center; background: rgba(255,255,255,.86);
  border: 1px solid rgba(15,40,80,.08); border-radius: 999px; padding: 4px 6px 4px 4px;
  box-shadow: 0 6px 24px rgba(31,60,105,.10); }
@media (prefers-color-scheme: dark) { .search { background: rgba(30,41,66,.86); border-color: rgba(255,255,255,.08); } }
.search-engine { border: none; background: rgba(61,123,255,.12); color: #3d7bff; border-radius: 999px; padding: 7px 10px; font-size: 13px; outline: none; }
.search-input { flex: 1; border: none; background: transparent; outline: none; padding: 8px 14px; font-size: 14px; }
.search-btn { background: #3d7bff; color: #fff; border-radius: 999px; padding: 8px 18px; font-size: 13px; }
.top-right { display: flex; align-items: center; gap: 10px; margin-left: auto; flex-shrink: 0; }
.clock { text-align: right; margin-right: 6px; }
.clock-time { font-size: 20px; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
.clock-date { font-size: 12px; color: #6b7a90; }
.ghost-btn { background: rgba(255,255,255,.86); border: 1px solid rgba(15,40,80,.08); border-radius: 10px; padding: 8px 14px; font-size: 13px; }
@media (prefers-color-scheme: dark) { .ghost-btn { background: rgba(30,41,66,.86); border-color: rgba(255,255,255,.08); color: #e8eef7; } }
.ghost-btn:hover { border-color: #3d7bff; color: #3d7bff; }
.content { flex: 1; padding: 14px 34px 60px; }
.notice { max-width: 640px; margin: 0 auto 18px; background: #fff8e6; border: 1px solid #f0d48a;
  border-radius: 12px; padding: 12px 16px; font-size: 13px; color: #6b5416; line-height: 1.7; }
.notice a { color: #3d7bff; font-weight: 600; }
.empty { text-align: center; color: #6b7a90; padding-top: 80px; }
.empty-icon { width: 64px; height: 64px; margin: 0 auto 14px; border-radius: 18px; background: rgba(255,255,255,.86);
  display: flex; align-items: center; justify-content: center; font-size: 30px; color: #3d7bff; border: 1px dashed #3d7bff; }
.dim { color: #6b7a90; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 18px; max-width: 1080px; margin: 0 auto; }
.tile { position: relative; background: rgba(255,255,255,.86); border: 1px solid rgba(15,40,80,.08);
  border-radius: 14px; padding: 16px 10px 12px; text-align: center; cursor: pointer; transition: transform .15s, box-shadow .15s; }
@media (prefers-color-scheme: dark) { .tile { background: rgba(30,41,66,.86); border-color: rgba(255,255,255,.08); } }
.tile:hover { transform: translateY(-3px); box-shadow: 0 6px 24px rgba(31,60,105,.10); }
.tile-icon { width: 52px; height: 52px; margin: 0 auto 8px; border-radius: 14px; overflow: hidden;
  display: flex; align-items: center; justify-content: center; background: rgba(31,60,105,.05); }
.tile-icon img { width: 100%; height: 100%; object-fit: cover; }
.tile-letter { color: #fff; font-size: 24px; font-weight: 700; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.tile-title { font-size: 13px; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge { position: absolute; top: 8px; left: 8px; font-size: 10px; padding: 2px 6px; border-radius: 6px;
  background: rgba(61,123,255,.12); color: #3d7bff; }
.tile-ops { position: absolute; top: 6px; right: 6px; display: none; gap: 4px; }
.tile:hover .tile-ops { display: flex; }
.op { font-size: 11px; padding: 3px 7px; border-radius: 7px; background: rgba(255,255,255,.92); border: 1px solid rgba(15,40,80,.14); }
.op:hover { color: #3d7bff; border-color: #3d7bff; }
.op-danger:hover { color: #e5484d; border-color: #e5484d; }
.tile-add { border-style: dashed; opacity: 0.8; }
.tile-add:hover { border-color: #3d7bff; }
.plus { font-size: 26px; color: #3d7bff; }
.modal-mask { position: fixed; inset: 0; z-index: 50; background: rgba(20,35,60,.35);
  display: flex; align-items: center; justify-content: center; padding: 20px; }
.modal { width: 100%; max-width: 440px; background: #fff; border-radius: 16px;
  box-shadow: 0 18px 60px rgba(15,35,70,.25); padding: 22px 24px; }
.modal h3 { font-size: 16px; margin-bottom: 16px; }
.field { display: block; margin-bottom: 12px; }
.field span { display: block; font-size: 12px; color: #6b7a90; margin-bottom: 5px; }
.field input { width: 100%; padding: 9px 12px; border: 1px solid rgba(15,40,80,.14); border-radius: 10px;
  outline: none; font-size: 14px; background: #fbfcfe; }
.field input:focus { border-color: #3d7bff; }
.actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }
.btn { padding: 8px 18px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14); background: #fff; }
.btn.primary { background: #3d7bff; color: #fff; border-color: #3d7bff; }
.toast { position: fixed; top: 22px; left: 50%; transform: translateX(-50%);
  background: rgba(30,45,70,.92); color: #fff; padding: 10px 20px; border-radius: 10px; font-size: 13px; z-index: 99; }
.sync-meta { position: fixed; right: 14px; bottom: 10px; font-size: 11px; color: rgba(107,122,144,.75); }
.fade-enter-active, .fade-leave-active { transition: opacity .25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

/* 响应式（1.8）：窄屏侧栏收窄 + 网格加密 */
@media (max-width: 920px) {
  .topbar { flex-wrap: wrap; gap: 10px; padding: 14px 16px 4px; }
  .search { max-width: none; }
  .content { padding: 12px 16px 50px; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: 12px; }
}

/* 数据来源提示（快照兜底时） */
.source-tip {
  max-width: 1080px; margin: 0 auto 14px; padding: 10px 14px; border-radius: 10px;
  background: var(--notice-bg); color: var(--notice-text);
  border: 1px solid var(--notice-border); font-size: 12.5px; line-height: 1.7;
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
