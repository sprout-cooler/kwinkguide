<script setup>
import { ref, computed, reactive, onMounted, onBeforeUnmount } from 'vue'
import { api, ensureAuth, selfPair, clearAuth, getAuth, pushDelete } from './api.js'
import ItemModal from './components/ItemModal.vue'
import DockerPanel from './components/DockerPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'

// ---- 状态 ----
const items = ref([])
const loading = ref(true)
const toast = ref('')
const editing = ref(null) // null=关闭；{}=新增；item=编辑
const showDocker = ref(false)
const showSettings = ref(false)
const brokenIcons = reactive(new Set())

const engines = {
  bing: { name: '必应', url: 'https://www.bing.com/search?q=%s' },
  baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=%s' },
  google: { name: '谷歌', url: 'https://www.google.com/search?q=%s' },
}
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

// ---- 数据 ----
async function loadItems() {
  const data = await api.items()
  items.value = data.items || []
}

async function removeItem(it) {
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

// ---- 展示辅助 ----
function hue(str) {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
  return h % 360
}
function initial(title) {
  return (title || '?').trim().slice(0, 1).toUpperCase()
}
function openItem(it) {
  const u = it.url || it.lan_url || it.wan_url
  if (!u) {
    showToast('该条目未设置地址，请编辑补充')
    return
  }
  window.open(u, '_blank')
}
function setEngine(e) {
  engine.value = e
  localStorage.setItem('kwinkguide.engine', e)
}
function search() {
  const q = keyword.value.trim()
  if (!q) return
  const tpl = (engines[engine.value] || engines.bing).url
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

onMounted(async () => {
  clockTimer = setInterval(() => (now.value = new Date()), 1000)
  try {
    await ensureAuth()
    auth.value = getAuth()
    await loadItems()
  } catch (e) {
    showToast('初始化失败：' + e.message)
  } finally {
    loading.value = false
  }
})
onBeforeUnmount(() => clearInterval(clockTimer))
</script>

<template>
  <div class="page">
    <!-- 顶栏 -->
    <header class="topbar">
      <div class="brand">
        <div class="logo">K</div>
        <span class="brand-name">KwinkGuide</span>
      </div>

      <div class="search">
        <select class="search-engine" :value="engine" @change="setEngine($event.target.value)">
          <option v-for="(e, k) in engines" :key="k" :value="k">{{ e.name }}</option>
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
        <button class="ghost-btn" @click="showDocker = true">容器</button>
        <button class="ghost-btn" @click="showSettings = true">设置</button>
      </div>
    </header>

    <!-- 导航网格 -->
    <main class="content">
      <div v-if="loading" class="hint">加载中…</div>
      <div v-else-if="items.length === 0" class="empty">
        <div class="empty-icon">+</div>
        <p>还没有导航条目</p>
        <p class="dim">点下方「添加导航」，或在「容器」里一键收录 Docker 服务</p>
      </div>
      <div v-else class="grid">
        <div
          v-for="it in items"
          :key="it.id"
          class="tile"
          :title="it.url"
          @click="openItem(it)"
        >
          <div class="tile-icon">
            <img
              v-if="it.icon && !brokenIcons.has(it.id)"
              :src="it.icon"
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
          <div class="tile-ops">
            <button class="op" title="编辑" @click.stop="editing = it">编</button>
            <button class="op op-danger" title="删除" @click.stop="removeItem(it)">删</button>
          </div>
        </div>

        <div class="tile tile-add" @click="editing = {}">
          <div class="tile-icon"><span class="plus">＋</span></div>
          <div class="tile-title dim">添加导航</div>
        </div>
      </div>
    </main>

    <!-- 弹层 -->
    <ItemModal
      v-if="editing !== null"
      :item="editing.id ? editing : null"
      :items="items"
      @close="editing = null"
      @saved="onSaved"
    />
    <DockerPanel v-if="showDocker" @close="showDocker = false" @changed="onDockerChanged" />
    <SettingsPanel
      v-if="showSettings"
      :auth="auth"
      :item-count="items.length"
      @close="showSettings = false"
      @re-pair="rePair"
    />

    <!-- 轻提示 -->
    <transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.page {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

/* 顶栏 */
.topbar {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 18px 28px;
}
.brand { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.logo {
  width: 34px; height: 34px;
  border-radius: 10px;
  background: linear-gradient(135deg, #3d7bff, #7a5cff);
  color: #fff; font-weight: 700; font-size: 18px;
  display: flex; align-items: center; justify-content: center;
}
.brand-name { font-weight: 700; font-size: 17px; letter-spacing: 0.3px; }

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
.content { flex: 1; padding: 26px 40px 60px; }
.hint, .empty { text-align: center; color: var(--text-dim); padding-top: 90px; }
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
  background: rgba(31, 60, 105, 0.05);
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
  background: rgba(255, 255, 255, 0.92); border: 1px solid var(--border);
}
.op:hover { color: var(--accent); border-color: var(--accent); }
.op-danger:hover { color: var(--danger); border-color: var(--danger); }

.tile-add { border-style: dashed; background: rgba(255, 255, 255, 0.5); }
.tile-add:hover { border-color: var(--accent); }
.plus { font-size: 26px; color: var(--accent); }

/* 弹层通用 */
.modal-mask {
  position: fixed; inset: 0; z-index: 50;
  background: rgba(20, 35, 60, 0.35);
  display: flex; align-items: center; justify-content: center;
  padding: 20px;
}
.modal {
  width: 100%; max-width: 480px;
  background: var(--card-solid);
  border-radius: 16px;
  box-shadow: 0 18px 60px rgba(15, 35, 70, 0.25);
  padding: 22px 24px;
  max-height: 84vh;
  overflow: auto;
}
.modal h3 { font-size: 16px; margin-bottom: 16px; }

/* 轻提示 */
.toast {
  position: fixed; top: 22px; left: 50%; transform: translateX(-50%);
  background: rgba(30, 45, 70, 0.92); color: #fff;
  padding: 10px 20px; border-radius: 10px; font-size: 13px;
  z-index: 99; box-shadow: var(--shadow);
}
.fade-enter-active, .fade-leave-active { transition: opacity 0.25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
