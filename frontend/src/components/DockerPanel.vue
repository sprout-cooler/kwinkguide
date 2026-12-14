<script setup>
// Docker 容器管理（NAS 端）
//
// 【归属】容器管理属于 **NAS 侧资源**——启停的是 NAS 上的进程、收录的是 NAS 的导航条目，
// 与「设备吊销」同类，因此**只在 NAS 端提供**；插件端不重复实现（插件只保留容器条目作为导航入口）。
//
// 【能力】列表 / 搜索 / 状态筛选 / 排序 / 自动刷新 / 启停重启 / 一键收录 / 取消收录 /
//        批量启停 / 端口直链 / 一键复制地址 / 状态统计。
// Docker 不可用时（socket 无权限）明确显示原因并引导手动添加，服务端已自动降级。
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { api } from '../api.js'

const emit = defineEmits(['close', 'changed'])

const loading = ref(true)
const available = ref(true)
const reason = ref('')
const containers = ref([])
const adopting = ref('')
const acting = ref('')
const selected = ref(new Set())
const keyword = ref('')
const filter = ref('all')     // all | running | stopped | adopted
const autoRefresh = ref(false)
const sortBy = ref('name')     // name | state | created
const toast = ref('')
let refreshTimer = null

const stats = computed(() => {
  const all = containers.value
  return {
    total: all.length,
    running: all.filter((c) => c.state === 'running').length,
    stopped: all.filter((c) => c.state !== 'running').length,
    unhealthy: all.filter((c) => c.health === 'unhealthy').length,
    adopted: all.filter((c) => c.adopted).length,
  }
})

const visible = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  let list = containers.value.filter((c) => {
    if (filter.value === 'running' && c.state !== 'running') return false
    if (filter.value === 'stopped' && c.state === 'running') return false
    if (filter.value === 'adopted' && !c.adopted) return false
    if (!kw) return true
    return (c.name || '').toLowerCase().includes(kw) ||
           (c.image || '').toLowerCase().includes(kw) ||
           (c.id || '').toLowerCase().includes(kw)
  })
  list = [...list].sort((a, b) => {
    if (sortBy.value === 'state') return (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1)
    if (sortBy.value === 'created') return (b.created || 0) - (a.created || 0)
    return (a.name || a.id).localeCompare(b.name || b.id)
  })
  return list
})

function notify(text) {
  toast.value = text
  setTimeout(() => { if (toast.value === text) toast.value = '' }, 4000)
}

async function act(c, action) {
  const label = { start: '启动', stop: '停止', restart: '重启' }[action] || action
  if (action === 'stop' && !window.confirm(`停止容器「${c.name || c.id.slice(0, 12)}」？`)) return
  acting.value = c.id + ':' + action
  try {
    await api.containerAction(c.id, action)
    notify(`已${label}`)
    await load()
  } catch (e) {
    window.alert(label + '失败：' + e.message)
  }
  acting.value = ''
}

async function batch(action) {
  const ids = [...selected.value]
  if (!ids.length) { notify('请先勾选容器'); return }
  const label = { start: '启动', stop: '停止', restart: '重启' }[action] || action
  if (action === 'stop' && !window.confirm(`停止选中的 ${ids.length} 个容器？`)) return
  acting.value = 'batch:' + action
  try {
    const r = await api.containerBatch(ids, action)
    const failed = (r.results || []).filter((x) => !x.ok).length
    notify(`批量${label}完成：成功 ${r.ok}/${r.total}${failed ? '，失败 ' + failed : ''}`)
    selected.value = new Set()
    await load()
  } catch (e) {
    window.alert('批量' + label + '失败：' + e.message)
  }
  acting.value = ''
}

async function load() {
  loading.value = true
  try {
    const d = await api.containers()
    available.value = !!d.available
    reason.value = d.reason || ''
    containers.value = d.containers || []
  } catch (e) {
    available.value = false
    reason.value = e.message
  }
  loading.value = false
}

async function adopt(c) {
  adopting.value = c.id
  try {
    await api.adopt(c.id)
    notify('已收录为导航条目')
    await load()
    emit('changed')
  } catch (e) {
    window.alert('收录失败：' + e.message)
  }
  adopting.value = ''
}

