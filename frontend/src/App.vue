<script setup>
// 主页：侧栏分类 + 组件行（纪念日/天气/待办/笔记/系统状态/热榜）+ 导航网格 + 设置中心
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { api, ensureAuth, selfPair, clearAuth, getAuth, pushDelete, pushUpsert, apiUrl } from './api.js'
import { uuidV7 } from './uuid.js'
import {
  loadGroups, saveGroups, loadMemorials, pickGroupIcon,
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
// 内外网判断与「打开哪个地址」与插件端共用同一份（shared/net-env.js），不允许各写一份
import { resolveNavUrl, NET_TIP_NO_URL } from '../../shared/net-env.js'
// 标签规整/读取与插件端共用同一份（shared/tags.js）
import { tagsOf } from '../../shared/tags.js'
// 当前分类选中态的校正规则与插件端共用同一份（shared/active-group.js）
import { resolveActiveGroup } from '../../shared/active-group.js'

// ---- 状态 ----
const items = ref([])
const groups = ref([])
const activeGroup = ref('__all__')
// 「启动分类」只在首次加载应用一次；之后同步/刷新必须保留用户当前选中的分类
let groupInitialized = false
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
const searchInput = ref(null)

/**
 * ⌘/Ctrl + K 聚焦搜索框。
 * 只新增键盘焦点这一层交互（搜索是导航页最高频动作），搜索本身的逻辑未改。
 */
function focusSearch(e) {
  if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
    e.preventDefault()
    if (searchInput.value) { searchInput.value.focus(); searchInput.value.select() }
  }
}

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
  // 分类选中态：首次加载才应用「启动分类」；同步/刷新保留当前选中；
  // 仅当该分类已被删除时复位「全部」（此前无条件赋值 → 同步后从当前分类跳回全部）
  const r = resolveActiveGroup({
    current: activeGroup.value,
    startup: await getServerSetting('ui.startupGroup', '__all__'),
    groupIds: groups.value.map((g) => g.id),
    initialized: groupInitialized,
  })
  groupInitialized = true
  if (r.changed) {
    activeGroup.value = r.active
    activeTag.value = ''
  }
}

// ---- 分类 ----
const visibleItems = computed(() => {
  if (activeGroup.value === '__all__') return items.value
  return items.value.filter((i) => i.group_id === activeGroup.value)
})
// 标签筛选：只列出「当前分类内实际出现的标签」，避免筛出空结果
const activeTag = ref('')
const tagOptions = computed(() => {
  const set = new Set()
  for (const it of visibleItems.value) for (const t of tagsOf(it)) set.add(t)
  return [...set]
})
const shownItems = computed(() => {
  if (!activeTag.value) return visibleItems.value
  return visibleItems.value.filter((it) => tagsOf(it).includes(activeTag.value))
})
// 切换分类时清掉标签筛选：不同分类的标签集合不同，保留会看到"空分类"
function pickGroup(id) {
  activeGroup.value = id
  activeTag.value = ''
}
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

// 新建分类：只走一条路径（nav.groups + saveGroups），
// 侧栏「＋」与条目弹窗的「＋ 新建分类…」都调它，避免出现两套分类创建逻辑。
// 返回新建的分类，供弹窗建完即选中。
async function createGroup(name) {
  const g = { id: uuidV7(), name: String(name || '').trim(), icon: pickGroupIcon() }
  groups.value.push(g)
  await saveGroups(groups.value)
  return g
}

