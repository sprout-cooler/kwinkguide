<script setup>
// 主页：侧栏分类 + 组件行（纪念日/天气/待办/笔记/系统状态/热榜）+ 导航网格 + 设置中心
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { api, ensureAuth, selfPair, clearAuth, getAuth, pushDelete, pushUpsert, apiUrl } from './api.js'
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
} from '../../shared/dock.js'

// ---- 状态 ----
const items = ref([])
const groups = ref([])
const activeGroup = ref('__all__')
const memorials = ref([])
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
// 深链指定的设置标签（空=默认「常规」）
const settingsTab = ref('')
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
  dockEnabled.value = (await getServerSetting('dock.enabled', '1')) !== '0'
  dockIdsRaw.value = await getServerSetting('dock.items', '')
  dockMaxRaw.value = await getServerSetting('dock.max', '')
  dockGapRaw.value = await getServerSetting('dock.gap', '')
  dockRadiusRaw.value = await getServerSetting('dock.radius', '')
  dockOpacityRaw.value = await getServerSetting('dock.opacity', '')
  dockPositionRaw.value = await getServerSetting('dock.position', '')
  dockAlignRaw.value = await getServerSetting('dock.align', '')
  dockOffsetRaw.value = await getServerSetting('dock.offset', '')
  dockIconStyleRaw.value = await getServerSetting('dock.iconStyle', '')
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
// Docker 可用性：容器按钮 / Dock / 容器面板在不可用时**整体隐藏**，
// 而不是让用户点了看到空面板。数据来自系统状态接口（30s 已在轮询，不额外发请求）。
const dockerAvailable = ref(false)
async function probeDocker() {
  try {
    const r = await api.containers()
    dockerAvailable.value = !!(r && r.available)
  } catch {
    dockerAvailable.value = false
  }
}

// 底部容器 Dock：把条目提到页面底部，一键直达。
// 计算逻辑收敛到 shared/dock.js（两端同源）：默认模式=全部容器按 pos，
// 自定义模式=用户挑选的条目与顺序；showDockManage 控制管理面板浮层。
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
  readOnly: readOnly.value,
  idsRaw: dockIdsRaw.value,
  maxRaw: dockMaxRaw.value,
}))
// 解析后的外观参数 + 落到 DOM 的 class/CSS 变量
const dockLook = computed(() => parseDockAppearance({
  gap: dockGapRaw.value, radius: dockRadiusRaw.value, opacity: dockOpacityRaw.value,
  position: dockPositionRaw.value, align: dockAlignRaw.value, offset: dockOffsetRaw.value,
  iconStyle: dockIconStyleRaw.value,
}))
const dockAppearanceState = computed(() => dockAppearance(dockLook.value))

// ---- Dock 管理（个人偏好，两端同步）----
// 挑选哪些条目进 Dock + 排序 + 数量上限 + 从现有导航中检索，全部写回同一份 settings。
const showDockManage = ref(false)
const dockSearch = ref('')
// 候选含容器与普通导航（"添加现有导航"的入口）；检索在前端做，数据量级是几十条，无需防抖
const dockCandidatesAll = computed(() => dockCandidates(items.value))
const dockCandidatesList = computed(() => searchDockCandidates(dockCandidatesAll.value, dockSearch.value))
const dockPicked = computed(() => parseDockIds(dockIdsRaw.value))
const dockCustom = computed(() => dockPicked.value.length > 0)
const dockMax = computed(() => (dockMaxRaw.value === '' ? DOCK_MAX_DEFAULT : parseDockMax(dockMaxRaw.value)))
const dockMaxValid = computed(() => parseDockMax(dockMaxRaw.value) === Number(dockMaxRaw.value))
// 默认模式下自动收录的容器 id：用于在候选上标"自动"并阻止误以为取消=删除
const dockAutoIds = computed(() => (dockCustom.value ? [] : computeDockItems({
  items: items.value, enabled: true, available: true, idsRaw: '', maxRaw: dockMaxRaw.value,
}).map((i) => i.id)))

function dockPickedItem(id) {
  return items.value.find((i) => i.id === id) || null
}

async function persistDockIds(next, okMsg) {
  // ⚠️ 必须先留旧值：失败回滚要恢复的是"改之前"的值，不是改之后的。
  const prev = dockIdsRaw.value
  dockIdsRaw.value = JSON.stringify(next)
  try {
    await setServerSetting('dock.items', dockIdsRaw.value)
  } catch (e) {
    dockIdsRaw.value = prev
    toast.value = '保存失败：' + (e && e.message ? e.message : String(e))
    setTimeout(() => { toast.value = '' }, 2400)
    return
  }
  toast.value = okMsg
  setTimeout(() => { toast.value = '' }, 1600)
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
  try {
    await setServerSetting(key, String(nextValue))
  } catch (e) {
    rawRef.value = prev
    toast.value = '保存失败：' + (e && e.message ? e.message : String(e))
    setTimeout(() => { toast.value = '' }, 2400)
    return
  }
  toast.value = okMsg
  setTimeout(() => { toast.value = '' }, 1600)
}

