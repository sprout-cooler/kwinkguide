# KwinkGuide 导航

> 装在飞牛 fnOS NAS 上的个人导航页：**浏览器新标签页 + NAS 网页端 + 手机浏览器**，三端同一份数据。
> 容器起来了自动出现在导航里，插件离线加的书签会自动合并回 NAS，多端不丢、不串。

[![版本](https://img.shields.io/badge/fpk-v0.5.27-3d7bff?style=flat-square)](#版本与文档)
[![插件](https://img.shields.io/badge/插件-v0.4.25-2fa96e?style=flat-square)](#版本与文档)
[![平台](https://img.shields.io/badge/platform-x86-6b7a90?style=flat-square)](#已知边界)

---

## 这是什么

一个跑在你自己 NAS 上的启动页与导航中枢：

- **打开浏览器新标签页就是它**（Chrome / Edge / Firefox 插件），磁贴、搜索、组件一行都有；
- **NAS 上也有完整管理页**，条目、分组、容器、设置全在这里改，改完插件自动同步；
- **手机浏览器打开 NAS 地址也能用**，响应式布局，局域网内随手访问；
- **NAS 上的 Docker 容器自动识别**，容器起来就出现在导航列表，不用手抄端口和图标；
- **一切数据留在自己 NAS**，无云账号、无外网依赖（除热榜/favicon 这类可选的公开源）。

## 核心能力

| 能力 | 解决什么 |
|---|---|
| 分类导航 + 搜索聚合 | 磁贴按分类组织，搜索框可切 Google / Bing / 百度 / 站内，一个入口用遍 |
| 内外网智能切换 | 在家用内网地址、在外用外网地址，无感切换，不用记两套链接 |
| Docker 容器自动识别 | 容器启动自动生成导航条目，图标与端口投影同步；可直接启停/重启容器 |
| 书签导入 | Chrome/Edge/Firefox 书签 HTML、WeTab 等 JSON 一次导入，**文件夹自动变成分类**，按网址判重不产生重复 |
| favicon 自动抓取 | 没填图标的条目由 NAS 代抓并缓存（同一站点只抓一次、所有端共用），可一键关闭做到零外网请求 |
| 热榜卡片 | 组件行常驻热榜，服务端 30 分钟缓存聚合，抓不到时用上一份兜底而不是变空白 |
| 系统状态卡片 | 顺带看 NAS 健康：CPU、内存、负载、容器运行数、开机时长（读 `/proc` 本地采样） |
| 壁纸与主题 | 深浅色跟随系统，壁纸自定义地址，跨端同步 |
| 纪念日 / 天气 / 待办 / 笔记 | 组件行常驻小工具，跨端同步 |
| 浏览器插件新标签页 | 打开新标签即用；IndexedDB 本地优先，**刷新后数据自动恢复**（含快照兜底） |
| 双向增量同步 | 插件离线添加的书签回连后自动合并；冲突永不静默丢弃，保留副本并支持**逐字段合并** |
| 飞牛账号授权登录 | 用 fnOS 账号网页授权即可，插件免配对码；多设备/多用户令牌隔离，外人拿到链接也进不来 |
| 访客只读分享 | 生成一条只读链接发给家人/同事，任意浏览器可看；令牌 256 位随机、可设有效期、随时撤销 |
| 容器启停 + 设备吊销 | 管理员一键重启挂掉的容器、吊销丢失或外借的设备令牌 |
| WebSocket 实时通道 | 容器起停与数据变更秒级反映，不用等轮询 |

<p align="center">
  <img src="releases/e2e-newtab-light.png" width="820" alt="插件新标签页（浅色主题）真实截图">
</p>

> 上图是 `scripts/e2e_newtab_persist.mjs` 自动化测试**自动产出的真实截图**（未连接 NAS 的离线状态：
> 卡片分区清晰、顶部提示"尚未与 NAS 配对"、条目由本地快照兜底渲染）。不是设计稿，也不是占位图。
> 深色主题见 `releases/e2e-newtab-dark.png`。

## 安装

### 一、NAS 端（必需）

1. 在飞牛 fnOS 打开**应用中心 → 手动安装**，上传 `releases/kwinkguide_<版本>_x86_<日期>.fpk`；
2. 安装完成后在桌面（或应用列表）打开「KwinkGuide 导航」；
3. 首次启动 compose 会自动构建并拉起容器（`/var/run/docker.sock` 只读挂载，容器状态/端口识别依赖它）。

> ⚠️ 需要 fnOS **v1.1.3100 以上**（实测目标机 v1.2.0800），宿主架构 **x86**（本项目未提供 arm 版本）。

### 二、浏览器插件（可选但推荐）

从 `releases/kwinkguide-ext-<版本>-chrome.zip` / `-edge.zip` / `-firefox.zip` 三选一：

- **Chrome / Edge**：解压后 `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」，选解压目录；
- **Firefox**：`about:debugging#/runtime/this-firefox` → 「临时载入附加组件」→ 选目录里的 `manifest.json`
  （长期分发建议上架 AMO，材料见 [`docs/firefox-release.md`](docs/firefox-release.md)）。

### 三、授权连接

1. 插件或网页端打开后点「账号授权登录」，会跳到 NAS 上的授权页；
2. 用**飞牛账号**登录并确认，插件自动拿到设备令牌并连上 NAS；
3. 之后数据自动双向同步，无需再手动配置。

## 同步机制

NAS 是**唯一权威副本**，其它端都是可离线副本。

| 维度 | 方案 |
|---|---|
| 方向 | 双向：NAS 权威，插件/网页可离线写 |
| 触发 | 插件打开页面 / 本地写入后即时；后台 5 分钟轮询；WebSocket 实时推送 |
| 传输 | `seq` 游标 + opLog 增量，每端只拉"自己没见过的变更" |
| 冲突 | 服务端 LWW，**并保留本地冲突副本**；支持按字段挑选合并（以服务端 rev+1 写入） |
| 幂等 | 按 `(id, rev, content_hash)` 判定：同 rev 同内容=重试忽略；内容不同=冲突，不静默吞掉 |
| 离线 | IndexedDB 主存 + `chrome.storage.local` 快照兜底，刷新后无需手动同步即可显示 |
| 历史 | opLog 可配置保留天数（下限 7 天），只清理所有活跃设备都同步过的部分 |

## 技术架构

```
                      ┌────────────────────────────────┐
                      │      飞牛 fnOS NAS（权威副本）    │
                      │   kwinkguide.fpk（Docker 形态）  │
                      │   Go(Gin) + SQLite + 前端产物    │
                      └───────┬──────────────┬─────────┘
        统一网关 /app/kwinkguide│              │ 设备直连 39232（Bearer）
              ┌─────────────────┴───┐      ┌───┴──────────────────┐
              ▼                     ▼      ▼                      ▼
        浏览器插件                Web 管理页                  手机/桌面浏览器
      (新标签页·可离线)        (桌面入口 iframe)              (响应式，只读友好)
```

| 层 | 选型 |
|---|---|
| 后端 | Go（Gin）+ SQLite，单二进制内嵌前端构建产物，静态编译无运行时依赖 |
| 前端 | Vue 3 + Vite（Web 管理页与插件新标签页共用同一套组件与 API client） |
| 插件 | Chrome MV3 基线 + webextension-polyfill，同源码产出 Chrome / Edge / Firefox |
| 存储 | `${TRIM_APKGVAR}`→容器 `/data`：SQLite、favicon 缓存、设备端口记录（升级保留）；`${TRIM_APPDEST}`→容器 `/host`：只放网关 socket |
| 通信 | 统一网关（iframe 入口）+ 设备直连端口双通道；WebSocket 实时通道 |
| 打包 | fnpack 便携调用，每次构建自动递增版本并归档到 `releases/`（不覆盖、可回滚） |

## 目录结构

```
kwinkguide/
├── manifest              # fnOS 应用清单（appname / 版本 / 入口 / 服务端口）
├── cmd/                  # fnOS 生命周期脚本（start/stop/status、初始化与升级回调）
├── config/               # privilege（权限）与 resource（资源声明）
├── app/
│   ├── server/           # Go 服务端：API、opLog、同步、favicon、热榜、分享、书签导入…
│   ├── docker/           # compose + Dockerfile + .dockerignore
│   ├── www/              # 前端构建产物（打包进 fpk）
│   └── ui/               # 桌面入口配置（iframe + 网关前缀）
├── frontend/src/         # Web 管理页 / 导航页源码
├── extension/src/        # 浏览器插件源码（newtab / options / content / shared）
├── shared/theme.css      # 主题变量单一来源（Web 与插件共用）
├── scripts/              # 构建与测试脚本（见下）
└── releases/             # 版本化发布包（fpk + 三端插件 zip），只新增不覆盖
```

## 开发

### 本地跑起来

```bash
# 1. 服务端（需要 Go 1.21+）
cd app/server && go build -o kg.exe . && ./kg.exe

# 2. 前端
cd frontend && npm install && npm run build     # 产物输出到 app/www
cd ../extension && node build.mjs               # 产物输出到 extension/dist-chrome / dist-firefox
```

### 打包

```bash
bash scripts/build.sh            # 自动递增 manifest.version → 构建前端 → 单测 → fnpack build → 归档 releases/
python scripts/make_ext_zips.py  # 产出三端插件 zip
```

### 测试与守卫

| 脚本 | 作用 |
|---|---|
| `scripts/sync_smoke_test.mjs` | 同步协议冒烟测试（24 项断言：幂等/冲突/tombstone/游标回滚/设置乐观锁/分享/合并…）。需先起本地服务：`node scripts/sync_smoke_test.mjs http://127.0.0.1:8099` |
| `scripts/ui_guards_test.mjs` | 前端静态守卫（5 项）：展示格式化、主题变量、Vue API 导入、模板结构、**下线残留** |
| `scripts/plugin_persist_test.mjs` | 持久化逻辑单测（7 项）：快照构建/截断/合并兜底、设置缓存、卡片缓存 TTL |
| `scripts/e2e_newtab_persist.mjs` | 真实浏览器端到端（9 项）：加载未打包扩展 → 刷新恢复 → 快照兜底 → 主题与卡片断言 → 产出深浅色截图 |

> 端到端脚本依赖 Playwright，但它**不是项目依赖**（避免污染仓库）。跑法：
> `PLAYWRIGHT_MODULE=file:///<你的路径>/node_modules/playwright/index.js node scripts/e2e_newtab_persist.mjs`
> 脚本会自动复用本机已缓存的 Chromium。

## 版本与文档

| 组件 | 当前版本 |
|---|---|
| NAS 应用（fpk） | **0.5.27** |
| 浏览器插件 | **0.4.25**（Chrome / Edge / Firefox 同源） |

- 详细设计与开发计划：[`开发说明.md`](开发说明.md)（含架构、Roadmap、历次踩坑与取舍）
- 发布材料：[`docs/`](docs/)
- Firefox 上架步骤：[`docs/firefox-release.md`](docs/firefox-release.md)

## 已知边界（如实说明）

- **仅 x86 架构**：本项目未提供 arm/ARM 构建。
- **Safari 宿主 App 已搁置**：需要 Apple 开发者账号与 Mac 环境，材料保留在
  [`docs/safari.md`](docs/safari.md)，恢复时按该文档接续；Chrome/Edge/Firefox 不受影响。
- **热榜与 favicon 依赖外部公开源**：热榜当前用百度热搜（30 分钟缓存）；微博/知乎接口需鉴权故未启用。
  不想要任何外网请求时，可在设置里关闭"站点图标自动获取"并隐藏热榜卡。
- **只读分享链接本身就是凭证**：令牌 256 位随机、可设有效期、可随时撤销，请只发给可信的人。
- **favicon 端点对内网公开**（`<img>` 无法携带令牌所致）：已限制协议/大小/超时/非图片拒绝，
  关闭"站点图标自动获取"即可彻底关闭。
- **Firefox 长期分发待上架 AMO**：当前靠临时载入；host 权限较宽需人工审核说明。

## 仓库地址

- 主仓库（Gitee）：https://gitee.com/cool_fashion_palace_2514978304/kwink-guide
- 镜像（GitCode）：https://gitcode.com/qq_38832318/kwinkGuide

两个远端逐版本双推，任一失败都不会算发布完成。

## 许可

个人项目，源码可读可自建。第三方依赖各自遵循其许可（Go 生态 MIT/Apache、Vue MIT 等）。
