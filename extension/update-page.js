// 检查更新结果页：纯展示 —— 检查（含权限申请与网络降级）在 background 里做完，
// 结果经查询参数传进来。这样点菜单到出结果只有一次请求，页面不做业务判断。
// 降级原则：无论网络失败 / 非 2xx / 非 JSON / 超时，这一页都必须给出
// 「暂时无法检查更新，可直接去仓库查看」+ 可点、可复制的地址，不许空白或转圈。

const q = new URLSearchParams(location.search)
const $ = (id) => document.getElementById(id)

const state = q.get('state') || 'failed' // available | latest | failed
const current = q.get('current') || ''
const latest = q.get('latest') || ''
const url = q.get('url') || ''
const message = q.get('message') || ''

$('cur').textContent = current ? 'v' + current : '—'
$('latest').textContent = latest ? 'v' + latest : '—'
$('url').textContent = url

const box = $('state')
if (state === 'available') {
  box.className = 'state new'
  box.textContent = `发现新版本 v${latest}（当前 v${current}）`
  $('tip').textContent = '到发行版页面下载对应浏览器的最新插件包，按说明覆盖安装即可。'
} else if (state === 'latest') {
  box.className = 'state ok'
  box.textContent = `已是最新版本 v${current}`
  $('tip').textContent = '无需操作。'
} else {
  box.className = 'state bad'
  box.textContent = '暂时无法检查更新，可直接去仓库查看'
  $('latest').textContent = '—'
  $('tip').textContent = message || '可能是网络不通或更新源暂时不可用，稍后可再检查一次。'
  if (!url) $('url').textContent = 'https://gitee.com/cool_fashion_palace_2514978304/kwink-guide/releases'
}

$('open').addEventListener('click', () => {
  const target = url || 'https://gitee.com/cool_fashion_palace_2514978304/kwink-guide/releases'
  try {
    chrome.tabs.create({ url: target })
  } catch {
    window.open(target, '_blank', 'noopener')
  }
})

$('copy').addEventListener('click', async () => {
  const target = url || 'https://gitee.com/cool_fashion_palace_2514978304/kwink-guide/releases'
  let ok = false
  try {
    await navigator.clipboard.writeText(target)
    ok = true
  } catch {
    // 剪贴板 API 被拒（无焦点/权限）时退回 execCommand，保证「复制地址」永远有反馈
    try {
      const ta = document.createElement('textarea')
      ta.value = target
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      ok = document.execCommand('copy')
      document.body.removeChild(ta)
    } catch {
      ok = false
    }
  }
  $('copy').textContent = ok ? '已复制' : '复制失败，请手动选中'
  setTimeout(() => { $('copy').textContent = '复制地址' }, 1800)
})
