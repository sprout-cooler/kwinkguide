<script setup>
// 新标签页（对齐 Web 端）：侧栏分类 + 组件行（纪念日/天气/待办/笔记/系统状态/热榜）+ 导航网格
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import * as db from '../shared/db.js'
import {
  localUpsert, localDelete, syncNow, getConfig, isConfigured,
  describeSyncResult, apiBase, loadLocalRows, saveItemsSnapshot, dockerStatus,
  loadGroups, loadMemorials, getSetting, setSetting,
} from '../shared/sync.js'
import Sidebar from './components/Sidebar.vue'
import WidgetRow from './components/WidgetRow.vue'
// Dock 逻辑与 NAS 端共用同一份（shared/dock.js）——顺序/上限/挑选规则不允许分叉
import {
  computeDockItems, parseDockIds, parseDockMax, dockCandidates, searchDockCandidates,
  dockAddFromBaseline, dockInitial, dockTypeLabel,
  parseDockAppearance, dockAppearance, dockPositionLabel, dockAlignLabel,
  DOCK_MAX_DEFAULT, DOCK_MAX_LIMIT,
  DOCK_GAP_DEFAULT, DOCK_GAP_MIN, DOCK_GAP_MAX,
  DOCK_RADIUS_DEFAULT, DOCK_RADIUS_MIN, DOCK_RADIUS_MAX,
  DOCK_OPACITY_DEFAULT, DOCK_OPACITY_MIN, DOCK_OPACITY_MAX,
  DOCK_OFFSET_DEFAULT, DOCK_OFFSET_MIN, DOCK_OFFSET_MAX,
  DOCK_POSITIONS, DOCK_ALIGNS,
  parseDockIconStyle, dockIconStyleLabel, DOCK_ICON_STYLES,
} from '../../../shared/dock.js'

const items = ref([])
const groups = ref([])
const activeGroup = ref('__all__')
const memorials = ref([])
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
// 右下角「源码」胶囊：与 NAS 端 fn-app-chrome 同款，链接项目主仓库（Gitee）
const repoUrl = 'https://gitee.com/cool_fashion_palace_2514978304/kwink-guide'

const engines = {
  bing: { name: '必应', url: 'https://www.bing.com/search?q=%s' },
  baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=%s' },
  google: { name: '谷歌', url: 'https://www.google.com/search?q=%s' },
}
// 自定义引擎（settings search.engines）与内置合并；
// ⚠️ 此前模板里用了 allEngines 却没定义 → 插件的搜索引擎下拉一直是空的
const customEngines = ref([])
const allEngines = computed(() => {
  const out = { ...engines }
  for (const e of customEngines.value) out[e.id] = { name: e.name, url: e.url }
  return out
})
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

/**
 * 轻提示（带成功/失败语义）。
 * ⚠️ 这个函数此前**被调用但从未定义** —— 页面里 6 处 `say(...)` 全部抛
 * "ReferenceError: say is not defined"，结果是**插件端所有设置保存的提示都不显示**
 * （用户点开关"没反应"）。2026-10-20 修。
 * 失败态要明确说明原因，不能与成功态用同一条文案。
 */
function say(msg, ok = true) {
  showToast(ok ? msg : '⚠️ ' + msg)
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
  weatherEnabled.value = (await getSetting('weather.enabled', '0')) === '1'
  weatherCity.value = await getSetting('weather.city', '北京')
  netMode.value = await getSetting('net.mode', 'auto')
  autoIcons.value = (await getSetting('icons.auto', '1')) === '1'
  dockEnabled.value = (await getSetting('dock.enabled', '1')) !== '0'
  dockIdsRaw.value = await getSetting('dock.items', '')
  dockMaxRaw.value = await getSetting('dock.max', '')
  dockGapRaw.value = await getSetting('dock.gap', '')
  dockRadiusRaw.value = await getSetting('dock.radius', '')
  dockOpacityRaw.value = await getSetting('dock.opacity', '')
  dockPositionRaw.value = await getSetting('dock.position', '')
  dockAlignRaw.value = await getSetting('dock.align', '')
  dockOffsetRaw.value = await getSetting('dock.offset', '')
  dockIconStyleRaw.value = await getSetting('dock.iconStyle', '')
  // 默认引擎与自定义引擎都跟 NAS 端共用同一份 settings（两端一致，改一处生效）
  try {
    const raw = await getSetting('search.engines', '[]')
    const list = raw ? JSON.parse(raw) : []
    customEngines.value = Array.isArray(list) ? list : []
  } catch { customEngines.value = [] }
  defaultEngine.value = await getSetting('search.engine', 'bing')
  if (!localStorage.getItem('kwinkguide.engine')) {
    engine.value = defaultEngine.value
  }
  try {
    const raw = await getSetting('wallpaper', '')
    wallpaper.value = raw ? JSON.parse(raw) : null
  } catch { wallpaper.value = null }
  wallpaperPreset.value = wallpaper.value && wallpaper.value.type === 'preset' ? wallpaper.value.value : ''
  wallpaperUrl.value = wallpaper.value && wallpaper.value.type === 'url' ? wallpaper.value.value : ''
  // 启动默认分类：读取后立即生效（分类不存在时回落「全部」）
  startupGroup.value = await getSetting('ui.startupGroup', '__all__')
  try {
    const gs = await loadGroups()
    if (Array.isArray(gs) && gs.some((g) => g.id === startupGroup.value)) {
      activeGroup.value = startupGroup.value
    } else {
      startupGroup.value = '__all__'
    }
  } catch { /* 分类读取失败就用「全部」 */ }
}

const visibleItems = computed(() => {
  if (activeGroup.value === '__all__') return items.value
  return items.value.filter((i) => i.group_id === activeGroup.value)
})

// 当前分类名（模板顶栏在用；此前只写了模板、脚本没定义，导致品牌名一直是空的）
const activeGroupName = computed(() => {
  if (activeGroup.value === '__all__') return '全部'
  const g = groups.value.find((x) => x.id === activeGroup.value)
  return g ? (g.name || '未命名') : '全部'
})

// Docker 可用性：容器按钮 / Dock 在不可用时整体隐藏（数据来自系统状态接口，已在 30s 轮询里）
const dockerAvailable = ref(false)
const dockerReason = ref('')
async function probeDocker() {
  const r = await dockerStatus()
  dockerAvailable.value = r.available
  dockerReason.value = r.reason || ''
}

// 底部 Dock：条目一键直达。计算逻辑收敛到 shared/dock.js（与 NAS 端同一份），
// 默认模式=全部容器按 pos，自定义模式=用户挑选的条目与顺序。
const dockEnabled = ref(true)
const dockIdsRaw = ref('')
const dockMaxRaw = ref('')
// 视觉与布局参数（间隙/圆角/透明度/位置/对齐/偏移），原始值存 settings
const dockGapRaw = ref('')
const dockRadiusRaw = ref('')
const dockOpacityRaw = ref('')
const dockPositionRaw = ref('')
const dockAlignRaw = ref('')
const dockOffsetRaw = ref('')
const dockIconStyleRaw = ref('')
const dockItems = computed(() => computeDockItems({
  items: items.value,
  enabled: dockEnabled.value,
  available: dockerAvailable.value,
  idsRaw: dockIdsRaw.value,
  maxRaw: dockMaxRaw.value,
}))
// 解析后的外观参数 + 落到 DOM 的 class/CSS 变量（与 NAS 端同一份 shared/dock.js）
const dockLook = computed(() => parseDockAppearance({
  gap: dockGapRaw.value, radius: dockRadiusRaw.value, opacity: dockOpacityRaw.value,
  position: dockPositionRaw.value, align: dockAlignRaw.value, offset: dockOffsetRaw.value,
  iconStyle: dockIconStyleRaw.value,
}))
const dockAppearanceState = computed(() => dockAppearance(dockLook.value))

