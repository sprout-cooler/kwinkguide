<script setup>
// 新标签页（对齐 Web 端）：侧栏分类 + 组件行（纪念日/天气/待办/笔记/系统状态/热榜）+ 导航网格
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick } from 'vue'
import {
  localUpsert, localDelete, syncNow, getConfig, isConfigured,
  describeSyncResult, apiBase, loadLocalRows, saveItemsSnapshot, dockerStatus,
  loadGroups, loadMemorials, saveMemorials, getSetting, setSetting, saveGroups,
} from '../shared/sync.js'
// 分类管理动作的单一实现（与侧栏共用，避免两套 add/rename/reicon/remove 漂移）
import {
  DEFAULT_GROUP_ICON, makeGroup, renameGroupIn, reiconGroupIn, removeGroupFrom, detachGroupItems,
} from '../shared/group-ops.js'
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
// 内外网判断与「打开哪个地址」与 NAS 端共用同一份（shared/net-env.js）
import { resolveNavUrl, NET_TIP_NO_URL } from '../../../shared/net-env.js'
// 标签规整/读取与 NAS 端共用同一份（shared/tags.js），两端输入与展示规则不允许分叉
import { normalizeTags, tagsOf } from '../../../shared/tags.js'
// 当前分类选中态的校正规则与 NAS 端共用同一份（shared/active-group.js）
import { resolveActiveGroup } from '../../../shared/active-group.js'
// 版本比较与插件包版本提取：与右键菜单「检查更新」共用同一份（shared/update-check.js）
import { compareVer, pluginVersionOfAsset } from '../shared/update-check.js'

const items = ref([])
const groups = ref([])
const activeGroup = ref('__all__')
// 「启动分类」只在首次加载应用一次；之后同步/刷新必须保留用户当前选中的分类
let groupInitialized = false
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
// 编辑弹窗是否运行在「右键手动收藏」弹出的独立小窗口里（popup=1）：
// 保存/取消后要自动关窗，否则会留下一个空白小窗口。
let popupMode = false
const brokenIcons = reactive(new Set())
const mainArea = ref(null)
const lastSync = ref('')
const manifestVersion = chrome.runtime.getManifest().version
// 右下角「源码」胶囊：与 NAS 端 fn-app-chrome 同款，链接项目主仓库（Gitee）
const repoUrl = 'https://gitee.com/cool_fashion_palace_2514978304/kwink-guide'

// ── 检查更新（沿用应用端 update-check 的判定语义与提示口径）─────────────
// 应用端由 NAS 服务端代理 Gitee 取「最新发行版」再比版本；插件没有后端，
// 改为直接读 Gitee 发行版列表（实测该接口对 chrome-extension 源返回 CORS 头，
// 不需要额外 host 权限），失败时用 GitHub 列表兜底。
// ⚠️ 与应用端的关键差异：插件的 latest 必须从发行版**附件名**里取
// （`kwinkguide-ext-<ver>-<target>_<date>.zip`）。应用发行版也会附带插件包，
// 直接比 tag（如 v0.5.55）会把应用版本误当成插件新版本。
// parseVer / compareVer / pluginVersionOfAsset 见顶部 import（shared/update-check.js）：
// 右键菜单「检查更新」与本页胶囊必须用同一套规则（与应用端 app/server/update_check.go 一致），
// 两处各写一份最容易漂移。

const RELEASES_URL = repoUrl + '/releases'
const UPDATE_CACHE_KEY = 'kwinkguide.update'
const UPDATE_TTL = 6 * 60 * 60 * 1000
const updateState = ref('idle') // idle | checking | latest | available | failed
const latestVersion = ref('')
const releaseUrl = ref(RELEASES_URL)

// 在发行版列表里找插件最高版本；地址只认「tag 与插件版本同名」的发行版，
// 其他情况退回发行版列表页，避免把用户带到应用版本页面。
function pickPluginRelease(list) {
  const rows = Array.isArray(list) ? list : []
  let best = ''
  for (const rel of rows) {
    const assets = (rel && rel.assets) || []
    for (const a of assets) {
      const ver = pluginVersionOfAsset(a.name)
      if (ver && (!best || compareVer(ver, best) > 0)) best = ver
    }
  }
  if (!best) return null
  let hit = null
  for (const rel of rows) {
    if (rel && String(rel.tag_name || '').replace(/^[vV]/, '') === best) { hit = rel; break }
  }
  return {
    version: best,
    url: (hit && hit.html_url) || `${RELEASES_URL}/tag/v${best}`,
    notes: (hit && hit.body) || '',
    publishedAt: (hit && hit.created_at) || '',
  }
}
async function fetchJson(url, ms) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : 0
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined,
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return await res.json()
  } finally {
    if (timer) clearTimeout(timer)
  }
}
async function checkUpdate(manual) {
  if (updateState.value === 'checking') return
  updateState.value = 'checking'
  let release = null
  try {
    const list = await fetchJson(
      'https://gitee.com/api/v5/repos/cool_fashion_palace_2514978304/kwink-guide/releases?per_page=100',
      8000,
    )
    release = pickPluginRelease(list)
  } catch { /* 换 GitHub 兜底 */ }
  if (!release) {
    try {
      const list = await fetchJson('https://api.github.com/repos/sprout-cooler/kwinkguide/releases?per_page=100', 8000)
      release = pickPluginRelease(list)
    } catch { /* 两个源都取不到 */ }
  }
  if (!release) {
    updateState.value = 'failed'
    if (manual) showToast('暂时无法检查更新，可打开发行版页面手动查看')
    return
  }
  latestVersion.value = release.version
  releaseUrl.value = release.url || RELEASES_URL
  updateState.value = compareVer(release.version, manifestVersion) > 0 ? 'available' : 'latest'
  try {
    await chrome.storage.local.set({
      [UPDATE_CACHE_KEY]: {
        at: Date.now(), current: manifestVersion, latest: latestVersion.value,
        hasUpdate: updateState.value === 'available', url: releaseUrl.value,
      },
    })
  } catch { /* 缓存失败不影响本次结果 */ }
  if (manual) {
    showToast(updateState.value === 'available'
      ? `发现新版本 v${latestVersion.value}，点击胶囊打开发行版页面`
      : `已是最新版本 v${manifestVersion}`)
  }
}
// 缓存 6 小时内不再重复请求；版本号变了则缓存直接作废（升级后立刻重新判断）
async function applyUpdateCache() {
  try {
    const got = await chrome.storage.local.get(UPDATE_CACHE_KEY)
    const cache = got && got[UPDATE_CACHE_KEY]
    if (!cache || cache.current !== manifestVersion) return false
    if (!(Date.now() - Number(cache.at || 0) < UPDATE_TTL)) return false
    latestVersion.value = String(cache.latest || '')
    releaseUrl.value = String(cache.url || RELEASES_URL)
    updateState.value = cache.hasUpdate ? 'available' : 'latest'
    return true
  } catch {
    return false
  }
}
const updateLabel = computed(() => {
  if (updateState.value === 'checking') return '检查中…'
  if (updateState.value === 'available') return `v${manifestVersion} → v${latestVersion.value}`
  if (updateState.value === 'latest') return `v${manifestVersion} · 已最新`
  if (updateState.value === 'failed') return `v${manifestVersion} · 重试`
  return `v${manifestVersion} · 检查更新`
})
const updateTitle = computed(() => {
  if (updateState.value === 'available') return `发现新版本 v${latestVersion.value}，点击打开发行版页面`
  if (updateState.value === 'checking') return '正在检查更新…'
  if (updateState.value === 'failed') return '暂时无法检查更新，点击重试'
  if (updateState.value === 'latest') return `当前 v${manifestVersion}，已是最新；点击重新检查`
  return '检查插件更新（读取项目发行版）'
})
function onUpdateClick() {
  if (updateState.value === 'checking') return
  // 有新版时这一下就是「去更新」：直接打开发行版页面，其余状态先查一次
  if (updateState.value === 'available') {
    window.open(releaseUrl.value, '_blank', 'noopener')
    return
  }
  checkUpdate(true)
}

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
const searchInput = ref(null)

