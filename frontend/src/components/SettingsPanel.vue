<script setup>
// 设置面板：服务健康、本机设备信息、为新设备（浏览器插件等）生成配对码、重新配对。
import { ref, onMounted } from 'vue'
import { api } from '../api.js'

const props = defineProps({
  auth: { type: Object, default: null },
  itemCount: { type: Number, default: 0 },
})
const emit = defineEmits(['close', 're-pair'])

const health = ref(null)
const pairCode = ref('')
const pairExpires = ref(0)

onMounted(async () => {
  try {
    health.value = await api.health()
  } catch {
    health.value = null
  }
})

async function genPairCode() {
  pairCode.value = ''
  try {
    const d = await api.pairStart()
    pairCode.value = d.code
    pairExpires.value = d.expires_in || 600
  } catch (e) {
    window.alert('生成配对码失败：' + e.message)
  }
}

function copyCode() {
  navigator.clipboard?.writeText(pairCode.value).then(
    () => window.alert('已复制'),
    () => {}
  )
}
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal">
      <h3>设置</h3>

      <section class="sec">
        <div class="sec-title">服务状态</div>
        <div class="kv">
          <span>后端服务</span>
          <b :class="health ? 'ok' : 'bad'">{{ health ? '正常（' + health.service + '）' : '不可达' }}</b>
        </div>
        <div class="kv"><span>导航条目</span><b>{{ itemCount }} 条</b></div>
        <!-- 设备直连端口：显示服务端「实际绑定」的端口（被占用时会自动更换），
             点击可在浏览器验证；插件通过网关 health 自动获取此地址 -->
        <div v-if="health?.device_base" class="kv">
          <span>设备直连地址</span>
          <b class="mono">
            <a :href="health.device_base + '/api/health'" target="_blank" rel="noopener">{{ health.device_base }}</a>
          </b>
        </div>
        <div v-else class="kv"><span>设备直连端口</span><b class="bad">未启用</b></div>
        <p v-if="health?.device_base" class="dim">
          浏览器插件走此地址同步（端口由服务端自动选定，冲突时自动更换；点击可校验连通性）。
        </p>
      </section>

      <section class="sec">
        <div class="sec-title">本机设备</div>
        <div class="kv"><span>设备 ID</span><b class="mono">{{ auth?.device_id?.slice(0, 18) || '未配对' }}…</b></div>
        <p class="dim">
          本页首次打开时已自动与 NAS 配对；浏览器插件需手动配对：点击下方「生成配对码」，
          在插件设置里输入 6 位数字即可完成绑定，数据随后双向增量同步。
        </p>
        <div v-if="pairCode" class="code-box">
          <span class="code">{{ pairCode }}</span>
          <button class="mini" @click="copyCode">复制</button>
          <span class="dim">有效期 {{ Math.round(pairExpires / 60) }} 分钟</span>
        </div>
        <button class="btn" @click="genPairCode">生成配对码（供插件/新设备）</button>
      </section>

      <section class="sec">
        <div class="sec-title">危险操作</div>
        <button class="btn warn" @click="emit('re-pair')">重新配对本页设备</button>
        <p class="dim">生成新令牌替换本页旧令牌；旧令牌不会自动吊销（吊销管理属 P2）。</p>
      </section>

      <div class="actions">
        <button class="btn" @click="emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed; inset: 0; z-index: 60;
  background: var(--mask);
  display: flex; align-items: center; justify-content: center;
  padding: 20px;
}
.modal {
  width: 100%; max-width: 480px;
  background: var(--card-solid); border-radius: 16px;
  box-shadow: var(--panel-shadow);
  padding: 22px 24px;
  max-height: 80vh; overflow: auto;
}
.modal h3 { font-size: 16px; margin-bottom: 14px; }
.sec { border-top: 1px solid var(--row-border); padding: 14px 0; }
.sec-title { font-size: 12px; color: var(--text-dim); margin-bottom: 10px; letter-spacing: 0.5px; }
.kv { display: flex; justify-content: space-between; font-size: 14px; padding: 3px 0; }
.kv b.ok { color: var(--ok); }
.kv b.bad { color: var(--danger); }
.mono { font-family: Consolas, monospace; font-size: 13px; }
.dim { color: var(--text-dim); font-size: 12px; line-height: 1.7; margin: 8px 0; }
.code-box {
  display: flex; align-items: center; gap: 10px;
  background: var(--code-bg); border-radius: 10px; padding: 10px 14px; margin-bottom: 10px;
}
.code { font-size: 24px; font-weight: 700; letter-spacing: 6px; color: var(--accent); font-variant-numeric: tabular-nums; }
.mini { font-size: 12px; color: var(--accent); }
.btn {
  padding: 8px 16px; border-radius: 10px; font-size: 13px;
  border: 1px solid var(--border-strong); background: var(--card-solid);
}
.btn.warn { color: var(--danger); border-color: var(--danger); }
.btn.warn:hover { background: var(--accent-weak); }
.actions { display: flex; justify-content: flex-end; margin-top: 14px; }
</style>