// ---- Dock 管理（个人偏好，与 NAS 端同一份 settings，双端同步）----
const showDockManage = ref(false)
const dockSearch = ref('')
// 候选含容器与普通导航（"添加现有导航"的入口），与 NAS 端同一份计算
const dockCandidatesAll = computed(() => dockCandidates(items.value))
const dockCandidatesList = computed(() => searchDockCandidates(dockCandidatesAll.value, dockSearch.value))
const dockPicked = computed(() => parseDockIds(dockIdsRaw.value))
const dockCustom = computed(() => dockPicked.value.length > 0)
const dockMax = computed(() => (dockMaxRaw.value === '' ? DOCK_MAX_DEFAULT : parseDockMax(dockMaxRaw.value)))
const dockMaxValid = computed(() => parseDockMax(dockMaxRaw.value) === Number(dockMaxRaw.value))
// 默认模式下自动收录的容器 id（用于候选上的"自动"标记）
const dockAutoIds = computed(() => (dockCustom.value ? [] : computeDockItems({
  items: items.value, enabled: true, available: true, idsRaw: '', maxRaw: dockMaxRaw.value,
}).map((i) => i.id)))

function dockPickedItem(id) {
  return items.value.find((i) => i.id === id) || null
}

async function persistDockIds(next, okMsg) {
  // ⚠️ 必须先留旧值：dockPicked 是 computed，赋值后读到的已是被改过的新值，
  //    拿它回滚等于没回滚（用户看到"改了没生效"且界面还停在错状态）。
  const prev = dockIdsRaw.value
  dockIdsRaw.value = JSON.stringify(next)
  const ok = await savePref('dock.items', dockIdsRaw.value, okMsg)
  if (!ok) dockIdsRaw.value = prev
}

/**
 * 保存一项 Dock 外观参数（间隙/圆角/透明度/位置/对齐/偏移）。
 * ⚠️ 两个坑：
 *   1. 失败必须回滚到"改之前"的值 —— raw 是响应式，读到的是已改过的新值。
 *   2. **不能在模板里直接把 ref 传进来** —— 模板中的 ref 会被自动解包，
 *      传进函数的是字符串而非 Ref，`rawRef.value = x` 会抛
 *      "Cannot create property 'value' on string"。故用映射表取真正的 Ref。
 */
const dockLookRefs = {
  'dock.gap': dockGapRaw,
  'dock.radius': dockRadiusRaw,
  'dock.opacity': dockOpacityRaw,
  'dock.position': dockPositionRaw,
  'dock.align': dockAlignRaw,
  'dock.offset': dockOffsetRaw,
  'dock.iconStyle': dockIconStyleRaw,
}

async function persistDockLook(key, nextValue, okMsg) {
  const rawRef = dockLookRefs[key]
  if (!rawRef) return
  const prev = rawRef.value
  rawRef.value = nextValue
  const ok = await savePref(key, String(nextValue), okMsg)
  if (!ok) rawRef.value = prev
}

async function toggleDockPick(id) {
  // 默认模式下点"加入"：先把自动收录的容器快照成基底再追加，
  // 否则"只想加一个书签"会把整排容器挤掉（与 NAS 端同一条规则）
  if (!dockCustom.value) {
    const base = dockAddFromBaseline(id, items.value, dockMaxRaw.value)
    if (base.includes(id)) {
      await persistDockIds(base, '已加入 Dock（原自动收录的容器保留）')
      return
    }
  }
  const cur = dockPicked.value
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
  await persistDockIds(next, cur.includes(id) ? '已从 Dock 移除' : '已加入 Dock')
}

async function moveDock(id, dir) {
  const cur = dockPicked.value
  const i = cur.indexOf(id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= cur.length) return
  const next = cur.slice()
  next.splice(j, 0, next.splice(i, 1)[0])
  await persistDockIds(next, '顺序已保存')
}

function resetDockAuto() {
  return persistDockIds([], '已恢复为自动收录全部容器')
}

function saveDockMax() {
  return savePref('dock.max', String(dockMax.value), 'Dock 数量上限已保存')
}

function onGroupsChange(e) {
  groups.value = e.groups || []
  if (e.reloadItems) loadItems()
}

