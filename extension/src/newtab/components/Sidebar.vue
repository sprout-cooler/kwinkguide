<script setup>
// 新标签页侧栏：分类切换 + 分类管理（与 Web 端同设计；数据经同步通道）
import { ref } from 'vue'
import { saveGroups } from '../../shared/sync.js'
import {
  DEFAULT_GROUP_ICON, makeGroup, renameGroupIn, reiconGroupIn, removeGroupFrom, detachGroupItems,
} from '../../shared/group-ops.js'

const props = defineProps({
  groups: { type: Array, default: () => [] },
  active: { type: String, default: '__all__' },
})
const emit = defineEmits(['select', 'change', 'move'])

const managing = ref('')
// 拖拽落点高亮：把磁贴拖到分类上即可移动（与「移动到分类」同一条本地写入/同步路径）
const dragOver = ref('')
function onDragLeave(g) {
  if (dragOver.value === g.id) dragOver.value = ''
}
function onDrop(g, e) {
  dragOver.value = ''
  let id = ''
  try { id = e.dataTransfer.getData('text/plain') } catch { id = '' }
  if (id) emit('move', { id, groupId: g.id })
}
const manifestVersion = chrome.runtime.getManifest().version

async function addGroup() {
  const name = window.prompt('新分类名称：')
  if (!name || !name.trim()) return
  const g = makeGroup(name)
  const list = [...props.groups, g]
  await saveGroups(list)
  emit('change', { groups: list })
  emit('select', g.id)
}

async function renameGroup(g) {
  const name = window.prompt(`重命名「${g.name}」：`, g.name)
  if (!name || !name.trim() || name.trim() === g.name) return
  const list = renameGroupIn(props.groups, g.id, name.trim())
  await saveGroups(list)
  emit('change', { groups: list })
}

async function reiconGroup(g) {
  const icon = window.prompt(`「${g.name}」图标（输入一个 emoji）：`, g.icon || DEFAULT_GROUP_ICON)
  if (!icon) return
  const list = reiconGroupIn(props.groups, g.id, icon)
  await saveGroups(list)
  emit('change', { groups: list })
}

async function removeGroup(g) {
  if (!window.confirm(`删除分类「${g.name}」？其下条目将移到「默认」`)) return
  // 条目迁回默认（本地置脏，随同步推送到 NAS）
  await detachGroupItems(g.id)
  const list = removeGroupFrom(props.groups, g.id)
  await saveGroups(list)
  emit('change', { groups: list, reloadItems: true })
}
</script>

<template>
  <aside class="sidebar" aria-label="分类导航">
    <div class="side-scroll">
      <button class="side-item" :class="{ active: active === '__all__' }"
              :aria-current="active === '__all__' ? 'page' : undefined" title="全部"
              @click="emit('select', '__all__')">
        <span class="s-icon">🏠</span><span class="s-name">全部</span>
      </button>
      <div
        v-for="g in groups" :key="g.id" class="side-wrap"
        :class="{ 'drop-target': dragOver === g.id }"
        @mouseenter="managing = g.id" @mouseleave="managing = ''"
        @dragover.prevent="dragOver = g.id"
        @dragleave="onDragLeave(g)"
        @drop.prevent="onDrop(g, $event)"
      >
        <button class="side-item" :class="{ active: active === g.id }"
                :aria-current="active === g.id ? 'page' : undefined" :title="g.name"
                @click="emit('select', g.id)">
          <span class="s-icon">{{ g.icon || '📁' }}</span><span class="s-name">{{ g.name }}</span>
        </button>
        <div v-if="managing === g.id" class="side-ops">
          <button title="重命名" @click.stop="renameGroup(g)">✏️</button>
          <button title="换图标" @click.stop="reiconGroup(g)">🎨</button>
          <button title="删除分类" @click.stop="removeGroup(g)">🗑️</button>
        </div>
      </div>
    </div>
    <button class="side-add" title="新建分类" aria-label="新建分类" @click="addGroup">＋</button>
    <div class="side-version">v{{ manifestVersion }}</div>
  </aside>