async function unadopt(c) {
  if (!window.confirm(`取消收录「${c.name || c.id.slice(0, 12)}」？导航条目会被移除（各端同步删除）`)) return
  adopting.value = c.id
  try {
    await api.unadoptContainer(c.id)
    notify('已取消收录')
    await load()
    emit('changed')
  } catch (e) {
    window.alert('取消收录失败：' + e.message)
  }
  adopting.value = ''
}

function toggle(id) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id); else next.add(id)
  selected.value = next
}
function toggleAll() {
  selected.value = selected.value.size === visible.value.length
    ? new Set()
    : new Set(visible.value.map((c) => c.id))
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text)
    notify(label + '已复制')
  } catch {
    window.prompt('复制下面的内容：', text)
  }
}

// 端口直链：用当前访问的 host 拼容器地址（NAS IP + 映射端口）
function portLinks(c) {
  const host = location.hostname
  return (c.ports || [])
    .filter((p) => p.public_port)
    .map((p) => ({ text: p.public_port + (p.type === 'udp' ? '/udp' : ''), url: `http://${host}:${p.public_port}` }))
}
function portsText(c) {
  const links = portLinks(c)
  if (!links.length) return '无映射端口'
  return links.map((l) => l.text).join('  ')
}
function createdText(c) {
  if (!c.created) return ''
  return new Date(c.created * 1000).toLocaleDateString()
}

function toggleAuto() {
  autoRefresh.value = !autoRefresh.value
  if (autoRefresh.value) {
    refreshTimer = setInterval(load, 10000)
  } else if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
}

onMounted(load)
onBeforeUnmount(() => { if (refreshTimer) clearInterval(refreshTimer) })
</script>