// ---- 条目操作 ----
const netMode = ref('auto')
const probeCache = new Map()
// ---- 壁纸（与 Web 端共用 settings wallpaper） ----
// 壁纸预设取自主题变量（shared/theme.css），组件里不写死颜色
const WALLPAPER_PRESETS = {
  sky: '晨空', dawn: '晨曦', mint: '薄荷', violet: '紫罗兰', sakura: '樱粉', midnight: '午夜',
}
const wallpaper = ref(null)
// 背景分两条路径，**不要混**：
//   · 预设（key）→ 走 class（.page.wp-sky 等，渐变定义在 shared/theme.css）
//   · 自定义 URL  → 走内联 style
// ⚠️ 曾经写成 `background: WALLPAPER_PRESETS[key]`，而该映射存的是**中文名**（'晨空'），
//    这是非法 CSS 值 → 浏览器直接丢弃该声明 → 背景变白，且每个预设都如此，
//    表现为"点了没反应、只能选白色"。
const pageStyle = computed(() => {
  const w = wallpaper.value
  if (w && w.type === 'url' && w.value) {
    return { backgroundImage: `url("${w.value}")`, backgroundSize: 'cover', backgroundPosition: 'center', backgroundAttachment: 'fixed' }
  }
  return {}
})
const pageClass = computed(() => {
  const w = wallpaper.value
  const wp = w && w.type === 'preset' && w.value ? 'wp-' + w.value : ''
  // Dock 位置 class 挂在页面根上：内容区为 Dock 预留的方向依赖它。
  // ⚠️ 必须用 **dock-page-pos-** 前缀，不能直接用 dock-pos-* ——
  //    后者是 .dock-wrap 的定位规则（left:50% + translateX(-50%)），
  //    同一个 class 挂到 .page 上会让整个页面被水平平移 712px，
  //    连带把页面内的浮层推出视口（实测 prefs-mask left=-704）。
  //    教训：**页面根的 class 绝不能与子组件的定位 class 同名**。
  return [wp, 'dock-page-pos-' + dockLook.value.position].filter(Boolean).join(' ')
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
  const tpl = (allEngines.value[engine.value] || engines.bing).url
  window.open(tpl.replace('%s', encodeURIComponent(q)), '_blank')
}
function normUrl(u) {
  u = (u || '').trim()
  if (u && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'http://' + u
  return u
}
function openNew() {
  editing.value = {
    _title: '', _url: '', _lan: '', _wan: '', _icon: '',
    _group: activeGroup.value === '__all__' ? '' : activeGroup.value,
  }
}
function openEdit(it) {
  editing.value = {
    id: it.id,
    _title: it.title || '',
    _url: it.url || '',
    _lan: it.lan_url || '',
    _wan: it.wan_url || '',
    _icon: it.icon || '',
    _group: it.group_id || '',
  }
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
  const rawUrl = (e._url || '').trim()
  const rawLan = (e._lan || '').trim()
  const rawWan = (e._wan || '').trim()
  if (!t) { showToast('请填写标题'); return }
  if (!rawUrl && !rawLan && !rawWan) { showToast('主地址 / 内网 / 外网至少填一个'); return }
  const url = normUrl(rawUrl || rawLan || rawWan)
  const lan = normUrl(rawLan || url)
  const wan = normUrl(rawWan || url)
  const pos = e.id ? undefined : items.value.reduce((m, x) => Math.max(m, x.pos || 0), 0) + 1
  await localUpsert({
    id: e.id, title: t, url, lan_url: lan, wan_url: wan,
    icon: (e._icon || '').trim(), pos,
    group_id: e._group,
  })
  editing.value = null
  await loadItems()
  showToast('已保存（将同步到 NAS）')
}
// 打开 **NAS 端设置中心**（与网页端同一套：常规/外观/组件/搜索/设备/关于）。
// 走深链 ?settings=1（可选 &tab=devices），由 NAS 端 Web 应用解析后直接弹出设置中心。
// 地址优先用网关（http://<nas>:5666/app/kwinkguide，浏览器有 fnOS 登录态时最完整），
// 没有网关地址时回落到设备直连地址（<nas>:39232，Web 应用会自动自配对）。
async function openNasSettings(tab = '') {
  const { gatewayBase, nasOrigin } = await getConfig()
  const base = (gatewayBase || nasOrigin || '').replace(/\/+$/, '')
  if (!base) {
    showToast('还没有 NAS 地址：请先完成授权或配对')
    return
  }
  const url = base + '/?settings=1' + (tab ? '&tab=' + encodeURIComponent(tab) : '')
  // 用 chrome.tabs.create 而不是 window.open：
  //   ① tabs.create 由扩展后台执行，**不受浏览器弹窗拦截**（window.open 在无用户手势时会被拦）；
  //   ② 能在后台标签打开，不打断用户当前页面。
  try {
    chrome.tabs.create({ url })
  } catch (e) {
    window.open(url, '_blank', 'noopener')
  }
}

// ---- 页内偏好面板（WeTab 式：个人偏好就地改，立即生效）----
// 面板只放**个人偏好**（壁纸/引擎/启动分类/组件开关）——这些写的是 NAS 端同一份 settings，
// 改完立刻生效且两端一致；NAS 资源管理（设备吊销/容器/回收策略/多用户）留在 NAS 端设置中心，
// 面板底部给一个「前往 NAS 管理」入口。
const showPrefs = ref(false)
const prefTab = ref('appearance')
const prefGroups = [
  { id: 'appearance', label: '外观', icon: '🎨' },
  { id: 'search', label: '搜索', icon: '🔍' },
  { id: 'components', label: '组件', icon: '🧩' },
]
const defaultEngine = ref('bing')
// 壁纸预设的 class（颜色定义在 shared/theme.css，组件里不写死色值）
const wpClass = (key) => (key ? 'wp-' + key : 'wp-none')
const startupGroup = ref('__all__')
const wallpaperPreset = ref('')
const wallpaperUrl = ref('')

async function savePref(key, value, okMsg) {
  try {
    await setSetting(key, value)
    say(okMsg || '已保存', true)
    return true
  } catch (e) {
    say('保存失败：' + (e && e.message ? e.message : String(e)), false)
    return false
  }
}

// ⚠️ 参数是**预设 key 字符串**（不是 change 事件对象）——
//    模板里是 `@click="saveWallpaperPreset(key)"`。
//    曾经按事件对象写（读 e.target.value），导致传进来的字符串取不到 value →
//    每次都写成"默认" → 背景被清空成白色，且所有预设表现一致（像"点了锁死"）。
// ⚠️ 本地先生效、再保存到 NAS：壁纸是"看着变没变"的即时反馈，
//    不能因为 NAS 暂时不可达就点了没反应（保存失败会另外提示）。
async function saveWallpaperPreset(key) {
  const v = key || ''
  wallpaperPreset.value = v
  wallpaper.value = v ? { type: 'preset', value: v } : null   // 立即生效
  const ok = await savePref('wallpaper', v ? JSON.stringify({ type: 'preset', value: v }) : '', '壁纸已更新')
  if (!ok) say('壁纸已在本地生效，但未能保存到 NAS（联网后会自动同步）', false)
}
async function saveWallpaperUrl() {
  const u = (wallpaperUrl.value || '').trim()
  // 同样：先本地生效，再保存到 NAS
  wallpaper.value = u ? { type: 'url', value: u }
    : (wallpaperPreset.value ? { type: 'preset', value: wallpaperPreset.value } : null)
  const ok = await savePref('wallpaper', u ? JSON.stringify({ type: 'url', value: u }) : '', u ? '自定义壁纸已更新' : '已恢复预设壁纸')
  if (!ok) say('壁纸已在本地生效，但未能保存到 NAS（联网后会自动同步）', false)
}
async function saveStartupGroup() {
  await savePref('ui.startupGroup', startupGroup.value || '__all__', '启动分类已更新')
}
async function saveDefaultEngine() {
  engine.value = defaultEngine.value
  localStorage.setItem('kwinkguide.engine', defaultEngine.value)
  await savePref('search.engine', defaultEngine.value, '默认搜索引擎已更新')
}
async function addCustomEngine() {
  const name = (window.prompt('搜索引擎名称', '自定义') || '').trim()
  if (!name) return
  const url = (window.prompt('搜索地址（用 %s 代表关键词）', 'https://www.example.com/search?q=%s') || '').trim()
  if (!url || !url.includes('%s')) { say('地址必须包含 %s', false); return }
  customEngines.value = [...customEngines.value, { id: 'c' + Date.now().toString(36), name, url }]
  await savePref('search.engines', JSON.stringify(customEngines.value), '搜索引擎已添加')
}
async function removeCustomEngine(id) {
  customEngines.value = customEngines.value.filter((e) => e.id !== id)
  await savePref('search.engines', JSON.stringify(customEngines.value), '搜索引擎已删除')
}
async function savePrefBool(key, value, okMsg) {
  await savePref(key, value ? '1' : '0', okMsg)
}
const toggleWeather = () => {
  weatherEnabled.value = !weatherEnabled.value
  return savePrefBool('weather.enabled', weatherEnabled.value, weatherEnabled.value ? '已开启天气' : '已关闭天气')
}
const saveWeatherCity = () => savePref('weather.city', weatherCity.value || '北京', '天气城市已更新')
const toggleAutoIcons = () => {
  autoIcons.value = !autoIcons.value
  return savePrefBool('icons.auto', autoIcons.value, autoIcons.value ? '已开启站点图标自动获取' : '已关闭站点图标自动获取')
}
const toggleDock = () => {
  dockEnabled.value = !dockEnabled.value
  return savePrefBool('dock.enabled', dockEnabled.value, dockEnabled.value ? '已显示底部 Dock' : '已隐藏底部 Dock')
}

function openOptions() {
  // ⚠️ 插件新标签页**没有**设置弹层（那是 Web 端才有的 SettingsPage），
  // 这里必须打开扩展设置页。此前按钮绑的是不存在的 showSettings，点击毫无反应。
  try {
    chrome.runtime.openOptionsPage()
  } catch (e) {
    // 极少数环境 openOptionsPage 不可用 → 兜底直接开标签页
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })
    showToast('已打开扩展设置页')
  }
}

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
    probeDocker()
  }
})
onBeforeUnmount(() => clearInterval(clockTimer))
</script>