</template>

<style scoped>
/* 侧栏：分类切换 + 分类管理（HUD 控制台风格，2026-12-14 重做）
 * 只改观感与触达尺寸；分类的增删改逻辑仍在脚本里，一行未动。 */
.sidebar {
  width: 88px; flex-shrink: 0;
  display: flex; flex-direction: column; gap: var(--sp-1);
  padding: 12px 8px;
  position: sticky; top: 0; height: 100vh; z-index: 2;
  background: var(--glass-bg);
  border-right: 1px solid var(--glass-border);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
.side-scroll {
  flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden;
  display: flex; flex-direction: column; gap: 2px;
  padding-bottom: 4px; padding-right: 2px;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  /* 可见的细滑块：分类多到超出可视高度时能快速拖动/滚动（触控同样可用） */
  scrollbar-width: thin;
  scrollbar-color: var(--kg-accent-line, var(--border-strong)) transparent;
}
.side-scroll::-webkit-scrollbar { width: 6px; }
.side-scroll::-webkit-scrollbar-track { background: transparent; }
.side-scroll::-webkit-scrollbar-thumb {
  background: var(--kg-accent-line, var(--border-strong));
  border-radius: 999px;
}
.side-scroll::-webkit-scrollbar-thumb:hover { background: var(--accent); }
.side-wrap { position: relative; border-radius: 11px; }
/* 拖拽落点：整行高亮 + 内描边，松手即移动到该分类 */
.side-wrap.drop-target {
  background: var(--accent-weak);
  box-shadow: inset 0 0 0 1.5px var(--accent);
}
.side-item {
  width: 100%; min-height: 54px;   /* 触达尺寸 ≥40px（无障碍） */
  position: relative;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px;
  padding: 8px 4px;
  border-radius: 11px;
  font-size: 11px; color: var(--text-dim);
  transition: background .15s, color .15s;
}
.side-item:hover {
  background: var(--kg-plate-strong, var(--glass-bg-strong));
  color: var(--text);
}
/* 选中态：底色 + 左侧指示条，不堆颜色 */
.side-item.active {
  background: var(--accent-weak);
  color: var(--accent);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--kg-accent-line, var(--accent-weak));
}
.side-item.active::before {
  content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%);
  width: 3px; height: 20px; border-radius: 0 3px 3px 0;
  background: var(--accent);
}
.side-item:focus-visible { box-shadow: var(--focus-ring); }
.s-icon { font-size: 19px; line-height: 1; }
.s-name { max-width: 70px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-ops {
  position: absolute; right: 1px; top: 1px;
  display: flex; gap: 1px; padding: 1px;
  background: var(--card-solid);
  border: 1px solid var(--kg-hairline, var(--border));
  border-radius: 7px;
  box-shadow: var(--shadow);
}
.side-ops button {
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  font-size: 10px; line-height: 1; border-radius: 5px;
  color: var(--text-dim);
}
.side-ops button:hover { background: var(--accent-weak); color: var(--accent); }
.side-add {
  min-height: 36px;
  border-radius: 10px;
  font-size: 17px; color: var(--accent);
  border: 1px dashed var(--kg-accent-line, var(--border-strong));
  background: var(--kg-plate, transparent);
  transition: border-color .15s, background .15s;
}
.side-add:hover { border-color: var(--accent); background: var(--accent-weak); }
.side-version {
  text-align: center; padding: 6px 0 2px;
  font-family: var(--kg-font-mono, ui-monospace, monospace);
  font-size: 9.5px; letter-spacing: .06em;
  color: var(--text-dim); opacity: .75;
  border-top: 1px solid var(--kg-hairline-soft, var(--divider));
}
/* 响应式：窄屏侧栏收窄为纯图标栏 */
@media (max-width: 920px) {
  .sidebar { width: 62px; padding: 10px 6px; }
  .side-item { min-height: 46px; }
  .s-name { display: none; }
}
</style>
