<script setup>
// 组件行：纪念日卡 + 今日资讯卡 + 天气卡 + 待办卡 + 笔记卡
// 原创实现：仅借鉴主流导航产品"组件化信息卡"的产品形态，视觉与代码全部自绘。
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { api } from '../api.js'
import { memorialDays, loadTodos, saveTodos, loadNotes, saveNotes } from '../settings.js'
import { fmtPercent, barWidth } from '../scrollPanels.js'

const props = defineProps({
  memorials: { type: Array, default: () => [] },
  newsEnabled: { type: Boolean, default: false },
  newsSource: { type: String, default: 'sina' },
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

// ---- 今日资讯 ----
const news = ref([])
const newsErr = ref('')
const newsLoading = ref(false)
let newsTimer = 0

async function loadNews() {
  if (!props.newsEnabled) return
  newsLoading.value = true
  try {
    const d = await api.news(props.newsSource)
    news.value = d.items || []
    newsErr.value = ''
  } catch (e) {
    newsErr.value = e.message
    news.value = []
  }
  newsLoading.value = false
}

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
  loadNews()
  newsTimer = setInterval(loadNews, 10 * 60 * 1000) // 10 分钟刷新（服务端另有 30min 缓存）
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
  clearInterval(newsTimer)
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

    <!-- 今日资讯 -->
    <div v-if="newsEnabled" class="widget news">
      <div class="w-head">
        <span class="w-title">📰 今日资讯</span>
        <button class="w-refresh" title="刷新" @click.stop="loadNews">↻</button>
      </div>
      <div v-if="newsLoading && !news.length" class="n-loading">加载中…</div>
      <div v-else-if="newsErr && !news.length" class="n-loading">资讯源暂不可用</div>
      <ol class="n-list">
        <li v-for="(n, i) in news.slice(0, 6)" :key="i">
          <a :href="n.link" target="_blank" rel="noopener noreferrer">{{ n.title }}</a>
        </li>
      </ol>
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
      <ul class="t-list" data-scroll-panel>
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
      <ol v-else class="hot-list" data-scroll-panel>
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
.widget-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 16px;
  max-width: 1080px;
  margin: 0 auto 22px;
}
/* ── 卡片边界（2026-10-17）─────────────────────────────────────────────
 * 之前卡片依赖 var(--card)/var(--border)/var(--shadow)，而插件端从未定义这些变量，
 * 结果背景/边框/阴影全部落空，整页看起来"一片平"。
 * 现在：① 变量来自 shared/theme.css（两端同一份）② 卡片同时具备
 *   背景 + 描边 + 双层阴影 + 头部细分隔线，深浅主题下都立得住。 */
.widget {
  background: var(--card);
  border: 1px solid var(--card-border);
  border-radius: var(--radius);
  box-shadow: var(--card-shadow);
  padding: 14px 16px;
  cursor: pointer;
  transition: transform .15s ease, box-shadow .15s ease, border-color .15s ease;
  min-height: 128px;
  /* 顶部一道极淡高光，卡片在深色主题下更有体积感 */
  position: relative;
  overflow: hidden;
}
.widget::before {
  content: '';
  position: absolute; inset: 0 0 auto 0; height: 2px;
  background: linear-gradient(90deg, var(--accent) 0%, transparent 70%);
  opacity: .5;
}
.widget:hover {
  transform: translateY(-2px);
  box-shadow: var(--card-shadow-hover);
  border-color: var(--border-strong);
}
/* 卡片头部与内容之间的分隔线：让"标题行"和"数据区"各自成块 */
.w-head {
  display: flex; align-items: center; justify-content: space-between;
  margin: -2px -2px 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--card-divider);
}
.w-title { font-size: 13px; font-weight: 600; color: var(--text); }
.w-more { font-size: 11px; color: var(--text-dim); }
.w-refresh { font-size: 13px; color: var(--text-dim); }
.w-refresh:hover { color: var(--accent); }

