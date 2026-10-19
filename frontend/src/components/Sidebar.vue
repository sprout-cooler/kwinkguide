<script setup>
// 左侧分类栏：分类切换 + 分类管理（增/改名/删除），图标用 emoji 字符（零素材依赖）
import { ref } from 'vue'

const props = defineProps({
  groups: { type: Array, default: () => [] }, // [{id,name,icon}]
  active: { type: String, default: '__all__' },
  version: { type: String, default: '' },
})
const emit = defineEmits(['select', 'change'])

const managing = ref(false)

function pickIcon() {
  const presets = ['📁', '⭐', '🛠️', '🎬', '🎮', '📚', '💼', '🌐', '🎵', '🛒']
  return presets[Math.floor(Math.random() * presets.length)]
}

async function addGroup() {
  const name = window.prompt('新分类名称：')
  if (!name || !name.trim()) return
  emit('change', { op: 'add', name: name.trim(), icon: pickIcon() })
}

function renameGroup(g) {
  const name = window.prompt(`重命名「${g.name}」：`, g.name)
  if (!name || !name.trim() || name.trim() === g.name) return
  emit('change', { op: 'rename', id: g.id, name: name.trim(), icon: g.icon })
}

function reiconGroup(g) {
  const icon = window.prompt(`「${g.name}」图标（输入一个 emoji）：`, g.icon || '📁')
  if (!icon) return
  emit('change', { op: 'rename', id: g.id, name: g.name, icon: icon.slice(0, 4) })
}

function removeGroup(g) {
  if (!window.confirm(`删除分类「${g.name}」？其下条目将移到「默认」`)) return
  emit('change', { op: 'remove', id: g.id })
}
</script>

<template>
  <aside class="sidebar" aria-label="分类导航">
    <div class="side-scroll">
      <button
        class="side-item"
        :class="{ active: active === '__all__' }"
        :aria-current="active === '__all__' ? 'page' : undefined"
        title="全部"
        @click="emit('select', '__all__')"
      >
        <span class="s-icon">🏠</span>
        <span class="s-name">全部</span>
      </button>
      <div
        v-for="g in groups"
        :key="g.id"
        class="side-wrap"
        @mouseenter="managing = g.id"
        @mouseleave="managing = ''"
      >
        <button
          class="side-item"
          :class="{ active: active === g.id }"
          :aria-current="active === g.id ? 'page' : undefined"
          :title="g.name"
          @click="emit('select', g.id)"
        >
          <span class="s-icon">{{ g.icon || '📁' }}</span>
          <span class="s-name">{{ g.name }}</span>
        </button>
        <div v-if="managing === g.id" class="side-ops">
          <button title="重命名" @click.stop="renameGroup(g)">✏️</button>
          <button title="换图标" @click.stop="reiconGroup(g)">🎨</button>
          <button title="删除分类" @click.stop="removeGroup(g)">🗑️</button>
        </div>
      </div>
    </div>
    <button class="side-add" title="新建分类" aria-label="新建分类" @click="addGroup">＋</button>
    <div v-if="version" class="side-version" :title="`KwinkGuide v${version}`">v{{ version }}</div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 84px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 14px 8px;
  gap: 4px;
  background: var(--card);
  border-right: 1px solid var(--border);
  position: sticky;
  top: 0;
  height: 100vh;
}
.side-scroll { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
.side-wrap { position: relative; }
.side-item {
  width: 100%; min-height: 44px;   /* 触达尺寸 ≥40px（无障碍） */
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  padding: var(--sp-2) var(--sp-1);
  border-radius: var(--radius-control);
  font-size: var(--fs-label);
  color: var(--text-dim);
  position: relative;
  transition: background .15s, color .15s;
}
/* 选中态：左侧指示条 + 弱化底色，不靠颜色堆叠 */
.side-item.active { color: var(--accent); background: var(--accent-weak); }
.side-item.active::before {
  content: ''; position: absolute; left: 0; top: 22%; bottom: 22%;
  width: 3px; border-radius: 0 3px 3px 0; background: var(--accent);
}
.side-item:hover { background: var(--glass-bg-strong); color: var(--text); }
.side-item:focus-visible { box-shadow: var(--focus-ring); }
.side-item:hover { background: var(--accent-weak); }
.side-item.active { background: var(--accent-weak); color: var(--accent); font-weight: 600; }
.s-icon { font-size: 20px; line-height: 1; }
.s-name { max-width: 68px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-ops {
  position: absolute; right: 2px; top: 2px;
  display: flex; gap: 2px;
}
.side-ops button { font-size: 11px; padding: 2px 3px; border-radius: 6px; background: var(--card-solid);
  border: 1px solid var(--border); }
.side-add {
  padding: 10px 0;
  border-radius: 12px;
  font-size: 18px;
  color: var(--accent);
  border: 1px dashed var(--border-strong);
}
.side-add:hover { border-color: var(--accent); }
.side-version {
  text-align: center;
  font-size: 10.5px;
  color: var(--text-dim);
  opacity: 0.75;
  padding-top: 6px;
  font-variant-numeric: tabular-nums;
}
/* 响应式（1.8）：窄屏侧栏收窄为纯图标栏 */
@media (max-width: 920px) {
  .sidebar { width: 60px; padding: 12px 6px; }
  .s-name { display: none; }
  .side-ops { display: none !important; }
  .side-item:hover .side-ops { display: none; }
}
</style>
