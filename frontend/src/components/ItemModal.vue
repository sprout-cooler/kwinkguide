<script setup>
// 条目新增/编辑弹窗。写操作统一走增量同步接口（POST /api/changes），
// item 字段按 Go itemRow 字段名构造（JSON 匹配大小写不敏感，保持一致便于排查）。
import { ref, computed, nextTick } from 'vue'
import { pushUpsert } from '../api.js'
import { uuidV7 } from '../uuid.js'
import { normalizeTags, tagsOf } from '../../../shared/tags.js'

const props = defineProps({
  item: { type: Object, default: null }, // null = 新增
  items: { type: Array, default: () => [] },
  groups: { type: Array, default: () => [] }, // [{id,name,icon}]
  defaultGroup: { type: String, default: '' }, // 新增时的默认分类
  // 新建分类（由 App 注入）：与侧栏「＋」同一条路径（nav.groups + saveGroups），
  // 传回新建的分类对象，弹窗据此建完即选中。
  createGroup: { type: Function, default: null },
})
const emit = defineEmits(['close', 'saved'])

// 下拉里代表「新建」的哨兵值：不能与真实分类 id 冲突（真实 id 都是 uuidV7）
const NEW_GROUP = '__new_group__'

const isEdit = computed(() => !!props.item?.id)
const title = ref(props.item?.title || '')
const url = ref(props.item?.url || '')
const lanUrl = ref(props.item?.lan_url || '')
const wanUrl = ref(props.item?.wan_url || '')
const icon = ref(props.item?.icon || '')
const groupId = ref(props.item?.group_id || props.defaultGroup || '')
// 标签：输入框用逗号/空白分隔，保存前按两端共用规则规整（去重、去 #、限 8 个）
const tagsText = ref(tagsOf(props.item).join(', '))
const saving = ref(false)
const err = ref('')