<template>
  <div class="page" :class="pageClass" :style="pageStyle">
    <Sidebar :groups="groups" :active="activeGroup" @select="activeGroup = $event" @change="onGroupsChange" />

    <div class="main-area" ref="mainArea">
      <header class="topbar">
        <div class="brand">
          <!-- 火车标记（与应用图标同一意象；inline SVG 以便跟随主题缩放） -->
          <div class="logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18">
              <rect x="6" y="4" width="12" height="12.6" rx="2.8" fill="none" stroke="currentColor" stroke-width="1.7" />
              <rect x="7.5" y="6.4" width="9" height="4.4" rx="1.4" fill="currentColor" />
              <circle cx="9.2" cy="14" r="1.3" fill="currentColor" />
              <circle cx="14.8" cy="14" r="1.3" fill="currentColor" />
              <circle cx="9.2" cy="18.7" r="1.9" fill="currentColor" />
              <circle cx="14.8" cy="18.7" r="1.9" fill="currentColor" />
              <path d="M4.6 21.2h6.2M13.2 21.2h6.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
            </svg>
          </div>
          <span class="brand-name">{{ activeGroupName }}</span>
        </div>

        <!-- 次级操作：同步 / 容器 / 设置（不再与时钟抢视觉权重） -->
        <div class="top-actions">
          <button v-if="!readOnly" class="ghost-btn" :disabled="syncing" @click="doSync"
                  :title="syncing ? '同步中' : '从 NAS 拉取最新数据'">{{ syncing ? '同步中…' : '同步' }}</button>
          <!-- 设置：页内展开个人偏好面板（WeTab 式），不跳转 -->
          <button v-if="!readOnly" class="ghost-btn" @click="showPrefs = !showPrefs"
                  :class="{ active: showPrefs }" title="个人偏好（就地修改，立即生效）">设置</button>
          <span v-else class="ro-badge">只读分享</span>
        </div>
      </header>

      <!-- 个人偏好浮层：悬浮在页面之上，不挤压原内容；控件规格与 NAS 设置中心同一份 -->
      <div v-if="showPrefs && !readOnly" class="prefs-mask" @click.self="showPrefs = false">
        <section class="prefs-dialog kg-controls" role="dialog" aria-modal="true" aria-label="个人偏好">
          <aside class="prefs-side">
            <div class="prefs-brand">
              <span class="prefs-logo" aria-hidden="true">⚙</span>
              <span>个人偏好</span>
            </div>
            <nav class="kg-nav" aria-label="偏好分组">
              <button
                v-for="g in prefGroups"
                :key="g.id"
                class="kg-nav-item"
                :class="{ active: prefTab === g.id }"
                @click="prefTab = g.id"
              ><span aria-hidden="true">{{ g.icon }}</span>{{ g.label }}</button>
            </nav>
            <button class="prefs-close" @click="showPrefs = false">收起</button>
          </aside>

          <div class="prefs-main">
            <template v-if="prefTab === 'appearance'">
              <h2>外观</h2>
              <div class="row col">
                <div class="row-info">
                  <div class="row-name">壁纸</div>
                  <div class="row-desc">预设渐变或自定义图片地址；与 NAS 网页端共用同一份设置，改一处两端都生效</div>
                </div>
                <div class="wp-grid">
                  <button
                    class="wp-thumb"
                    :class="[wpClass(''), { active: !wallpaperPreset }]"
                    title="默认"
                    @click="saveWallpaperPreset('')"
                  ></button>
                  <button
                    v-for="(name, key) in WALLPAPER_PRESETS"
                    :key="key"
                    class="wp-thumb"
                    :class="[wpClass(key), { active: wallpaperPreset === key }]"
                    :title="name"
                    @click="saveWallpaperPreset(key)"
                  ></button>
                </div>
              </div>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">自定义壁纸地址</div>
                  <div class="row-desc">填写图片 URL 覆盖预设；留空并保存即恢复预设</div>
                </div>
                <input v-model="wallpaperUrl" class="sp-input" type="text" placeholder="https://…/wall.jpg" @change="saveWallpaperUrl" />
              </div>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">启动分类</div>
                  <div class="row-desc">打开新标签页默认显示的分类</div>
                </div>
                <select class="sp-select" :value="startupGroup" @change="saveStartupGroup">
                  <option value="__all__">全部</option>
                  <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.icon || '📁' }} {{ g.name }}</option>
                </select>
              </div>
            </template>

            <template v-else-if="prefTab === 'search'">
              <h2>搜索</h2>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">默认搜索引擎</div>
                  <div class="row-desc">搜索框左侧默认选中的引擎</div>
                </div>
                <select class="sp-select" :value="defaultEngine" @change="saveDefaultEngine">
                  <option v-for="e in allEngines" :key="e.id" :value="e.id">{{ e.name }}</option>
                </select>
              </div>
              <div class="row col">
                <div class="row-info">
                  <div class="row-name">自定义搜索引擎</div>
                  <div class="row-desc">地址里的 %s 会被替换成关键词；与 NAS 端共用列表</div>
                </div>
                <div class="row-btns">
                  <button class="btn" @click="addCustomEngine">添加</button>
                </div>
                <div v-for="e in customEngines" :key="e.id" class="row">
                  <div class="row-info">
                    <div class="row-name">{{ e.name }}</div>
                    <div class="row-desc">{{ e.url }}</div>
                  </div>
                  <button class="mini-btn" @click="removeCustomEngine(e.id)">删除</button>
                </div>
              </div>
            </template>

            <template v-else>
              <h2>组件</h2>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">天气</div>
                  <div class="row-desc">NAS 侧代理公开天气源（30 分钟缓存），无需 API Key</div>
                </div>
                <input class="sp-input" type="text" :value="weatherCity" @change="saveWeatherCity" />
                <label class="switch"><input type="checkbox" :checked="weatherEnabled" @change="toggleWeather" /><span class="slider"></span></label>
              </div>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">站点图标自动获取</div>
                  <div class="row-desc">未填图标的条目由 NAS 抓取 favicon 并缓存；关闭后不产生外网请求</div>
                </div>
                <label class="switch"><input type="checkbox" :checked="autoIcons" @change="toggleAutoIcons" /><span class="slider"></span></label>
              </div>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">底部容器 Dock</div>
                  <div class="row-desc">页面底部居中的容器快捷栏，点击直达容器地址</div>
                </div>
                <label class="switch"><input type="checkbox" :checked="dockEnabled" @change="toggleDock" /><span class="slider"></span></label>
              </div>
              <div class="row-btns" style="margin-top:16px">
                <span class="row-desc" style="flex:1">设备吊销、容器管理、回收策略等在 NAS 端设置中心管理</span>
                <button class="btn" @click="openNasSettings()">前往 NAS 管理 →</button>
              </div>
            </template>
          </div>
        </section>
      </div>

      <!-- 主角区：时钟 + 搜索（参考极简版：时钟居中作视觉焦点，搜索独立成条） -->
      <div class="hero">
        <div class="clock">
          <div class="clock-time" aria-label="当前时间">{{ timeText }}</div>
          <div class="clock-date">{{ dateText }}</div>
        </div>
        <div class="search" role="search">
          <label class="sr-only" for="kg-search">搜索</label>
          <select id="kg-engine" class="search-engine" :value="engine" @change="setEngine($event.target.value)"
                  aria-label="搜索引擎">
            <option v-for="(e, k) in allEngines" :key="k" :value="k">{{ e.name }}</option>
          </select>
          <input
            id="kg-search"
            v-model="keyword"
            class="search-input"
            type="text"
            placeholder="搜索一下…"
            autocomplete="off"
            @keydown.enter="search"
          />
          <button class="search-btn" aria-label="搜索" @click="search">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8" />
              <path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <main class="content">
        <div v-if="unpaired" class="notice">
          尚未与 NAS 配对——打开
          <a href="#" @click.prevent="openOptions">插件设置（授权 / 直连地址）</a>
          完成「飞牛账号授权」或「配对码」后自动同步。
        </div>

        <WidgetRow
          :memorials="memorials"
          :weather-enabled="weatherEnabled"
          :weather-city="weatherCity"
          @open-settings="openNasSettings()"
        />

        <!-- 数据来源提示：本地库不可用而是用快照兜底时，明确告诉用户而不是静默 -->
        <div v-if="dataSource === 'snapshot'" class="source-tip">
          ⚠️ 本地缓存数据库暂时不可用，当前展示的是上次同步的快照（{{ items.length }} 条）；
          点「同步刷新」或重新授权可恢复。
        </div>

        <div class="tiles-panel">
        <!-- 🔴 空态必须自带「添加导航」入口（2026-10-23 修复，与 Web 端同一问题）
             「添加导航」磁贴只存在于下面的 grid 分支 → 零条目时进空态，
             磁贴不渲染，而空态只有一句"点「添加导航」新建"的提示文字 →
             用户点不到任何东西（实测：hasEmpty=true 但 hasTileAdd=false）。
             现在空态里放真正的按钮，走同一条 openNew 路径。 -->
        <div v-if="items.length === 0 && !unpaired" class="empty">
          <div class="empty-icon">+</div>
          <p>还没有导航条目</p>
          <p class="dim">点下面的按钮新建，或用左侧菜单切换分类</p>
          <button class="kg-empty-add" type="button" @click="openNew">＋ 添加导航</button>
        </div>
        <div v-else-if="visibleItems.length || items.length" class="grid">
          <div class="tile tile-add" @click="openNew">
            <div class="tile-icon"><span class="plus">＋</span></div>
            <div class="tile-title dim">添加导航</div>
          </div>
          <div v-for="it in visibleItems" :key="it.id" class="tile" role="button" tabindex="0"
               :aria-label="`打开 ${it.title || '未命名'}`" :title="it.url"
               @click="openItem(it)" @keydown.enter.prevent="openItem(it)" @keydown.space.prevent="openItem(it)">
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
        </div>
        </div>

      <!-- 底部中央 Dock：条目一键直达。空态也保留（否则清空后没入口再打开管理） -->
      <div v-if="dockItems.length || (dockEnabled && dockerAvailable)"
           class="dock-wrap" :class="dockAppearanceState.classes" :style="dockAppearanceState.style">
        <nav class="dock" aria-label="底部快捷栏">
          <button
            v-for="d in dockItems"
            :key="d.id"
            class="dock-item"
            :title="d.title + (d.url ? ' · ' + d.url : '')"
            @click="openItem(d)"
          >
            <span class="dock-icon">
              <img v-if="iconSrc(d) && !brokenIcons.has(d.id)" :src="iconSrc(d)" alt="" @error="brokenIcons.add(d.id)" />
              <span v-else class="dock-letter">{{ initial(d.title) }}</span>
            </span>
            <span class="dock-label">{{ d.title }}</span>
          </button>
          <!-- 管理入口贴在 Dock 内；设置归个人偏好，所以放在插件页内而不是只留 NAS 端 -->
          <button class="dock-item dock-manage" title="管理底部 Dock" @click="showDockManage = true">
            <span class="dock-icon dock-gear" aria-hidden="true">⚙</span>
            <span class="dock-label">管理</span>
          </button>
        </nav>
      </div>
      </main>
    </div>

    <!-- Dock 管理浮层：与 NAS 端同一份 settings，改完两端一致 -->
    <div v-if="showDockManage" class="dock-mask" @click.self="showDockManage = false">
      <section class="dock-dialog kg-controls" role="dialog" aria-modal="true" aria-label="管理底部 Dock">
        <header class="dock-dialog-head">
          <h3>管理底部 Dock</h3>
          <button class="mini-btn" @click="showDockManage = false" aria-label="关闭">✕</button>
        </header>

        <div class="row">
          <div class="row-info">
            <div class="row-name">最多显示</div>
            <div class="row-desc">上限 {{ DOCK_MAX_LIMIT }} 个；底部条太宽会盖住磁贴</div>
          </div>
          <input
            class="sp-input dock-max-input"
            type="number"
            min="1"
            :max="DOCK_MAX_LIMIT"
            :value="dockMaxRaw === '' ? String(dockMax) : dockMaxRaw"
            @change="dockMaxRaw = $event.target.value; saveDockMax()"
          />
        </div>
        <p v-if="!dockMaxValid" class="dim dock-warn">
          已按 {{ DOCK_MAX_DEFAULT }} 处理：数量必须是 1–{{ DOCK_MAX_LIMIT }} 的整数
        </p>

        <!-- 布局与外观：间隙 / 圆角 / 透明度 / 位置 / 对齐 / 偏移（与 NAS 端同一份 shared/dock.js）-->
        <div class="sec-title">布局与外观</div>

        <div class="row">
          <div class="row-info">
            <div class="row-name">组件间隙</div>
            <div class="row-desc">相邻 Dock 组件之间的空隙（px），{{ DOCK_GAP_MIN }}–{{ DOCK_GAP_MAX }}</div>
          </div>
          <input
            class="sp-input dock-num-input"
            type="number"
            :min="DOCK_GAP_MIN"
            :max="DOCK_GAP_MAX"
            :value="dockLook.gap"
            @change="persistDockLook('dock.gap', $event.target.value, 'Dock 间隙已更新')"
          />
        </div>

        <div class="row">
          <div class="row-info">
            <div class="row-name">圆角</div>
            <div class="row-desc">Dock 栏圆角（px），{{ DOCK_RADIUS_MIN }}–{{ DOCK_RADIUS_MAX }}；0 为直角</div>
          </div>
          <input
            class="sp-input dock-num-input"
            type="number"
            :min="DOCK_RADIUS_MIN"
            :max="DOCK_RADIUS_MAX"
            :value="dockLook.radius"
            @change="persistDockLook('dock.radius', $event.target.value, 'Dock 圆角已更新')"
          />
        </div>

        <div class="row">
          <div class="row-info">
            <div class="row-name">背景透明度</div>
            <div class="row-desc">百分比 {{ DOCK_OPACITY_MIN }}–{{ DOCK_OPACITY_MAX }}；越低越通透</div>
          </div>
          <input
            class="sp-input dock-num-input"
            type="number"
            :min="DOCK_OPACITY_MIN"
            :max="DOCK_OPACITY_MAX"
            :value="dockLook.opacity"
            @change="persistDockLook('dock.opacity', $event.target.value, 'Dock 透明度已更新')"
          />
        </div>

        <div class="row">
          <div class="row-info">
            <div class="row-name">位置</div>
            <div class="row-desc">左侧 / 右侧会改为纵向排列</div>
          </div>
          <select
            class="sp-select dock-sel-input"
            :value="dockLook.position"
            @change="persistDockLook('dock.position', $event.target.value, 'Dock 位置已更新')"
          >
            <option v-for="p in DOCK_POSITIONS" :key="p" :value="p">{{ dockPositionLabel(p) }}</option>
          </select>
        </div>

        <div class="row">
          <div class="row-info">
            <div class="row-name">对齐方式</div>
            <div class="row-desc">沿主轴方向：底部/顶部时为左右，左侧/右侧时为上下</div>
          </div>
          <select
            class="sp-select dock-sel-input"
            :value="dockLook.align"
            @change="persistDockLook('dock.align', $event.target.value, 'Dock 对齐已更新')"
          >
            <option v-for="a in DOCK_ALIGNS" :key="a" :value="a">{{ dockAlignLabel(a) }}</option>
          </select>
        </div>

        <div class="row">
          <div class="row-info">
            <div class="row-name">图标描边</div>
            <div class="row-desc">默认无描边（图标直接铺满）；也可加淡描边或实描边</div>
          </div>
          <select
            class="sp-select dock-sel-input"
            :value="dockLook.iconStyle"
            @change="persistDockLook('dock.iconStyle', $event.target.value, 'Dock 图标描边已更新')"
          >
            <option v-for="st in DOCK_ICON_STYLES" :key="st" :value="st">{{ dockIconStyleLabel(st) }}</option>
          </select>
        </div>
        <div class="row">
          <div class="row-info">
            <div class="row-name">边距偏移</div>
            <div class="row-desc">距离视口边缘的距离（px），{{ DOCK_OFFSET_MIN }}–{{ DOCK_OFFSET_MAX }}</div>
          </div>
          <input
            class="sp-input dock-num-input"
            type="number"
            :min="DOCK_OFFSET_MIN"
            :max="DOCK_OFFSET_MAX"
            :value="dockLook.offset"
            @change="persistDockLook('dock.offset', $event.target.value, 'Dock 偏移已更新')"
          />
        </div>

        <div class="dock-mode">
          <span class="row-desc">
            当前：<b>{{ dockCustom ? '自定义（按下面顺序）' : '自动收录全部容器' }}</b>
          </span>
          <button v-if="dockCustom" class="btn" @click="resetDockAuto">恢复自动</button>
        </div>

        <div v-if="dockPicked.length" class="dock-section">
          <div class="sec-title">已选条目（按此顺序显示）</div>
          <div v-for="(id, idx) in dockPicked" :key="id" class="dock-row">
            <span class="dock-idx">{{ idx + 1 }}</span>
            <span class="dock-row-icon">
              <img v-if="dockPickedItem(id) && iconSrc(dockPickedItem(id)) && !brokenIcons.has(id)"
                   :src="iconSrc(dockPickedItem(id))" alt="" @error="brokenIcons.add(id)" />
              <span v-else>{{ dockInitial(dockPickedItem(id)?.title) }}</span>
            </span>
            <span class="dock-row-name">{{ dockPickedItem(id)?.title || '（条目已删除）' }}</span>
            <button class="mini-btn" :disabled="idx === 0" title="上移" @click="moveDock(id, -1)">↑</button>
            <button class="mini-btn" :disabled="idx === dockPicked.length - 1" title="下移" @click="moveDock(id, 1)">↓</button>
            <button class="mini-btn" title="移出 Dock" @click="toggleDockPick(id)">✕</button>
          </div>
          <p v-if="dockPicked.length > dockMax" class="dim dock-warn">
            已选 {{ dockPicked.length }} 个，但上限 {{ dockMax }} 个——底部只显示前 {{ dockMax }} 个
          </p>
        </div>

        <div class="dock-section">
          <div class="sec-title">从现有导航中添加</div>
          <div class="dock-search">
            <input
              class="sp-input"
              type="search"
              :value="dockSearch"
              placeholder="搜索标题或地址…"
              aria-label="搜索现有导航"
              @input="dockSearch = $event.target.value"
            />
            <span v-if="dockSearch" class="dim">{{ dockCandidatesList.length }} / {{ dockCandidatesAll.length }}</span>
          </div>
          <div class="dock-grid">
            <button
              v-for="c in dockCandidatesList"
              :key="c.id"
              class="dock-chip"
              :class="{ picked: dockPicked.includes(c.id), auto: !dockCustom && dockAutoIds.includes(c.id) }"
              :title="c.title + ' · ' + c.url"
              @click="toggleDockPick(c.id)"
            >
              <span class="dock-chip-icon">
                <img v-if="iconSrc(c) && !brokenIcons.has(c.id)" :src="iconSrc(c)" alt="" @error="brokenIcons.add(c.id)" />
                <span v-else>{{ dockInitial(c.title) }}</span>
              </span>
              <span class="dock-chip-name">{{ c.title }}</span>
              <span class="dock-chip-tag">{{ dockTypeLabel(c.dockType) }}</span>
            </button>
          </div>
          <p v-if="!dockCandidatesList.length" class="dim">
            {{ dockSearch ? '没有匹配的导航，换个关键词试试' : '还没有可放进 Dock 的条目——先添加带地址的导航，或在 NAS 端收录容器' }}
          </p>
          <p v-else-if="dockSearch" class="dim">共 {{ dockCandidatesAll.length }} 个可添加条目，已按关键词过滤</p>
        </div>

        <footer class="dock-dialog-foot">
          <span class="row-desc">改动即时生效，并同步到你的其他设备</span>
          <button class="btn primary" @click="showDockManage = false">完成</button>
        </footer>
      </section>
    </div>

    <transition name="dialog">
      <div v-if="editing !== null" class="modal-mask" @click.self="editing = null">
        <div class="modal kg-controls" role="dialog" aria-modal="true"
             :aria-label="editing.id ? '编辑导航' : '添加导航'">
          <header class="modal-head">
            <h3>{{ editing.id ? '编辑导航' : '添加导航' }}</h3>
            <button type="button" class="modal-close" aria-label="关闭" @click="editing = null">✕</button>
          </header>

          <label class="field">
            <span class="field-label">标题 <i class="req">*</i></span>
            <input v-model="editing._title" type="text" placeholder="例如：Jellyfin 影视" @keydown.enter="save" />
          </label>
          <label class="field">
            <span class="field-label">主地址 <i class="req">*</i></span>
            <input v-model="editing._url" type="text" placeholder="例如：192.168.1.10:8096（自动补 http://）" @keydown.enter="save" />
          </label>
          <label class="field">
            <span class="field-label">所属分类</span>
            <select v-model="editing._group" class="field-select">
              <option value="">默认</option>
              <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.icon }} {{ g.name }}</option>
            </select>
          </label>
          <div class="two-col">
            <label class="field">
              <span class="field-label">内网地址</span>
              <input v-model="editing._lan" type="text" placeholder="局域网访问用" @keydown.enter="save" />
            </label>
            <label class="field">
              <span class="field-label">外网地址</span>
              <input v-model="editing._wan" type="text" placeholder="公网/域名访问用" @keydown.enter="save" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">图标 URL <span class="opt">可选</span></span>
            <input v-model="editing._icon" type="text" placeholder="留空则显示首字母色块" @keydown.enter="save" />
          </label>

          <div class="actions">
            <button type="button" class="btn" @click="editing = null">取消</button>
            <button type="button" class="btn primary" @click="save">保存</button>
          </div>
        </div>
      </div>
    </transition>

    <transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
    <div v-if="lastSync" class="sync-meta">上次同步 {{ new Date(lastSync).toLocaleTimeString() }} · v{{ manifestVersion }}</div>

    <!-- 右下角源码胶囊：与 NAS 端同款深色玻璃胶囊，链接到项目主仓库 -->
    <a class="repo-pill" :href="repoUrl" target="_blank" rel="noopener noreferrer"
       title="查看源码仓库" aria-label="查看源码仓库">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
      </svg>
      <span>源码</span>
    </a>
  </div>
