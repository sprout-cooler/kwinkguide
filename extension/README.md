# KwinkGuide 浏览器插件（M4 基础版）

Chrome MV3 基线（Edge 可直接加载；Firefox/Safari 适配属 M6）。

## 功能

- 接管新标签页：时钟 + 聚合搜索（必应/百度/谷歌）+ 导航网格（与 Web 端同款视觉）
- 与飞牛 NAS **双向增量同步**：`chrome.alarms` 5 分钟轮询 + 本地写入即时推送 + 打开新标签页补拉
- 离线可用：数据存 IndexedDB，离线写入以脏标记排队，联网后自动推送（服务端 LWW 合并）
- 配对：Web 端「设置 → 生成配对码」→ 扩展设置页输入 NAS 地址 + 6 位码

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
├── newtab.html/options.html
├── src/newtab|options/    # Vue3 页面
├── src/shared/            # sync.js（同步核心）、db.js（IndexedDB）、uuid.js（UUIDv7）
├── copy.mjs               # 静态文件拷贝（manifest/background/shared/icons → dist）
└── vite.config.js         # 双入口构建 → dist/
```

## 同步协议

- 拉取：`GET /api/changes?cursor=<seq>&limit=200`，游标存 `chrome.storage.local`
- 推送：`POST /api/changes`，本地脏行按 `rev = 旧 rev + 1` 提交（与服务端 LWW 一致）
- item 推送字段按 Go itemRow 字段名构造（JSON 大小写不敏感，保持一致便于排查）
- 冲突基础版策略：服务端为准（clearDirty 后下一轮拉取覆盖）；冲突副本在服务端保留