/**
 * ⌘/Ctrl + K 聚焦搜索框。
 * 只新增键盘焦点这一层交互（新标签页最高频动作是搜索），不改搜索本身的逻辑。
 */
function focusSearch(e) {
  if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
    e.preventDefault()
    if (searchInput.value) { searchInput.value.focus(); searchInput.value.select() }
  }
}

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
  // ⚠️ 只在**首次加载**应用：此后同步/刷新/设置重载都必须保留当前选中的分类，
  //    否则「改条目加标签 → 同步 → 跳回全部」（2026-12-23 用户报的 bug）。
  // 复用本函数开头已读到的 groups（此前这里又 loadGroups() 了一次：
  // 同一个 nav.groups 每轮 loadSettings 多打一次 GET /api/settings，纯属重复请求）
  const r = resolveActiveGroup({
    current: activeGroup.value,
    startup: await getSetting('ui.startupGroup', '__all__'),
    groupIds: groups.value.map((g) => g.id),
    initialized: groupInitialized,
  })
  groupInitialized = true
  startupGroup.value = r.startup
  if (r.changed) {
    activeGroup.value = r.active
    activeTag.value = ''
  }
}

const visibleItems = computed(() => {
  if (activeGroup.value === '__all__') return items.value
  return items.value.filter((i) => i.group_id === activeGroup.value)
})

// 标签筛选：与 NAS 端同一套规则（只列当前分类内实际出现的标签，分类内进一步细化）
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
function pickGroup(id) {
  activeGroup.value = id
  activeTag.value = ''
}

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

// 新建分类：只走一条路径（nav.groups + saveGroups，与 NAS 端共用同一份数据），
// 侧栏「＋」与条目弹窗的「＋ 新建分类…」都落在同一份分类列表上。
// 返回新建的分类，供弹窗建完即选中。
async function createGroup(name) {
  const g = makeGroup(name)
  groups.value = [...groups.value, g]
  await saveGroups(groups.value)
  return g
}