</template>

<style scoped>
/* ═══════════════════════════════════════════════════════════════════
 * KwinkGuide 页面样式（Web 与插件两端内容一致，改动必须同步）
 * 设计基调：透明玻璃 + 现代简洁克制
 *   · 玻璃 = 半透明底 + 背景模糊 + 亮描边（描边不能省，否则浅色下会"融"进背景）
 *   · 间距只用 --sp-1..6 六级刻度，圆角只用 --radius-* 四级刻度
 *   · 强调色总面积 ≤5%，彩色只来自站点/应用图标本身
 * ═══════════════════════════════════════════════════════════════════ */

/* 玻璃工具类：@supports 不支持时自动退化为不透明面，保证可读 */
.glass {
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
}
@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .glass {
    -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
    backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  }
}

.page { min-height: 100vh; display: flex; }
.main-area { flex: 1; min-width: 0; display: flex; flex-direction: column; }

/* ── 顶栏：只放品牌与次级操作 ───────────────────────────────────── */
.topbar {
  display: flex; align-items: center; gap: var(--sp-4);
  padding: var(--sp-4) var(--sp-5) var(--sp-2);
}
.brand { display: flex; align-items: center; gap: var(--sp-3); flex-shrink: 0; min-width: 132px; }
.logo {
  width: 34px; height: 34px; border-radius: var(--radius-control);
  background: var(--accent); color: var(--on-accent);
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 8px var(--accent-weak);
}
.brand-name { font-weight: 650; font-size: var(--fs-h1); letter-spacing: 0.2px; }

