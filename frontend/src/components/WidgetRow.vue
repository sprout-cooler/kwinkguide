<script setup>
// 组件行：纪念日卡 + 天气卡 + 待办卡 + 笔记卡 + 系统状态卡 + 热榜卡
// 原创实现：仅借鉴主流导航产品"组件化信息卡"的产品形态，视觉与代码全部自绘。
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { api } from '../api.js'
import { memorialDays, loadTodos, saveTodos, loadNotes, saveNotes } from '../settings.js'
import { fmtPercent, barWidth } from '../../../shared/format.js'

const props = defineProps({
  memorials: { type: Array, default: () => [] },
  weatherEnabled: { type: Boolean, default: false },
  weatherCity: { type: String, default: '北京' },
})
const emit = defineEmits(['open-settings'])

// ---- 纪念日 ----
const memorialsView = computed(() => {
  const today = new Date()
  return props.memorials
    .map((m) => {
      const r = memorialDays(m.date, today)
      if (!r) return null
      return {
        ...m,
        days: r.days,
        kind: r.kind,
        label: r.kind === 'since' ? `第 ${r.days} 天` : (r.days === 0 ? '就是今天' : `${r.days} 天后`),
      }
    })
    .filter(Boolean)
    .sort((a, b) => (a.kind === 'countdown' ? a.days : a.days + 100000) - (b.kind === 'countdown' ? b.days : b.days + 100000))
})
const heroMemorial = computed(() => memorialsView.value[0] || null)

// ---- 系统监控（2.4）：只读 /api/system（服务端 30s 后台采样缓存，零外网流量）----
const sys = ref({ cpuPercent: 0, memPercent: 0, memUsedMb: 0, memTotalMb: 0, load1: 0, load5: 0, uptimeSec: 0, containers: { running: 0, total: 0 }, sampledAt: '' })
const sysErr = ref('')
const sysAge = ref('')
let sysTimer = 0

async function loadSys() {
  try {
    const d = await api.system()
    if (!d) { sysErr.value = '暂时读不到系统状态'; return }
    if (!d.ok) { sysErr.value = '当前系统不支持采样（该功能需 Linux 环境）'; return }
    sys.value = d
    sysErr.value = ''
    const ago = Math.max(0, Math.round((Date.now() - new Date(d.sampledAt).getTime()) / 1000))
    sysAge.value = ago < 60 ? `${ago} 秒前` : `${Math.round(ago / 60)} 分钟前`
  } catch (e) {
    sysErr.value = '暂时读不到系统状态'
  }
}
// ---- 热榜聚合（2.5）：只读服务端 30min 缓存，客户端绝不自行抓源 ----
const hotItems = ref([])
const hotErr = ref('')
const hotAge = ref('')
const hotEnabled = ref(true)
const hotSource = ref('百度热搜')
let hotTimer = 0
async function loadHotData() {
  try {
    const d = await api.hot()
    if (!d || d.empty) { hotErr.value = '暂时取不到榜单数据'; hotItems.value = []; return }
    const src = d.sources?.[0]
    hotItems.value = (src?.items || []).slice(0, 15)
    hotSource.value = src?.name || '热榜'
    hotErr.value = ''
    const m = Math.round((d.ageSec || 0) / 60)
    hotAge.value = m <= 0 ? '刚刚更新' : `${m} 分钟前更新`
  } catch {
    hotErr.value = '暂时取不到榜单数据'
  }
}

const uptimeText = computed(() => {
  const s = sys.value.uptimeSec || 0
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  if (d > 0) return `${d} 天 ${h} 小时`
  const m = Math.floor((s % 3600) / 60)
  return `${h} 小时 ${m} 分`
})

onMounted(() => {
  loadSys()
  sysTimer = setInterval(loadSys, 30000)
  // 标签页从后台回到前台时立刻重取，避免长期挂机后卡片显示的还是半分钟前的值
  document.addEventListener('visibilitychange', onVisibility)
  loadHotData()
  hotTimer = setInterval(loadHotData, 30 * 60 * 1000)
  loadWeather()
  weatherTimer = setInterval(loadWeather, 30 * 60 * 1000)
  refreshTodos()
  refreshNotes()
})
function onVisibility() {
  if (document.visibilityState === 'visible') loadSys()
}
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  clearInterval(weatherTimer)
  if (noteSaveTimer) clearTimeout(noteSaveTimer)
  clearInterval(sysTimer)
  clearInterval(hotTimer)
})