.m-days {
  font-size: 34px; font-weight: 800; line-height: 1.15;
  color: var(--accent); font-variant-numeric: tabular-nums;
}
.m-days.today { color: var(--danger); }
.m-sub { font-size: 12px; color: var(--text-dim); margin-top: 2px; }
.m-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.m-chip {
  font-size: 11px; padding: 3px 8px; border-radius: 999px;
  background: var(--accent-weak); color: var(--text-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 130px;
}

.n-list { list-style: none; margin: 0; padding: 0; counter-reset: news; }
.n-list li { padding: 5px 0; border-bottom: 1px dashed var(--row-border); counter-increment: news; }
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
.n-loading { font-size: 12px; color: var(--text-dim); padding: 12px 0; }

/* 天气 */
.wx-main { display: flex; align-items: baseline; gap: 8px; }
.wx-temp { font-size: 32px; font-weight: 800; color: var(--accent); font-variant-numeric: tabular-nums; }
.wx-text { font-size: 14px; color: var(--text); }
.wx-meta { font-size: 11.5px; color: var(--text-dim); margin-top: 2px; }
.wx-forecast { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.wx-day { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: var(--accent-weak); color: var(--text-dim); }

/* 待办 */
.t-add input {
  width: 100%; box-sizing: border-box; padding: 7px 10px; font-size: 12.5px;
  border: 1px solid var(--input-border); border-radius: 8px; background: var(--input-bg);
  color: var(--text); outline: none;
}
.t-add input:focus { border-color: var(--accent); }
.t-list { list-style: none; margin: 8px 0 0; padding: 0; max-height: 150px; overflow-y: auto; }
.t-list li { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px dashed var(--row-border); }
.t-list li:last-child { border-bottom: none; }
.t-check input { accent-color: var(--accent); }
.t-text { flex: 1; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.t-list li.done .t-text { text-decoration: line-through; color: var(--text-dim); }
.t-del { font-size: 13px; color: var(--text-dim); visibility: hidden; }
.t-list li:hover .t-del { visibility: visible; }
.t-del:hover { color: var(--danger); }
.t-empty { font-size: 12px; color: var(--text-dim); padding: 8px 0; }

/* 笔记 */
.n-area {
  width: 100%; box-sizing: border-box; min-height: 96px; resize: vertical;
  border: 1px solid var(--input-border); border-radius: 8px; background: var(--input-bg);
  color: var(--text); padding: 8px 10px; font-size: 12.5px; line-height: 1.7; outline: none;
  font-family: inherit;
}
.n-area:focus { border-color: var(--accent); }

/* 系统监控 */
/* ⚠️ 必须用 minmax(0,1fr)：默认 1fr 的最小尺寸是 min-content，
   长数字（如未格式化的 22.78350515463997）会把列撑破并压到相邻列上，出现文字重叠。 */
.s-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; margin-top: 4px; }
.s-cell { min-width: 0; }
.s-val { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.2;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.s-label { font-size: 11.5px; color: var(--text-dim); margin-top: 2px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.s-bar { height: 4px; border-radius: 3px; background: var(--tile-icon-bg, rgba(120,140,180,.18)); margin-top: 6px; overflow: hidden; }
.s-bar i { display: block; height: 100%; background: var(--accent); border-radius: 3px; transition: width .4s ease; }
.s-bar > i { max-width: 100%; }
.s-uptime { font-size: 11.5px; color: var(--text-dim); margin-top: 10px; }

/* 热榜 */
.hot-list { list-style: none; margin: 6px 0 0; padding: 0; max-height: 230px; overflow-y: auto; }
.hot-list li { border-bottom: 1px dashed var(--row-border); }
.hot-list li:last-child { border-bottom: none; }
.hot-list a { display: flex; align-items: center; gap: 9px; padding: 6px 0; color: var(--text); text-decoration: none; font-size: 13px; }
.hot-list a:hover .hot-title { color: var(--accent); }
.hot-rank { flex-shrink: 0; width: 19px; height: 19px; border-radius: 5px; background: var(--tile-icon-bg, rgba(120,140,180,.18));
  color: var(--text-dim); font-size: 11px; display: flex; align-items: center; justify-content: center; font-weight: 700; }
.hot-rank.top { background: #e5484d; color: #fff; }
.hot-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hot-score { flex-shrink: 0; font-size: 11.5px; color: var(--text-dim); }
</style>
