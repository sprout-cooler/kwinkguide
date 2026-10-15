// UUIDv7 纯浏览器实现。
// ⚠️ NAS 统一网关走 http://<局域网IP>/app/kwinkguide，属「非安全上下文」，
// crypto.randomUUID 不可用；crypto.getRandomValues 在非安全上下文仍可用，故手写 v7。
export function uuidV7() {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  const ts = Date.now()
  // 48-bit unix 毫秒填入前 6 字节（用取模避免 32 位位运算溢出）
  for (let i = 0; i < 6; i++) {
    b[i] = Math.floor(ts / 2 ** (40 - 8 * i)) % 256
  }
  b[6] = (b[6] & 0x0f) | 0x70 // version 7
  b[8] = (b[8] & 0x3f) | 0x80 // variant 10
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
