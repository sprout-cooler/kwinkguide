<script setup>
// 新标签页：时钟 + 聚合搜索 + 导航网格（数据来自 IndexedDB，后台与 NAS 双向同步）
import { ref, computed, reactive, onMounted, onBeforeUnmount } from 'vue'
import * as db from '../shared/db.js'
import { localUpsert, localDelete, syncNow, getConfig, isConfigured } from '../shared/sync.js'

const items = ref([])
const toast = ref('')
const editing = ref(null) // null 关闭；{_title,_url,_icon,id?,pos?,rev?} 编辑态
const brokenIcons = reactive(new Set())
const lastSync = ref('')
const unpaired = ref(false)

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
const manifestVersion = chrome.runtime.getManifest().version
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

async function loadItems() {
  items.value = await db.allItems()
}

async function refreshFromNas() {
  if (!(await isConfigured())) { unpaired.value = true; return }
  unpaired.value = false
  const r = await syncNow().catch(() => null)
  if (r) lastSync.value = r.lastSync || ''
  await loadItems()
}

function hue(str) {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
  return h % 360
}
function initial(t) { return (t || '?').trim().slice(0, 1).toUpperCase() }
function openItem(it) {
  const u = it.url || it.lan_url || it.wan_url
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

function openOptions() { chrome.runtime.openOptionsPage() }

function openNew() {
  editing.value = { _title: '', _url: '', _icon: '' }
}
function openEdit(it) {
  editing.value = { id: it.id, pos: it.pos, rev: it.rev, _title: it.title || '', _url: it.url || '', _icon: it.icon || '' }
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
  const pos = e.id ? (e.pos || 0) : items.value.reduce((m, x) => Math.max(m, x.pos || 0), 0) + 1
  await localUpsert({ id: e.id, title: t, url, icon: (e._icon || '').trim(), pos })
  editing.value = null
  await loadItems()
  showToast('已保存（将同步到 NAS）')
}

onMounted(async () => {
  clockTimer = setInterval(() => (now.value = new Date()), 1000)
  await loadItems()
  const c = await getConfig()
  lastSync.value = c.lastSync
  await refreshFromNas()
})
onBeforeUnmount(() => clearInterval(clockTimer))
</script>

<template>
  <div class="page">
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
        <button class="ghost-btn" title="扩展设置" @click="openOptions">设置</button>
      </div>
    </header>

    <main class="content">
      <div v-if="unpaired" class="notice">
        尚未与 NAS 配对——打开
        <a href="#" @click.prevent="openOptions">扩展设置</a>
        ，填入 NAS 地址与 Web 端「设置 → 生成配对码」的 6 位数字即可开始同步。
      </div>

      <div v-if="items.length === 0" class="empty">
        <div class="empty-icon">+</div>
        <p>还没有导航条目</p>
        <p class="dim">点下方「添加导航」；NAS 端添加的条目会自动同步过来</p>
      </div>
      <div v-else class="grid">
        <div v-for="it in items" :key="it.id" class="tile" :title="it.url" @click="openItem(it)">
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
    </main>

    <!-- 编辑弹窗 -->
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
.page { min-height: 100vh; display: flex; flex-direction: column;
  background: linear-gradient(160deg, #eaf1fb 0%, #e3ebf6 55%, #dfe9f5 100%); }
.topbar { display: flex; align-items: center; gap: 18px; padding: 18px 28px; }
.brand { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.logo { width: 34px; height: 34px; border-radius: 10px; background: linear-gradient(135deg, #3d7bff, #7a5cff);
  color: #fff; font-weight: 700; font-size: 18px; display: flex; align-items: center; justify-content: center; }
.brand-name { font-weight: 700; font-size: 17px; color: #1f2d3d; }
.search { flex: 1; max-width: 560px; display: flex; align-items: center; background: rgba(255,255,255,.86);
  border: 1px solid rgba(15,40,80,.08); border-radius: 999px; padding: 4px 6px 4px 4px;
  box-shadow: 0 6px 24px rgba(31,60,105,.10); }
.search-engine { border: none; background: rgba(61,123,255,.12); color: #3d7bff; border-radius: 999px;
  padding: 7px 10px; font-size: 13px; outline: none; }
.search-input { flex: 1; border: none; background: transparent; outline: none; padding: 8px 14px; font-size: 14px; color: #1f2d3d; }
.search-btn { background: #3d7bff; color: #fff; border-radius: 999px; padding: 8px 18px; font-size: 13px; }
.top-right { display: flex; align-items: center; gap: 10px; margin-left: auto; flex-shrink: 0; }
.clock { text-align: right; margin-right: 6px; }
.clock-time { font-size: 20px; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; color: #1f2d3d; }
.clock-date { font-size: 12px; color: #6b7a90; }
.ghost-btn { background: rgba(255,255,255,.86); border: 1px solid rgba(15,40,80,.08); border-radius: 10px;
  padding: 8px 14px; font-size: 13px; color: #1f2d3d; }
.ghost-btn:hover { border-color: #3d7bff; color: #3d7bff; }

.content { flex: 1; padding: 26px 40px 60px; }
.notice { max-width: 640px; margin: 0 auto 18px; background: #fff8e6; border: 1px solid #f0d48a;
  border-radius: 12px; padding: 12px 16px; font-size: 13px; color: #6b5416; line-height: 1.7; }
.notice a { color: #3d7bff; font-weight: 600; }
.empty { text-align: center; color: #6b7a90; padding-top: 90px; }
.empty-icon { width: 64px; height: 64px; margin: 0 auto 14px; border-radius: 18px; background: rgba(255,255,255,.86);
  display: flex; align-items: center; justify-content: center; font-size: 30px; color: #3d7bff;
  border: 1px dashed #3d7bff; }
.dim { color: #6b7a90; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 18px; max-width: 1080px; margin: 0 auto; }
.tile { position: relative; background: rgba(255,255,255,.86); border: 1px solid rgba(15,40,80,.08);
  border-radius: 14px; padding: 16px 10px 12px; text-align: center; cursor: pointer;
  transition: transform .15s, box-shadow .15s; }
.tile:hover { transform: translateY(-3px); box-shadow: 0 6px 24px rgba(31,60,105,.10); }
.tile-icon { width: 52px; height: 52px; margin: 0 auto 8px; border-radius: 14px; overflow: hidden;
  display: flex; align-items: center; justify-content: center; background: rgba(31,60,105,.05); }
.tile-icon img { width: 100%; height: 100%; object-fit: cover; }
.tile-letter { color: #fff; font-size: 24px; font-weight: 700; width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center; }
.tile-title { font-size: 13px; line-height: 1.35; color: #1f2d3d; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile-ops { position: absolute; top: 6px; right: 6px; display: none; gap: 4px; }
.tile:hover .tile-ops { display: flex; }
.op { font-size: 11px; padding: 3px 7px; border-radius: 7px; background: rgba(255,255,255,.92);
  border: 1px solid rgba(15,40,80,.14); color: #1f2d3d; }
.op:hover { color: #3d7bff; border-color: #3d7bff; }
.op-danger:hover { color: #e5484d; border-color: #e5484d; }
.tile-add { border-style: dashed; background: rgba(255,255,255,.5); }
.tile-add:hover { border-color: #3d7bff; }
.plus { font-size: 26px; color: #3d7bff; }

.modal-mask { position: fixed; inset: 0; z-index: 50; background: rgba(20,35,60,.35);
  display: flex; align-items: center; justify-content: center; padding: 20px; }
.modal { width: 100%; max-width: 440px; background: #fff; border-radius: 16px;
  box-shadow: 0 18px 60px rgba(15,35,70,.25); padding: 22px 24px; }
.modal h3 { font-size: 16px; margin-bottom: 16px; color: #1f2d3d; }
.field { display: block; margin-bottom: 12px; }
.field span { display: block; font-size: 12px; color: #6b7a90; margin-bottom: 5px; }
.field input { width: 100%; padding: 9px 12px; border: 1px solid rgba(15,40,80,.14); border-radius: 10px;
  outline: none; font-size: 14px; background: #fbfcfe; color: #1f2d3d; }
.field input:focus { border-color: #3d7bff; }
.actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }
.btn { padding: 8px 18px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14); background: #fff; color: #1f2d3d; }
.btn.primary { background: #3d7bff; color: #fff; border-color: #3d7bff; }

.toast { position: fixed; top: 22px; left: 50%; transform: translateX(-50%);
  background: rgba(30,45,70,.92); color: #fff; padding: 10px 20px; border-radius: 10px;
  font-size: 13px; z-index: 99; }
.sync-meta { position: fixed; right: 14px; bottom: 10px; font-size: 11px; color: rgba(107,122,144,.75); }
.fade-enter-active, .fade-leave-active { transition: opacity .25s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