// ---- 条目操作 ----
const netMode = ref('auto')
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
// 内外网判断与「打开哪个地址」只在 shared/net-env.js 里实现（与 NAS 端同一份）：
//   · 内外网都填了 → 内网环境开内网地址、外网环境开外网地址；
//   · 只有一个地址 → 不探测，直接打开；
//   · 判断失败 → 回落外网地址，保证点得开。
async function openItem(it) {
  const r = await resolveNavUrl(it, { mode: netMode.value })
  if (!r.url) { showToast(NET_TIP_NO_URL); return }
  window.open(r.url, '_blank')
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
// 所属分类下拉里代表「新建」的哨兵值：不能与真实分类 id 冲突（真实 id 都是 uuid）
const NEW_GROUP = '__new_group__'
// 选到「＋ 新建分类…」时当场建分类，建完即选中。
// 文案与侧栏分类管理完全一致（「新分类名称：」），与 NAS 端同一套交互。
async function onGroupPick(ev) {
  const el = ev.target
  const v = el.value
  if (v !== NEW_GROUP) {
    if (editing.value) editing.value._group = v
    return
  }
  // 先复位下拉：取消新建时不能停在一个"不存在的分类"上
  el.value = (editing.value && editing.value._group) || ''
  const name = window.prompt('新分类名称：')
  if (!name || !name.trim()) return
  try {
    const g = await createGroup(name.trim())
    if (editing.value && g && g.id) editing.value._group = g.id
  } catch (e) {
    showToast('新建分类失败：' + ((e && e.message) || String(e)))
  }
  // 新分类选项要等 groups 更新后才存在，下一帧再把下拉对齐到选中值
  await nextTick()
  el.value = (editing.value && editing.value._group) || ''
}
function openNew() {
  editing.value = {
    _title: '', _url: '', _lan: '', _wan: '', _icon: '', _tags: '',
    _group: activeGroup.value === '__all__' ? '' : activeGroup.value,
  }
}
// 关闭编辑弹窗：小窗口模式下同时把窗口本身关掉（取消 / ✕ / 点遮罩 都走这里）
function closeEditor() {
  editing.value = null
  if (popupMode) closePopupWindow()
}
// 关闭当前扩展小窗口：优先走 chrome.windows（最可靠），
// window.close() 仅在拿不到扩展 API 时兜底（部分环境会忽略）。
function closePopupWindow() {
  try {
    if (chrome.windows && chrome.windows.getCurrent) {
      chrome.windows.getCurrent((w) => {
        try {
          if (w && w.id != null) chrome.windows.remove(w.id)
          else window.close()
        } catch { window.close() }
      })
      return
    }
  } catch { /* 走下面的兜底 */ }
  try { window.close() } catch { /* ignore */ }
}
// 扩展图标「手动收藏」：background 打开 newtab.html?add=1&popup=1&title=&url=&icon=，
// 这里直接打开现有编辑弹窗并预填；保存仍走同一个 save() → localUpsert。
// 打开后立刻清掉查询串，刷新页面不会重复弹窗。
function applyAddQuery() {
  let q = null
  try { q = new URLSearchParams(location.search) } catch { return }
  if (!q || q.get('add') !== '1') return
  popupMode = q.get('popup') === '1'
  editing.value = {
    _title: (q.get('title') || '').slice(0, 120),
    _url: (q.get('url') || '').slice(0, 500),
    _lan: '',
    _wan: '',
    _icon: (q.get('icon') || '').slice(0, 500),
    _tags: '',
    _group: '',
  }
  try { history.replaceState(null, '', location.pathname) } catch { /* ignore */ }
}
function openEdit(it) {
  editing.value = {
    id: it.id,
    _title: it.title || '',
    _url: it.url || '',
    _lan: it.lan_url || '',
    _wan: it.wan_url || '',
    _icon: it.icon || '',
    _tags: tagsOf(it).join(', '),
    _group: it.group_id || '',
  }
}
async function removeItem(it) {
  if (!window.confirm(`删除「${it.title}」？`)) return
  await localDelete(it.id)
  await loadItems()
  showToast('已删除（将同步到 NAS）')
}

// ---- 移动到分类（条目操作 + 拖拽到侧栏分类，与 NAS 端同一条本地写入/同步路径）----
const moving = ref(null)
function groupNameOf(gid) {
  if (!gid) return '默认'
  const g = groups.value.find((x) => x.id === gid)
  return g ? g.name : '默认'
}
async function doMove(it, gid) {
  const target = gid || ''
  if ((it.group_id || '') === target) { moving.value = null; return }
  await localUpsert({ id: it.id, group_id: target, tags: tagsOf(it) })
  moving.value = null
  await loadItems()
  showToast(`已移动到「${groupNameOf(target)}」（将同步到 NAS）`)
}
function onTileDrag(e, it) {
  try {
    e.dataTransfer.setData('text/plain', it.id)
    e.dataTransfer.effectAllowed = 'move'
  } catch { /* 没有 dataTransfer 的环境直接忽略 */ }
}
function moveByDrag({ id, groupId }) {
  const it = items.value.find((x) => x.id === id)
  if (it) doMove(it, groupId)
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
    tags: normalizeTags(e._tags || ''),
    group_id: e._group,
  })
  editing.value = null
  await loadItems()
  showToast('已保存（将同步到 NAS）')
  // 小窗口模式：让用户看到「已保存」后再自动关窗，回到原页面继续浏览
  if (popupMode) setTimeout(closePopupWindow, 700)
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
// 标签与 NAS 设置中心（frontend/src/components/SettingsPage.vue）同名同序：
// 常规 / 外观 / 组件 / 搜索。设备与关于属于 NAS 侧，底部留「前往 NAS 管理」入口。
const prefTab = ref('general')
// 与 NAS 设置中心同名同图标同序：常规 → 分类 → 外观 → 组件 → 搜索
const prefGroups = [
  { id: 'general', label: '常规', icon: '⚙️' },
  { id: 'groups', label: '分类', icon: '🗂️' },
  { id: 'appearance', label: '外观', icon: '🎨' },
  { id: 'components', label: '组件', icon: '🧩' },
  { id: 'search', label: '搜索', icon: '🔍' },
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
// ---- 网络环境（net.mode）：与 NAS 设置中心「常规」同一项 ----
async function saveNetMode() {
  await savePref('net.mode', netMode.value || 'auto', '网络环境已保存（条目打开时按此选择内网/外网地址）')
}

// ---- 分类管理（设置里独立成「分类」页，与 NAS 设置中心同名同图标同序）----
// 落库路径与侧栏「＋」、条目弹窗共用：nav.groups + saveGroups（同一份 settings）。
// 删除分类时把其下条目迁回「默认」（group_id 置空，本地置脏后随同步推送）。
const newGroupName = ref('')
async function persistGroups(next, okMsg) {
  try {
    await saveGroups(next)
    groups.value = next
    say(okMsg, true)
    return true
  } catch (e) {
    say('保存失败：' + (e && e.message ? e.message : String(e)), false)
    return false
  }
}
async function addGroupFromPrefs() {
  const name = newGroupName.value.trim()
  if (!name) { say('请输入分类名称', false); return }
  if (groups.value.some((g) => g.name === name)) { say(`分类「${name}」已存在`, false); return }
  const g = await createGroup(name)
  if (g && g.id) newGroupName.value = ''
  say(`已新建分类「${name}」`, true)
}
async function renameGroup(g) {
  const name = window.prompt(`重命名「${g.name}」：`, g.name)
  if (!name || !name.trim() || name.trim() === g.name) return
  await persistGroups(renameGroupIn(groups.value, g.id, name.trim()), '分类已重命名')
}
async function reiconGroup(g) {
  const icon = window.prompt(`「${g.name}」图标（输入一个 emoji）：`, g.icon || DEFAULT_GROUP_ICON)
  if (!icon) return
  await persistGroups(reiconGroupIn(groups.value, g.id, icon), '分类图标已更新')
}
async function removeGroup(g) {
  if (!window.confirm(`删除分类「${g.name}」？其下条目将移到「默认」`)) return
  await detachGroupItems(g.id)
  const ok = await persistGroups(removeGroupFrom(groups.value, g.id), `已删除分类「${g.name}」，其下条目已移到「默认」`)
  if (!ok) return
  if (activeGroup.value === g.id) activeGroup.value = '__all__'
  if (startupGroup.value === g.id) {
    startupGroup.value = '__all__'
    await savePref('ui.startupGroup', '__all__', '启动分类已复位为「全部」')
  }
  await loadItems()
}

// ---- 纪念日（与 NAS 设置中心「组件 → 纪念日」同一份 settings）----
const newMem = ref({ name: '', date: '', icon: '📌' })
function memKind(date) { return /^\d{4}-/.test(date) ? '周年计数' : '年度倒数' }
async function persistMemorials(next, okMsg) {
  try {
    await saveMemorials(next)
    memorials.value = next
    say(okMsg, true)
    return true
  } catch (e) {
    say('保存失败：' + (e && e.message ? e.message : String(e)), false)
    return false
  }
}
async function addMemorial() {
  const name = (newMem.value.name || '').trim()
  const date = (newMem.value.date || '').trim()
  if (!name || !date) { say('名称与日期必填', false); return }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) && !/^\d{2}-\d{2}$/.test(date)) {
    say('日期格式：MM-DD（年度）或 YYYY-MM-DD（周年）', false)
    return
  }
  const ok = await persistMemorials(
    [...memorials.value, { id: Date.now().toString(36), name, date, icon: newMem.value.icon || '📌' }],
    '纪念日已添加',
  )
  if (ok) newMem.value = { name: '', date: '', icon: '📌' }
}
async function removeMemorial(id) {
  await persistMemorials(memorials.value.filter((m) => m.id !== id), '已删除')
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
// 磁贴副标题：显示访问主机的域名/IP（同名条目可一眼区分；取不到就留空）
function hostOf(it) {
  const raw = it.url || it.lan_url || it.wan_url || ''
  try { return new URL(raw).host.replace(/^www\./, '') } catch { return '' }
}

onMounted(async () => {
  clockTimer = setInterval(() => (now.value = new Date()), 1000)
  window.addEventListener('keydown', focusSearch)

  // ① 先渲染本地数据（IndexedDB → 快照兜底）：这一步不依赖网络，刷新后立刻有内容
  await loadItems()
  // ①-b 若是扩展图标「手动收藏」跳转来的，立刻打开预填好的编辑弹窗
  applyAddQuery()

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

  // ⑤ 检查更新：有 6 小时内的缓存就直接用；没有则空闲时静默查一次（失败不打扰）。
  // 小窗口只用来编辑条目，不重复触发更新检查与网络请求。
  if (!popupMode) {
    const cachedUpdate = await applyUpdateCache()
    if (!cachedUpdate && navigator.onLine !== false) {
      setTimeout(() => { checkUpdate(false) }, 1200)
    }
  }
})
onBeforeUnmount(() => {
  clearInterval(clockTimer)
  window.removeEventListener('keydown', focusSearch)
})
</script>

<template>
  <div class="page" :class="pageClass" :style="pageStyle">
    <Sidebar :groups="groups" :active="activeGroup" @select="pickGroup" @change="onGroupsChange" @move="moveByDrag" />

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

        <!-- 次级操作：同步 / 设置（不再与时钟抢视觉权重） -->
        <div class="top-actions">
          <span v-if="lastSync" class="sync-meta">
            同步于 {{ new Date(lastSync).toLocaleTimeString() }} · v{{ manifestVersion }}
          </span>
          <button v-if="!readOnly" class="ghost-btn sync-btn" :disabled="syncing" @click="doSync"
                  :title="syncing ? '同步中' : '从 NAS 拉取最新数据'">
            <i class="led" :class="{ busy: syncing }" aria-hidden="true"></i>
            <span>{{ syncing ? '同步中…' : '同步' }}</span>
          </button>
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
            <!-- 常规：与 NAS 设置中心「常规」同项（启动分类 / 网络环境） -->
            <template v-if="prefTab === 'general'">
              <h2>常规</h2>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">启动分类</div>
                  <div class="row-desc">打开主页时默认展示的分类</div>
                </div>
                <select class="sp-select" :value="startupGroup" @change="saveStartupGroup">
                  <option value="__all__">全部</option>
                  <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.icon || '📁' }} {{ g.name }}</option>
                </select>
              </div>
              <div class="row">
                <div class="row-info">
                  <div class="row-name">网络环境</div>
                  <div class="row-desc">条目同时填了内网/外网地址时按此选择；「自动」按当前网络环境选（内网开内网地址、外网开外网地址），只有一个地址的条目不检测</div>
                </div>
                <select class="sp-select" :value="netMode" @change="saveNetMode">
                  <option value="auto">自动（探测）</option>
                  <option value="lan">内网优先</option>
                  <option value="wan">外网优先</option>
                </select>
              </div>
            </template>

            <!-- 分类：分类管理的独立页（与 NAS 设置中心同名同图标同序） -->
            <template v-else-if="prefTab === 'groups'">
              <h2>分类</h2>
              <div class="row col">
                <div class="row-info">
                  <div class="row-name">分类列表</div>
                  <div class="row-desc">与左侧分类栏、条目编辑弹窗完全同步；删除分类后它下面的条目会自动移到「默认」分类</div>
                </div>
                <div class="pref-list">
                  <div v-for="g in groups" :key="g.id" class="pref-row">
                    <span class="pref-row-name">{{ g.icon || '📁' }} {{ g.name }}</span>
                    <button class="mini-btn" @click="renameGroup(g)">重命名</button>
                    <button class="mini-btn" @click="reiconGroup(g)">换图标</button>
                    <button class="mini-btn" @click="removeGroup(g)">删除</button>
                  </div>
                  <div v-if="!groups.length" class="row-desc">还没有分类，先新建一个</div>
                </div>
                <div class="row-btns">
                  <input v-model="newGroupName" class="sp-input" type="text" placeholder="新分类名称" @keyup.enter="addGroupFromPrefs" />
                  <button class="btn" @click="addGroupFromPrefs">新建分类</button>
                </div>
              </div>
            </template>

            <template v-else-if="prefTab === 'appearance'">
              <h2>外观</h2>
              <div class="row col">
                <div class="row-info">
                  <div class="row-name">壁纸</div>
                  <div class="row-desc">预设渐变或自定义图片地址（跨端同步；不填恢复默认）</div>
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
            </template>

            <template v-else-if="prefTab === 'components'">
              <h2>组件</h2>
              <div class="row col">
                <div class="row-info">
                  <div class="row-name">纪念日</div>
                  <div class="row-desc">周年计数用 YYYY-MM-DD；节日倒数用 MM-DD。展示最近的一条。</div>
                </div>
                <div class="pref-list">
                  <div v-for="m in memorials" :key="m.id" class="pref-row">
                    <span class="pref-row-name">{{ m.icon }} {{ m.name }}</span>
                    <span class="pref-row-meta">{{ m.date }}（{{ memKind(m.date) }}）</span>
                    <button class="mini-btn" @click="removeMemorial(m.id)">删除</button>
                  </div>
                  <div v-if="!memorials.length" class="row-desc">还没有纪念日，添加一个吧</div>
                </div>
                <div class="row-btns">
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
                <label class="switch"><input type="checkbox" :checked="weatherEnabled" @change="toggleWeather" /><span class="slider"></span></label>
              </div>
              <div v-if="weatherEnabled" class="row">
                <div class="row-info">
                  <div class="row-name">城市</div>
                  <div class="row-desc">支持中文城市名（如：北京/上海/深圳）</div>
                </div>
                <input v-model="weatherCity" class="sp-input" type="text" placeholder="北京" @change="saveWeatherCity" />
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
            </template>

            <template v-else>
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
                  <div class="row-desc">地址中的 %s 为搜索词占位符，例如 https://x.com/search?q=%s</div>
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

            <!-- NAS 侧资源管理（设备吊销/容器/回收策略/多用户/分享）只在 NAS 设置中心，这里给入口 -->
            <div class="prefs-foot">
              <span class="row-desc">设备吊销、容器管理、回收策略等在 NAS 端设置中心管理</span>
              <button class="btn" @click="openNasSettings()">前往 NAS 管理 →</button>
            </div>
          </div>
        </section>
      </div>

      <!-- 主角区：左侧读数（时钟 + 概览），右侧命令条（搜索引擎 + 输入） -->
      <div class="hero">
        <div class="hero-clock">
          <span class="hero-kicker">LOCAL TIME · GMT+8</span>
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
              autofocus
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
          <!-- 面板头：分组 + 数量 + 就地新建（长列表里不必再滚回「添加导航」磁贴） -->
          <div class="panel-head">
            <div class="panel-title">
              <span class="panel-kicker">NAV MATRIX</span>
              <h2>{{ activeGroupName }}<span class="panel-count">{{ shownItems.length }}</span></h2>
            </div>
            <button type="button" class="panel-add" @click="openNew">
              <span aria-hidden="true">＋</span> 新建导航
            </button>
          </div>

          <!-- 标签筛选：只列当前分类内实际出现的标签（分类内进一步细化，与 NAS 端同一套规则） -->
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
        <div v-else-if="visibleItems.length === 0" class="grid">
          <div class="tile tile-add" role="button" tabindex="0" aria-label="添加导航"
               @click="openNew" @keydown.enter.prevent="openNew" @keydown.space.prevent="openNew">
            <div class="tile-icon"><span class="plus">＋</span></div>
            <div class="tile-title dim">添加导航</div>
            <div class="tile-host">NEW · 新建条目</div>
          </div>
        </div>
        <div v-else-if="shownItems.length === 0" class="empty">
          <div class="empty-icon">#</div>
          <p>当前标签下没有条目</p>
          <p class="dim">标签「{{ activeTag }}」只筛这个分类里的条目</p>
          <button class="kg-empty-add" type="button" @click="activeTag = ''">查看全部</button>
        </div>
        <div v-else class="grid">
          <div class="tile tile-add" role="button" tabindex="0" aria-label="添加导航"
               @click="openNew" @keydown.enter.prevent="openNew" @keydown.space.prevent="openNew">
            <div class="tile-icon"><span class="plus">＋</span></div>
            <div class="tile-title dim">添加导航</div>
            <div class="tile-host">NEW · 新建条目</div>
          </div>
          <div v-for="(it, idx) in shownItems" :key="it.id" class="tile" role="button" tabindex="0"
               :style="{ '--i': idx }" draggable="true"
               :aria-label="`打开 ${it.title || '未命名'}`" :title="it.url"
               @click="openItem(it)" @keydown.enter.prevent="openItem(it)" @keydown.space.prevent="openItem(it)"
               @dragstart="onTileDrag($event, it)">
            <div class="tile-icon">
              <img v-if="iconSrc(it) && !brokenIcons.has(it.id)" :src="iconSrc(it)" alt="" @error="brokenIcons.add(it.id)" />
              <span v-else class="tile-letter" :style="{ background: `hsl(${hue(it.title || it.id)} 68% 55%)` }">{{ initial(it.title) }}</span>
            </div>
            <div class="tile-title">{{ it.title || '未命名' }}</div>
            <div class="tile-host">{{ hostOf(it) || '未设置地址' }}</div>
            <div v-if="tagsOf(it).length" class="tile-tags">
              <span v-for="t in tagsOf(it).slice(0, 2)" :key="t" class="tile-tag">#{{ t }}</span>
              <span v-if="tagsOf(it).length > 2" class="tile-tag">+{{ tagsOf(it).length - 2 }}</span>
            </div>
            <span v-if="it.type === 'container'" class="badge">容器</span>
            <div class="tile-ops">
              <button class="op" title="编辑" @click.stop="openEdit(it)">✎</button>
              <button class="op" title="移动到分类" @click.stop="moving = it">⇄</button>
              <button class="op op-danger" title="删除" @click.stop="removeItem(it)">✕</button>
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
      <div v-if="editing !== null" class="modal-mask" @click.self="closeEditor()">
        <div class="modal kg-controls" role="dialog" aria-modal="true"
             :aria-label="editing.id ? '编辑导航' : '添加导航'">
          <header class="modal-head">
            <h3>{{ editing.id ? '编辑导航' : '添加导航' }}</h3>
            <button type="button" class="modal-close" aria-label="关闭" @click="closeEditor()">✕</button>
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
            <select :value="editing._group" class="field-select" @change="onGroupPick">
              <option :value="NEW_GROUP">＋ 新建分类…</option>
              <option value="">默认</option>
              <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.icon }} {{ g.name }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">标签 <span class="opt">可选</span></span>
            <input v-model="editing._tags" type="text" placeholder="多个标签用逗号分隔，例如：工作,常用" @keydown.enter="save" />
            <span class="field-hint">用于在当前分类内进一步筛选（最多 8 个，重复会自动忽略）</span>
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
            <button type="button" class="btn" @click="closeEditor()">取消</button>
            <button type="button" class="btn primary" @click="save">保存</button>
          </div>
        </div>
      </div>
    </transition>

    <!-- 移动到分类：点条目「⇄」打开；也可以直接把磁贴拖到左侧分类上（与 NAS 端同一套交互） -->
    <transition name="dialog">
      <div v-if="moving" class="modal-mask" @click.self="moving = null">
        <div class="modal kg-controls move-modal" role="dialog" aria-modal="true" aria-label="移动到分类">
          <header class="modal-head">
            <h3>移动到分类</h3>
            <button type="button" class="modal-close" aria-label="关闭" @click="moving = null">✕</button>
          </header>
          <p class="move-sub">「{{ moving.title || '未命名' }}」当前在「{{ groupNameOf(moving.group_id) }}」</p>
          <div class="move-list">
            <button type="button" class="move-item" :class="{ active: !moving.group_id }"
                    :disabled="!moving.group_id" @click="doMove(moving, '')">🏠 默认</button>
            <button v-for="g in groups" :key="g.id" type="button" class="move-item"
                    :class="{ active: moving.group_id === g.id }"
                    :disabled="moving.group_id === g.id" @click="doMove(moving, g.id)">
              {{ g.icon || '📁' }} {{ g.name }}
            </button>
          </div>
          <p class="move-tip">提示：也可以直接把磁贴拖到左侧的分类上</p>
        </div>
      </div>
    </transition>

    <transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>

    <!-- 右下角胶囊组：源码 + 检查更新（胶囊上直接给出当前版本与可更新状态） -->
    <div class="corner-pills">
      <a class="repo-pill" :href="repoUrl" target="_blank" rel="noopener noreferrer"
         title="查看源码仓库" aria-label="查看源码仓库">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
        </svg>
        <span>源码</span>
      </a>
      <button type="button" class="repo-pill update-pill"
              :class="{ 'has-update': updateState === 'available', 'is-checking': updateState === 'checking' }"
              :title="updateTitle" :aria-label="updateTitle" @click="onUpdateClick">
        <svg class="up-icon" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor"
             stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.9-4.16" />
          <path d="M13.5 2.2V6h-3.6" />
        </svg>
        <span>{{ updateLabel }}</span>
        <i v-if="updateState === 'available'" class="up-dot" aria-hidden="true"></i>
      </button>
    </div>
  </div>
</template>

<style>
/* ═══════════════════════════════════════════════════════════════════
 * 全局基线（2026-12-14）
 * 插件新标签页此前**没有任何全局样式**：body 没有字体与背景、
 * button 带着浏览器默认外观（灰底黑框）、深色主题下 body 仍是白色。
 * 这里补齐与 NAS 端等价的最小基线，深浅主题都由 shared/theme.css 驱动。
 * ═══════════════════════════════════════════════════════════════════ */
/* ⚠️ 背景必须挂在 html 上：body 背景会“传播”为画布背景，而 background-size
   的定位面积取的是 html 的盒子（早先写成 height:100% 时只有首屏高），
   长页面滚到下方就露出白底（实测 fullPage / 滚到底部截图整块发白）。
   html 用 min-height + 背景挂根元素，画布始终铺满整页。 */
html {
  min-height: 100%;
  background: var(--bg-grad);
  background-repeat: no-repeat;
  background-size: cover;
}
body {
  min-height: 100vh;
  margin: 0;
  color: var(--text);
  font-family: "HarmonyOS Sans SC", "MiSans VF", "MiSans", "PingFang SC",
               "Microsoft YaHei UI", "Microsoft YaHei",
               "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after { box-sizing: border-box; }
button { font: inherit; color: inherit; border: 0; background: none; cursor: pointer; }
input, select, textarea { font: inherit; color: var(--text); }
::selection { background: var(--accent-weak); }
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 4px; }
</style>

<style scoped>
/* ═══════════════════════════════════════════════════════════════════
 * KwinkGuide 新标签页 —— HUD 控制台风格（2026-12-14 重做布局与交互）
 *
 * 设计取向：把导航页当成一块「仪表盘」来排
 *   · 左：读数区（大号等宽数字时钟 + 概览），右：命令条（引擎 + 搜索）
 *   · 玻璃面 + 发丝线 + 四角刻度，网格与光晕只做背景氛围，不抢内容
 *   · 强调色仍来自 shared/theme.css，本文件只新增插件页专属令牌（--kg-*）
 *   · 交互只增强「看得见」的部分：悬浮扫光、入场错峰、Ctrl/⌘+K 聚焦
 *
 * ⚠️ 只改布局与观感，所有数据读写、同步、校验逻辑一行未动。
 * ⚠️ 样式里不允许出现硬编码色值（统一走变量 / rgba 令牌），由 ui_guards_test 守卫。
 * ═══════════════════════════════════════════════════════════════════ */

/* ── 插件页专属令牌（挂在 .page 上，不污染 NAS 端）────────────────── */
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
  --kg-shadow-tile: 0 1px 2px rgba(15, 40, 80, 0.05), 0 10px 24px rgba(15, 40, 80, 0.07);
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
    --kg-shadow-tile: 0 1px 2px rgba(0, 0, 0, 0.35), 0 10px 24px rgba(0, 0, 0, 0.40);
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

/* ── 顶栏：品牌 + 同步状态 + 次级操作（滚动时吸顶）──────────────── */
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
.sync-meta {
  margin-right: var(--sp-2); white-space: nowrap;
  font-family: var(--kg-font-mono); font-size: 10px; letter-spacing: 0.04em;
  color: var(--text-dim);
}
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
.ghost-btn.active { color: var(--accent); border-color: var(--kg-accent-line); background: var(--accent-weak); }
.ghost-btn:disabled { opacity: .55; cursor: default; }
.led {
  width: 7px; height: 7px; flex-shrink: 0; border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.led.busy { background: var(--warn); animation: kg-pulse 1s ease-in-out infinite; }

/* ── 主角区：左读数 / 右命令条 ─────────────────────────────────── */
.hero {
  width: 100%; max-width: var(--shell-width); margin: 0 auto;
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

/* ── 内容区 ─────────────────────────────────────────────────────── */
/* Dock 悬浮在内容之上，内容区必须为它预留空间；预留方向随 Dock 位置变化，
   规则在 shared/dock.css 里按 .page.dock-page-pos-* 切换（与 NAS 端同一份）。 */
.content {
  flex: 1; width: 100%; max-width: var(--shell-width); margin: 0 auto;
  padding: 0 var(--sp-5);
}

.notice {
  display: flex; align-items: center; flex-wrap: wrap; gap: 4px;
  margin-bottom: var(--sp-3);
  padding: 10px var(--sp-4);
  font-size: var(--fs-label); line-height: var(--lh-body);
  color: var(--notice-text); background: var(--notice-bg);
  border: 1px solid var(--notice-border);
  border-left: 3px solid var(--warn);
  border-radius: var(--radius-control);
}
.notice a { color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }
.notice a:hover { color: var(--accent); }

.source-tip {
  margin-bottom: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-radius: var(--radius-control);
  background: var(--notice-bg); color: var(--notice-text);
  border: 1px solid var(--notice-border);
  border-left: 3px solid var(--warn);
  font-size: var(--fs-label); line-height: var(--lh-body);
}
.dim { color: var(--text-dim); }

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

/* 标签筛选条：只列当前分类内出现的标签（与 NAS 端同一套观感与文案） */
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
/* 移动到分类浮层（复用 .modal 规格，只补列表） */
.move-modal { width: min(420px, 100%); }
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

/* ── 空态 ───────────────────────────────────────────────────────── */
.empty { text-align: center; color: var(--text-dim); padding: var(--sp-6) var(--sp-4); }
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

/* ── Dock 管理浮层（遮罩 + 居中面板，与偏好浮层同一形态）────────── */
/* 基础样式（.dock-wrap / .dock / .dock-item …）在 shared/dock.css，这里只写浮层 */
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

/* ── 条目编辑浮层（添加 / 编辑导航）───────────────────────────── */
.modal-mask {
  position: fixed; inset: 0; z-index: 80;
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4);
  background: var(--mask);
  -webkit-backdrop-filter: blur(6px) saturate(1.1);
  backdrop-filter: blur(6px) saturate(1.1);
}
.modal {
  width: min(468px, 100%);
  max-height: min(86vh, 720px);
  overflow-y: auto;
  padding: var(--sp-5);
  background: var(--card-solid);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  box-shadow: var(--panel-shadow);
}
.modal-head { display: flex; align-items: center; gap: var(--sp-3); margin-bottom: var(--sp-4); }
.modal-head h3 {
  display: flex; align-items: center; gap: var(--sp-2);
  margin: 0; font-size: var(--fs-h1); font-weight: 650; letter-spacing: .2px;
}
.modal-head h3::before {
  content: ''; width: 3px; height: 18px; border-radius: 2px; background: var(--accent);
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
  width: 100%; min-height: 42px;
  padding: 9px 12px;
  font: inherit; font-size: var(--fs-body); color: var(--text);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-control);
  outline: none;
  transition: border-color .15s, box-shadow .15s, background .15s;
}
.field input::placeholder { color: var(--text-dim); opacity: .72; }
.field-hint {
  display: block; margin-top: 6px;
  font-size: var(--fs-caption); color: var(--text-dim); opacity: .85;
}
.field input:hover { border-color: var(--border-strong); }
.field input:focus {
  border-color: var(--accent); background: var(--card-solid);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.field-select {
  width: 100%; min-height: 42px;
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

/* 入场/退场：遮罩淡入，面板轻微上浮 + 缩放 */
.dialog-enter-active, .dialog-leave-active { transition: opacity .18s ease; }
.dialog-enter-from, .dialog-leave-to { opacity: 0; }
.dialog-enter-active .modal, .dialog-leave-active .modal {
  transition: transform .18s cubic-bezier(.2, .8, .3, 1), opacity .18s ease;
}
.dialog-enter-from .modal, .dialog-leave-to .modal {
  transform: translateY(8px) scale(.98); opacity: 0;
}

/* ── 轻提示 ─────────────────────────────────────────────────────── */
.toast {
  position: fixed; top: var(--sp-5); left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: var(--sp-2);
  padding: 10px var(--sp-4);
  background: var(--toast-bg); color: var(--on-accent);
  border: 1px solid var(--kg-hairline);
  border-radius: var(--radius-control);
  font-size: var(--fs-label); line-height: 1.5;
  z-index: 99; box-shadow: var(--shadow);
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

/* ── 只读徽标 ──────────────────────────────────────────────────── */
.ro-badge {
  align-self: center; font-size: var(--fs-caption); color: var(--accent);
  padding: 5px var(--sp-3); border-radius: var(--radius-pill);
  background: var(--accent-weak); border: 1px solid var(--kg-accent-line);
  cursor: default;
}

/* ── 无障碍：焦点环（全局统一）─────────────────────────────────── */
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

/* ── 动效 ───────────────────────────────────────────────────────── */
@keyframes kg-rise {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes kg-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .35; }
}

/* ── 响应式：五级断点 ─────────────────────────────────────────── */
@media (max-width: 1120px) {
  .topbar { padding: 10px var(--sp-4); }
  .hero { padding: var(--sp-4) var(--sp-4) var(--sp-3); gap: var(--sp-4); }
  .content { padding: 0 var(--sp-4); }
  .tiles-panel { padding: var(--sp-4); }
  .grid { grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); }
}
@media (max-width: 920px) {
  .hero { grid-template-columns: 1fr; align-items: start; gap: var(--sp-3); }
  .hero-search { padding-left: 0; border-left: 0; }
  .clock-time { font-size: 46px; }
  .sync-meta { display: none; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 10px; }
}
@media (max-width: 720px) {
  .topbar { padding: 8px var(--sp-3); }
  .hero { padding: var(--sp-3) var(--sp-3) var(--sp-2); }
  .content { padding: 0 var(--sp-3); }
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
  .prefs-mask { padding: 0; align-items: stretch; }
  .prefs-dialog { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; flex-direction: column; }
  .prefs-side {
    width: 100%; flex-direction: row; align-items: center; overflow-x: auto;
    padding: var(--sp-2) var(--sp-3);
    border-right: 0; border-bottom: 1px solid var(--divider);
  }
  .prefs-brand { display: none; }
  .prefs-close { margin-top: 0; margin-left: auto; }
  .prefs-main { padding: var(--sp-4); }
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

/* ── 个人偏好浮层：悬浮在页面之上（不挤压原内容）────────────────── */
.prefs-mask {
  position: fixed; inset: 0; z-index: 70;
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-5);
  background: var(--mask);
  -webkit-backdrop-filter: blur(6px) saturate(1.1);
  backdrop-filter: blur(6px) saturate(1.1);
}
.prefs-dialog {
  display: flex; width: min(940px, 94vw); max-height: 86vh;
  background: var(--card-solid);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  box-shadow: var(--panel-shadow);
  overflow: hidden;
}
.prefs-side {
  width: 200px; flex-shrink: 0;
  display: flex; flex-direction: column; gap: 2px;
  padding: var(--sp-4) var(--sp-3);
  background: var(--input-bg);
  border-right: 1px solid var(--divider);
}
.prefs-brand {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: 2px 6px var(--sp-3);
  font-size: 14px; font-weight: 700;
}
.prefs-logo {
  width: 26px; height: 26px; border-radius: 8px;
  background: var(--accent); color: var(--on-accent);
  display: flex; align-items: center; justify-content: center; font-size: 13px;
}
.prefs-close {
  margin-top: auto; height: 34px;
  padding: 0 var(--sp-3); border-radius: var(--radius-control);
  font-size: var(--fs-label); color: var(--text-dim);
  border: 1px solid var(--border); background: var(--card-solid);
  transition: color .15s, border-color .15s;
}
.prefs-close:hover { color: var(--accent); border-color: var(--accent); }
.prefs-main { flex: 1; padding: var(--sp-5); overflow-y: auto; }
.prefs-main h2 {
  display: flex; align-items: center; gap: var(--sp-2);
  margin: 0 0 var(--sp-4); font-size: 16px; font-weight: 650;
}
.prefs-main h2::before {
  content: ''; width: 3px; height: 15px; border-radius: 2px; background: var(--accent);
}
/* 分类 / 纪念日列表：与 NAS 设置中心的列表行同一观感（控件规格仍走 controls.css） */
.pref-list { display: flex; flex-direction: column; gap: 6px; margin: var(--sp-2) 0; }
.pref-row {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 8px 12px; font-size: 13.5px;
  background: var(--input-bg);
  border: 1px solid var(--divider);
  border-radius: var(--radius-control);
}
.pref-row-name { flex-shrink: 0; font-weight: 600; }
.pref-row-meta {
  flex: 1; min-width: 0; text-align: right;
  font-size: 12px; color: var(--text-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 底部：NAS 侧管理入口（每个标签都可见，不随标签隐藏） */
.prefs-foot {
  display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap;
  margin-top: var(--sp-4); padding-top: var(--sp-3);
  border-top: 1px solid var(--divider);
}
.prefs-foot .row-desc { flex: 1; }

/* ── 右下角源码胶囊（与 NAS 端 fn-app-chrome 同款） ───────────── */
/* ── 右下角胶囊组（源码 + 检查更新） ─────────────────────────── */
.corner-pills {
  position: fixed; right: 14px; bottom: 14px; z-index: 50;
  display: flex; align-items: center; gap: 8px;
}
.repo-pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 7px 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--kg-hairline);
  background: var(--toast-bg);
  color: var(--on-accent);
  font-size: var(--fs-caption); font-weight: 500; line-height: 1;
  letter-spacing: .04em;
  text-decoration: none;
  box-shadow: var(--shadow);
  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
  transition: background .15s, transform .15s, box-shadow .15s;
}
.repo-pill:hover { filter: brightness(1.18); transform: translateY(-1px); }
.repo-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.repo-pill svg { display: block; }
/* 更新胶囊：常态显示「当前版本 · 检查更新」；有新版本时整颗转强调色 + 呼吸点 */
.update-pill { cursor: pointer; }
.update-pill.is-checking { opacity: .85; }
.update-pill.is-checking .up-icon { animation: kg-spin .9s linear infinite; }
.update-pill.has-update {
  background: var(--accent);
  border-color: transparent;
  color: var(--on-accent);
  box-shadow: 0 8px 24px var(--accent-weak);
}
.up-dot {
  width: 6px; height: 6px; flex-shrink: 0; border-radius: 50%;
  background: var(--on-accent);
  box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.28);
  animation: kg-pulse 1.4s ease-in-out infinite;
}
@keyframes kg-spin { to { transform: rotate(360deg); } }
@media (max-width: 720px) {
  .corner-pills { right: 10px; bottom: 10px; gap: 6px; }
  .repo-pill { padding: 7px 9px; }
  /* 窄屏只收「源码」文字，更新胶囊保留版本号，避免用户看不到当前版本 */
  .repo-pill:not(.update-pill) span { display: none; }
  .update-pill span { font-size: 10px; }
}

/* ── 动效可关闭（尊重 prefers-reduced-motion）──────────────────── */
@media (prefers-reduced-motion: reduce) {
  .tile, .ghost-btn, .search-btn, .panel-add, .dock-item, .widget,
  .update-pill .up-icon, .up-dot,
  .dialog-enter-active, .dialog-leave-active,
  .dialog-enter-active .modal, .dialog-leave-active .modal {
    transition: none !important;
    animation: none !important;
    transform: none !important;
  }
  .tile::before { display: none; }
  .led.busy { animation: none; }
}
</style>
