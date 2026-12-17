// 「一键收藏」浮层：经 chrome.scripting.executeScript 注入页面（isolated world，
// 不受页面 CSP 影响）。交互：标题/地址预填 → 选分类 → 保存 → background 落库同步。
(async function () {
  if (document.getElementById('kw-collect-panel')) return
  const q = new URLSearchParams(location.search)

  const favicon = `${location.origin}/favicon.ico`
  const panel = document.createElement('div')
  panel.id = 'kw-collect-panel'
  panel.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;width:300px;' +
    'background:#fff;border:1px solid rgba(15,40,80,.12);border-radius:14px;' +
    'box-shadow:0 12px 40px rgba(15,35,70,.25);padding:16px;font-family:"PingFang SC","Microsoft YaHei",sans-serif;'
  panel.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
      <img id="kw-c-icon" src="${favicon}" style="width:20px;height:20px;border-radius:5px;object-fit:cover" alt="">
      <b style="font-size:14px;color:#1f2d3d">收藏到 KwinkGuide</b>
      <button id="kw-c-close" style="margin-left:auto;border:none;background:none;font-size:16px;color:#6b7a90;cursor:pointer">×</button>
    </div>
    <label style="display:block;font-size:11px;color:#6b7a90;margin-bottom:4px">标题</label>
    <input id="kw-c-title" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid rgba(15,40,80,.14);border-radius:8px;font-size:13px;margin-bottom:8px" />
    <label style="display:block;font-size:11px;color:#6b7a90;margin-bottom:4px">地址</label>
    <input id="kw-c-url" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid rgba(15,40,80,.14);border-radius:8px;font-size:13px;margin-bottom:8px" />
    <label style="display:block;font-size:11px;color:#6b7a90;margin-bottom:4px">分类</label>
    <select id="kw-c-group" style="width:100%;padding:7px 10px;border:1px solid rgba(15,40,80,.14);border-radius:8px;font-size:13px;margin-bottom:10px;background:#fbfcfe">
      <option value="__new_group__">＋ 新建分类…</option>
      <option value="">默认</option>
    </select>
    <div style="display:flex;justify-content:flex-end;gap:8px">
      <button id="kw-c-cancel" style="padding:7px 14px;border:1px solid rgba(15,40,80,.14);border-radius:8px;background:#fff;font-size:13px;cursor:pointer">取消</button>
      <button id="kw-c-save" style="padding:7px 16px;border:none;border-radius:8px;background:#3d7bff;color:#fff;font-size:13px;cursor:pointer">收藏</button>
    </div>
    <div id="kw-c-msg" style="margin-top:8px;font-size:12px;display:none"></div>
  `
  document.documentElement.appendChild(panel)

  const titleEl = panel.querySelector('#kw-c-title')
  const urlEl = panel.querySelector('#kw-c-url')
  const groupEl = panel.querySelector('#kw-c-group')
  const msgEl = panel.querySelector('#kw-c-msg')
  titleEl.value = (document.title || location.hostname).slice(0, 80)
  urlEl.value = location.href

  function close() { panel.remove() }
  panel.querySelector('#kw-c-close').addEventListener('click', close)
  panel.querySelector('#kw-c-cancel').addEventListener('click', close)

  // 分类列表（经 background 读同步设置）
  try {
    const groups = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'kw-groups' }, (r) => resolve(Array.isArray(r) ? r : []))
    })
    for (const g of groups) {
      const opt = document.createElement('option')
      opt.value = g.id
      opt.textContent = `${g.icon || '📁'} ${g.name}`
      groupEl.appendChild(opt)
    }
    const pre = q.get('group')
    if (pre) groupEl.value = pre
  } catch { /* ignore */ }

  // 分类下拉第一项「＋ 新建分类…」：当场新建分类，建完即选中。
  // 文案与侧栏分类管理、新标签页弹窗完全一致；写库仍走 background 的 nav.groups + saveGroups。
  let lastGroup = groupEl.value
  groupEl.addEventListener('change', async () => {
    const v = groupEl.value
    if (v !== '__new_group__') { lastGroup = v; return }
    groupEl.value = lastGroup // 先复位：取消新建时不能停在占位项上
    const name = window.prompt('新分类名称：')
    if (!name || !name.trim()) return
    const g = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'kw-add-group', name: name.trim() }, (r) => resolve(r || null))
    })
    if (!g || !g.id) { showMsg('❌ 新建分类失败，请稍后重试', '#e5484d'); return }
    const opt = document.createElement('option')
    opt.value = g.id
    opt.textContent = `${g.icon || '📁'} ${g.name}`
    groupEl.appendChild(opt)
    groupEl.value = g.id
    lastGroup = g.id
  })

  panel.querySelector('#kw-c-save').addEventListener('click', async () => {
    const title = titleEl.value.trim()
    const url = urlEl.value.trim()
    if (!title || !url) { showMsg('标题与地址必填', '#e5484d'); return }
    const btn = panel.querySelector('#kw-c-save')
    btn.disabled = true
    btn.textContent = '收藏中…'
    try {
      const r = await new Promise((resolve) => {
        chrome.runtime.sendMessage({
          type: 'kw-quick-add',
          payload: { title, url, icon: favicon, group_id: groupEl.value },
        }, resolve)
      })
      if (r && r.ok) {
        showMsg('✅ 已收藏，正在同步到 NAS', '#2fa96e')
        setTimeout(close, 900)
      } else {
        showMsg('❌ ' + ((r && r.error) || '保存失败'), '#e5484d')
        btn.disabled = false
        btn.textContent = '收藏'
      }
    } catch (e) {
      showMsg('❌ ' + (e.message || e), '#e5484d')
      btn.disabled = false
      btn.textContent = '收藏'
    }
  })

  function showMsg(text, color) {
    msgEl.textContent = text
    msgEl.style.color = color
    msgEl.style.display = 'block'
  }
})()
