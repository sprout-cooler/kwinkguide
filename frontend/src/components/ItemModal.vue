<script setup>
// 条目新增/编辑弹窗。写操作统一走增量同步接口（POST /api/changes），
// item 字段按 Go itemRow 字段名构造（JSON 匹配大小写不敏感，保持一致便于排查）。
import { ref, computed } from 'vue'
import { pushUpsert } from '../api.js'
import { uuidV7 } from '../uuid.js'

const props = defineProps({
  item: { type: Object, default: null }, // null = 新增
  items: { type: Array, default: () => [] },
})
const emit = defineEmits(['close', 'saved'])

const isEdit = computed(() => !!props.item?.id)
const title = ref(props.item?.title || '')
const url = ref(props.item?.url || '')
const icon = ref(props.item?.icon || '')
const saving = ref(false)
const err = ref('')

function normUrl(u) {
  u = u.trim()
  if (u && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'http://' + u
  return u
}

async function save() {
  err.value = ''
  if (!title.value.trim()) { err.value = '请填写标题'; return }
  if (!url.value.trim()) { err.value = '请填写地址'; return }
  saving.value = true
  try {
    const u = normUrl(url.value)
    if (isEdit.value) {
      const it = props.item
      await pushUpsert({
        ID: it.id,
        Type: it.type || 'link',
        Title: title.value.trim(),
        URL: u,
        LanURL: it.lan_url || '',
        WanURL: it.wan_url || '',
        Icon: icon.value.trim(),
        GroupID: it.group_id || '',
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
        LanURL: '',
        WanURL: '',
        Icon: icon.value.trim(),
        GroupID: '',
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
    <div class="modal">
      <h3>{{ isEdit ? '编辑导航' : '添加导航' }}</h3>

      <label class="field">
        <span>标题 *</span>
        <input v-model="title" type="text" placeholder="例如：Jellyfin 影视" @keydown.enter="save" />
      </label>
      <label class="field">
        <span>地址 *</span>
        <input v-model="url" type="text" placeholder="例如：192.168.1.10:8096（自动补 http://）" @keydown.enter="save" />
      </label>
      <label class="field">
        <span>图标 URL（可选）</span>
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
.modal-mask {
  position: fixed; inset: 0; z-index: 60;
  background: rgba(20, 35, 60, 0.35);
  display: flex; align-items: center; justify-content: center;
  padding: 20px;
}
.modal {
  width: 100%; max-width: 440px;
  background: #fff; border-radius: 16px;
  box-shadow: 0 18px 60px rgba(15, 35, 70, 0.25);
  padding: 22px 24px;
}
.modal h3 { font-size: 16px; margin-bottom: 16px; }
.field { display: block; margin-bottom: 12px; }
.field span { display: block; font-size: 12px; color: #6b7a90; margin-bottom: 5px; }
.field input {
  width: 100%; padding: 9px 12px;
  border: 1px solid rgba(15, 40, 80, 0.14); border-radius: 10px;
  outline: none; font-size: 14px; background: #fbfcfe;
}
.field input:focus { border-color: #3d7bff; }
.err { color: #e5484d; font-size: 13px; margin: 4px 0 8px; }
.actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }
.btn { padding: 8px 18px; border-radius: 10px; border: 1px solid rgba(15, 40, 80, 0.14); background: #fff; }
.btn.primary { background: #3d7bff; color: #fff; border-color: #3d7bff; }
.btn.primary:disabled { opacity: 0.6; }
</style>