.top-actions { display: flex; align-items: center; gap: var(--sp-2); margin-left: auto; flex-shrink: 0; }
.ghost-btn {
  min-height: 34px; padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-label); color: var(--text);
  background: var(--glass-bg); border: 1px solid var(--glass-border);
  border-radius: var(--radius-control);
  -webkit-backdrop-filter: blur(var(--glass-blur));
  backdrop-filter: blur(var(--glass-blur));
  transition: color .15s, border-color .15s, background .15s;
}
.ghost-btn:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
.ghost-btn:disabled { opacity: .55; cursor: default; }

/* ── 主角区：时钟 + 搜索 ───────────────────────────────────────── */
.hero {
  display: flex; flex-direction: column; align-items: center;
  gap: var(--sp-4); padding: var(--sp-5) var(--sp-5) var(--sp-5);
}
.clock { text-align: center; }
.clock-time {
  font-size: var(--fs-display); font-weight: 650; line-height: var(--lh-tight);
  letter-spacing: 0.5px; font-variant-numeric: tabular-nums;
}
.clock-date { font-size: var(--fs-label); color: var(--text-dim); margin-top: var(--sp-1); }

.search {
  width: 100%; max-width: 560px;
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-1) var(--sp-1) var(--sp-3);
  background: var(--glass-bg-strong); border: 1px solid var(--glass-border);
  border-radius: var(--radius-pill);
  box-shadow: var(--shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  transition: border-color .15s, box-shadow .15s;
}
.search:focus-within { border-color: var(--accent); box-shadow: var(--focus-ring); }
.search-engine {
  border: none; background: var(--accent-weak); color: var(--accent);
  border-radius: var(--radius-pill); padding: 6px 10px;
  font-size: var(--fs-label); outline: none; cursor: pointer; flex-shrink: 0;
}
.search-input {
  flex: 1; min-width: 0; border: none; background: transparent; outline: none;
  padding: var(--sp-2) 0; font-size: var(--fs-body); color: var(--text);
}
.search-input::placeholder { color: var(--text-dim); }
.search-btn {
  width: 34px; height: 34px; flex-shrink: 0; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--accent); color: var(--on-accent);
  transition: filter .15s, transform .15s;
}
.search-btn:hover { filter: brightness(1.08); transform: scale(1.04); }

