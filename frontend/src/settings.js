// 设置与本地偏好：服务端 settings 表（跨端同步）+ localStorage（每浏览器 UI 偏好）。

import { api } from './api.js'

// ---- 服务端 settings（跨设备同步） ----
export async function getServerSetting(key, fallback = '') {
  try {
    const d = await api.getSetting(key)
    return d.value || fallback
  } catch {
    return fallback
  }
}
export async function setServerSetting(key, value) {
  return api.setSetting(key, value)
}

// ---- 分类（nav.groups: [{id,name,icon,order}]） ----
export async function loadGroups() {
  const raw = await getServerSetting('nav.groups', '[]')
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
export async function saveGroups(groups) {
  return setServerSetting('nav.groups', JSON.stringify(groups))
}

// 分类图标预设：新建分类时随机分配。
// 侧栏「＋」与条目弹窗里的「＋ 新建分类…」共用这一份，两处图标风格不允许分叉。
export const GROUP_ICONS = ['📁', '⭐', '🛠️', '🎬', '🎮', '📚', '💼', '🌐', '🎵', '🛒']
export function pickGroupIcon() {
  return GROUP_ICONS[Math.floor(Math.random() * GROUP_ICONS.length)]
}

// ---- 纪念日（memorials: [{id,name,date,icon,kind}]）----
// date: 'YYYY-MM-DD' → 周年计数（从那天起第 N 天）；'MM-DD' → 年度倒数（今年已过算明年）
export async function loadMemorials() {
  const raw = await getServerSetting('memorials', '[]')
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
export async function saveMemorials(list) {
  return setServerSetting('memorials', JSON.stringify(list))
}

// 计算纪念日展示值：{days, label, kind}
export function memorialDays(dateStr, today = new Date()) {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const md = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
  if (md) {
    // 周年计数：起点日起第 N 天
    const [y, m, d] = dateStr.split('-').map(Number)
    const start = new Date(y, m - 1, d)
    const days = Math.round((t - start) / 86400000)
    return { days, kind: 'since' }
  }
  const mm = /^(\d{2})-(\d{2})$/.exec(dateStr)
  if (mm) {
    // 年度倒数：今年下一次；已过则明年
    const y = today.getFullYear()
    let next = new Date(y, Number(mm[1]) - 1, Number(mm[2]))
    if (next < t) next = new Date(y + 1, Number(mm[1]) - 1, Number(mm[2]))
    const days = Math.round((next - t) / 86400000)
    return { days, kind: 'countdown' }
  }
  return null
}

// ---- 主题（每浏览器偏好：auto/light/dark） ----
export function applyTheme(mode) {
  const root = document.documentElement
  if (!mode || mode === 'auto') {
    delete root.dataset.theme
  } else {
    root.dataset.theme = mode
  }
}
export function currentTheme() {
  return localStorage.getItem('kwinkguide.theme') || 'auto'
}
export function setTheme(mode) {
  localStorage.setItem('kwinkguide.theme', mode)
  applyTheme(mode)
}

// ---- 待办（todos: [{id,text,done}]，跨端同步） ----
export async function loadTodos() {
  const raw = await getServerSetting('todos', '[]')
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
export async function saveTodos(list) {
  return setServerSetting('todos', JSON.stringify(list))
}

// ---- 笔记（notes: 纯文本，跨端同步） ----
export async function loadNotes() {
  return getServerSetting('notes', '')
}
export async function saveNotes(text) {
  return setServerSetting('notes', text)
}