function toggleDockPick(id) {
  // 默认模式下点"加入"：先把当前自动收录的容器**快照成基底**再追加，
  // 否则"只想加一个书签"会把整排容器挤掉（改了 A 结果 B 也变了）。
  if (!dockCustom.value) {
    const base = dockAddFromBaseline(id, items.value, dockMaxRaw.value)
    if (base.includes(id)) return persistDockIds(base, '已加入 Dock（原自动收录的容器保留）')
  }
  const cur = dockPicked.value
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
  return persistDockIds(next, cur.includes(id) ? '已从 Dock 移除' : '已加入 Dock')
}

function moveDock(id, dir) {
  const cur = dockPicked.value
  const i = cur.indexOf(id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= cur.length) return
  const next = cur.slice()
  next.splice(j, 0, next.splice(i, 1)[0])
  return persistDockIds(next, '顺序已保存')
}

function resetDockAuto() {
  // 清空 = 回到"自动收录全部容器"，这是 escape hatch：用户挑乱了要能一键还原
  return persistDockIds([], '已恢复为自动收录全部容器')
}

async function saveDockMax() {
  await setServerSetting('dock.max', String(dockMax.value))
  toast.value = 'Dock 数量上限已保存'
  setTimeout(() => { toast.value = '' }, 1600)
}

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