async function handleGroupChange(e) {
  try {
    if (e.op === 'add') {
      const g = await createGroup(e.name)
      // 设置页里新建分类不该把侧栏切走（keepView），侧栏「＋」照旧切到新分类
      if (!e.keepView) activeGroup.value = g.id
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
          GroupID: '', Tags: tagsOf(it), Pos: it.pos || 0,
          ContainerID: it.container_id || '', Payload: '{}',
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

// ---- 移动到分类（条目操作 + 拖拽到侧栏分类，走同一条同步写入）----
const moving = ref(null)
function groupNameOf(gid) {
  if (!gid) return '默认'
  const g = groups.value.find((x) => x.id === gid)
  return g ? g.name : '默认'
}
async function doMove(it, gid) {
  if (readOnly.value) { showToast('只读分享链接不可修改'); return }
  const target = gid || ''
  if ((it.group_id || '') === target) { moving.value = null; return }
  try {
    await pushUpsert({
      ID: it.id, Type: it.type || 'link', Title: it.title || '', URL: it.url || '',
      LanURL: it.lan_url || '', WanURL: it.wan_url || '', Icon: it.icon || '',
      GroupID: target, Tags: tagsOf(it), Pos: it.pos || 0,
      ContainerID: it.container_id || '', Payload: '{}',
    }, (it.rev || 0) + 1)
    moving.value = null
    await loadItems()
    showToast(`已移动到「${groupNameOf(target)}」`)
  } catch (e) {
    showToast('移动失败：' + e.message)
  }
}
function onTileDrag(e, it) {
  if (readOnly.value) return
  try {
    e.dataTransfer.setData('text/plain', it.id)
    e.dataTransfer.effectAllowed = 'move'
  } catch { /* 没有 dataTransfer 的环境直接忽略 */ }
}
function moveByDrag({ id, groupId }) {
  const it = items.value.find((x) => x.id === id)
  if (it) doMove(it, groupId)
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
// 磁贴副标题：只显示主机名（去掉协议与路径），让"模块卡"有可读的第二行信息
function hostOf(it) {
  const u = (it && (it.url || it.lan_url || it.wan_url)) || ''
  if (!u) return ''
  try { return new URL(u).host } catch { return u.replace(/^https?:\/\//i, '').split('/')[0] }
}
// 打开优先级：按网络环境（net.mode: auto/lan/wan）选择地址。
// 判断规则与兜底全部在 shared/net-env.js（两端同一份），这里只传当前模式：
//   · 内外网都填了 → 内网环境开内网地址、外网环境开外网地址；
//   · 只有一个地址 → 不探测，直接打开；
//   · 判断失败 → 回落外网地址，保证点得开。
const netMode = ref('auto')
async function openItem(it) {
  const r = await resolveNavUrl(it, { mode: netMode.value })
  if (!r.url) {
    showToast(NET_TIP_NO_URL)
    return
  }
  window.open(r.url, '_blank')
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
// 插件新标签页的「设置」按钮就是用它跳到 NAS 端这套设置界面。
function readSettingsDeepLink() {
  try {
    const q = new URLSearchParams(location.search)
    if (q.get('settings') === '1') return { open: true, tab: q.get('tab') || '' }
    if (location.hash === '#settings') return { open: true, tab: '' }
  } catch { /* ignore */ }
  return { open: false, tab: '' }
}

onMounted(async () => {
  // 快捷键先挂上：初始化失败也不影响搜索聚焦
  window.addEventListener('keydown', focusSearch)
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
  window.removeEventListener('keydown', focusSearch)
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
      @select="pickGroup"
      @change="handleGroupChange"
      @move="moveByDrag"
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
          <div class="brand-text">
            <span class="brand-eyebrow">KWINK · NAV CONSOLE</span>
            <span class="brand-name">{{ activeGroupName }}</span>
          </div>
        </div>

        <!-- 次级操作：同步 / 容器 / 设置（不与时钟抢视觉权重） -->
        <div class="top-actions">
          <button v-if="!readOnly" class="ghost-btn sync-btn" :disabled="syncing" @click="doSync"
                  :title="syncing ? '同步中' : '从 NAS 拉取最新数据'">
            <i class="led" :class="{ busy: syncing }" aria-hidden="true"></i>
            <span>{{ syncing ? '同步中…' : '同步' }}</span>
          </button>
          <button v-if="!readOnly && dockerAvailable" class="ghost-btn" @click="showDocker = true" title="管理 Docker 容器">容器</button>
          <button v-if="!readOnly" class="ghost-btn" @click="showSettings = true" title="设置">设置</button>
          <span v-else class="ro-badge">只读分享</span>
        </div>
      </header>

      <!-- 主角区：左侧读数（时钟 + 概览），右侧命令条（引擎 + 搜索） -->
      <div class="hero">
        <div class="hero-clock">
          <span class="hero-kicker">LOCAL TIME · NAS 控制台</span>
          <div class="clock">
            <div class="clock-time" aria-label="当前时间">{{ timeText }}</div>
            <div class="clock-date">{{ dateText }}</div>
          </div>
          <div class="hero-stat">
            <span class="stat"><b>{{ visibleItems.length }}</b> 条导航</span>
            <span class="stat-sep" aria-hidden="true"></span>
            <span class="stat">{{ groups.length }} 个分组</span>
          </div>
        </div>

        <div class="hero-search">
          <div class="search" role="search">
            <label class="sr-only" for="kg-search">搜索</label>
            <select id="kg-engine" class="search-engine" :value="engine" @change="setEngine($event.target.value)"
                    aria-label="搜索引擎">
              <option v-for="(e, k) in allEngines" :key="k" :value="k">{{ e.name }}</option>
            </select>
            <input
              id="kg-search"
              ref="searchInput"
              v-model="keyword"
              class="search-input"
              type="text"
              placeholder="搜索关键词，回车直达…"
              autocomplete="off"
              @keydown.enter="search"
            />
            <kbd class="search-kbd" aria-hidden="true">Ctrl K</kbd>
            <button class="search-btn" aria-label="搜索" @click="search">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8" />
                <path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              </svg>
            </button>
          </div>
          <div class="search-hint">
            引擎 {{ allEngines[engine]?.name || '必应' }} · Ctrl / ⌘ + K 聚焦搜索 · 更多引擎在「设置 → 搜索」
          </div>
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
          <!-- 面板头：分组 + 数量 + 就地新建（长列表里不必再滚回「添加导航」磁贴） -->
          <div class="panel-head">
            <div class="panel-title">
              <span class="panel-kicker">NAV MATRIX</span>
              <h2>{{ activeGroupName }}<span class="panel-count">{{ shownItems.length }}</span></h2>
            </div>
            <button v-if="!readOnly" type="button" class="panel-add" @click="openAddItem">
              <span aria-hidden="true">＋</span> 新建导航
            </button>
          </div>

          <!-- 标签筛选：只列当前分类内实际出现的标签（分类内进一步细化） -->
          <div v-if="tagOptions.length" class="tag-bar" aria-label="按标签筛选">
            <button type="button" class="tag-chip" :class="{ active: !activeTag }" @click="activeTag = ''">全部</button>
            <button
              v-for="t in tagOptions"
              :key="t"
              type="button"
              class="tag-chip"
              :class="{ active: activeTag === t }"
              :aria-pressed="activeTag === t"
              @click="activeTag = activeTag === t ? '' : t"
            >#{{ t }}</button>
          </div>

          <!-- 🔴 空态必须自带「添加导航」入口（2026-10-23 修复）
               此前「添加导航」磁贴只存在于 v-else 的 grid 分支里，
               → 分类下无条目时它根本不渲染，空态只有一句"点「添加导航」新建"的提示文字，
               用户点不到任何东西 → 表现为"点击添加条目无响应"。
               实测：纯 Docker 容器版首次使用（数据为空）必然命中；
               fnOS 版用同一份 App.vue，同样受影响。
               修法：空态里放一个真正的按钮，走同一条 openAddItem 路径。 -->
          <div v-if="visibleItems.length === 0" class="empty">
            <div class="empty-icon">+</div>
            <p>这个分类还没有条目</p>
            <p v-if="!readOnly" class="dim">点下面的按钮新建，或用左侧菜单切换分类</p>
            <button
              v-if="!readOnly"
              class="kg-empty-add"
              type="button"
              @click="openAddItem"
            >＋ 添加导航</button>
          </div>
          <div v-else-if="shownItems.length === 0" class="empty">
            <div class="empty-icon">#</div>
            <p>当前标签下没有条目</p>
            <p class="dim">标签「{{ activeTag }}」只筛这个分类里的条目</p>
            <button class="kg-empty-add" type="button" @click="activeTag = ''">查看全部</button>
          </div>
          <div v-else class="grid">
            <div v-if="!readOnly" class="tile tile-add" role="button" tabindex="0" aria-label="添加导航"
                 @click="openAddItem" @keydown.enter.prevent="openAddItem" @keydown.space.prevent="openAddItem">
              <div class="tile-icon"><span class="plus">＋</span></div>
              <div class="tile-title dim">添加导航</div>
              <div class="tile-host">NEW · 新建条目</div>
            </div>
            <div
              v-for="(it, idx) in shownItems"
              :key="it.id"
              class="tile"
              :style="{ '--i': idx }"
              role="button"
              tabindex="0"
              :draggable="!readOnly"
              :aria-label="`打开 ${it.title || '未命名'}`"
              :title="it.url"
              @click="openItem(it)"
              @keydown.enter.prevent="openItem(it)"
              @keydown.space.prevent="openItem(it)"
              @dragstart="onTileDrag($event, it)"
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
              <div class="tile-host">{{ hostOf(it) || '未设置地址' }}</div>
              <div v-if="tagsOf(it).length" class="tile-tags">
                <span v-for="t in tagsOf(it).slice(0, 2)" :key="t" class="tile-tag">#{{ t }}</span>
                <span v-if="tagsOf(it).length > 2" class="tile-tag">+{{ tagsOf(it).length - 2 }}</span>
              </div>
              <span v-if="it.type === 'container'" class="badge">容器</span>
              <div v-if="!readOnly" class="tile-ops">
                <button class="op" title="编辑" @click.stop="editing = it">✎</button>
                <button class="op" title="移动到分类" @click.stop="moving = it">⇄</button>
                <button class="op op-danger" title="删除" @click.stop="removeItem(it)">✕</button>
              </div>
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
      :create-group="createGroup"
      @close="editing = null"
      @saved="onSaved"
    />
    <DockerPanel v-if="showDocker && dockerAvailable" @close="showDocker = false" @changed="onDockerChanged" />

    <!-- 移动到分类：点条目「⇄」打开；也可以直接把磁贴拖到左侧分类上 -->
    <div v-if="moving" class="move-mask" @click.self="moving = null">
      <div class="move-box" role="dialog" aria-modal="true" aria-label="移动到分类">
        <header class="move-head">
          <h3>移动到分类</h3>
          <button type="button" class="move-close" aria-label="关闭" @click="moving = null">✕</button>
        </header>
        <p class="move-sub">「{{ moving.title || '未命名' }}」当前在「{{ groupNameOf(moving.group_id) }}」</p>
        <div class="move-list">
          <button
            type="button"
            class="move-item"
            :class="{ active: !moving.group_id }"
            :disabled="!moving.group_id"
            @click="doMove(moving, '')"
          >🏠 默认</button>
          <button
            v-for="g in groups"
            :key="g.id"
            type="button"
            class="move-item"
            :class="{ active: moving.group_id === g.id }"
            :disabled="moving.group_id === g.id"
            @click="doMove(moving, g.id)"
          >{{ g.icon || '📁' }} {{ g.name }}</button>
        </div>
        <p class="move-tip">提示：也可以直接把磁贴拖到左侧的分类上</p>
      </div>
    </div>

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
      :change-groups="(e) => handleGroupChange({ ...e, keepView: true })"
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
 * KwinkGuide 主页 —— HUD 控制台风格（2026-12-14 重做布局与交互）
 *
 * 设计取向：把导航页当成一块「仪表盘」来排，与插件新标签页（v0.4.45）同一套语言
 *   · 左：读数区（大号等宽数字时钟 + 概览），右：命令条（引擎 + 搜索）
 *   · 玻璃面 + 发丝线 + 四角刻度，网格与光晕只做背景氛围，不抢内容
 *   · 强调色仍来自 shared/theme.css，本文件只新增页面专属令牌（--kg-*）
 *   · 交互只增强「看得见」的部分：悬浮扫光、入场错峰、Ctrl/⌘+K 聚焦
 *
 * ⚠️ 只改布局与观感，数据读写、同步、Dock 规则与校验逻辑一行未动。
 * ⚠️ 样式里不允许出现硬编码色值（统一走变量 / rgba 令牌），由 ui_guards_test 守卫。
 * ═══════════════════════════════════════════════════════════════════ */

/* ── 页面专属令牌（挂在 .page 上，不污染共享主题）────────────────── */
.page {
  min-height: 100vh;
  display: flex;
  position: relative;
  isolation: isolate;

  --kg-font-display: "DIN Alternate", "Bahnschrift SemiBold", "Segoe UI Variable Display",
                     "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif;
  --kg-font-mono: "Cascadia Mono", "JetBrains Mono", ui-monospace,
                  "SFMono-Regular", Menlo, Consolas, monospace;
  --kg-grid-line: rgba(59, 111, 224, 0.055);
  --kg-halo-a: rgba(59, 111, 224, 0.16);
  --kg-halo-b: rgba(13, 148, 166, 0.13);
  --kg-hairline: rgba(15, 40, 80, 0.10);
  --kg-hairline-soft: rgba(15, 40, 80, 0.06);
  --kg-accent-line: rgba(59, 111, 224, 0.42);
  --kg-tick: rgba(59, 111, 224, 0.50);
  --kg-plate: rgba(255, 255, 255, 0.46);
  --kg-plate-strong: rgba(255, 255, 255, 0.78);
  --kg-sheen: rgba(255, 255, 255, 0.62);
  --kg-inset: rgba(255, 255, 255, 0.90);
  --kg-kbd-bg: rgba(15, 40, 80, 0.06);
  --kg-shadow-tile-hover: 0 2px 6px rgba(15, 40, 80, 0.08), 0 18px 36px rgba(15, 40, 80, 0.14);
}
@media (prefers-color-scheme: dark) {
  .page {
    --kg-grid-line: rgba(122, 162, 247, 0.075);
    --kg-halo-a: rgba(122, 162, 247, 0.20);
    --kg-halo-b: rgba(45, 212, 191, 0.12);
    --kg-hairline: rgba(255, 255, 255, 0.10);
    --kg-hairline-soft: rgba(255, 255, 255, 0.06);
    --kg-accent-line: rgba(122, 162, 247, 0.55);
    --kg-tick: rgba(122, 162, 247, 0.60);
    --kg-plate: rgba(255, 255, 255, 0.035);
    --kg-plate-strong: rgba(255, 255, 255, 0.08);
    --kg-sheen: rgba(255, 255, 255, 0.14);
    --kg-inset: rgba(255, 255, 255, 0.10);
    --kg-kbd-bg: rgba(255, 255, 255, 0.08);
    --kg-shadow-tile-hover: 0 2px 8px rgba(0, 0, 0, 0.45), 0 18px 40px rgba(0, 0, 0, 0.55);
  }
}

/* 背景氛围层：细网格 + 两团光晕。壁纸（.wp-*）仍在最底层，氛围层不遮挡。
   ⚠️ 用 absolute 而不是 fixed：fixed 只覆盖视口，长页面滚动到下方就没有网格了。 */
.page::before {
  content: ''; position: absolute; inset: 0; z-index: 0; pointer-events: none;
  background-image:
    linear-gradient(var(--kg-grid-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--kg-grid-line) 1px, transparent 1px);
  background-size: 56px 56px;
  -webkit-mask-image: radial-gradient(120% 88% at 50% 0%, rgba(0, 0, 0, 0.92) 0%, rgba(0, 0, 0, 0.30) 58%, transparent 100%);
  mask-image: radial-gradient(120% 88% at 50% 0%, rgba(0, 0, 0, 0.92) 0%, rgba(0, 0, 0, 0.30) 58%, transparent 100%);
}
.page::after {
  content: ''; position: absolute; inset: 0; z-index: 0; pointer-events: none;
  background:
    radial-gradient(46% 38% at 6% 0%, var(--kg-halo-a) 0%, transparent 72%),
    radial-gradient(42% 34% at 94% 2%, var(--kg-halo-b) 0%, transparent 70%);
}

.main-area { flex: 1; min-width: 0; display: flex; flex-direction: column; position: relative; z-index: 1; }

/* ── 顶栏：品牌 + 次级操作（滚动时吸顶）──────────────────────────── */
.topbar {
  position: sticky; top: 0; z-index: 14;
  display: flex; align-items: center; gap: var(--sp-4);
  padding: 10px var(--sp-5);
  background: var(--glass-bg);
  border-bottom: 1px solid var(--kg-hairline-soft);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; flex-shrink: 0; }
.logo {
  width: 36px; height: 36px; flex-shrink: 0;
  border-radius: 11px;
  background: var(--accent); color: var(--on-accent);
  display: flex; align-items: center; justify-content: center;
  box-shadow: inset 0 1px 0 var(--kg-inset), 0 8px 20px var(--accent-weak);
}
.brand-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.2; }
.brand-eyebrow {
  font-family: var(--kg-font-mono); font-size: 9px; letter-spacing: 0.22em;
  text-transform: uppercase; color: var(--text-dim);
}
.brand-name {
  font-size: var(--fs-h1); font-weight: 650; letter-spacing: 0.01em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.top-actions { display: flex; align-items: center; gap: var(--sp-2); margin-left: auto; flex-shrink: 0; }
.ghost-btn {
  display: inline-flex; align-items: center; gap: 6px;
  height: 34px; padding: 0 14px;
  font-size: var(--fs-label); color: var(--text);
  background: var(--kg-plate);
  border: 1px solid var(--kg-hairline);
  border-radius: 9px;
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  transition: color .15s, border-color .15s, background .15s, transform .1s;
}
.ghost-btn:hover:not(:disabled) { color: var(--accent); border-color: var(--kg-accent-line); background: var(--accent-weak); }
.ghost-btn:active:not(:disabled) { transform: translateY(1px); }
.ghost-btn:disabled { opacity: .55; cursor: default; }
.led {
  width: 7px; height: 7px; flex-shrink: 0; border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.led.busy { background: var(--warn); animation: kg-pulse 1s ease-in-out infinite; }

/* ── 主角区：左读数 / 右命令条 ─────────────────────────────────── */
.hero {
  width: 100%; max-width: calc(var(--shell-width) + var(--sp-5) * 2);
  margin: 0 auto;
  padding: var(--sp-5) var(--sp-5) var(--sp-4);
  display: grid;
  grid-template-columns: minmax(220px, 0.85fr) minmax(320px, 1.15fr);
  align-items: end;
  gap: var(--sp-5);
}
.hero-clock { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.hero-kicker {
  font-family: var(--kg-font-mono); font-size: 9.5px; letter-spacing: 0.2em;
  text-transform: uppercase; color: var(--text-dim);
}
.clock { text-align: left; }
.clock-time {
  font-family: var(--kg-font-display);
  font-size: 60px; font-weight: 600; line-height: 0.94; letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}
.clock-date {
  margin-top: 6px;
  font-family: var(--kg-font-mono); font-size: 11.5px; letter-spacing: 0.06em;
  color: var(--text-dim);
}
.hero-stat {
  display: flex; align-items: center; gap: 10px; margin-top: 2px;
  font-size: var(--fs-caption); color: var(--text-dim);
}
.hero-stat b { font-family: var(--kg-font-mono); font-size: 12px; font-weight: 600; color: var(--accent); }
.stat-sep { width: 1px; height: 10px; background: var(--kg-hairline); }

.hero-search {
  min-width: 0;
  padding-left: var(--sp-5);
  border-left: 1px solid var(--kg-hairline-soft);
}
.search {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: 6px;
  background: var(--glass-bg-strong);
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  box-shadow: var(--card-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  transition: border-color .18s, box-shadow .18s, background .18s;
}
.search:focus-within {
  border-color: var(--kg-accent-line);
  background: var(--card-solid);
  box-shadow: 0 0 0 3px var(--accent-weak), var(--card-shadow-hover);
}
.search-engine {
  flex-shrink: 0; max-width: 96px;
  padding: 7px 24px 7px 10px;
  font-size: 11.5px; color: var(--text-dim);
  background-color: var(--kg-plate);
  background-image:
    linear-gradient(45deg, transparent 50%, var(--text-dim) 50%),
    linear-gradient(135deg, var(--text-dim) 50%, transparent 50%);
  background-position:
    calc(100% - 12px) calc(50% + 1px),
    calc(100% - 8px) calc(50% + 1px);
  background-size: 4px 4px, 4px 4px;
  background-repeat: no-repeat;
  border: 1px solid var(--kg-hairline);
  border-radius: 9px;
  outline: none; cursor: pointer;
  appearance: none; -webkit-appearance: none;
  transition: color .15s, border-color .15s;
}
.search-engine:hover { color: var(--text); border-color: var(--kg-accent-line); }
.search-input {
  flex: 1; min-width: 0; border: 0; background: transparent; outline: none;
  padding: 8px 2px; font-size: 14px; letter-spacing: 0.01em;
}
.search-input::placeholder { color: var(--text-dim); opacity: .9; }
.search-kbd {
  flex-shrink: 0; padding: 3px 5px; line-height: 1;
  font-family: var(--kg-font-mono); font-size: 9.5px; letter-spacing: 0.06em;
  color: var(--text-dim); background: var(--kg-kbd-bg);
  border: 1px solid var(--kg-hairline-soft); border-radius: 5px;
}
.search-btn {
  width: 38px; height: 38px; flex-shrink: 0; border-radius: 10px;
  display: flex; align-items: center; justify-content: center;
  background: var(--accent); color: var(--on-accent);
  box-shadow: 0 6px 16px var(--accent-weak);
  transition: filter .15s, transform .15s, box-shadow .15s;
}
.search-btn:hover { filter: brightness(1.08); transform: translateY(-1px); box-shadow: 0 10px 22px var(--accent-weak); }
.search-btn:active { transform: translateY(0); }
.search-hint {
  margin-top: var(--sp-2);
  font-family: var(--kg-font-mono); font-size: 10px; letter-spacing: 0.02em;
  color: var(--text-dim);
}

/* ── 内容区：组件卡与磁贴区共用 --shell-width，保证左右边界对齐 ────── */
/* Dock 悬浮在内容之上，内容区必须为它预留空间，否则最后一行磁贴会被压住。
   ⚠️ 预留的**方向**取决于 Dock 位置（底部/顶部/左/右），规则在 shared/dock.css
   里按 .page.dock-page-pos-* 切换 —— 这里不再写死 padding-bottom。 */
.content {
  flex: 1; width: 100%;
  max-width: calc(var(--shell-width) + var(--sp-5) * 2);
  margin: 0 auto;
  padding: 0 var(--sp-5);
}
.hint, .empty { text-align: center; color: var(--text-dim); padding-top: var(--sp-6); }
.hint { padding-top: 72px; }
.empty { padding: var(--sp-6) var(--sp-4); }
.empty p { margin: 0; font-size: var(--fs-body); }
.empty p + p { margin-top: 4px; }
.empty-icon {
  width: 62px; height: 62px; margin: 0 auto var(--sp-3);
  border-radius: 18px;
  background: var(--accent-weak);
  border: 1px dashed var(--kg-accent-line);
  color: var(--accent);
  display: flex; align-items: center; justify-content: center;
  font-size: 26px;
}
.dim { color: var(--text-dim); }
/* 空态的「添加导航」按钮样式在 shared/empty-state.css（与插件端同源，单一定义）。 */

/* ── 导航矩阵 ──────────────────────────────────────────────────── */
.tiles-panel {
  position: relative;
  padding: var(--sp-4);
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-card);
  box-shadow: var(--card-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
/* 四角刻度：只做“仪表盘”暗示，不挡点击、不挡内容 */
.tiles-panel::after {
  content: ''; position: absolute; inset: 7px; pointer-events: none;
  background:
    linear-gradient(var(--kg-tick), var(--kg-tick)) left top / 12px 1px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) left top / 1px 12px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) right top / 12px 1px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) right top / 1px 12px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) left bottom / 12px 1px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) left bottom / 1px 12px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) right bottom / 12px 1px no-repeat,
    linear-gradient(var(--kg-tick), var(--kg-tick)) right bottom / 1px 12px no-repeat;
  opacity: .5;
}

.panel-head {
  display: flex; align-items: flex-end; justify-content: space-between;
  gap: var(--sp-3);
  padding: 2px 4px var(--sp-3);
  margin-bottom: var(--sp-3);
  border-bottom: 1px solid var(--kg-hairline-soft);
}
.panel-title { min-width: 0; }
.panel-kicker {
  display: block; margin-bottom: 3px;
  font-family: var(--kg-font-mono); font-size: 9.5px; letter-spacing: 0.2em;
  text-transform: uppercase; color: var(--text-dim);
}
.panel-title h2 {
  display: flex; align-items: center; gap: var(--sp-2);
  margin: 0; font-size: 18px; font-weight: 650; letter-spacing: 0.01em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.panel-count {
  font-family: var(--kg-font-mono); font-size: 10.5px; font-weight: 600;
  color: var(--accent); background: var(--accent-weak);
  border: 1px solid var(--kg-accent-line);
  border-radius: var(--radius-pill);
  padding: 1px 7px;
}
.panel-add {
  display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0;
  height: 32px; padding: 0 13px;
  font-size: var(--fs-label); color: var(--text-dim);
  background: var(--kg-plate);
  border: 1px solid var(--kg-hairline);
  border-radius: 9px;
  transition: color .15s, border-color .15s, background .15s;
}
.panel-add:hover { color: var(--accent); border-color: var(--kg-accent-line); background: var(--accent-weak); }

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: var(--sp-3);
}
.tile {
  position: relative; overflow: hidden;
  padding: 14px 8px 11px;
  text-align: center; cursor: pointer;
  background: var(--kg-plate);
  border: 1px solid var(--kg-hairline-soft);
  border-radius: 12px;
  transition: transform .18s ease, border-color .18s, background .18s, box-shadow .18s;
  /* 入场错峰：--i 由模板按序号注入；backwards 只保留起始态，结束后不压住 :hover 的位移 */
  animation: kg-rise .48s cubic-bezier(.2, .8, .3, 1) backwards;
  animation-delay: calc(var(--i, 0) * 18ms);
}
/* 悬浮扫光：一道斜向高光从左扫到右，科技感来自“运动”而不是堆颜色 */
.tile::before {
  content: ''; position: absolute; top: 0; bottom: 0; left: -45%; width: 45%;
  background: linear-gradient(100deg, transparent 0%, var(--kg-sheen) 50%, transparent 100%);
  transform: skewX(-12deg);
  opacity: 0; pointer-events: none;
  transition: left .55s ease, opacity .2s ease;
}
.tile::after {
  content: ''; position: absolute; left: 12px; right: 12px; top: 0; height: 1px;
  background: linear-gradient(90deg, transparent, var(--kg-accent-line), transparent);
  opacity: 0; transition: opacity .2s ease;
}
.tile:hover {
  transform: translateY(-3px);
  background: var(--kg-plate-strong);
  border-color: var(--kg-accent-line);
  box-shadow: var(--kg-shadow-tile-hover);
}
.tile:hover::before { left: 110%; opacity: .9; }
.tile:hover::after { opacity: 1; }
.tile:active { transform: translateY(-1px); }

.tile-icon {
  width: 44px; height: 44px; margin: 0 auto var(--sp-2);
  border-radius: 12px; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  background: var(--tile-icon-bg);
  border: 1px solid var(--kg-hairline-soft);
  box-shadow: inset 0 1px 0 var(--kg-inset);
  transition: border-color .18s, box-shadow .18s;
}
.tile:hover .tile-icon { border-color: var(--kg-accent-line); box-shadow: inset 0 1px 0 var(--kg-inset), 0 6px 16px var(--accent-weak); }
.tile-icon img { width: 100%; height: 100%; object-fit: cover; }
.tile-letter {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  color: var(--on-accent); font-size: 20px; font-weight: 700;
}
.tile-title {
  font-size: var(--fs-label); font-weight: 550; line-height: 1.4;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tile-host {
  margin-top: 1px;
  font-family: var(--kg-font-mono); font-size: 9.5px; line-height: 1.4;
  letter-spacing: 0.01em; color: var(--text-dim); opacity: .85;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.badge {
  position: absolute; top: 6px; left: 6px;
  padding: 0 5px;
  font-size: 9px; line-height: 15px;
  color: var(--accent); background: var(--accent-weak);
  border: 1px solid var(--kg-accent-line);
  border-radius: 5px;
}
/* 操作按钮常驻 DOM 但默认隐形：鼠标或键盘焦点进入磁贴才出现 */
.tile-ops {
  position: absolute; top: 5px; right: 5px;
  display: flex; gap: 4px;
  opacity: 0; pointer-events: none;
  transition: opacity .15s ease;
}
.tile:hover .tile-ops, .tile:focus-within .tile-ops { opacity: 1; pointer-events: auto; }
.op {
  width: 21px; height: 21px;
  display: flex; align-items: center; justify-content: center;
  font-size: 10px; line-height: 1;
  color: var(--text); background: var(--card-solid);
  border: 1px solid var(--kg-hairline);
  border-radius: 6px;
  transition: color .15s, border-color .15s, transform .15s;
}
.op:hover { color: var(--accent); border-color: var(--accent); transform: translateY(-1px); }
.op-danger:hover { color: var(--danger); border-color: var(--danger); }

/* 标签筛选条：只列当前分类内出现的标签 */
.tag-bar {
  display: flex; flex-wrap: wrap; gap: 6px;
  margin: 0 0 var(--sp-3);
  padding: 0 2px;
}
.tag-chip {
  min-height: 26px; padding: 0 10px;
  font-size: var(--fs-caption); line-height: 1;
  color: var(--text-dim);
  background: var(--tile-icon-bg);
  border: 1px solid var(--kg-hairline);
  border-radius: 999px;
  transition: color .15s, border-color .15s, background .15s;
}
.tag-chip:hover { color: var(--accent); border-color: var(--kg-accent-line); }
.tag-chip.active {
  color: var(--accent); background: var(--accent-weak);
  border-color: var(--kg-accent-line); font-weight: 600;
}
/* 磁贴上的标签徽标：最多两条，其余折叠成 +N */
.tile-tags {
  display: flex; gap: 4px; justify-content: center; flex-wrap: wrap;
  margin-top: 3px; max-width: 100%;
}
.tile-tag {
  padding: 0 5px;
  font-size: 9px; line-height: 15px;
  color: var(--text-dim); background: var(--tile-icon-bg);
  border: 1px solid var(--kg-hairline-soft, var(--divider));
  border-radius: 5px;
  max-width: 64px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 移动到分类浮层 */
.move-mask {
  position: fixed; inset: 0; z-index: 80;
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4);
  background: var(--mask);
  -webkit-backdrop-filter: blur(6px) saturate(1.1);
  backdrop-filter: blur(6px) saturate(1.1);
}
.move-box {
  width: min(420px, 100%);
  max-height: min(72vh, 560px);
  overflow-y: auto;
  padding: var(--sp-5);
  background: var(--card-solid);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  box-shadow: var(--panel-shadow);
}
.move-head { display: flex; align-items: center; gap: var(--sp-3); margin-bottom: var(--sp-3); }
.move-head h3 { margin: 0; font-size: var(--fs-h1); font-weight: 650; }
.move-close {
  margin-left: auto; width: 32px; height: 32px;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-control); color: var(--text-dim);
}
.move-close:hover { color: var(--text); background: var(--tile-icon-bg); }
.move-sub { margin: 0 0 var(--sp-3); font-size: var(--fs-label); color: var(--text-dim); }
.move-list { display: flex; flex-direction: column; gap: 6px; }
.move-item {
  min-height: 38px; padding: 0 12px;
  text-align: left;
  color: var(--text); background: var(--card-solid);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  transition: color .15s, border-color .15s, background .15s;
}
.move-item:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); background: var(--accent-weak); }
.move-item.active { color: var(--accent); border-color: var(--kg-accent-line); background: var(--accent-weak); }
.move-item:disabled { opacity: .55; cursor: default; }
.move-tip { margin: var(--sp-3) 0 0; font-size: var(--fs-caption); color: var(--text-dim); opacity: .85; }

.tile-add { border-style: dashed; border-color: var(--kg-hairline); background: transparent; }
.tile-add:hover { border-color: var(--kg-accent-line); background: var(--accent-weak); }
.tile-add .tile-icon { background: var(--accent-weak); border-style: dashed; border-color: var(--kg-accent-line); }
.plus { font-size: 20px; color: var(--accent); line-height: 1; }

/* ── 底部容器 Dock（基础样式在 shared/dock.css，两端共用）────────── */

/* ── Dock 管理浮层 ──────────────────────────────────────────────
   遮罩 fixed + blur：与插件端偏好浮层同一形态，悬浮在页面之上不挤压内容。 */
.dock-mask {
  position: fixed; inset: 0; z-index: 60;
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4);
  background: var(--mask);
  -webkit-backdrop-filter: blur(6px) saturate(1.1);
  backdrop-filter: blur(6px) saturate(1.1);
}
.dock-dialog {
  width: min(680px, 100%); max-height: 86vh; overflow-y: auto;
  padding: var(--sp-5);
  background: var(--card-solid);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  box-shadow: var(--panel-shadow);
}
.dock-dialog-head h3 { display: flex; align-items: center; gap: var(--sp-2); }
.dock-dialog-head h3::before {
  content: ''; width: 3px; height: 15px; border-radius: 2px; background: var(--accent);
}
.dock-warn { margin: 0; }

/* ── 轻提示 ──────────────────────────────────────────────────── */
.toast {
  position: fixed; top: var(--sp-5); left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: var(--sp-2);
  background: var(--toast-bg); color: var(--on-accent);
  padding: 10px var(--sp-4);
  border: 1px solid var(--kg-hairline);
  border-radius: var(--radius-control);
  font-size: var(--fs-label); line-height: 1.5; z-index: 99;
  box-shadow: var(--shadow);
  max-width: min(90vw, 480px);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}
.toast::before {
  content: ''; width: 3px; align-self: stretch; flex-shrink: 0;
  border-radius: 2px; background: var(--accent);
}
.fade-enter-active, .fade-leave-active { transition: opacity .25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

/* ── 只读徽标 ────────────────────────────────────────────────── */
.ro-badge {
  align-self: center; font-size: var(--fs-caption); color: var(--accent);
  padding: 5px var(--sp-3); border-radius: var(--radius-pill);
  background: var(--accent-weak); border: 1px solid var(--kg-accent-line);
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

/* ── 动效 ─────────────────────────────────────────────────────── */
@keyframes kg-rise {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes kg-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .35; }
}

/* ── 动效可关闭（尊重 prefers-reduced-motion）──────────────────── */
@media (prefers-reduced-motion: reduce) {
  .tile, .ghost-btn, .search-btn, .panel-add, .dock-item, .widget {
    transition: none !important;
    animation: none !important;
    transform: none !important;
  }
  .tile::before { display: none; }
  .led.busy { animation: none; }
}

/* ── 响应式：五级断点 ────────────────────────────────────────── */
@media (max-width: 1120px) {
  .topbar { padding: 10px var(--sp-4); }
  .hero { padding: var(--sp-4) var(--sp-4) var(--sp-3); gap: var(--sp-4); }
  .content { padding-left: var(--sp-4); padding-right: var(--sp-4); }
  .grid { grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); }
}
@media (max-width: 920px) {
  .hero { grid-template-columns: 1fr; align-items: start; gap: var(--sp-3); }
  .hero-search { padding-left: 0; border-left: 0; }
  .clock-time { font-size: 46px; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 10px; }
  .brand { min-width: auto; }
}
@media (max-width: 720px) {
  .topbar { padding: 8px var(--sp-3); }
  .hero { padding: var(--sp-3) var(--sp-3) var(--sp-2); }
  .content { padding-left: var(--sp-3); padding-right: var(--sp-3); }
  .clock-time { font-size: 38px; }
  .search-kbd { display: none; }
  .search-hint { display: none; }
  .search-engine { max-width: 80px; }
  .tiles-panel { padding: var(--sp-3); border-radius: var(--radius-control); }
  .panel-head { flex-wrap: wrap; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(90px, 1fr)); }
  .tile-icon { width: 40px; height: 40px; }
  /* 窄屏：管理面板占满，避免 680px 面板在手机上左右留白、内容被压扁 */
  .dock-dialog { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; padding: var(--sp-4); }
  .dock-mask { padding: 0; }
}
@media (max-width: 480px) {
  .brand-eyebrow { display: none; }
  .brand-name { font-size: var(--fs-h2); }
  .top-actions .ghost-btn { padding: 0 10px; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(80px, 1fr)); gap: var(--sp-2); }
  .tile { padding: 11px 6px 9px; }
  .tile-icon { width: 36px; height: 36px; }
  .tile-host { display: none; }
  .hero-stat { flex-wrap: wrap; }
}
</style>
