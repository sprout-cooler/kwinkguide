// 设置项单一来源（2026-10-19）
//
// 【为什么要有它】NAS 端（frontend/src）与插件端（extension/src）各有一套设置页，
// 此前两边各写各的：插件端只有 5 个设置项，NAS 端有 11 个，用户在插件里根本调不到
// 搜索引擎/壁纸/启动分类/回收策略。**再加字段只会继续分叉**，所以把"有哪些设置、
// 叫什么、什么类型、默认值、归哪一组"抽到这里，两端共用。
//
// 规则：
//   1. 新增设置项只改本文件，两端 UI 各自渲染；
//   2. `ui_guards_test.mjs` 会校验两端都覆盖了这里列出的 key，防止再漏；
//   3. `default` 是服务端 settings 缺省时的兜底值，两端必须一致，否则同一账号
//      在不同端打开会看到不同默认值。

export const SETTINGS_SCHEMA = [
  {
    group: '外观',
    items: [
      { key: 'wallpaper', label: '壁纸', type: 'wallpaper', default: '',
        desc: '预设渐变或自定义图片地址；跨端同步，不填恢复默认' },
      { key: 'ui.startupGroup', label: '启动默认分类', type: 'group', default: '__all__',
        desc: '打开页面时默认停在哪个分类' },
    ],
  },
  {
    group: '搜索',
    items: [
      { key: 'search.engines', label: '搜索引擎列表', type: 'engines', default: '[]',
        desc: '自定义搜索源（url 里的 %s 会被替换成关键词）' },
      { key: 'search.engine', label: '默认搜索引擎', type: 'engine', default: 'baidu',
        desc: '搜索框左侧默认选中的引擎' },
    ],
  },
  {
    group: '组件',
    items: [
      { key: 'weather.enabled', label: '天气', type: 'bool', default: '0',
        desc: 'NAS 侧代理公开天气源（wttr.in，30 分钟缓存），无需 API Key' },
      { key: 'weather.city', label: '天气城市', type: 'text', default: '北京', desc: '' },
      { key: 'icons.auto', label: '站点图标自动获取', type: 'bool', default: '1',
        desc: '未填图标的条目由 NAS 抓 favicon 并缓存；关闭后不产生外网请求' },
      { key: 'dock.enabled', label: '底部容器 Dock', type: 'bool', default: '1',
        desc: '页面底部居中的容器快捷栏；Docker 不可用时自动隐藏' },
      { key: 'dock.items', label: 'Dock 显示哪些条目', type: 'dockitems', default: '',
        desc: '留空=自动收录全部容器；挑选后按你的顺序显示，常用书签也能放进来' },
      { key: 'dock.max', label: 'Dock 最多显示', type: 'int', default: '12',
        desc: '上限 30 个；底部条太宽会盖住磁贴' },
      { key: 'dock.gap', label: 'Dock 组件间隙', type: 'int', default: '12',
        desc: '相邻 Dock 组件之间的空隙（px），0–32；越大各组件越独立' },
      { key: 'dock.radius', label: 'Dock 圆角', type: 'int', default: '16',
        desc: 'Dock 栏圆角（px），0–32；0=直角，32=药丸形' },
      { key: 'dock.opacity', label: 'Dock 背景透明度', type: 'int', default: '80',
        desc: '百分比 20–100；太低玻璃底会消失，太高会盖住后面的内容' },
      { key: 'dock.position', label: 'Dock 位置', type: 'dockposition', default: 'bottom',
        desc: '底部 / 顶部 / 左侧 / 右侧；左右两侧会改为纵向排列' },
      { key: 'dock.align', label: 'Dock 对齐方式', type: 'dockalign', default: 'center',
        desc: '沿主轴方向对齐：居中 / 靠前 / 靠后' },
      { key: 'dock.offset', label: 'Dock 边距偏移', type: 'int', default: '16',
        desc: '距离视口边缘的距离（px），0–200' },
      { key: 'dock.iconStyle', label: 'Dock 图标描边', type: 'dockiconstyle', default: 'none',
        desc: '无描边（与 NAS 端一致）/ 淡描边 / 实描边' },
      { key: 'net.mode', label: '地址模式', type: 'netmode', default: 'auto',
        desc: '自动按当前网络环境选地址（内网开内网地址、外网开外网地址），或强制内网 / 强制外网；只有一个地址的条目不检测' },
    ],
  },
  {
    group: '存储与同步',
    items: [
      { key: 'oplog.retainDays', label: '变更历史保留天数', type: 'int', default: '90',
        desc: '下限 7 天：只清理所有活跃设备都同步过的部分' },
      { key: 'oplog.autoPrune', label: '每日定时自动清理', type: 'bool', default: '0',
        desc: '不可撤销，默认关闭；开启后按下面时刻清理过期历史' },
      { key: 'oplog.pruneHour', label: '自动清理时刻', type: 'hour', default: '4',
        desc: '0–23 点，整点执行' },
    ],
  },
]

/** 所有设置项 key（守卫用）。 */
export const SETTINGS_KEYS = SETTINGS_SCHEMA.flatMap((g) => g.items.map((i) => i.key))

/** 默认值表：key → string */
export const SETTINGS_DEFAULTS = Object.fromEntries(
  SETTINGS_SCHEMA.flatMap((g) => g.items.map((i) => [i.key, i.default])),
)

/** 按 key 查元信息 */
export function metaOf(key) {
  for (const g of SETTINGS_SCHEMA) {
    const it = g.items.find((i) => i.key === key)
    if (it) return it
  }
  return null
}