/* ── 内容区：组件卡与磁贴共用 --shell-width，保证左右边界对齐 ────── */
/* Dock 悬浮在内容之上，内容区必须为它预留空间；预留方向随 Dock 位置变化，
   规则在 shared/dock.css 里按 .page.dock-pos-* 切换（与 NAS 端同一份）。 */
.content { flex: 1; padding: 0 var(--sp-5); }
.hint, .empty { text-align: center; color: var(--text-dim); padding-top: var(--sp-6); }
.hint { padding-top: 72px; }
.empty-icon {
  width: 64px; height: 64px; margin: 0 auto var(--sp-3);
  border-radius: var(--radius-icon); background: var(--glass-bg);
  border: 1px dashed var(--accent); color: var(--accent);
  display: flex; align-items: center; justify-content: center; font-size: 28px;
}
.dim { color: var(--text-dim); }
.source-tip {
  max-width: var(--shell-width); margin: 0 auto var(--sp-3);
  padding: var(--sp-3) var(--sp-4); border-radius: var(--radius-control);
  background: var(--notice-bg); color: var(--notice-text);
  border: 1px solid var(--notice-border);
  font-size: var(--fs-label); line-height: var(--lh-body);
}

/* ── 磁贴区 ──────────────────────────────────────────────────── */
.tiles-panel {
  max-width: var(--shell-width); margin: 0 auto;
  padding: var(--sp-5);
  background: var(--glass-bg); border: 1px solid var(--glass-border);
  border-radius: var(--radius-card); box-shadow: var(--card-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: var(--sp-3) var(--sp-4);
}
.tile {
  position: relative; padding: var(--sp-3) var(--sp-2) var(--sp-2);
  text-align: center; cursor: pointer; border-radius: var(--radius-icon);
  border: 1px solid transparent; background: transparent;
  transition: background .15s, border-color .15s, transform .15s;
}
.tile:hover { background: var(--glass-bg-strong); border-color: var(--glass-border); transform: translateY(-2px); }
.tile-icon {
  width: 46px; height: 46px; margin: 0 auto var(--sp-2);
  border-radius: var(--radius-icon); overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  background: var(--tile-icon-bg);
}
.tile-icon img { width: 100%; height: 100%; object-fit: cover; }
.tile-letter { color: var(--on-accent); font-size: 22px; font-weight: 700; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.tile-title {
  font-size: var(--fs-label); line-height: 1.4; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.badge {
  position: absolute; top: var(--sp-2); left: var(--sp-2);
  font-size: var(--fs-caption); padding: 1px 5px; border-radius: 6px;
  background: var(--accent-weak); color: var(--accent);
}
.tile-ops { position: absolute; top: var(--sp-1); right: var(--sp-1); display: none; gap: var(--sp-1); }
.tile:hover .tile-ops, .tile:focus-within .tile-ops { display: flex; }
.op {
  font-size: var(--fs-caption); padding: 3px 6px; border-radius: 6px;
  background: var(--card-solid); border: 1px solid var(--border); color: var(--text);
}
.op:hover { color: var(--accent); border-color: var(--accent); }
.op-danger:hover { color: var(--danger); border-color: var(--danger); }
.tile-add { border-style: dashed; border-color: var(--border); }
.tile-add:hover { border-color: var(--accent); }
.plus { font-size: 22px; color: var(--accent); line-height: 46px; }

/* ── 底部容器 Dock（保留参考 A 的底部 dock 形态）────────────────── */
/* ── 底部容器 Dock（保留参考 A 的底部 dock 形态）────────────────── */
/* ⚠️ Dock 的基础样式已抽到 shared/dock.css，与 NAS 端共用同一份。
   间隙/圆角/透明度/位置四项参数各写一份必然分叉，这里不再重复定义。 */

/* ── Dock 管理浮层（遮罩 + 居中面板，与偏好浮层同一形态）───── */
.dock-mask {
  position: fixed; inset: 0; z-index: 60;
  background: var(--mask);
  -webkit-backdrop-filter: blur(4px); backdrop-filter: blur(4px);
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4);
}
.dock-dialog {
  width: min(640px, 100%); max-height: 86vh; overflow-y: auto;
  background: var(--card); border: 1px solid var(--border);
  border-radius: var(--radius-card); box-shadow: var(--shadow);
  padding: var(--sp-5);
}

/* ── 条目编辑浮层（添加 / 编辑导航）────────────────────────────
 * 该弹窗此前只有 class、没有任何样式，标签与输入框全部是浏览器默认外观
 * （截图实测：标题/输入框横排、按钮带黑色原生边框）。这里按设计令牌补齐：
 *   遮罩 = 半透明 + 背景模糊；面板 = 实底 + 描边 + 面板阴影 + 16px 圆角
 *   字段标签 12px / 输入 42px 高 / 主按钮用强调色
 * 只做视觉与过渡，不改变保存、校验等任何行为。 */
.modal-mask {
  position: fixed; inset: 0; z-index: 80;
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4);
  background: var(--mask);
  -webkit-backdrop-filter: blur(6px) saturate(1.1);
  backdrop-filter: blur(6px) saturate(1.1);
}
.modal {
  width: min(460px, 100%);
  max-height: min(86vh, 720px);
  overflow-y: auto;
  padding: var(--sp-5);
  background: var(--card-solid);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--panel-shadow);
}
.modal-head {
  display: flex; align-items: center; gap: var(--sp-3);
  margin-bottom: var(--sp-4);
}
.modal-head h3 {
  display: flex; align-items: center; gap: var(--sp-2);
  margin: 0; font-size: var(--fs-h1); font-weight: 650; letter-spacing: .2px;
}
.modal-head h3::before {
  content: ''; width: 4px; height: 18px; border-radius: 2px;
  background: var(--accent);
}
.modal-close {
  margin-left: auto; width: 32px; height: 32px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-control);
  color: var(--text-dim); font-size: 13px; line-height: 1;
  transition: color .15s, background .15s;
}
.modal-close:hover { color: var(--text); background: var(--tile-icon-bg); }
.modal-close:focus-visible { box-shadow: var(--focus-ring); }

.field { display: block; margin-bottom: var(--sp-4); }
.field-label {
  display: block; margin-bottom: 6px;
  font-size: var(--fs-label); font-weight: 600; color: var(--text-dim);
  letter-spacing: .02em;
}
.req { color: var(--danger); font-style: normal; margin-left: 2px; }
.opt {
  margin-left: 6px; padding: 1px 6px; border-radius: var(--radius-pill);
  font-size: var(--fs-caption); font-weight: 500;
  color: var(--text-dim); background: var(--tile-icon-bg);
}
.field input {
  width: 100%; box-sizing: border-box; min-height: 42px;
  padding: 9px 12px;
  font: inherit; font-size: var(--fs-body); color: var(--text);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-control);
  outline: none;
  transition: border-color .15s, box-shadow .15s, background .15s;
}
.field input::placeholder { color: var(--text-dim); opacity: .72; }
.field input:hover { border-color: var(--border-strong); }
.field input:focus {
  border-color: var(--accent); background: var(--card-solid);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.field-select {
  width: 100%; box-sizing: border-box; min-height: 42px;
  padding: 9px 36px 9px 12px;
  font: inherit; font-size: var(--fs-body); color: var(--text);
  background-color: var(--input-bg);
  background-image:
    linear-gradient(45deg, transparent 50%, var(--text-dim) 50%),
    linear-gradient(135deg, var(--text-dim) 50%, transparent 50%);
  background-position:
    calc(100% - 18px) calc(50% + 1px),
    calc(100% - 13px) calc(50% + 1px);
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-control);
  outline: none;
  appearance: none; -webkit-appearance: none;
  cursor: pointer;
  transition: border-color .15s, box-shadow .15s, background-color .15s;
}
.field-select:hover { border-color: var(--border-strong); }
.field-select:focus {
  border-color: var(--accent); background-color: var(--card-solid);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); }