function normUrl(u) {
  u = u.trim()
  if (u && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'http://' + u
  return u
}

// 所属分类下拉：选到「＋ 新建分类…」时当场建分类，建完即选中。
// 文案与侧栏分类管理完全一致（「新分类名称：」），用户看到的是同一个流程。
async function onGroupPick(ev) {
  const el = ev.target
  const v = el.value
  if (v !== NEW_GROUP) {
    groupId.value = v
    return
  }
  // 先复位下拉：取消新建时不能停在一个"不存在的分类"上
  el.value = groupId.value || ''
  if (!props.createGroup) return
  const name = window.prompt('新分类名称：')
  if (!name || !name.trim()) return
  try {
    const g = await props.createGroup(name.trim())
    if (g && g.id) groupId.value = g.id
  } catch (e) {
    err.value = '新建分类失败：' + (e && e.message ? e.message : String(e))
  }
  // 新分类选项要等 props.groups 更新后才存在，下一帧再把下拉对齐到选中值
  await nextTick()
  el.value = groupId.value || ''
}

async function save() {
  err.value = ''
  if (!title.value.trim()) { err.value = '请填写标题'; return }
  if (!url.value.trim() && !lanUrl.value.trim() && !wanUrl.value.trim()) {
    err.value = '主地址 / 内网 / 外网至少填一个'; return
  }
  saving.value = true
  try {
    const u = normUrl(url.value || lanUrl.value || wanUrl.value)
    const lan = normUrl(lanUrl.value || u)
    const wan = normUrl(wanUrl.value || u)
    const tags = normalizeTags(tagsText.value)
    if (isEdit.value) {
      const it = props.item
      await pushUpsert({
        ID: it.id,
        Type: it.type || 'link',
        Title: title.value.trim(),
        URL: u,
        LanURL: lan,
        WanURL: wan,
        Icon: icon.value.trim(),
        GroupID: groupId.value,
        Tags: tags,
        Pos: it.pos || 0,
        ContainerID: it.container_id || '',
        Payload: '{}',
      }, (it.rev || 0) + 1)
    } else {
      const pos = props.items.reduce((m, x) => Math.max(m, x.pos || 0), 0) + 1
      const id = uuidV7()
      await pushUpsert({
        ID: id,
        Type: 'link',
        Title: title.value.trim(),
        URL: u,
        LanURL: lan,
        WanURL: wan,
        Icon: icon.value.trim(),
        GroupID: groupId.value,
        Tags: tags,
        Pos: pos,
        ContainerID: '',
        Payload: '{}',
      }, 1)
    }
    emit('saved')
  } catch (e) {
    err.value = e.message
  }
  saving.value = false
}
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal" role="dialog" aria-modal="true" :aria-label="isEdit ? '编辑导航' : '添加导航'">
      <header class="modal-head">
        <h3>{{ isEdit ? '编辑导航' : '添加导航' }}</h3>
        <button type="button" class="modal-close" aria-label="关闭" @click="emit('close')">✕</button>
      </header>

      <label class="field">
        <span class="field-label">标题 <i class="req">*</i></span>
        <input v-model="title" type="text" placeholder="例如：Jellyfin 影视" @keydown.enter="save" />
      </label>
      <label class="field">
        <span class="field-label">主地址 <i class="req">*</i></span>
        <input v-model="url" type="text" placeholder="例如：192.168.1.10:8096（自动补 http://）" @keydown.enter="save" />
      </label>
      <label class="field">
        <span class="field-label">所属分类</span>
        <select class="field-select" :value="groupId" @change="onGroupPick">
          <option :value="NEW_GROUP">＋ 新建分类…</option>
          <option value="">默认</option>
          <option v-for="g in props.groups" :key="g.id" :value="g.id">{{ g.icon }} {{ g.name }}</option>
        </select>
      </label>
      <label class="field">
        <span class="field-label">标签 <span class="opt">可选</span></span>
        <input v-model="tagsText" type="text" placeholder="多个标签用逗号分隔，例如：工作,常用" @keydown.enter="save" />
        <span class="field-hint">用于在当前分类内进一步筛选（最多 8 个，重复会自动忽略）</span>
      </label>
      <div class="two-col">
        <label class="field">
          <span class="field-label">内网地址</span>
          <input v-model="lanUrl" type="text" placeholder="局域网访问用" @keydown.enter="save" />
        </label>
        <label class="field">
          <span class="field-label">外网地址</span>
          <input v-model="wanUrl" type="text" placeholder="公网/域名访问用" @keydown.enter="save" />
        </label>
      </div>
      <label class="field">
        <span class="field-label">图标 URL <span class="opt">可选</span></span>
        <input v-model="icon" type="text" placeholder="留空则显示首字母色块" @keydown.enter="save" />
      </label>

      <p v-if="err" class="err">{{ err }}</p>

      <div class="actions">
        <button class="btn" @click="emit('close')">取消</button>
        <button class="btn primary" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 条目编辑浮层（添加 / 编辑导航）—— 与插件端弹窗同一套规格（2026-12-14）
 * 只改观感：字段顺序、校验与保存逻辑一行未动。 */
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
.field input, .field-select {
  width: 100%; min-height: 42px;
  padding: 9px 12px;
  font: inherit; font-size: var(--fs-body); color: var(--text);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-control);
  outline: none;
  transition: border-color .15s, box-shadow .15s, background .15s;
}
.field-select {
  padding-right: 36px;
  appearance: none; -webkit-appearance: none;
  background-image:
    linear-gradient(45deg, transparent 50%, var(--text-dim) 50%),
    linear-gradient(135deg, var(--text-dim) 50%, transparent 50%);
  background-position:
    calc(100% - 18px) calc(50% + 1px),
    calc(100% - 13px) calc(50% + 1px);
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
  cursor: pointer;
}
.field input::placeholder { color: var(--text-dim); opacity: .72; }
.field-hint {
  display: block; margin-top: 6px;
  font-size: var(--fs-caption); color: var(--text-dim); opacity: .85;
}
.field input:hover, .field-select:hover { border-color: var(--border-strong); }
.field input:focus, .field-select:focus {
  border-color: var(--accent); background-color: var(--card-solid);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); }
@media (max-width: 420px) {
  .two-col { grid-template-columns: 1fr; gap: 0; }
}
.err { color: var(--danger); font-size: var(--fs-label); margin: 0 0 var(--sp-3); }
.actions {
  display: flex; justify-content: flex-end; align-items: center; gap: var(--sp-2);
  margin-top: var(--sp-5); padding-top: var(--sp-4);
  border-top: 1px solid var(--divider);
}
.btn {
  min-height: 38px; padding: 0 18px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-strong); background: var(--card-solid);
  color: var(--text); font-size: var(--fs-body);
  transition: color .15s, border-color .15s, transform .1s, filter .15s;
}
.btn:hover { border-color: var(--accent); color: var(--accent); }
.btn.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); font-weight: 600; }
.btn.primary:hover { color: var(--on-accent); filter: brightness(1.08); }
.btn:active { transform: translateY(1px); }
.btn.primary:disabled { opacity: .6; }
</style>
