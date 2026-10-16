// WebSocket 实时通道客户端（插件 SW 用）：变更广播 → 立即增量同步。
// 连不上/被拦时指数退避重连（5s→60s 封顶），静默失败不影响 alarms 轮询兜底。
import { getConfig, syncNow } from './sync.js'

let ws = null
let retry = 0
let timer = 0

function wsUrl(c) {
  const base = (c.nasOrigin || '').replace(/^http/, 'ws').replace(/\/+$/, '')
  if (!base || !c.auth || !c.auth.token) return ''
  return `${base}/api/ws?token=${encodeURIComponent(c.auth.token)}`
}

function schedule() {
  retry++
  clearTimeout(timer)
  const delay = Math.min(60000, Math.round(5000 * Math.pow(1.6, retry - 1)))
  timer = setTimeout(startRealtime, delay)
}

export function startRealtime() {
  stopRealtime()
  getConfig().then((c) => {
    const url = wsUrl(c)
    if (!url) return
    try {
      ws = new WebSocket(url)
    } catch {
      schedule()
      return
    }
    ws.onopen = () => { retry = 0 }
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data)
        if (d && d.type === 'change') syncNow().catch(() => {})
      } catch { /* ignore */ }
    }
    ws.onclose = () => schedule()
    ws.onerror = () => { try { ws && ws.close() } catch { /* ignore */ } }
  }).catch(() => schedule())
}

export function stopRealtime() {
  clearTimeout(timer)
  try { if (ws) ws.close() } catch { /* ignore */ }
  ws = null
}
