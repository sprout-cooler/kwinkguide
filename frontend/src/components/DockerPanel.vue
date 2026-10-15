<script setup>
// Docker 容器面板：列出 NAS 上全部容器，未收录的一键变成导航条目。
// 探测不可用时（docker.sock 无权限等）显示原因并引导手动添加——服务端已自动降级。
import { ref, onMounted } from 'vue'
import { api } from '../api.js'

const emit = defineEmits(['close', 'changed'])

const loading = ref(true)
const available = ref(true)
const reason = ref('')
const containers = ref([])
const adopting = ref('')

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
    await load()
    emit('changed')
  } catch (e) {
    window.alert('收录失败：' + e.message)
  }
  adopting.value = ''
}

function portsText(c) {
  const pub = (c.ports || []).filter((p) => p.public_port)
  if (pub.length === 0) return '无映射端口'
  return pub.map((p) => `${p.public_port}/${p.type || 'tcp'}`).join('  ')
}

onMounted(load)
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal">
      <div class="head">
        <h3>Docker 容器</h3>
        <button class="refresh" @click="load">刷新</button>
      </div>

      <div v-if="loading" class="hint">探测中…</div>

      <div v-else-if="!available" class="unavailable">
        <p>⚠️ 无法读取 Docker（已降级为手动添加模式）</p>
        <p class="reason">{{ reason }}</p>
        <p class="dim">
          当前权限来自 docker-project 资源声明（官方通道，参照已验证模式）。若仍失败：
          在 NAS 上执行 <code>grep "sock readable" /var/apps/kwinkguide/data/app.log | tail -2</code>，
          把本页原因与该行日志发给开发者。你仍可用「添加导航」手动录入容器地址。
        </p>
      </div>

      <div v-else-if="containers.length === 0" class="hint">NAS 上没有检测到容器</div>

      <ul v-else class="list">
        <li v-for="c in containers" :key="c.id" class="row">
          <div class="info">
            <div class="name">
              {{ c.name || c.id.slice(0, 12) }}
              <span class="state" :class="c.state === 'running' ? 'ok' : 'off'">
                {{ c.state === 'running' ? '运行中' : c.status || c.state }}
              </span>
              <span v-if="c.adopted" class="adopted">已收录</span>
            </div>
            <div class="meta">{{ c.image }} · {{ portsText(c) }}</div>
          </div>
          <button
            v-if="!c.adopted"
            class="btn primary"
            :disabled="adopting === c.id"
            @click="adopt(c)"
          >
            {{ adopting === c.id ? '收录中…' : '一键收录' }}
          </button>
        </li>
      </ul>

      <div class="actions">
        <button class="btn" @click="emit('close')">关闭</button>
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
  width: 100%; max-width: 560px;
  background: #fff; border-radius: 16px;
  box-shadow: 0 18px 60px rgba(15, 35, 70, 0.25);
  padding: 22px 24px;
  max-height: 80vh; overflow: auto;
}
.head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.head h3 { font-size: 16px; }
.refresh { font-size: 13px; color: #3d7bff; }
.hint { color: #6b7a90; text-align: center; padding: 26px 0; }
.unavailable { padding: 8px 2px 14px; font-size: 14px; }
.unavailable .reason {
  font-family: Consolas, monospace; font-size: 12px;
  background: #f6f8fb; border-radius: 8px; padding: 8px 10px; margin: 8px 0;
  word-break: break-all;
}
.dim { color: #6b7a90; font-size: 12px; line-height: 1.7; }
.list { list-style: none; }
.row {
  display: flex; align-items: center; gap: 12px;
  padding: 11px 2px; border-bottom: 1px solid rgba(15, 40, 80, 0.06);
}
.row:last-child { border-bottom: none; }
.info { flex: 1; min-width: 0; }
.name { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.state { font-size: 11px; font-weight: 400; padding: 2px 7px; border-radius: 6px; }
.state.ok { background: rgba(47, 169, 110, 0.12); color: #2fa96e; }
.state.off { background: rgba(100, 116, 139, 0.12); color: #64748b; }
.adopted { font-size: 11px; padding: 2px 7px; border-radius: 6px; background: rgba(61, 123, 255, 0.12); color: #3d7bff; }
.meta { font-size: 12px; color: #6b7a90; margin-top: 3px; word-break: break-all; }
.btn { padding: 7px 14px; border-radius: 9px; border: 1px solid rgba(15, 40, 80, 0.14); background: #fff; font-size: 13px; }
.btn.primary { background: #3d7bff; color: #fff; border-color: #3d7bff; }
.btn.primary:disabled { opacity: 0.6; }
.actions { display: flex; justify-content: flex-end; margin-top: 14px; }
</style>
