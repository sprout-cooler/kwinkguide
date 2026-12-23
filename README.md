# KwinkGuide 导航

> 装在飞牛 fnOS NAS 上的个人导航页：**浏览器新标签页 + NAS 网页端 + 手机浏览器**，三端同一份数据。
> 容器起来了自动出现在导航里，插件离线加的书签会自动合并回 NAS，多端不丢、不串。

[![fpk](https://img.shields.io/badge/fpk-v0.5.66-defc798?style=flat-square)](#版本与文档)
[![插件](https://img.shields.io/badge/插件-v0.4.57-defc798?style=flat-square)](#版本与文档)
[![Docker](https://img.shields.io/badge/Docker-v0.5.66-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/kwink/kwinkguide)
[![平台](https://img.shields.io/badge/fpk-x86_%20%7C%20docker-amd64%2Barm64-6b7a90?style=flat-square)](#已知边界)
[![Gitee](https://img.shields.io/badge/Gitee-主仓库-7352ff?logo=gitee&logoColor=white)](https://gitee.com/cool_fashion_palace_2514978304/kwink-guide)
[![GitCode](https://img.shields.io/badge/GitCode-镜像仓库-8f4b28?logo=gitcode&logoColor=white)](https://gitcode.com/qq_38832318/kwinkGuide)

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
| 分类导航 + 搜索聚合 | 磁贴按分类组织，分类多时侧栏有可见滑块可快速滑动；搜索框可切 Google / Bing / 百度 / 站内 |
| 标签细化 + 移动分类 | 条目可打多个标签，在分类内按标签再筛选；条目可一键「移动到分类」，也可直接把磁贴拖到左侧分类上 |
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

> **两种部署形态**，按你的环境选：
>
> | 形态 | 适合谁 | 怎么装 |
> |---|---|---|
> | **飞牛 fnOS 应用包** | 有飞牛 NAS 的用户 | 应用中心手动安装 `.fpk`（下方「一」） |
> | **独立 Docker 镜像** | 第三方 NAS / 普通 Linux / 云主机 | `docker compose up -d`（下方「二」） |
>
> 两者是**同一份代码、同一套功能**，不是两个产品。区别只在：fnOS 版走统一网关并自动挂载
> `docker.sock`；独立版用纯 HTTP 端口，`docker.sock` 需自己决定是否挂。

### 一、NAS 端（飞牛 fnOS）

1. 在飞牛 fnOS 打开**应用中心 → 手动安装**，上传 `releases/kwinkguide_<版本>_x86_<日期>.fpk`；
2. 安装完成后在桌面（或应用列表）打开「KwinkGuide 导航」；
3. 首次启动 compose 会自动构建并拉起容器（`/var/run/docker.sock` 只读挂载，容器状态/端口识别依赖它）。

> ⚠️ 需要 fnOS **v1.1.3100 以上**（实测目标机 v1.2.0800），宿主架构 **x86**（本项目未提供 arm 版本）。
> 👉 想要 arm64（树莓派 / ARM 软路由 / ARM 盒子）请用下面的**独立 Docker 镜像**。

### 二、独立 Docker 部署（第三方 NAS / 普通 Linux）

镜像同时提供 **linux/amd64** 与 **linux/arm64** 两个架构。

> 📦 **镜像地址**：`docker.io/kwink/kwinkguide`（标签 `0.5.59` / `latest`，均为 amd64+arm64 多架构）
> Docker Hub 页面：<https://hub.docker.com/r/kwink/kwinkguide>
> 🔄 镜像由发版链路同步推送（`node scripts/release.mjs`，`--no-docker` 可关）：`<版本>` 与 `latest` 为同一批 amd64+arm64 多架构镜像。
> ℹ️ fnOS 的 fpk **不用**这个镜像 —— 它装到本机后由 `compose up -d --build` 现场构建，两者互不依赖。

**方式 A：docker compose（推荐）**

```bash
mkdir -p kwinkguide && cd kwinkguide
curl -O https://gitee.com/cool_fashion_palace_2514978304/kwink-guide/raw/master/app/docker/docker-compose.standalone.yaml
docker compose -f docker-compose.standalone.yaml up -d
```

**方式 B：docker run**

```bash
docker run -d --name kwinkguide --restart unless-stopped \
  --network host \
  -e DATA_DIR=/data -e STATIC_DIR=/app/www -e DEVICE_PORT=39232 \
  -v kwinkguide-data:/data \
  kwink/kwinkguide:latest
```

打开 `http://<你的NAS-IP>:8080` 即是管理页。

**🐳 Windows / Docker Desktop 用户：用另一份 compose**

```bash
curl -O https://gitee.com/cool_fashion_palace_2514978304/kwink-guide/raw/master/app/docker/docker-compose.windows.yaml
docker compose -f docker-compose.windows.yaml up -d
```

然后访问：

| 场景 | 地址 |
|---|---|
| Windows 本机浏览器 | **<http://localhost:8080>** |
| 插件直连地址 | `http://localhost:39232` |
| 局域网其他设备（手机/其他电脑） | `http://<本机局域网IP>:8080`（如 `http://192.168.31.182:8080`） |

> 🔴 **Windows 上不能用 `network_mode: host`**（实测 2026-10-23）：
> Docker Desktop 的 host 网络指的是 **WSL2 虚拟机**，不是 Windows 宿主。
> 用 host 时容器内服务正常（`status:ok`、监听 8080），但
> Windows 宿主访问 `http://127.0.0.1:8080` **失败**（HTTP 000），
> 172.17~172.22 网段也全不通 → 等于「进不去」。
> 改用 bridge + `-p` 端口映射后，宿主与局域网全部正常。
> Linux / NAS 上则仍推荐 `network_mode: host` 那份。
>
> 端口冲突时改 compose 里的宿主机端口即可：`KG_WEB_PORT=18080` / `KG_DEVICE_PORT=39300`。

| 配置 | 说明 |
|---|---|
| `--network host` | **必须用 host 网络**：设备直连端口由服务端运行时真实 bind（被占用会自动换端口），端口映射会导致插件连不上 |
| `DATA_DIR` / `-v ...:/data` | 数据持久化（SQLite、favicon 缓存、设备端口记录），**务必挂卷**，否则重建容器会丢数据 |
| `DEVICE_PORT` | 浏览器插件直连 NAS 的端口，默认 39232；设为 `0` 则关闭该通道（只能用网页端） |
| `DEVICE_LISTEN` | 启动时的默认监听范围（用户没在界面改过时生效）：`lan`（默认，仅回环 + 私网 IPv4）/ `all`（全部地址，含公网 IPv6）/ `off`（关闭）。界面里改过之后以 `${DATA_DIR}/device_listen` 为准 |
| `docker.sock` 挂载 | **可选**，见下 |

**想要「容器起来自动出现在导航里」？** 那才需要挂载 `docker.sock`（在 compose 里取消注释）：

```yaml
- /var/run/docker.sock:/var/run/docker.sock:ro
```

> ⚠️ `docker.sock` 等价于宿主 root 权限，只读挂载只是降低误操作风险。
> 不需要自动识别容器的话，**整行删掉**即可，其余功能完全不受影响。
> 部分 NAS 的 socket 路径不是 `/var/run/docker.sock`（如 `/volume1/@docker/docker.sock`），按实际路径改。

### 三、浏览器插件（可选但推荐）

从 `releases/kwinkguide-ext-<版本>-chrome.zip` / `-edge.zip` / `-firefox.zip` 三选一：

- **Chrome / Edge**：解压后 `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」，选解压目录；
- **Firefox**：`about:debugging#/runtime/this-firefox` → 「临时载入附加组件」→ 选目录里的 `manifest.json`
  （长期分发建议上架 AMO，材料见 [`docs/firefox-release.md`](docs/firefox-release.md)）。

### 三、授权连接

**飞牛 fnOS 部署**：插件或网页端打开后点「账号授权登录」，会跳到 NAS 上的授权页；
用**飞牛账号**登录并确认，插件自动拿到设备令牌并连上 NAS。

**独立 Docker 部署**：没有 fnOS 账号体系，走**配对码**机制——

- **网页端**：打开即自动完成自配对（`/api/pair/start` 取码 → `/api/pair` 换令牌），
  **不需要你手动操作**，直接看到自己的导航数据；
- **浏览器插件**：options 页「方式二：配对码」→ 填 NAS 地址与 6 位配对码
  → 配对码在 **Web 端 KwinkGuide → 设置 → 生成配对码** 处获取（10 分钟有效，一次性使用）。

两种授权方式产生的是同一种设备令牌，后续同步行为完全一致。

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
        统一网关 /app/kwinkguide│              │ 设备直连 39232（Bearer，默认仅局域网 IPv4）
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
│   ├── docker/           # compose（fnOS 版 + 独立版）、Dockerfile、.dockerignore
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

### 构建 Docker 镜像（多架构）

```bash
bash scripts/build_docker.sh                      # 本地多架构构建（输出 OCI 归档，不推送）
bash scripts/build_docker.sh --push               # 构建并推送到 Docker Hub
bash scripts/build_docker.sh --push --tag 0.5.46  # 指定版本标签
bash scripts/build_docker.sh --load               # 单架构载入本地 docker（调试用）
```

- **架构**：`linux/amd64` + `linux/arm64`（buildx + QEMU；Go 阶段是交叉编译，不依赖模拟速度）
- **版本标签**：取自 `app/server/version.txt`（与 `manifest` 同源，单一事实来源），额外打 `latest`
- **防误覆盖**：推送前检查远端是否已有同 tag，存在则报错退出（需显式 `--force`）
- **两条发布线互不干扰**：fpk 线（飞牛，宿主仅 x86）与 Docker 线（第三方，多架构）
- **换仓库**：`--image registry.cn-hangzhou.aliyuncs.com/<命名空间>/kwinkguide`
  即可推到任意 registry（阿里云 ACR / 腾讯云 CCR / GitHub CR / Quay 均实测可达）

> 独立部署用的 compose 在 `app/docker/docker-compose.standalone.yaml`，
> 与 fnOS 专用的 `docker-compose.yaml` 分开——后者依赖 fnOS 的 `${TRIM_APPDEST}` /
> `${TRIM_PKGVAR}` 与统一网关，第三方用户拿不到这些变量。

### 🪞 镜像加速器（拉取加速，国内必备）

**加速器只加速「拉取」，不加速「推送」** —— 它代理的是 blob/manifest 下载，
认证仍走 `auth.docker.io`（实测加速器的 `/token` 端点返回 403/404，不代理认证）。

**Windows / Docker Desktop**：

Settings → Docker Engine → 在 JSON 里加 `registry-mirrors` → Apply & Restart：

```json
{
  "registry-mirrors": [
    "https://docker.fnnas.com",
    "https://docker.1ms.run"
  ]
}
```

> 配置文件实际路径是 `%USERPROFILE%\.docker\daemon.json`（Windows 上直接改这个文件也行）。
> 改完必须重启 Docker Desktop 才生效；用 `docker info | grep -A4 "Registry Mirrors"` 验证。

**Linux / NAS**：`/etc/docker/daemon.json` 的 `registry-mirrors` 字段（同上格式）。

**🔴 buildx 构建要单独配**（这是最容易漏的一步）：
`docker-container` driver **不继承** daemon.json 的 `registry-mirrors`
（它跑在独立 buildkit 容器里，只认自己的 `buildkitd.toml`）：

```bash
cat > buildkitd.toml <<'EOF'
[dns]
  nameservers = ["223.5.5.5", "119.29.29.29", "180.76.76.76"]

[registry."docker.io"]
  mirrors = ["docker.fnnas.com", "docker.1ms.run"]
EOF

docker buildx create --name fn-push --driver docker-container --use --config buildkitd.toml
docker buildx use fn-push
```

> 全项目群统一只用这**一个** `docker-container` builder（`fn-push`）：它一份配置里就同时覆盖
> DNS、镜像源与 `--network host` 所需的 entitlement，且本身已能同时构建 `linux/amd64` + `linux/arm64`
> （QEMU 由 Docker Desktop 内置）。**不要按项目或按架构再各建一个。**

不配的话，构建时拉基础镜像会报
`failed to fetch oauth token: Post "https://auth.docker.io/token": Bad Gateway`。
本项目的 `scripts/build_docker.sh` **已自动处理**（自动建带 mirrors 的 builder）。

> ⚠️ **不要在 buildkit 里再套一层代理**：Clash TUN 开启时容器流量已被接管，
> 再配 `worker.proxy` = 双重代理 → 502。

> ⚠️ **国内网络推 Docker Hub 会被阻断（2026-10-21 实测）**：
> `registry-1.docker.io` 与 `auth.docker.io` 的 **TLS 握手被定向重置**
> （同一 IP 下 SNI=registry-1.docker.io 失败、SNI=gitee.com 正常），
> 且 DNS 被污染到 Facebook 的 IPv6 段（连公共 DNS 都查错）。
> **拉取不受影响**（daemon.json 的 registry-mirrors 走加速器），**只有推送受影响**。
> 脚本已内置**推送前连通性预检**：不通会立刻报错并列出可达的替代仓库，
> 不会干等到超时。国内建议直接推阿里云 ACR。

### 测试与守卫

| 脚本 | 作用 |
|---|---|
| `scripts/sync_smoke_test.mjs` | 同步协议冒烟测试（26 项：幂等/冲突/tombstone/游标回滚/设置乐观锁/分享/合并/标签同步与旧端兼容）。需先起本地服务：`node scripts/sync_smoke_test.mjs http://127.0.0.1:8099` |
| `scripts/tags_test.mjs` | 标签契约守卫（9 组）：两端规整规则一致、输入切分、去重/限长/限量、两端均从 `shared/tags.js` 引入、服务端 tags 列与旧库迁移、交互入口存在 |
| `scripts/ui_guards_test.mjs` | 前端静态守卫（24 项）：展示格式化、主题变量、Vue API 导入、模板结构、**下线残留**、**Dock 同源与产物一致性**、**单一实现（格式化 / 分类图标 / 分类动作 / 设置读取只有一个来源）** |
| `scripts/group_ops_test.mjs` | 分类动作单测（5 项）：`shared/group-ops.js` 的新建/重命名/换图标/删除与**重构前的内联写法逐字对比**（保证"内部重构、行为不变"） |
| `scripts/dock_logic_test.mjs` | Dock 共享逻辑单测（18 项）：候选检索、基底保留、参数区间夹取、枚举校验 |
| `scripts/plugin_persist_test.mjs` | 持久化逻辑单测（7 项）：快照构建/截断/合并兜底、设置缓存、卡片缓存 TTL |
| `scripts/e2e_newtab_persist.mjs` | 真实浏览器端到端（32 项）：加载未打包扩展 → 刷新恢复 → 快照兜底 → 主题与卡片断言 → 产出深浅色截图 |
| `scripts/e2e_web_ui.mjs` | Web 端 UI 验收（34 项）：设置中心、Dock 管理（挑条目/检索/外观参数/图标描边）、容器面板 |

> 端到端脚本依赖 Playwright，但它**不是项目依赖**（避免污染仓库）。跑法：
> `PLAYWRIGHT_MODULE=file:///<你的路径>/node_modules/playwright/index.js node scripts/e2e_newtab_persist.mjs`
> 脚本会自动复用本机已缓存的 Chromium。

## 发行版发布（一条命令发三平台）

打包产物（`releases/` 下的 fpk 与浏览器插件 zip）通过**本地一键入口**发布到
GitHub / Gitee / GitCode 三个平台的「发行版」页面，并挂上附件供用户下载。

**开发完成的标志不是「代码写完」，而是「用户能下载到这一版」** —— 所以构建成功后
直接跑一键发布，不必停在「等你发版」。

### 用法

```bash
# 1) 构建（自动递增版本号，产物落在 releases/）
node scripts/build-fpk.js <包目录> --tag      # KwinkGuide 用：bash scripts/build.sh --tag

# 2) 一键发布：提交 → 打 tag → 推 tag 到所有远端 → 发三平台发行版
node scripts/release.mjs --dry-run     # 先预演，确认附件与平台映射
node scripts/release.mjs --yes         # 真发布
```

一键发布会做四件事：

1. **预演**：先跑一次 `--dry-run`，确认附件清单与三平台映射正确（失败即中止，不会发半成品）
2. **提交 + 打 tag**：版本号与 tag 强绑定；已有 tag 则复用，不重复打
3. **推 tag**：推到所有远端
4. **发布 + 幂等**：创建发行版并上传附件；发行版已存在就复用，同名附件跳过不覆盖 —— 重跑安全

### 令牌

令牌存在**用户级目录**（不在项目里，不可能被 git 收进去）：

```
~/.workbuddy/credentials/fpk-release/tokens.enc（Windows DPAPI 加密）
```

```bash
node scripts/release.mjs --set-token gitee <Gitee 令牌>      # 首次配置，配一次 6 个项目通用
node scripts/release.mjs --set-token gitcode <GitCode 令牌>
node scripts/release.mjs --set-token github <GitHub PAT>
node scripts/release.mjs --show-tokens                        # 查看状态（不显示内容）
```

读取优先级：环境变量 > 令牌文件。令牌**绝不写进仓库、文档、提交记录或日志**。

未配置某个平台的令牌时，该平台会被跳过（不影响其余平台），**并且会明确告诉你
「哪几个平台发了、哪几个没发」**。

> **GitCode 注意**：git 用的个人访问令牌与 API 用的 AtomGit 用户访问令牌是**两种凭证**。
> git 层能用不代表 API 能用（API 会 401）。API 令牌请到
> <https://atomgit.com/setting/token-classic> 创建。

### 常用开关

| 开关 | 作用 |
|---|---|
| `--dry-run` | 只预演，不做任何实际改动 |
| `--no-commit` | 不自动提交（自己先提交好） |
| `--no-push` | 不推 tag |
| `--no-publish` | 只提交与推 tag，不发发行版 |
| `--platform gitee` | 只发一个平台 |
| `--tag v1.2.8` | 指定 tag（默认按 manifest 版本推算） |
| `--assets <a,b>` | 手动指定发行版附件（插件单发时只挂插件 zip） |
| `--name <name>` | 自定义发行版标题 |
| `--body <text>` | 自定义发行版说明 |
| `--yes` | 跳过交互确认 |

### 发布后验证

一键发布后会做验证（不是「命令没报错」就算完）：

1. **匿名**读回发行版元数据（不带任何令牌）
2. **匿名**下载每个附件，与仓库正本**比对 sha256**
3. 插件 zip 另看：条目数 / `manifest.json` 在根 / 压缩包完整性
4. **重跑一次**验证幂等（发行版数量不变、附件数不变）

### 附件体积限制

| 平台 | 单附件上限 | 仓库总额 |
|---|---|---|
| GitHub | 2 GiB | 无限制 |
| Gitee | 100 MB（GVP 200 MB） | 1 GB（GVP 20 GB） |

超过上限时脚本会在**发布前**报错，而不是上传到一半才失败。

> 注：飞牛应用中心上架是另一条链路（需人工提交审核），不由本流程覆盖。

### 踩坑与经验

22 条真坑的症状→根因→修法→判据，见项目群根目录的
`发行版发布-踩坑与经验.md`。

## 更新说明

| 版本 | 日期 | 变更要点 |
|---|---|---
| 0.5.66 | 2026-12-23 | **修 bug：同步后当前分类被抢回「全部」。** 现象：在某个分类下编辑条目加标签（或点顶栏「同步」）后，侧栏选中态从当前分类跳到「全部」，页面切回全部页面。根因（实测定位，非猜测）：`loadSettings()` 末尾**无条件**把 `activeGroup` 写成「启动分类」（`ui.startupGroup`，默认 `__all__`），而「手动同步」（`doSync`）与 WebSocket 变更回调（改条目 → 推送 → 服务端广播）都会调它 → 每次都把用户选的分类覆盖掉；插件端 `doSync` 里同一写法，问题一致。修复：把分类选中态的校正规则抽成两端共用的一份 `shared/active-group.js`（`resolveActiveGroup`）——**只有首次加载**才应用「启动分类」，之后同步/刷新/设置重载一律保留用户当前选中的分类；**仅当该分类已被删除**（别的端删了分类并同步过来）才复位「全部」并清掉标签筛选，启动分类指向已删分类时同步复位。原有行为不变：切换分类仍会清标签筛选、侧栏「＋」仍切到新分类、删除分类仍迁走条目。新增 `scripts/active_group_test.mjs`（10 项：首次加载应用启动分类、同步保留选中、「全部」不被拉走、分类被删才复位、脏输入兜底、两端接入静态守卫、`groupInitialized` 只有一处置 true）。同步发布插件 0.4.57。 |
| 0.5.65 | 2026-12-23 | **更正插件版本号**：0.5.64 误用了已经发布过的插件版本号 0.4.55（仓库里存在 `v0.4.55` 插件发行版），本版把插件改为 **0.4.56**，应用与插件重新出包，**功能与 0.5.64 完全相同**（侧栏分类可见滑块、条目多标签 + 分类内标签筛选、⇄ 移动到分类与磁贴拖拽移动），数据格式与同步协议未变。安装 0.5.65 配套插件 0.4.56 即可；0.5.64 的 fpk 与 0.4.55 插件包不再作为最新版本。 |
| 0.5.64 | 2026-12-23 | **双端新功能：标签细化 + 移动到分类 + 侧栏可见滑块**（NAS 网页端与浏览器插件，文案与交互一致）。① 侧栏分类列表超出可视高度时显示可见细滑块（鼠标滚轮、拖动滑块、触控滑动都可用），不再隐藏滚动条；② 导航条目支持多个标签：添加/编辑弹窗新增「标签」输入（逗号分隔，最多 8 个、单个 24 字符，自动去 `#` 与重复），当前分类内出现标签条（`全部` + 各标签），点标签即可在分类内再筛选，磁贴底部显示最多 2 个 `#标签`（其余折叠 `+N`）；③ 磁贴操作新增「⇄ 移动到分类」，弹窗直接选目标分类；也支持把磁贴拖到左侧分类上松手移动。**数据与同步兼容**：`items` 表新增 `tags` 列（JSON 数组文本），旧库启动时自动补列、旧条目读出空标签；增量 `change.item.Tags` 缺省（旧客户端）时服务端**保留已有标签**、显式 `[]` 才清空，避免旧插件一次编辑抹掉标签；`content_hash` 纳入 tags 保证幂等判定不变；标签规整规则收敛到 `shared/tags.js` 单一来源（服务端 `tags.go` 兜底，常量一致性由 `scripts/tags_test.mjs` 冻结）。新增 Go 单测（规整/迁移/旧端保留/新端清空）、协议冒烟扩到 26 项（⑯ 标签同步）；本地真实浏览器已验证磁贴标签、`#工作` 筛选与移动弹窗 ||
| 未发布（工具链） | 2026-12-21 | **buildx builder 收敛为单一 `fn-push`**（此前本机堆了 8 个 `docker-container` builder，全为 0B 缓存、纯属排障遗留）。原因：① 一个 `docker-container` builder 本身就能同时构建 `linux/amd64` + `linux/arm64`（QEMU 由 Docker Desktop 内置，`docker buildx inspect` 的 Platforms 字段已同时列出两者），按项目或按架构分建没有收益；② buildkitd 配置在 create 时固化，"换一种网络策略就再建一个"是 builder 增生的根因。做法：`scripts/build_docker.sh` 默认 builder 改为 `fn-push`，生成的 `buildkitd.toml` **新增 `[dns] nameservers`**（原先只有 mirrors + 可选 worker.proxy，DNS 污染导致的 `auth.docker.io` token 失败无法在 builder 级兜住），可用 `KG_DNS` 覆盖；同时更正 README / `docs/docker-hub-publish.md` 里过期的 `kgmulti` 示例名。本次不改构建产物与镜像内容 |
| 插件 0.4.55 | 2026-12-20 | 扩展图标右键新增「检查更新」：点菜单后申请 `https://gitee.com/*` 可选权限 → 读 Gitee 发行版 → 在扩展内小窗口展示**当前版本 / 最新版本 / 是否已是最新**，并给「打开发行版页面」与「复制地址」两个动作。**版本取自附件名而非 tag**（实测 Gitee `releases/latest` 的 `tag_name` 是应用版本 `v0.5.63`，插件包是它的附件 `kwinkguide-ext-0.4.54-chrome_20261218.zip`；直接比 tag 会把应用版本当成插件新版，每次都误报），插件版本比较规则抽到 `extension/src/shared/update-check.js`，与新标签页右下角胶囊**共用同一份**（原来是 App.vue 内联一份）。网络失败 / 非 2xx / 非 JSON / 超时全部降级为「暂时无法检查更新，可直接去仓库查看」，仍可点、可复制，不卡住也不静默。页面右键菜单不新增条目（只放扩展图标菜单，不塞满页面菜单）。未新增或扩大任何权限声明：`optional_host_permissions` 里本来就有 `https://*/*`，本次申请的是它的子集，安装警告不变。Chrome / Firefox 两端共用 `background.js` / `background-ff.js` 的同一套实现 |
| 0.5.63 | 2026-12-20 | **飞牛应用中心审核整改：默认不再监听公网 IPv6。** ① 根因（实测确认）：设备直连端口用 `net.Listen("tcp", ":"+port)` 绑定，Linux 上 `":"` 是 IPv6 通配 `[::]`（双栈），配合容器 `network_mode: host`，39232 直接对外可达（审核原文即「应用监听公网 IPv6 的 39232/TCP」）；② 整改：设备直连端口新增**监听范围**设置（`设置 → 设备 → 插件直连端口监听范围`），默认「仅本机与局域网」——只绑 `127.0.0.1` + 本机私网 IPv4（10/8、172.16/12、192.168/16），**不创建任何 IPv6 监听、不绑通配地址**；另有「全部地址（含公网 IPv6）」只能由用户主动选择且界面常驻风险提示，以及「关闭设备直连（仅网页端）」；③ 切换即时生效（无需重启容器），模式持久化到 `${DATA_DIR}/device_listen`，`/api/health` 新增 `device_listen` 字段；④ 监听范围只能从 fnOS 统一网关（需鉴权，未带令牌 401）修改，设备直连端口自身无权改——否则等于把开关交给匿名访问者；⑤ **不影响现有访问路径**：NAS 网页端/统一网关（`app.sock`）、局域网插件直连、授权与配对流程全部照常，插件若缓存过 IPv6 地址会按既有三级解析改走局域网 IPv4；⑥ 新增 Go 单测 5 条（默认 lan、lan 不得含通配/IPv6、只有 all 才是通配、off 不监听、部署配置强制关闭）。本机实测 `netstat`：lan 模式仅 `127.0.0.1` 与私网 IPv4、all 模式才出现 `[::]`、off 模式无设备端口而网关仍正常（真机行为按 AGENTS.md 0-C 交客户复验）。插件端本次无改动 |
| 0.5.62 | 2026-12-18 | 接齐项目群本轮的更新检查修法（**版式不变**：版本号仍只在侧栏底部一处，标题旁不放徽章，右下角仍是「源码 + 检查更新」两个按钮）。① 共享胶囊脚本换成项目群统一版：点 × 或点遮罩关闭弹窗后不再残留 document 级键盘监听（原来只有按 Esc 才摘），版本徽章/版本请求加 `cache: 'no-store'` 不再显示升级前的旧版本号，去掉恒为 true 的 `tryOpen` 死分支（带 noopener 时 `window.open` 规范上恒返回 null）；② 后端 `update_check.go` 响应体改为「多读 1 字节判超限」——原来 `LimitReader(512KiB)` 会静默截断，超限响应只表现为「JSON 非法」，现在明确返回「更新源响应过大」；③ 连接/读中断与超时本来由 `http.Client.Timeout`（6 秒，覆盖响应体读取）+ `io.ReadAll` 错误收敛为失败，Go 侧不存在 JS 那种「Promise 永挂」，本次补测试锁定「秒级返回、不挂住」；④ 版本比较的「先 trim 再剥 v」顺序本来正确（`parseVer`/`normalizeTag`），同样补边界测试防止回退；⑤ Go 单测 6 → 9 条（版本比较边界、响应超上限、响应体中途断连）。 |
| 0.5.61 | 2026-12-18 | **内部重构，无任何行为变化**（不改功能、交互、文案、数据格式、接口）。① 消除双端重复实现：`frontend/src/format.js` 与 `extension/src/shared/format.js` 原先是**逐字相同**的两份（连注释都写着"各一份，内容必须一致"），现合并为 `shared/format.js` 单一份，两端组件各自从它 import；② 插件端分类管理动作（新建 / 重命名 / 换图标 / 删除）原先在**新标签页侧栏**与**设置 → 分类页**各写一套（共 8 个函数，逻辑几乎逐字重复），现收敛为 `extension/src/shared/group-ops.js`（数据变换 + "条目迁回默认"），两处共用；UI 反馈（toast / emit / 选中态）仍各留在调用点，交互与文案完全一致；③ 删死代码：今日资讯下线后残留的 `loadNews`（唯一调用 `/api/news` 的客户端实现）、从未被引用的 `syncCursor` / `resetSyncCursor` / `clearProbeCache`、`shared/settings-schema.js` 里无人 import 的 `SETTINGS_KEYS` / `SETTINGS_DEFAULTS` / `metaOf`；④ 修重复请求：插件 `loadSettings()` 每轮多读了一次 `nav.groups`（同一个 key 打两次 `GET /api/settings`），改为复用函数开头已读到的值；⑤ 删无谓计算：Web 端侧栏新建分类时额外算了一次 `pickGroupIcon()` 并随事件传给 App，而 `handleGroupChange` 只取 `name`、图标由 `createGroup` 重新分配——该计算结果被直接丢弃。**跨包无法物理合并的重复不强行合并**：插件 `GROUP_ICONS` 与 Web 端那份必须保持两份（`extension/src/shared/sync.js` 会被原样拷进扩展包、由 MV3 background 以原生 ESM 加载，它 import 仓库根的 `shared/` 在包内解析不到），改为用守卫断言两份内容逐字一致。验证：改前/改后逐项对比全量单测与守卫（`ui_guards` 23→24、`dock_logic` 18、`net_env` 11、`plugin_persist` 7、`auth_guard` 6、`conn_channels` 7、`docker_publish` 6、`test-publish-release` 全通过；`sync_smoke` 25 项在全新库上通过），新增 `scripts/group_ops_test.mjs`（5 项：把重构前的内联写法原样写在断言右侧逐一对比），浏览器 E2E 36 项 + 分类动作 11 项（新建 / 重命名 / 换图标 / 删除 + 条目迁回默认 + 设置页同一套）全通过 |
| 插件 0.4.54 | 2026-12-18 | 与 NAS 应用端 0.5.61 同一轮**内部重构，无行为变化**：分类管理动作收敛到 `shared/group-ops.js`（侧栏与设置「分类」页共用一份，删除分类时条目迁回「默认」的逻辑只有一处）；展示格式化改为与 Web 端共用 `shared/format.js`；删除今日资讯下线后残留的 `loadNews` 实现；每轮设置加载少打一次 `GET /api/settings`（`nav.groups` 不再重复读取）。分类图标预设仍保留两份（打包形态所限：`shared/sync.js` 由 background 以原生 ESM 直接加载，不能跨包 import），改由守卫断言两份逐字一致 |
| 插件 0.4.52 | 2026-12-18 | 新标签页「设置」浮层与 NAS 设置中心对齐，读写**同一份 settings**（改一处两端生效）。标签改为与设置中心同名同序的**常规 / 外观 / 组件 / 搜索**，默认停在「常规」。新增/前移三项此前在浮层里调不到的设置：① **网络环境**（`net.mode`，自动探测 / 内网优先 / 外网优先）前移到「常规」，此前只能在扩展设置页改；② **分类管理**收进「常规」（新建 / 重命名 / 换图标 / 删除），落库仍走 `nav.groups` + `saveGroups`，删除时其下条目迁回「默认」、启动分类指向被删分类时复位「全部」，与侧栏悬停按钮、条目弹窗共用同一份数据与同一条路径，未新增存储或接口；③ **纪念日管理**（增删，`memorials`）收进「组件」，此前只能去扩展设置页改。同时把「启动分类」从「外观」移到「常规」、「天气城市」改为开启天气后才出现，行名 / 说明文案 / 默认值逐项对齐设置中心（城市默认「北京」、网络环境默认「自动」、图标自动获取与 Dock 默认开）。**未同步**并有明确理由：主题模式（是每浏览器 `localStorage` 偏好而非 settings；且 `shared/theme.css` 目前只有 `prefers-color-scheme`，全仓库没有 `[data-theme]` 规则，接入等于假开关）；设备吊销 / 数据归属 / 只读分享 / 书签导入 / 变更历史与回收策略（NAS 侧资源管理，插件是单设备客户端，只能读写当前账号自己的数据）——面板底部保留「前往 NAS 管理 →」，且该入口现在每个标签都可见。应用端（fpk）无改动，本次仅发插件三端包 |
| 0.5.59 | 2026-12-18 | 设置中心「常规」新增**分类管理**区块：一屏内集中「新建分类」（行内输入框，回车即建）、「重命名」、「换图标」、「删除」，不用再在侧栏逐个悬停找按钮；没有分类时给出引导文案。删除分类时其下条目自动迁回「默认」分类（走 `pushUpsert` 同步通道，其他端跟随），若「启动分类」正指向被删分类会一并复位为「全部」，不留指向已删分类的悬空引用。分类数据与落库路径完全复用侧栏那套（`nav.groups` + `saveGroups` + `App.handleGroupChange`），未新增存储或接口、未重写迁移逻辑；设置页只把结果重新读回，侧栏 / 条目编辑弹窗 / 设置页三处展示实时同步。在设置页新建分类不会把侧栏选中项切走（`keepView`），侧栏「＋」与条目弹窗的「＋ 新建分类…」行为不变。插件端本次无改动 |
| 0.5.60 | 2026-12-18 | 设置里的「分类管理」从「常规」里拿出来，**独立成「分类」页**（图标 🗂️，位置紧跟「常规」）：页面标题「分类」、区块「分类列表」，新建/重命名/换图标/删除与迁移逻辑一处未改（删除时其下条目迁回「默认」，启动分类指向被删分类时复位「全部」），侧栏与条目编辑弹窗仍实时同步；`?settings=1&tab=groups` 可直接深链到该页。与插件端同名、同图标、同序（常规 → 分类 → 外观 …）。同步发布插件 0.4.53 |
| 插件 0.4.53 | 2026-12-18 | 与 NAS 应用端 0.5.60 同一处调整：插件设置弹层里的分类管理从「常规」独立为「分类」页（图标 🗂️，紧跟「常规」），页面标题「分类」、区块「分类列表」，文案与 NAS 端逐字一致；功能不变（新建/重命名/换图标/删除，删除迁移条目、启动分类复位），写库仍走 `nav.groups` + `saveGroups` |
| 未发布（工具链） | 2026-12-18 | **发版链路接入镜像推送**：`node scripts/release.mjs` 每次发版在「发三平台发行版」之后同步构建并推送 `kwink/kwinkguide:<版本>` 与 `latest` 的多架构镜像（linux/amd64 + linux/arm64），`--no-docker` 可单独关闭。新增 `scripts/publish-docker.mjs` 只做接线与校验，构建逻辑仍复用 `scripts/build_docker.sh`（未复制、未改 fpk 打包与 compose 的镜像来源，NAS 端依旧是本地 `compose up -d --build` 构建）。令牌只从环境变量（`DOCKERHUB_USER` + `DOCKERHUB_TOKEN`）、用户级令牌文件（`node scripts/release.mjs --set-token dockerhub 用户名:令牌`）或**本机已 `docker login` 的凭据助手**读取（与 kwinkvault / KwinkOffice 同一约定：口令只留在 Docker 凭据助手，脚本只读用户名、不接触口令），登录走 `--password-stdin`，输出统一脱敏，令牌不进仓库 / 文档 / 日志。退出码语义分开：**2 = 没做**（缺令牌或缺 docker，fpk 与发行版照常，明确提示跳过）、**1 = 做了没成**（发版整体按失败结束，不会把「镜像没发」说成全部成功）、**0 = 成功或远端已有同 tag 的幂等跳过**（要覆盖必须显式 `--force`）。新增 `scripts/docker_publish_test.mjs`（6 项断言，无需网络与 docker） |
| 插件 0.4.51 | 2026-12-18 | 按反馈把右键「手动收藏（编辑信息）」从「打开新标签页」改为**当前页之上的独立小窗口**：用 `chrome.windows.create({ type: 'popup', width: 560, height: 720 })` 打开编辑页（实测 `chrome.windows.getCurrent().type === 'popup'`，不是标签页），原标签页保持不动、不新增标签；窗口内直接显示预填好的标题 / 主地址 / 图标 URL，可继续补内网/外网地址与分类；保存成功后 0.7 秒自动关窗，取消 / ✕ / 点遮罩同样关窗。`?add=1&popup=1` 查询串在打开后立即 `replaceState` 清掉，刷新或复开都不会残留；小窗口只做编辑，跳过「检查更新」等后台网络请求。无窗口权限或被策略拦截时自动降级为新标签页，功能不丢失。「一键收藏」保持无弹窗直接落库；保存仍走既有 `save() → localUpsert`，未新增存储或接口；Chrome / Firefox 两端同步。应用端（fpk）无改动，本次仅发插件三端包 |
| 0.5.58 | 2026-12-17 | 双端「添加 / 编辑导航」弹窗里的「＋ 新建分类…」前置到「所属分类」下拉第一项（在「默认」与所有已有分类之前），分类多时不必再翻到列表末尾。同时做了一次同类自查：所有下拉里的固定枚举（启动分类 / 网络环境 / Dock 位置·对齐·描边 / 容器筛选·排序 / 分享有效期 / 自动清理时间）都不存在"末尾才有的入口"，侧栏「＋」固定在滚动区之外始终可见，默认值（新增条目默认落在当前分类、收藏浮层默认「默认」分类、启动分类默认「全部」）均合理；**唯一同类问题**是插件网页内「收藏到 KwinkGuide」浮层的分类下拉原先没有新建入口（要先跑去新标签页建好再回来），已补上同一个「＋ 新建分类…」并同样前置。三处可建分类的入口现在顺序、文案、图标预设完全一致，写库仍只走 `nav.groups` + `saveGroups`。同步发布插件 0.4.50 |
| 插件 0.4.50 | 2026-12-17 | 与 NAS 应用端 0.5.58 同一处调整：「＋ 新建分类…」前置到「所属分类」下拉第一项。另补齐网页内「收藏到 KwinkGuide」浮层的分类下拉：新增同一个「＋ 新建分类…」（同样前置、文案「新分类名称：」），新建经 background 的 `kw-add-group` 消息走 `nav.groups` + `saveGroups`，建完即选中，Chrome 与 Firefox 两套 background 同步实现 |
| 0.5.57 | 2026-12-17 | NAS 应用端的「添加 / 编辑导航」弹窗支持直接新建分类：「所属分类」下拉末尾新增「＋ 新建分类…」，选中即弹出「新分类名称：」（与侧栏分类管理是同一句文案、同一套 emoji 图标预设），建完立即选中，保存时条目直接落到这个新分类。分类数据与创建接口完全复用侧栏已经在用的那套（`nav.groups` + `saveGroups`，双端共用同一份 settings），没有新增存储、接口或同步通道；NAS 端把创建动作收敛为 `App.vue` 的 `createGroup`，侧栏「＋」与弹窗走同一条路径，避免两套分类创建逻辑漂移。同步发布插件 0.4.49 |
| 插件 0.4.49 | 2026-12-17 | 与 NAS 应用端 0.5.57 同一功能、同一文案：新标签页「添加 / 编辑导航」弹窗的「所属分类」下拉新增「＋ 新建分类…」，当场新建、建完即选中，保存时条目落到该新分类。写库仍走 `nav.groups` + `saveGroups`（与侧栏「＋」同一份数据），`createGroup` 收敛在 `newtab/App.vue`，图标预设抽到 `shared/sync.js` 的 `pickGroupIcon` 与侧栏共用 |
| 插件 0.4.48 | 2026-12-17 | 扩展图标右键新增「添加当前网址」子菜单，含两项：①「一键收藏（默认分类）」——直接读取当前标签页标题 / 网址 / 站点图标，走既有 `localUpsert` 写入默认分类（`group_id` 空）并触发同步，无弹窗，收藏后扩展图标角标闪 `✓`（失败为 `!`）；②「手动收藏（编辑信息）」——打开新标签页并自动弹出既有「添加导航」弹窗，预填标题、主地址与图标 URL，可继续补内网/外网地址、图标与分类后保存。保存链路完全复用页面现有 `save() → localUpsert`（含 dirty 标记、快照与同步），未新增任何存储或接口；预填用 `?add=1&title=&url=&icon=` 查询参数，打开后立即用 `replaceState` 清掉，刷新不会重复弹窗。菜单创建改为 `removeAll` 后重建，避免更新时同名 id 报错；Chrome / Firefox 两端实现同步（Firefox 由 `background-ff.js` 打包）。另修发版脚本 `release.mjs`：子进程由 `node` 改为 `process.execPath`，避免 PATH 中没有 node 时「发布发行版」步骤以退出码 null 静默失败。应用端（fpk）无改动，本次仅发插件三端包 |
| 0.5.56 | 2026-12-15 | 双端（NAS 应用端 + 插件端）点击导航条目时按当前网络环境自动选择地址：同时填了内网 / 外网地址的条目，在内网打开内网地址、在外网打开外网地址；只有一个地址的条目不做检测、直接打开（保持原有体验，且不白等探测超时）。判断规则收敛到 `shared/net-env.js` 单一来源（此前两端各自内联一份 `probeUrl` / `pickUrl`，规则一分叉就会出现「NAS 上能打开、插件里打开错的地址」），两端只传 `net.mode`。判环境优先用页面自身主机（http/https 页面若在私网 IP / localhost / `*.local` 上即判定内网，零延迟免探测）；插件新标签页 origin 是 `chrome-extension://`，改为探测条目内网地址能否连上（no-cors，1.5 秒超时，按主机缓存 60 秒）。兜底三条：内外网地址被回填成同一个时按单地址处理；https 页面探测 http 内网地址会被混合内容策略拦掉（测不了 ≠ 不可达），按「判断失败」处理；判断失败一律回落外网地址，绝不出现点了打不开。设置项「网络环境」说明文案同步更新；新增 `scripts/net_env_test.mjs`（11 组断言）与 `ui_guards_test.mjs` 同源守卫（两端不得再出现本地探测实现）。同步发布插件 0.4.47 |
| 插件 0.4.47 | 2026-12-15 | 与 NAS 应用端 0.5.56 同一套内外网自动判断（共用 `shared/net-env.js`，不是各写一份）：点击导航条目时，内外网地址都有则按环境择优，只有一个地址则直接打开，判断失败回落外网地址、绝不点了打不开。插件新标签页 origin 是 `chrome-extension://`，不走「页面自身主机」快路径，改为探测条目内网地址可达性（no-cors，1.5 秒超时，按主机缓存 60 秒）。同步更新设置页「网络环境」说明文案 |
| 0.5.55 | 2026-12-14 | 应用端（NAS 网页端：导航页 + 设置中心 + 条目弹窗 + 容器面板）整套 UI 重做，与插件 0.4.45 同一套 HUD 控制台语言，**只动布局与交互，功能逻辑未改**：① 顶栏改吸顶状态条（品牌眉标 `KWINK · NAV CONSOLE`、同步按钮带 LED、容器/设置次级操作），侧栏改玻璃竖栏并为选中项加左侧指示条；② 主角区改「左读数（60px 等宽时钟 + 导航数/分组数）、右命令条（引擎 + 搜索 + `Ctrl / ⌘ + K` 提示）」双栏，`Ctrl/⌘ + K` 可聚焦搜索，窄屏自动堆叠；③ 导航矩阵新增面板头（当前分组 + 条目数 + 就地「新建导航」）与四角刻度，磁贴改模块卡：站点主机副标题、悬浮扫光与上浮、入场错峰、编辑/删除按钮随悬浮或键盘焦点出现；④ 组件行改两列 HUD 卡片（顶部强调高光、右下刻度、等宽读数），组件被逐个关闭、数量为奇数时也不留空洞；⑤ 设置中心改玻璃竖栏 + 页头 + 分节卡片（每节带英文眉标），条目弹窗与容器面板统一到同一套字段/按钮/状态胶囊规格；⑥ 补粘性顶栏、全局字体栈对齐插件端与 `prefers-reduced-motion` 降级。应用端与插件端的 Dock 样式、控件规格仍共用 `shared/` 下同一份文件，两端观感不漂移。另修发版脚本：`publish-release.mjs` 的 `--skip-tag-push` 此前只解析未接线（传了仍去推 tag，HTTPS 不通时会白等 300 秒），现已真正生效 |
| 插件 0.4.46 | 2026-12-15 | 新标签页右下角胶囊组新增「检查更新」：胶囊上常显当前插件版本与状态（`v当前版本 · 检查更新 / 已最新 / 重试`），有新版本时变为 `v当前版本 → v新版本` 高亮并带呼吸点，点击直接打开发行版页面。判定规则沿用应用端 `update-check`（只比较前三段数字、忽略 v 前缀与后缀、解析失败按无更新处理，避免误报）；差异是插件的 latest 从发行版**附件名** `kwinkguide-ext-<ver>-<target>_<date>.zip` 中取，不会把应用版本（v0.5.x）误当插件新版。数据源为 Gitee 发行版列表、失败时 GitHub 兜底，结果缓存 6 小时（换版本自动失效）；两个源都失败时只把胶囊置为「重试」并提示可到发行版页面手动查看，不打扰使用。应用端（fpk）与同步协议无改动，本次仅发插件三端包 |
| 插件 0.4.45 | 2026-12-14 | 插件新标签页整套 UI 重做（HUD 控制台方向），只动布局与交互、功能逻辑未改：① 补齐全页基线 —— 字体、背景渐变与按钮/输入框重置，修复深色主题下 body 仍是白底、按钮带浏览器默认外观；② 顶栏改为吸顶状态条（品牌 + 同步 LED + 同步时间 + 设置），版本号从页面末尾收回侧栏；③ 时钟与搜索改为「左读数、右命令条」双栏，窄屏自动堆叠；④ 组件区改为 12 列 5/7 拼贴（待办/系统状态窄、笔记/热榜宽），窄屏退化为两列/单列；⑤ 导航矩阵新增面板头（当前分组 + 条目数 + 就地「新建导航」），磁贴改为模块卡：站点主机副标题、悬浮扫光与上浮、编辑/删除按钮，并补 role/tabindex 与键盘操作；⑥ 新增 Ctrl / ⌘ + K 聚焦搜索、搜索框自动聚焦、磁贴入场错峰。应用端（fpk）无改动，本次仅发插件三端包 |
| 插件 0.4.44 | 2026-12-13 | 新标签页右下角新增「源码」胶囊，沿用 NAS 端同款深色玻璃胶囊样式与交互：点击在新标签页打开项目主仓库（Gitee），带 GitHub 图标、悬停提亮与键盘焦点环；窄屏自动收成图标胶囊，避免遮挡内容。应用端无改动，仅发插件三端包 |
| 0.5.54 | 2026-12-13 | NAS 端「添加导航」磁贴前移到所有导航之前；重建 `app/www` 带入新前端资源。同步发布插件 0.4.43：编辑/添加弹窗字段与 NAS 端对齐（所属分类 / 内网地址 / 外网地址），双端保存字段一致 |
| 插件 0.4.43 | 2026-12-13 | 插件「编辑导航 / 添加导航」弹窗字段与 NAS 端对齐：新增「所属分类」「内网地址」「外网地址」，原「地址」字段改名为「主地址」；保存时同时写入 `url / lan_url / wan_url / group_id`，校验改为「标题必填 + 主地址/内网/外网至少填一个」，空的内网/外网自动回填主地址。双端（NAS 应用 + 插件）网格中的「添加导航」磁贴统一移动到所有导航之前 |
| 插件 0.4.42 | 2026-12-13 | 修复 0.4.41 插件 zip 的严重打包缺陷：压缩包内条目分隔符被写成反斜杠（`assets\...` / `icons\icon16.png` / `shared\...`），Chrome/Edge 加载时报 `Could not load icon 'icons/icon16.png' specified in 'icons'` 而无法启用。本版重新打包，条目路径统一为正斜杠，并校验 `manifest.json` 在根、`icons/icon16.png` 等图标与 `assets/`、`shared/` 均可被正常解析 |
| 插件 0.4.41 | 2026-12-13 | 插件新标签页「编辑导航 / 添加导航」弹窗补齐缺失样式：此前 `modal-mask / modal / field / actions` 没有任何定义，标签与输入框是浏览器默认外观；现按设计令牌实现居中遮罩浮层、字段标签与必填标记、42px 输入框及焦点态、主次按钮、入场过渡，并补 `role=dialog` / `aria-label` 与关闭按钮。**仅视觉与交互细节，保存与校验逻辑不变**。发版脚本同步新增 `--assets / --name / --body`，支持插件单发时自定义附件与发行版标题/说明 |
| 0.5.53 | 2026-12-13 | 版本号只保留侧栏底部一处，移除标题旁重复徽章（同一版本号出现两次）；为更新检查补 404 / 超时 / 无版本号三条负向单测 |
| 0.5.52 | 2026-12-12 | 版本徽章与「检查更新」落地：应用标题旁显示版本徽章，右下角散落的「源码」浮动徽标收敛为「源码 / 检查更新」双按钮胶囊——整页内联实现删除，改用项目群共享脚本（`_shared/fn-app-chrome.js` → `frontend/public/`），本应用只保留配置块与徽章挂载点；新增 `GET /api/update-check`（Go + net/http，6 秒超时）由服务端代理 Gitee 发行版，避免前端 CORS 与 CSP 放宽，超时/404/JSON 非法一律转成 `ok:false` 仍返回 200，前端据此提示新版本并引导去飞牛应用中心更新，取不到更新源时同样优雅降级，不白屏不报错 |
| 0.5.51 | 2026-12-09 | releases/ 只保留最新版本：新增 `scripts/prune-releases.mjs`（按应用/插件分组只留最高版本，旧品牌归一，元数据不动），`release.mjs` 发布成功后自动清理（`--no-prune` 可跳过）；清理 releases/ 历史包 166 个，仅留 14 个当前版本包，三平台发行版附件不受影响 |
| 0.5.51 | 2026-12-09 | 移除 CI 发布路线，只保留本地一键发三平台：删除 `.github/workflows/publish-release.yml`（不再需要 Actions 与 Secrets），改由 `node scripts/release.mjs` 一键完成提交 → 打 tag → 推 tag → 发三平台发行版；发布流程与踩坑文档同步更新 |

| 0.5.51 | 2026-12-09 | 发版流程收拢：新增铁律 0-H「开发完直接发三平台」——开发完成的标志是用户能下载到这一版，`node scripts/release.mjs` 一键走完提交 → 打 tag → 推 tag → 发发行版；发布后强制匿名读回 + 下载比对 sha256 + 重跑验幂等；另附《发行版发布-踩坑与经验》22 条真坑文档（项目群根目录） |

| 0.5.51 | 2026-12-09 | 新增本地一键发三平台入口 `scripts/release.mjs`：一条命令完成提交 → 打 tag → 推 tag → 发三平台发行版；令牌存用户级目录（`~/.workbuddy/credentials/fpk-release/tokens.enc（Windows DPAPI 加密）`，项目内不可能被 git 收进去）；自动提交带安全护栏，工作区里「文件被删除」的项不会被顺手提交 |

| 0.5.51 | 2026-12-09 | 发行版自动发布：新增 `scripts/publish-release.mjs` 与 `.github/workflows/publish-release.yml`，推 tag 后由 CI 把 fpk 与插件 zip 发到 GitHub / Gitee / GitCode 三平台「发行版」并挂附件（幂等，不覆盖同名附件） |

| 0.5.51 | 2026-12-09 | 产物落点统一：最终打包产物（fpk / 插件分发 zip / 镜像归档）只落 `releases/`，其余目录不留最终包；构建脚本改为「移动归档 + 清理原处残骸」，落点校验覆盖 zip/tar |
| 0.5.50 | 2026-12-09 | 设备端口禁匿名生成配对码 + 兑换限流（飞牛应用中心审核打回修复） |
| 0.5.46 | 2026-12-03 | 插件端同步修复空态添加入口；三端同时发布（fpk v0.5.46 / 插件 v0.4.40）+ README 徽章 |
| 0.5.44 | 2026-12-01 | 修复分类为空时「添加导航」点击无响应；已推 Docker Hub |
| 0.5.38 | 2026-11-20 | 壁纸预设修复 + 偏好浮层化 + 控件样式与 NAS 端同源（UI 现代化升级） |
| 0.5.34 | 2026-10-25 | 新增 AGENTS.md 与元铁律 0 / 0-B 条款；对外 URL 统一为官网 blog.kwink.cn |

> 完整发版清单见 Git tag（`git tag --sort=-v:refname`）与 `manifest` 的 `changelog` 字段，二者须保持一致。

## 版本与文档

| 组件 | 当前版本 |
|---|---|
| NAS 应用（fpk，飞牛 fnOS） | **0.5.66** |
| 浏览器插件 | **0.4.57**（Chrome / Edge / Firefox 同源） |
| Docker 镜像（第三方 NAS / Linux） | **0.5.66**（linux/amd64 + linux/arm64） |

- 详细设计与开发计划：[`开发说明.md`](开发说明.md)（含架构、Roadmap、历次踩坑与取舍）
- 发布材料：[`docs/`](docs/)
- Firefox 上架步骤：[`docs/firefox-release.md`](docs/firefox-release.md)

## 关于与仓库地址

| 项目 | 用途 | 地址 |
|---|---|---

| 官网 | 项目对外主页 | <https://blog.kwink.cn> |
| Gitee 仓库 | 主远端（`origin`） | <https://gitee.com/cool_fashion_palace_2514978304/kwink-guide> |
| GitCode 仓库 | 镜像远端（`mirror`） | <https://gitcode.com/qq_38832318/kwinkGuide> |

> `manifest` 的 `maintainer_url` / `distributor_url` 统一填官网地址；仓库地址只在本节维护。
> 应用中心上架审核会实际抓取这些地址，留占位符或填不存在的页面一律被拒。

## 已知边界（如实说明）

- **fnOS 应用包仅 x86**：`.fpk` 不提供 arm 版本（宿主限制）。
  👉 **独立 Docker 镜像提供 linux/amd64 + linux/arm64**，arm64 设备用 Docker 形态。
- **独立部署不要直接暴露公网**：数据接口都走 Bearer 令牌（实测未带令牌返回 401），
  但有两个**引导入口是免鉴权**的 —— `/api/pair/start`（发 6 位配对码，10 分钟有效）
  与 `/api/ext/grant/mint`（无 fnOS 登录态时回落单租户）。
  公网部署请放在反向代理后面并加访问控制，或只在内网使用。
- **设备直连端口默认不监听公网 IPv6**（飞牛应用中心 2026-12-20 审核要求）：
  默认只绑 `127.0.0.1` 与本机私网 IPv4（`lan`），局域网插件照常直连；
  确有跨网络直连需求时，到 `设置 → 设备 → 插件直连端口监听范围` 主动改为
  「全部地址（含公网 IPv6）」，界面会常驻风险提示——开启后该端口对外可达，
  请自行确认 NAS 防火墙/端口映射没有把它放出去。也可选「关闭设备直连」，只用网页端。
- **`docker.sock` 等价宿主 root**：只读挂载只是降低误操作风险。
  不需要「容器自动识别」就不要挂。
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