<template>
  <div class="modal-mask kg-controls" @click.self="emit('close')">
    <div class="modal">
      <div class="head">
        <h3>Docker 容器</h3>
        <div class="head-acts">
          <button class="mini" :class="{ on: autoRefresh }" :title="autoRefresh ? '关闭自动刷新' : '每 10 秒自动刷新'" @click="toggleAuto">
            {{ autoRefresh ? '⏸' : '⟳' }} 自动刷新
          </button>
          <button class="mini" title="立即刷新" @click="load">刷新</button>
        </div>
      </div>

      <div v-if="loading" class="hint">探测中…</div>

      <div v-else-if="!available" class="unavailable">
        <p>⚠️ 无法读取 Docker（已降级为手动添加模式）</p>
        <p class="reason">{{ reason }}</p>
        <p class="dim">
          Docker 形态下 compose 已挂载 /var/run/docker.sock（容器内只读）。
          若仍失败：确认应用容器正常运行、docker.sock 存在；期间可用「添加导航」手动录入容器地址。
        </p>
      </div>

      <template v-else>
        <!-- 统计 + 工具条 -->
        <div class="stats">
          <span>共 <b>{{ stats.total }}</b> 个</span>
          <span class="dot running" /> 运行中 <b>{{ stats.running }}</b>
          <span class="dot stopped" /> 已停止 <b>{{ stats.stopped }}</b>
          <span v-if="stats.unhealthy" class="warn">异常 <b>{{ stats.unhealthy }}</b></span>
          <span class="grow" />
          <span>已收录 <b>{{ stats.adopted }}</b></span>
        </div>

        <div class="toolbar">
          <input v-model="keyword" class="sp-input" type="search" placeholder="搜索名称 / 镜像 / ID" />
          <select v-model="filter" class="sp-select">
            <option value="all">全部状态</option>
            <option value="running">运行中</option>
            <option value="stopped">已停止</option>
            <option value="adopted">已收录</option>
          </select>
          <select v-model="sortBy" class="sp-select">
            <option value="name">按名称</option>
            <option value="state">按状态</option>
            <option value="created">按创建时间</option>
          </select>
        </div>

        <!-- 批量操作 -->
        <div v-if="visible.length" class="batch">
          <label class="mini">
            <input type="checkbox" :checked="selected.size === visible.length && visible.length > 0" @change="toggleAll" />
            全选（{{ selected.size }} 已选）
          </label>
          <button class="mini" :disabled="acting" @click="batch('start')">批量启动</button>
          <button class="mini" :disabled="acting" @click="batch('stop')">批量停止</button>
          <button class="mini" :disabled="acting" @click="batch('restart')">批量重启</button>
        </div>

        <div v-if="!visible.length" class="hint">
          {{ containers.length ? '没有符合条件的容器' : 'NAS 上没有检测到容器' }}
        </div>

        <ul v-else class="list">
          <li v-for="c in visible" :key="c.id" class="row" :class="{ dimrow: !c.adopted }">
            <label class="pick"><input type="checkbox" :checked="selected.has(c.id)" @change="toggle(c.id)" /></label>
            <div class="info">
              <div class="name">
                {{ c.name || c.id.slice(0, 12) }}
                <span class="state" :class="c.state === 'running' ? 'ok' : 'off'">
                  {{ c.state === 'running' ? '运行中' : (c.status || c.state) }}
                </span>
                <span v-if="c.health" class="health" :class="c.health">{{
                  c.health === 'healthy' ? '健康' : c.health === 'unhealthy' ? '异常' : '检查中'
                }}</span>
                <span v-if="c.adopted" class="adopted">已收录</span>
              </div>
              <div class="meta">
                {{ c.image }}
                <span v-if="c.compose"> · 项目 {{ c.compose }}</span>
                <span v-if="createdText(c)"> · {{ createdText(c) }}</span>
              </div>
              <div class="ports">
                <template v-if="portLinks(c).length">
                  <a v-for="p in portLinks(c)" :key="p.text" :href="p.url" target="_blank" rel="noopener">{{ p.text }}</a>
                </template>
                <span v-else class="dim">无映射端口</span>
                <span class="id mono">{{ c.shortId || c.id.slice(0, 12) }}</span>
                <button class="link" @click="copyText(portLinks(c)[0] ? portLinks(c)[0].url : (c.name || c.id), '地址')">复制地址</button>
                <button class="link" @click="copyText(c.id, '容器 ID')">复制 ID</button>
              </div>
            </div>
            <div class="row-acts">
              <button v-if="!c.adopted" class="btn primary" :disabled="adopting === c.id" @click="adopt(c)">
                {{ adopting === c.id ? '收录中…' : '一键收录' }}
              </button>
              <button v-else class="btn" :disabled="adopting === c.id" @click="unadopt(c)">取消收录</button>
              <div class="acts">
                <button v-if="c.state !== 'running'" class="mini" :disabled="!!acting" title="启动" @click="act(c, 'start')">▶</button>
                <button v-if="c.state === 'running'" class="mini" :disabled="!!acting" title="停止" @click="act(c, 'stop')">■</button>
                <button class="mini" :disabled="!!acting" title="重启" @click="act(c, 'restart')">↻</button>
              </div>
            </div>
          </li>
        </ul>
      </template>

      <div v-if="toast" class="toast">{{ toast }}</div>
      <div class="actions">
        <button class="btn" @click="emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 容器面板 —— HUD 控制台风格（2026-12-14 仅调整观感）
 * 统计条、列表行、状态胶囊与按钮统一到与主页/设置中心同一套令牌；
 * 容器启停、收录、批量与刷新逻辑一行未动。 */
.modal-mask {
  position: fixed; inset: 0; z-index: 80;
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4);
  background: var(--mask);
  -webkit-backdrop-filter: blur(6px) saturate(1.1);
  backdrop-filter: blur(6px) saturate(1.1);
}
.modal {
  width: 100%; max-width: 780px;
  max-height: 86vh; overflow: auto;
  padding: var(--sp-5);
  background: var(--card-solid);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  box-shadow: var(--panel-shadow);
}
.head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-bottom: var(--sp-3); }
.head h3 {
  display: flex; align-items: center; gap: var(--sp-2);
  margin: 0; font-size: var(--fs-h1); font-weight: 650;
}
.head h3::before {
  content: ''; width: 3px; height: 17px; border-radius: 2px; background: var(--accent);
}
.head-acts { display: flex; gap: var(--sp-2); }
.hint { color: var(--text-dim); text-align: center; padding: 26px 0; }
.unavailable { padding: 8px 2px 14px; font-size: 13.5px; }
.unavailable .reason {
  font-family: ui-monospace, Consolas, monospace; font-size: 12px;
  background: var(--code-bg); border-radius: var(--radius-control); padding: 8px 10px; margin: 8px 0;
  word-break: break-all;
}
.dim { color: var(--text-dim); font-size: 12px; }