// ---- 天气 ----
const weather = ref(null)
const weatherErr = ref('')
let weatherTimer = 0
async function loadWeather() {
  if (!props.weatherEnabled) return
  try {
    weather.value = await api.weather(props.weatherCity)
    weatherErr.value = ''
  } catch (e) {
    weatherErr.value = e.message
    weather.value = null
  }
}
watch(() => [props.weatherEnabled, props.weatherCity], loadWeather)

// ---- 待办 ----
const todos = ref([])
const newTodo = ref('')
async function refreshTodos() {
  todos.value = await loadTodos()
}
async function addTodo() {
  const text = (newTodo.value || '').trim()
  if (!text) return
  todos.value.push({ id: Date.now().toString(36), text, done: false })
  newTodo.value = ''
  await saveTodos(todos.value)
}
async function toggleTodo(t) {
  t.done = !t.done
  await saveTodos(todos.value)
}
async function removeTodo(id) {
  todos.value = todos.value.filter((t) => t.id !== id)
  await saveTodos(todos.value)
}

// ---- 笔记（防抖 1s 自动保存） ----
const noteText = ref('')
let noteSaveTimer = 0
async function refreshNotes() {
  noteText.value = await loadNotes()
}
function onNoteInput() {
  clearTimeout(noteSaveTimer)
  noteSaveTimer = setTimeout(async () => {
    await saveNotes(noteText.value).catch(() => {})
  }, 1000)
}
</script>

