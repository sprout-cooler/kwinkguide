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
/* 侧栏：分类切换 + 分类管理（HUD 控制台风格，2026-12-14 重做）
 * 与插件新标签页侧栏同一套观感：玻璃竖栏 + 选中指示条 + 发丝分隔。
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
  flex: 1; overflow-y: auto;
  display: flex; flex-direction: column; gap: 2px;
  padding-bottom: 4px;
  scrollbar-width: none;
}
.side-scroll::-webkit-scrollbar { width: 0; }
.side-wrap { position: relative; }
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
  font-variant-numeric: tabular-nums;
}
/* 响应式：窄屏侧栏收窄为纯图标栏 */
@media (max-width: 920px) {
  .sidebar { width: 62px; padding: 10px 6px; }
  .side-item { min-height: 46px; }
  .s-name { display: none; }
  .side-ops { display: none; }
}
</style>
