// UUIDv7 纯实现（扩展 SW 与页面共用；crypto.getRandomValues 各上下文均可用）
export function uuidV7() {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  const ts = Date.now()
  for (let i = 0; i < 6; i++) {
    b[i] = Math.floor(ts / 2 ** (40 - 8 * i)) % 256
  }
  b[6] = (b[6] & 0x0f) | 0x70
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