<template>
  <div class="widget-row">
    <!-- 纪念日 -->
    <div v-if="memorialsView.length" class="widget memorial" @click="emit('open-settings', 'widgets')">
      <div class="w-head">
        <span class="w-title">{{ heroMemorial.icon || '📌' }} {{ heroMemorial.name }}</span>
        <span class="w-more" v-if="memorialsView.length > 1">+{{ memorialsView.length - 1 }}</span>
      </div>
      <div class="m-days" :class="{ today: heroMemorial.days === 0 && heroMemorial.kind === 'countdown' }">
        {{ heroMemorial.kind === 'since' ? heroMemorial.days.toLocaleString() : heroMemorial.label }}
      </div>
      <div class="m-sub">
        {{ heroMemorial.kind === 'since'
          ? `${heroMemorial.date} 起相伴 · ${heroMemorial.label}`
          : (heroMemorial.days === 0 ? '今天就是日子' : `距离 ${heroMemorial.date}`) }}
      </div>
      <div class="m-list" v-if="memorialsView.length > 1">
        <span v-for="m in memorialsView.slice(1, 4)" :key="m.id" class="m-chip">
          {{ m.icon || '📌' }} {{ m.name }} {{ m.label }}
        </span>
      </div>
    </div>

    <!-- 天气 -->
    <div v-if="weatherEnabled" class="widget weather">
      <div class="w-head">
        <span class="w-title">🌤️ {{ weatherCity }}</span>
        <button class="w-refresh" title="刷新" @click.stop="loadWeather">↻</button>
      </div>
      <template v-if="weather">
        <div class="wx-main">
          <span class="wx-temp">{{ weather.temp }}°</span>
          <span class="wx-text">{{ weather.text }}</span>
        </div>
        <div class="wx-meta">湿度 {{ weather.humidity }}% · 风速 {{ weather.wind }} km/h</div>
        <div class="wx-forecast">
          <span v-for="(f, i) in weather.forecast" :key="i" class="wx-day">
            {{ f.date.slice(5) }} {{ f.min }}~{{ f.max }}° {{ f.text }}
          </span>
        </div>
      </template>
      <div v-else class="n-loading">{{ weatherErr ? '天气源暂不可用' : '加载中…' }}</div>
    </div>

    <!-- 待办 -->
    <div class="widget todo">
      <div class="w-head">
        <span class="w-title">✅ 待办</span>
        <span class="w-more">{{ todos.filter(t => !t.done).length }} 项未完成</span>
      </div>
      <div class="t-add">
        <input v-model="newTodo" type="text" placeholder="添加待办，回车确认" @keydown.enter="addTodo" />
      </div>
      <ul class="t-list">
        <li v-for="t in todos" :key="t.id" :class="{ done: t.done }">
          <label class="t-check"><input type="checkbox" :checked="t.done" @change="toggleTodo(t)" /></label>
          <span class="t-text">{{ t.text }}</span>
          <button class="t-del" title="删除" @click="removeTodo(t.id)">×</button>
        </li>
        <li v-if="!todos.length" class="t-empty">还没有待办事项</li>
      </ul>
    </div>

    <!-- 笔记 -->
    <div class="widget note">
      <div class="w-head">
        <span class="w-title">📝 笔记</span>
        <span class="w-more">自动保存</span>
      </div>
      <textarea v-model="noteText" class="n-area" placeholder="随手记点什么…（1 秒后自动保存，跨端同步）" @input="onNoteInput"></textarea>
    </div>

    <!-- 系统监控（2.4）：读 NAS 本地采样缓存，零外网流量 -->
    <div class="widget sysmon">
      <div class="w-head">
        <span class="w-title">🖥 系统状态</span>
        <span class="w-more">{{ sysAge }}</span>
      </div>
      <div v-if="sysErr" class="t-empty">{{ sysErr }}</div>
      <div v-else class="s-grid">
        <div class="s-cell">
          <div class="s-val">{{ fmtPercent(sys.cpuPercent) }}</div>
          <div class="s-label">CPU</div>
          <div class="s-bar"><i :style="{ width: barWidth(sys.cpuPercent) }"></i></div>
        </div>
        <div class="s-cell">
          <div class="s-val">{{ fmtPercent(sys.memPercent) }}</div>
          <div class="s-label">内存 {{ sys.memUsedMb }}/{{ sys.memTotalMb }} MB</div>
          <div class="s-bar"><i :style="{ width: barWidth(sys.memPercent) }"></i></div>
        </div>
        <div class="s-cell">
          <div class="s-val">{{ sys.load1 }}</div>
          <div class="s-label">负载（5m {{ sys.load5 }}）</div>
        </div>
        <div class="s-cell">
          <div class="s-val">{{ sys.containers.running }}/{{ sys.containers.total }}</div>
          <div class="s-label">容器运行 / 总数</div>
        </div>
      </div>
      <div v-if="sys.uptimeSec" class="s-uptime">已运行 {{ uptimeText }}</div>
    </div>
    <!-- 热榜（2.5）：服务端 30min 缓存聚合，客户端只读缓存不再抓源 -->
    <div v-if="hotEnabled" class="widget hot">
      <div class="w-head">
        <span class="w-title">🔥 热榜</span>
        <span class="w-more">{{ hotAge }}</span>
      </div>
      <div v-if="hotErr" class="t-empty">{{ hotErr }}</div>
      <div v-else-if="!hotItems.length" class="t-empty">暂无榜单数据</div>
      <ol v-else class="hot-list">
        <li v-for="h in hotItems" :key="h.rank">
          <a :href="h.url" target="_blank" rel="noopener">
            <span class="hot-rank" :class="{ top: h.rank <= 3 }">{{ h.rank }}</span>
            <span class="hot-title">{{ h.title }}</span>
            <span v-if="h.hot" class="hot-score">{{ h.hot }}</span>
          </a>
        </li>
      </ol>
    </div>
  </div>
</template>

<style scoped>
/* 组件行：纪念日 / 天气 / 待办 / 笔记 / 系统状态 / 热榜（HUD 版，2026-12-14）
 * 与插件新标签页组件行同一套卡片语言（玻璃面 + 顶部高光 + 右下刻度），
 * 版面用**两列等宽**：组件开关是逐个可关的，任意数量下都不会留下空洞；
 * 卡片仍是独立单元（结构守卫要求卡片不得互相嵌套）。
 * 只改样式，数据读写逻辑一律未动。 */

.widget-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sp-3);
  /* 与磁贴区共用 --shell-width，保证两个区块左右边界对齐 */
  max-width: var(--shell-width);
  margin: 0 auto var(--sp-4);
}