// ---- 数据操作 ----
// 打开「新建条目」弹层。
// 空态按钮与网格里的「添加导航」磁贴走**同一条路径**，避免两处行为漂移。
// ⚠️ 不能直接 editing.value = null —— 模板里是 v-if="editing !== null"，
//    赋 null 弹层不渲染。传 { id: '' }：editing.id 为空 → ItemModal 收到 null → 走新增模式。
function openAddItem() {
  if (readOnly.value) { showToast('只读分享链接不可修改'); return }
  editing.value = { id: '' }
}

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
// 壁纸预设取自主题变量（shared/theme.css），组件里不写死颜色
// 壁纸预设只保存 key；背景由 class 决定（渐变定义在 shared/theme.css）。
// ⚠️ 不要把 CSS 变量名当 background 的值写进内联 style —— 那是无效声明，
//    会被浏览器丢弃（背景变白、点了像没反应）。详见 shared/theme.css 的说明。
const WALLPAPER_PRESET_KEYS = ['sky', 'dawn', 'mint', 'violet', 'sakura', 'midnight']
const wallpaper = ref(null)
const pageStyle = computed(() => {
  const w = wallpaper.value
  if (w && w.type === 'url' && w.value) {
    return { backgroundImage: `url("${w.value}")`, backgroundSize: 'cover', backgroundPosition: 'center', backgroundAttachment: 'fixed' }
  }
  return {}
})
const pageClass = computed(() => {
  const w = wallpaper.value
  const wp = w && w.type === 'preset' && WALLPAPER_PRESET_KEYS.includes(w.value) ? 'wp-' + w.value : ''
  // Dock 位置 class 挂在页面根上：内容区为 Dock 预留的方向依赖它。
  // ⚠️ 必须用 **dock-page-pos-** 前缀，不能直接用 dock-pos-* ——
  //    后者是 .dock-wrap 的定位规则（left:50% + translateX(-50%)），
  //    同一个 class 挂到 .page 上会让整个页面被水平平移 712px，
  //    连带把页面内的浮层推出视口（实测 prefs-mask left=-704）。
  //    教训：**页面根的 class 绝不能与子组件的定位 class 同名**。
  return [wp, 'dock-page-pos-' + dockLook.value.position].filter(Boolean).join(' ')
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

// 深链：?settings=1（可选 &tab=devices）→ 直接打开设置中心。
// 插件新标签页的「设置」按钮就是用它跳到 NAS 端这套设置界面的。
function readSettingsDeepLink() {
  try {
    const q = new URLSearchParams(location.search)
    if (q.get('settings') === '1') return { open: true, tab: q.get('tab') || '' }
    if (location.hash === '#settings') return { open: true, tab: '' }
  } catch { /* ignore */ }
  return { open: false, tab: '' }
}

onMounted(async () => {
  clockTimer = setInterval(() => (now.value = new Date()), 1000)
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
    probeDocker()
    // 深链进入：立刻打开设置中心（不等用户点）
    const deep = readSettingsDeepLink()
    if (deep.open) {
      showSettings.value = true
      settingsTab.value = deep.tab
    }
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
  try { if (wsConn) wsConn.close() } catch { /* ignore */ }
})
</script>

<template>
  <div class="page" :class="pageClass" :style="pageStyle">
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
          <button v-if="!readOnly && dockerAvailable" class="ghost-btn" @click="showDocker = true" title="管理 Docker 容器">容器</button>
          <button v-if="!readOnly" class="ghost-btn" @click="showSettings = true" title="设置">设置</button>
          <span v-else class="ro-badge">只读分享</span>
        </div>
      </header>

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
        <div v-if="loading" class="hint">加载中…</div>
        <template v-else>
          <WidgetRow
            :memorials="memorials"
            :weather-enabled="weatherEnabled"
            :weather-city="weatherCity"
            @open-settings="readOnly ? null : (showSettings = true)"
          />

        <div class="tiles-panel">
          <!-- 🔴 空态必须自带「添加导航」入口（2026-10-23 修复）
               此前「添加导航」磁贴只存在于 v-else 的 grid 分支里，
               → 分类下无条目时它根本不渲染，空态只有一句"点「添加导航」新建"的提示文字，
               用户点不到任何东西 → 表现为"点击添加条目无响应"。
               实测：纯 Docker 容器版首次使用（数据为空）必然命中；
               fnOS 版用同一份 App.vue，同样受影响。
               修法：空态里放一个真正的按钮，走同一条 openEdit 路径。 -->
          <div v-if="visibleItems.length === 0" class="empty">
            <div class="empty-icon">+</div>
            <p>这个分类还没有条目</p>
            <p v-if="!readOnly" class="dim">点下面的按钮新建，或用左侧菜单切换分类</p>
            <button
              v-if="!readOnly"
              class="empty-add-btn"
              type="button"
              @click="openAddItem"
            >＋ 添加导航</button>
          </div>
          <div v-else class="grid">
            <div
              v-for="it in visibleItems"
              :key="it.id"
              class="tile"
              role="button"
              tabindex="0"
              :aria-label="`打开 ${it.title || '未命名'}`"
              :title="it.url"
              @click="openItem(it)"
              @keydown.enter.prevent="openItem(it)"
              @keydown.space.prevent="openItem(it)"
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

            <div v-if="!readOnly" class="tile tile-add" @click="openAddItem">
              <div class="tile-icon"><span class="plus">＋</span></div>
              <div class="tile-title dim">添加导航</div>
            </div>
          </div>
        </div>
        </template>

      <!-- 底部中央 Dock：条目一键直达。空态也保留（否则清空后就没有任何入口再打开管理） -->
      <div v-if="(dockItems.length || (dockEnabled && dockerAvailable && !readOnly))"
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
          <!-- 管理入口贴在 Dock 内，不另开顶栏按钮（它本来就常驻可见） -->
          <button class="dock-item dock-manage" title="管理底部 Dock" @click="showDockManage = true">
            <span class="dock-icon dock-gear" aria-hidden="true">⚙</span>
            <span class="dock-label">管理</span>
          </button>
        </nav>
      </div>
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
    <DockerPanel v-if="showDocker && dockerAvailable" @close="showDocker = false" @changed="onDockerChanged" />

    <!-- Dock 管理浮层（个人偏好，两端同步）：挑选条目 + 排序 + 数量上限 -->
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

        <!-- 布局与外观：间隙 / 圆角 / 透明度 / 位置 / 对齐 / 偏移 -->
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
    <SettingsPage
      v-if="showSettings"
      :initial-tab="settingsTab"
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
/* Dock 悬浮在内容之上，内容区必须为它预留空间，否则最后一行磁贴会被压住。
   ⚠️ 预留的**方向**取决于 Dock 位置（底部/顶部/左/右），规则在 shared/dock.css
   里按 .page.dock-pos-* 切换 —— 这里不再写死 padding-bottom。 */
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
/* 空态的「添加导航」按钮（2026-10-23 修复：空态原本没有任何可点的添加入口）。
   样式复用现有变量，不写死色值 —— 主题纪律要求两端变量齐全。 */
.empty-add-btn {
  margin-top: var(--sp-4);
  padding: var(--sp-2) var(--sp-5);
  border-radius: var(--radius-control);
  border: 1px solid var(--accent);
  background: var(--glass-bg);
  color: var(--accent);
  font-size: var(--fs-body); line-height: var(--lh-body);
  cursor: pointer;
  transition: background .15s, border-color .15s, transform .15s;
}
.empty-add-btn:hover { background: var(--glass-bg-strong); }
.empty-add-btn:active { transform: scale(0.98); }
.empty-add-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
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
/* ⚠️ Dock 的基础样式（.dock-wrap / .dock / .dock-item / 位置 class）已抽到
   shared/dock.css，两端共用同一份 —— 间隙/圆角/透明度/位置四项参数一旦各写一份
   必然分叉。此处只保留与本页面布局强相关的部分。 */

/* ── Dock 管理浮层 ──────────────────────────────────────────────
   遮罩 fixed + blur：与插件端偏好浮层同一形态，悬浮在页面之上不挤压内容。 */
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
@media (max-width: 760px) {
  .dock-dialog { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; padding: var(--sp-4); }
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
}
@media (max-width: 480px) {
  .topbar { flex-wrap: wrap; gap: var(--sp-2); }
  .brand-name { font-size: var(--fs-h2); }
  .top-actions { margin-left: auto; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: var(--sp-2); }
  .tile-icon { width: 38px; height: 38px; }
  /* Dock 的窄屏适配（隐藏文字只留图标）已随基础样式迁到 shared/dock.css */
}
</style>

