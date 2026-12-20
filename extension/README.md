# KwinkGuide 浏览器插件（M4 基础版）

Chrome MV3 基线（Edge 可直接加载；Firefox/Safari 适配属 M6）。

## 功能

- 接管新标签页：时钟 + 聚合搜索（必应/百度/谷歌）+ 导航网格（与 Web 端同款视觉）
- 与飞牛 NAS **双向增量同步**：`chrome.alarms` 5 分钟轮询 + 本地写入即时推送 + 打开新标签页补拉
- 离线可用：数据存 IndexedDB，离线写入以脏标记排队，联网后自动推送（服务端 LWW 合并）
- 配对：Web 端「设置 → 生成配对码」→ 扩展设置页输入 NAS 地址 + 6 位码

## 检查更新（右键扩展图标）

在工具栏图标上右键 →「检查更新」，插件会读取 Gitee 仓库的发行版信息，在扩展内小窗口给出
**当前版本 / 最新版本 / 是否已是最新**，并提供「打开发行版页面」与「复制地址」两个动作。

- 首次点击会申请 `https://gitee.com/*` 这一个可选权限（`optional_host_permissions` 里本来就有
  `https://*/*`，本次申请的是它的子集）；拒绝或申请失败**不影响检查**，检查照常进行、失败时降级提示。
- 最新版本取自发行版**附件名**（`kwinkguide-ext-<版本>-<目标>_<日期>.zip`），不是发行版 tag ——
  本项目的 tag 是**应用**版本（如 `v0.5.63`），直接比 tag 会把应用版本误判成插件新版。
- 网络不通 / 非 2xx / 返回不是 JSON / 超时，一律显示「暂时无法检查更新，可直接去仓库查看」，
  仍可打开发行版页面或复制地址，不会卡住或没有反应。
- 页面右键菜单不新增条目，入口只放在扩展图标菜单里。
- 新标签页右下角胶囊上的「检查更新」是同一个能力的另一种入口，两者共用
  `src/shared/update-check.js` 的版本比较规则。

## 构建与安装

```bash
cd extension
npm install --registry=https://registry.npmmirror.com
npm run build          # 产物在 dist/
```

Chrome/Edge：`chrome://extensions` → 开发者模式 → 「加载已解压的扩展程序」→ 选择 `extension/dist`。

## 结构

```
extension/
├── manifest.json          # MV3；permissions: storage/alarms/unlimitedStorage
├── background.js          # Service Worker：alarms 5min + onMessage 即时同步（type: module）
├── update.html            # 「检查更新」结果页（静态页，结果经查询参数传入）
├── update-page.js         # 结果页渲染 + 打开/复制地址
├── newtab.html/options.html
├── src/newtab|options/    # Vue3 页面
├── src/shared/            # sync.js（同步核心）、db.js（IndexedDB）、uuid.js（UUIDv7）、update-check.js（版本比较，双入口共用）
├── copy.mjs               # 静态文件拷贝（manifest/background/shared/icons → dist）
└── vite.config.js         # 双入口构建 → dist/
```

## 同步协议

- 拉取：`GET /api/changes?cursor=<seq>&limit=200`，游标存 `chrome.storage.local`
- 推送：`POST /api/changes`，本地脏行按 `rev = 旧 rev + 1` 提交（与服务端 LWW 一致）
- item 推送字段按 Go itemRow 字段名构造（JSON 大小写不敏感，保持一致便于排查）
- 冲突基础版策略：服务端为准（clearDirty 后下一轮拉取覆盖）；冲突副本在服务端保留