/* 统计条：读数用等宽数字，像一块仪表 */
.stats {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  font-size: 12.5px; color: var(--text-dim);
  padding: 9px 12px; margin-bottom: var(--sp-3);
  background: var(--input-bg);
  border: 1px solid var(--kg-hairline-soft, var(--divider));
  border-radius: var(--radius-control);
}
.stats b {
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums;
}
.stats .grow { flex: 1; }
.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; margin-left: 6px; }
.dot.running { background: var(--ok); box-shadow: 0 0 0 3px var(--accent-weak); }
.dot.stopped { background: var(--chip-off-text); }
.stats .warn { color: var(--danger); margin-left: 8px; }

/* 工具条 */
.toolbar { display: flex; gap: var(--sp-2); margin-bottom: var(--sp-3); }
.toolbar .sp-input { flex: 1; max-width: none; }
.toolbar .sp-select { max-width: 150px; }

/* 批量条 */
.batch {
  display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap;
  padding: 8px 10px; margin-bottom: var(--sp-2);
  font-size: 12.5px; color: var(--text-dim);
  border: 1px dashed var(--kg-accent-line, var(--border)); border-radius: var(--radius-control);
}
.batch .mini { display: inline-flex; align-items: center; gap: 5px; }

/* 列表 */
.list { list-style: none; margin: 0; padding: 0; }
.row {
  display: flex; align-items: flex-start; gap: 10px;
  padding: 11px 6px; border-radius: var(--radius-control);
  border-bottom: 1px solid var(--divider);
  border-left: 0; border-right: 0; border-top: 0;
  transition: background .15s;
}
.row:hover { background: var(--accent-weak); }
.row:last-child { border-bottom: none; }
.pick { display: flex; align-items: center; padding-top: 2px; }
.info { flex: 1; min-width: 0; }
.name { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.state { font-size: 11px; font-weight: 400; padding: 2px 7px; border-radius: 6px; }
.state.ok { background: var(--accent-weak); color: var(--ok); }
.state.off { background: var(--chip-off-bg); color: var(--chip-off-text); }
.health { font-size: 11px; padding: 2px 7px; border-radius: 6px; background: var(--chip-off-bg); color: var(--text-dim); }
.health.unhealthy { background: var(--accent-weak); color: var(--danger); }
.health.healthy { color: var(--ok); }
.adopted { font-size: 11px; padding: 2px 7px; border-radius: 6px; background: var(--accent-weak); color: var(--accent); }
.meta { font-size: 12px; color: var(--text-dim); margin-top: 3px; word-break: break-all; }
.ports { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 6px; font-size: 12px; }
.ports a { color: var(--accent); text-decoration: none; border-bottom: 1px dashed var(--accent-weak); }
.ports a:hover { border-bottom-style: solid; }
.ports .id {
  color: var(--text-dim);
  font-family: var(--kg-font-mono, ui-monospace, Consolas, monospace); font-size: 11px;
}
.link { color: var(--text-dim); font-size: 11.5px; text-decoration: underline dotted; }
.link:hover { color: var(--accent); }
.row-acts { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; flex-shrink: 0; }
.acts { display: flex; gap: 4px; }
.btn {
  padding: 7px 14px; border-radius: var(--radius-control);
  border: 1px solid var(--border-strong); background: var(--card-solid);
  font-size: 13px; color: var(--text);
  transition: color .15s, border-color .15s, filter .15s;
}
.btn:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
.btn.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.btn.primary:hover:not(:disabled) { color: var(--on-accent); filter: brightness(1.08); }
.btn:disabled { opacity: .6; }
.mini {
  height: 30px; padding: 0 10px; border-radius: 8px; font-size: 12.5px;
  border: 1px solid var(--border-strong); background: var(--card-solid); color: var(--text);
  display: inline-flex; align-items: center; gap: 5px;
  transition: color .15s, border-color .15s, background .15s;
}
.mini:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.mini.on { border-color: var(--accent); color: var(--accent); background: var(--accent-weak); }
.mini:disabled { opacity: .5; }
.actions {
  display: flex; justify-content: flex-end; margin-top: var(--sp-4);
  padding-top: var(--sp-3); border-top: 1px solid var(--divider);
}
.toast {
  position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%);
  background: var(--toast-bg); color: var(--on-accent);
  padding: 8px 16px; border-radius: var(--radius-control); font-size: 12.5px; z-index: 90;
  box-shadow: var(--shadow);
}
</style>
