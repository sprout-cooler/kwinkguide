<script setup>
// 扩展设置页：NAS 地址 + 配对码配对、同步状态、手动同步、解除配对
import { ref, onMounted } from 'vue'
import { pair, unpair, syncNow, getConfig, isConfigured, ensureOriginPermission } from '../shared/sync.js'

const origin = ref('')
const code = ref('')
const auth = ref(null)
const cursor = ref(0)
const lastSync = ref('')
const paired = ref(false)
const busy = ref(false)
const msg = ref('')
const msgOk = ref(false)

function say(text, ok = false) {
  msg.value = text
  msgOk.value = ok
  setTimeout(() => { if (msg.value === text) msg.value = '' }, 6000)
}

async function load() {
  const c = await getConfig()
  origin.value = c.nasOrigin || origin.value
  auth.value = c.auth
  cursor.value = c.cursor
  lastSync.value = c.lastSync
  paired.value = await isConfigured()
}

async function doPair() {
  msg.value = ''
  const o = (origin.value || '').trim()
  const c = (code.value || '').trim()
  if (!o || !c) { say('请填写 NAS 地址与 6 位配对码'); return }
  // 权限申请必须在用户手势内最先执行（Chrome/Firefox 均为运行时授权）
  let granted = false
  try { granted = await ensureOriginPermission(o) } catch (e) { say('权限申请失败：' + (e.message || e)); return }
  if (!granted) { say('未授予该站点的访问权限，无法同步'); return }
  busy.value = true
  try {
    const name = 'ext-' + (navigator.userAgent.includes('Firefox') ? 'firefox' : 'chromium') + '-' + Math.random().toString(36).slice(2, 5)
    const d = await pair(o, c, name)
    auth.value = d
    say('配对成功，正在首次同步…', true)
    await syncNow()
    await load()
    code.value = ''
    say('配对完成，数据已同步', true)
  } catch (e) {
    say(e.message || String(e))
  }
  busy.value = false
}

async function doSync() {
  busy.value = true
  try {
    const r = await syncNow()
    await load()
    const p = r.push && r.push.error ? `推送失败(${r.push.error})` : `推送 ${r.push?.pushed ?? 0} 条`
    const l = r.pull && r.pull.error ? `拉取失败(${r.pull.error})` : `拉取 ${r.pull?.applied ?? 0} 条`
    say(`${p}，${l}`, !r.push?.error && !r.pull?.error)
  } catch (e) {
    say(e.message || String(e))
  }
  busy.value = false
}

async function doUnpair() {
  if (!window.confirm('清除本机配对信息？NAS 端设备记录不会自动吊销。')) return
  await unpair()
  await load()
  say('已清除', true)
}

onMounted(load)
</script>

<template>
  <div class="wrap">
    <h1>KwinkGuide 扩展设置</h1>

    <section class="card">
      <div class="sec-title">连接 NAS</div>
      <template v-if="!paired">
        <label class="field"><span>NAS 地址（fnOS 门户，含端口）</span>
          <input v-model="origin" type="text" placeholder="例如：http://192.168.31.204:5666" />
        </label>
        <label class="field"><span>6 位配对码（Web 端 KwinkGuide → 设置 → 生成配对码）</span>
          <input v-model="code" type="text" inputmode="numeric" maxlength="6" placeholder="000000" />
        </label>
        <button class="btn primary" :disabled="busy" @click="doPair">{{ busy ? '配对中…' : '配对' }}</button>
        <p class="dim">配对码 10 分钟内有效。配对后本机获得独立设备令牌，数据与 NAS 及其他设备双向同步。</p>
      </template>
      <template v-else>
        <div class="kv"><span>NAS</span><b class="mono">{{ origin }}</b></div>
        <div class="kv"><span>设备 ID</span><b class="mono">{{ auth?.device_id?.slice(0, 18) }}…</b></div>
        <div class="kv"><span>同步游标</span><b class="mono">{{ cursor }}</b></div>
        <div class="kv"><span>上次同步</span><b>{{ lastSync ? new Date(lastSync).toLocaleString() : '—' }}</b></div>
        <div class="row-btns">
          <button class="btn primary" :disabled="busy" @click="doSync">{{ busy ? '同步中…' : '立即同步' }}</button>
          <button class="btn" @click="doUnpair">清除本机配对</button>
        </div>
        <p class="dim">重新配对：在 Web 端生成新的配对码后点「清除本机配对」，再重新填写。</p>
      </template>
      <p v-if="msg" class="msg" :class="{ ok: msgOk }">{{ msg }}</p>
    </section>

    <section class="card">
      <div class="sec-title">说明</div>
      <p class="dim">
        · 新标签页数据保存在本机 IndexedDB，离线可用；改动以脏标记方式排队，联网后自动推送到 NAS。<br />
        · 后台每 5 分钟自动增量同步；打开新标签页、本地写入后也会即时同步。<br />
        · 冲突策略：以最新修订为准，被覆盖的一方在服务端保留冲突副本（基础版）。
      </p>
    </section>
  </div>
</template>

<style scoped>
.wrap { max-width: 560px; margin: 40px auto; padding: 0 20px; font-family: 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
h1 { font-size: 20px; color: #1f2d3d; margin-bottom: 18px; }
.card { background: #fff; border: 1px solid rgba(15,40,80,.08); border-radius: 14px;
  box-shadow: 0 6px 24px rgba(31,60,105,.08); padding: 20px 22px; margin-bottom: 16px; }
.sec-title { font-size: 13px; color: #6b7a90; margin-bottom: 12px; letter-spacing: .5px; }
.field { display: block; margin-bottom: 12px; }
.field span { display: block; font-size: 12px; color: #6b7a90; margin-bottom: 5px; }
.field input { width: 100%; padding: 9px 12px; border: 1px solid rgba(15,40,80,.14); border-radius: 10px;
  outline: none; font-size: 14px; background: #fbfcfe; color: #1f2d3d; box-sizing: border-box; }
.field input:focus { border-color: #3d7bff; }
.kv { display: flex; justify-content: space-between; font-size: 14px; color: #1f2d3d; padding: 4px 0; }
.mono { font-family: Consolas, monospace; font-size: 13px; word-break: break-all; text-align: right; }
.row-btns { display: flex; gap: 10px; margin-top: 12px; }
.btn { padding: 8px 18px; border-radius: 10px; border: 1px solid rgba(15,40,80,.14); background: #fff;
  color: #1f2d3d; cursor: pointer; font-size: 14px; }
.btn.primary { background: #3d7bff; color: #fff; border-color: #3d7bff; }
.btn.primary:disabled { opacity: .6; }
.dim { color: #6b7a90; font-size: 12px; line-height: 1.8; }
.msg { margin-top: 12px; font-size: 13px; color: #e5484d; word-break: break-all; }
.msg.ok { color: #2fa96e; }
</style>