/* ── 卡片本体（玻璃面 + 顶部高光 + 右下刻度）────────────────────── */
.widget {
  position: relative; overflow: hidden;
  min-height: 136px;
  padding: var(--sp-3) var(--sp-4) var(--sp-4);
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-card);
  box-shadow: var(--card-shadow);
  /* 玻璃面：模糊 + 轻微提饱和；不支持的浏览器自动退化为半透明纯色，仍有描边兜边界 */
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  cursor: pointer;
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
}
/* 顶部一道强调色高光：卡片在深浅主题下都有“仪表面”的体积感 */
.widget::before {
  content: '';
  position: absolute; inset: 0 0 auto 0; height: 2px;
  background: linear-gradient(90deg, var(--accent) 0%, transparent 62%);
  opacity: .5;
}
/* 右下角刻度：与导航矩阵的四角刻度同一套语言 */
.widget::after {
  content: '';
  position: absolute; right: 8px; bottom: 8px; width: 13px; height: 13px;
  border-right: 1px solid var(--kg-tick, var(--border-strong));
  border-bottom: 1px solid var(--kg-tick, var(--border-strong));
  border-radius: 0 0 3px 0;
  opacity: .45; pointer-events: none;
  transition: opacity .18s ease;
}
.widget:hover {
  transform: translateY(-2px);
  box-shadow: var(--card-shadow-hover);
  border-color: var(--border-strong);
}
.widget:hover::after { opacity: .9; }

/* 尺寸节奏：待办/系统状态略矮，笔记/热榜略高，两列并排时仍有层次 */
.widget.todo, .widget.sysmon { min-height: 132px; }
.widget.note, .widget.hot { min-height: 144px; }

/* 卡片头：标题 + 右侧读数，之间一条分隔线 */
.w-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-2);
  margin-bottom: 10px; padding-bottom: 8px;
  border-bottom: 1px solid var(--divider);
}
.w-title { font-size: var(--fs-h2); font-weight: 650; letter-spacing: .01em; color: var(--text); }
/* 小节标签（来源/分组标识） */
.w-tag {
  padding: 2px 6px; border-radius: 6px;
  font-size: var(--fs-caption); letter-spacing: .02em;
  color: var(--text-dim); background: var(--tile-icon-bg);
}
.w-sub { display: flex; align-items: center; gap: var(--sp-2); }
.w-more {
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10px; letter-spacing: .04em; color: var(--text-dim);
}
.w-refresh {
  width: 22px; height: 22px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 6px; font-size: 12px; line-height: 1;
  color: var(--text-dim);
  transition: color .15s, background .15s;
}
.w-refresh:hover { color: var(--accent); background: var(--accent-weak); }

/* ── 纪念日 ─────────────────────────────────────────────────────── */
.m-days {
  font-family: var(--kg-font-display, inherit);
  font-size: 34px; font-weight: 700; line-height: 1.1;
  color: var(--accent); font-variant-numeric: tabular-nums;
}
.m-days.today { color: var(--danger); }
.m-sub { margin-top: 4px; font-size: 11.5px; color: var(--text-dim); }
.m-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.m-chip {
  max-width: 140px;
  padding: 3px 8px; border-radius: var(--radius-pill);
  font-size: 10.5px; color: var(--text-dim);
  background: var(--accent-weak);
  border: 1px solid var(--kg-hairline-soft, var(--divider));
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 旧版资讯列表样式保留（当前模板未使用，避免下次复用时再补一遍） */
.n-list { list-style: none; margin: 0; padding: 0; counter-reset: news; }
.n-list li { padding: 5px 0; border-bottom: 1px solid var(--divider); counter-increment: news; }
.n-list li:last-child { border-bottom: none; }
.n-list a {
  font-size: 13px; color: var(--text); text-decoration: none;
  display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.n-list a::before {
  content: counter(news);
  display: inline-block; width: 18px; height: 18px; line-height: 18px; text-align: center;
  background: var(--accent-weak); color: var(--accent);
  border-radius: 6px; font-size: 11px; margin-right: 8px;
}
.n-list a:hover { color: var(--accent); }
.n-loading { padding: 12px 0; font-size: 12px; color: var(--text-dim); }

/* ── 天气 ───────────────────────────────────────────────────────── */
.wx-main { display: flex; align-items: baseline; gap: 8px; }
.wx-temp {
  font-family: var(--kg-font-display, inherit);
  font-size: 32px; font-weight: 700; letter-spacing: -.01em;
  color: var(--accent); font-variant-numeric: tabular-nums;
}
.wx-text { font-size: 13px; color: var(--text); }
.wx-meta {
  margin-top: 2px;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10.5px; color: var(--text-dim);
}
.wx-forecast { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.wx-day {
  padding: 3px 8px; border-radius: var(--radius-pill);
  font-size: 10.5px; color: var(--text-dim);
  background: var(--accent-weak);
}

/* ── 待办 ───────────────────────────────────────────────────────── */
.t-add input {
  width: 100%;
  padding: 7px 10px; font-size: 12px;
  color: var(--text); background: var(--input-bg);
  border: 1px solid var(--input-border); border-radius: 8px;
  outline: none;
  transition: border-color .15s, box-shadow .15s;
}
.t-add input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-weak); }
.t-list { list-style: none; margin: 8px 0 0; padding: 0; max-height: 152px; overflow-y: auto; }
.t-list li {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 4px; border-radius: 6px;
  border-bottom: 1px solid var(--divider);
  transition: background .15s;
}
.t-list li:hover { background: var(--accent-weak); }
.t-list li:last-child { border-bottom: none; }
.t-check input { width: 14px; height: 14px; accent-color: var(--accent); }
.t-text { flex: 1; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.t-list li.done .t-text { text-decoration: line-through; color: var(--text-dim); }
.t-del {
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 5px; font-size: 12px; line-height: 1;
  color: var(--text-dim); opacity: 0;
  transition: opacity .15s, color .15s, background .15s;
}
.t-list li:hover .t-del, .t-del:focus-visible { opacity: 1; }
.t-del:hover { color: var(--danger); background: var(--card-solid); }
.t-empty { padding: 10px 0; font-size: 12px; color: var(--text-dim); }

/* ── 笔记 ───────────────────────────────────────────────────────── */
.n-area {
  width: 100%; min-height: 104px; resize: vertical;
  padding: 8px 10px;
  font: inherit; font-size: 12.5px; line-height: 1.7;
  color: var(--text); background: var(--input-bg);
  border: 1px solid var(--input-border); border-radius: 8px;
  outline: none;
  transition: border-color .15s, box-shadow .15s;
}
.n-area:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-weak); }