@media (max-width: 420px) {
  .two-col { grid-template-columns: 1fr; gap: 0; }
}

.actions {
  display: flex; justify-content: flex-end; align-items: center; gap: var(--sp-2);
  margin-top: var(--sp-5); padding-top: var(--sp-4);
  border-top: 1px solid var(--divider);
}
.actions .btn {
  min-height: 38px; padding: 0 18px; font-weight: 600;
  transition: color .15s, border-color .15s, background .15s, transform .1s, filter .15s;
}
.actions .btn:hover { border-color: var(--accent); color: var(--accent); }
.actions .btn.primary:hover { color: var(--on-accent); border-color: var(--accent); }
.actions .btn:active { transform: translateY(1px); }

/* 入场/退场：遮罩淡入，面板轻微上浮 + 缩放，位移只用 8px 保持克制 */
.dialog-enter-active, .dialog-leave-active { transition: opacity .18s ease; }
.dialog-enter-from, .dialog-leave-to { opacity: 0; }
.dialog-enter-active .modal, .dialog-leave-active .modal {
  transition: transform .18s cubic-bezier(.2, .8, .3, 1), opacity .18s ease;
}
.dialog-enter-from .modal, .dialog-leave-to .modal {
  transform: translateY(8px) scale(.98); opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .dialog-enter-active, .dialog-leave-active,
  .dialog-enter-active .modal, .dialog-leave-active .modal { transition: none; }
  .actions .btn:active { transform: none; }
}

/* ── 轻提示 ──────────────────────────────────────────────────── */
.toast {
  position: fixed; top: var(--sp-5); left: 50%; transform: translateX(-50%);
  background: var(--toast-bg); color: var(--on-accent);
  padding: var(--sp-3) var(--sp-4); border-radius: var(--radius-control);
  font-size: var(--fs-label); z-index: 99; box-shadow: var(--shadow);
  max-width: min(90vw, 420px); text-align: center;
}
.fade-enter-active, .fade-leave-active { transition: opacity .25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

/* ── 只读徽标 ────────────────────────────────────────────────── */
.ro-badge {
  align-self: center; font-size: var(--fs-caption); color: var(--accent);
  padding: 5px var(--sp-3); border-radius: var(--radius-pill);
  background: var(--accent-weak); border: 1px solid var(--accent);
  cursor: default;
}

/* ── 无障碍：焦点环（全局统一，不允许只改边框色）────────────────── */
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
  border-radius: var(--radius-control);
}
.tile:focus-visible { border-color: var(--accent); }

/* ── 动效可关闭（尊重 prefers-reduced-motion）──────────────────── */
@media (prefers-reduced-motion: reduce) {
  .tile, .dock-item, .ghost-btn, .search-btn, .widget { transition: none !important; transform: none !important; }
}

/* ── 响应式：五级断点 ────────────────────────────────────────── */
@media (max-width: 1120px) {
  .tiles-panel { padding: var(--sp-4); }
  .grid { grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); }
}
@media (max-width: 920px) {
  .hero { padding: var(--sp-4) var(--sp-4) var(--sp-4); }
  .clock-time { font-size: 26px; }
  .content { padding: 0 var(--sp-4) var(--sp-6); }
  .grid { grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: var(--sp-2) var(--sp-3); }
  .topbar { padding: var(--sp-3) var(--sp-4) var(--sp-1); }
  .brand { min-width: auto; }
}
@media (max-width: 720px) {
  .tiles-panel { padding: var(--sp-3); border-radius: var(--radius-control); }
  .clock-time { font-size: 22px; }
  .search { max-width: none; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(80px, 1fr)); }
  .tile-icon { width: 42px; height: 42px; }
  /* 窄屏：管理面板占满，避免 640px 面板在手机上左右留白、内容被压扁 */
  .dock-dialog { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; padding: var(--sp-4); }
  .dock-mask { padding: 0; }
}
@media (max-width: 480px) {
  .topbar { flex-wrap: wrap; gap: var(--sp-2); }
  .brand-name { font-size: var(--fs-h2); }
  .top-actions { margin-left: auto; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: var(--sp-2); }
  .tile-icon { width: 38px; height: 38px; }
  /* Dock 的窄屏适配（隐藏文字只留图标）已随基础样式迁到 shared/dock.css */
}

/* ── 个人偏好浮层：悬浮在页面之上（不挤压原内容）────────────────── */
.prefs-mask {
  position: fixed; inset: 0; z-index: 70;
  background: var(--mask);
  -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px);
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-5);
}
.prefs-dialog {
  display: flex; width: min(920px, 94vw); max-height: 86vh;
  background: var(--card-solid); border: 1px solid var(--border);
  border-radius: var(--radius-card); box-shadow: var(--panel-shadow);
  overflow: hidden;
}
.prefs-side {
  width: 190px; flex-shrink: 0; display: flex; flex-direction: column; gap: var(--sp-1);
  padding: var(--sp-4) var(--sp-3);
  background: var(--input-bg); border-right: 1px solid var(--divider);
}
.prefs-brand {
  display: flex; align-items: center; gap: var(--sp-2);
  font-weight: 700; padding: 4px 8px var(--sp-3);
}
.prefs-logo {
  width: 26px; height: 26px; border-radius: 8px; background: var(--accent);
  color: var(--on-accent); display: flex; align-items: center; justify-content: center; font-size: 13px;
}
.prefs-close {
  margin-top: auto; padding: 9px 12px; border-radius: var(--radius-control);
  font-size: var(--fs-label); color: var(--text-dim); border: 1px solid var(--border);
  background: var(--card-solid);
}
.prefs-close:hover { color: var(--accent); border-color: var(--accent); }
.prefs-main { flex: 1; padding: var(--sp-5) var(--sp-5) var(--sp-5) var(--sp-5); overflow-y: auto; }
.prefs-main h2 { font-size: 18px; margin-bottom: var(--sp-4); }
@media (max-width: 720px) {
  .prefs-mask { padding: 0; align-items: stretch; }
  .prefs-dialog { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; flex-direction: column; }
  .prefs-side { width: 100%; flex-direction: row; align-items: center; overflow-x: auto; border-right: none; border-bottom: 1px solid var(--divider); }
  .prefs-brand { display: none; }
  .prefs-close { margin-top: 0; }
  .prefs-main { padding: var(--sp-4); }
}
@media (max-width: 720px) {
  .prefs-panel { margin: 0 var(--sp-3) var(--sp-3); padding: var(--sp-3); }
  .prefs-foot { flex-direction: column; align-items: flex-start; }
}

/* ── 右下角源码胶囊（与 NAS 端 fn-app-chrome 同款） ───────────── */
.repo-pill {
  position: fixed; right: 14px; bottom: 14px; z-index: 50;
  display: inline-flex; align-items: center; gap: 6px;
  padding: 7px 12px; border-radius: var(--radius-pill);
  border: 1px solid rgba(127,127,127,.35);
  background: rgba(24,24,24,.82); color: var(--on-accent);
  font-size: var(--fs-label); font-weight: 500; line-height: 1;
  text-decoration: none;
  box-shadow: 0 2px 8px rgba(0,0,0,.25);
  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
  transition: background .15s, transform .15s;
}
/* NAS 端的悬停是「深色容器上叠 16% 白」（fn-chrome-btn:hover）。
   单个 <a> 无法叠层，用等价的实色：24 + 16% 白 ≈ 61，悬停明显提亮。 */
.repo-pill:hover { background: rgba(61,61,61,.82); transform: translateY(-1px); }
.repo-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.repo-pill svg { display: block; }
@media (max-width: 720px) {
  .repo-pill { right: 10px; bottom: 10px; padding: 7px 9px; }
  .repo-pill span { display: none; }
}
</style>