/* ── 系统状态 ───────────────────────────────────────────────────── */
/* ⚠️ minmax(0,1fr)：默认 1fr 的最小尺寸是 min-content，
   长数字（如未格式化的 22.78350515463997）会把列撑破并压到相邻列（文字重叠）。 */
.s-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; margin-top: 4px; }
.s-cell { min-width: 0; }
.s-val {
  font-family: var(--kg-font-display, inherit);
  font-size: 19px; font-weight: 700; line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%;
}
.s-label {
  margin-top: 2px;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10.5px; letter-spacing: .01em; color: var(--text-dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.s-bar {
  height: 4px; margin-top: 6px; border-radius: 3px;
  background: var(--tile-icon-bg, rgba(120, 140, 180, .18));
  overflow: hidden;
}
.s-bar i {
  display: block; height: 100%; max-width: 100%;
  border-radius: 3px; background: var(--accent);
  box-shadow: 0 0 8px var(--accent-weak);
  transition: width .4s ease;
}
.s-uptime {
  margin-top: 10px;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10.5px; color: var(--text-dim);
}

/* ── 热榜 ───────────────────────────────────────────────────────── */
.hot-list { list-style: none; margin: 6px 0 0; padding: 0; max-height: 230px; overflow-y: auto; }
.hot-list li { border-bottom: 1px solid var(--divider); }
.hot-list li:last-child { border-bottom: none; }
.hot-list a {
  display: flex; align-items: center; gap: 9px;
  padding: 7px 4px; border-radius: 6px;
  color: var(--text); text-decoration: none; font-size: 12.5px;
  transition: background .15s;
}
.hot-list a:hover { background: var(--accent-weak); }
.hot-list a:hover .hot-title { color: var(--accent); }
.hot-rank {
  flex-shrink: 0; width: 19px; height: 19px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 5px;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10.5px; font-weight: 700;
  background: var(--tile-icon-bg, rgba(120, 140, 180, .18));
  color: var(--text-dim);
}
.hot-rank.top { background: var(--danger); color: var(--on-accent); }
.hot-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hot-score {
  flex-shrink: 0;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 10.5px; color: var(--text-dim);
}

/* ── 响应式：窄屏退化为单列 ─────────────────────────────────────── */
@media (max-width: 640px) {
  .widget-row { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .widget, .t-list li, .t-del, .hot-list a { transition: none; }
  .widget:hover { transform: none; }
}
</style>
