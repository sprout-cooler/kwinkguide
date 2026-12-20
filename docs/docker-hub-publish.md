# Docker Hub 手动上传指南（KwinkGuide）

> 背景：当前网络对 Docker Hub 做了「DNS 污染 + TLS SNI 定向阻断」，
> **拉取走镜像加速器没问题，推送无解**（实测：`registry-1.docker.io` 的 TLS 握手被重置，
> 同一 IP 下 SNI=`gitee.com` 却正常）。所以改成「在本机 Docker Desktop 推送」。

---

## 已接入发版链路（2026-12-18）

`node scripts/release.mjs` 现在把镜像推送做成发版链路的固定一节，位置在「发三平台发行版」之后：

```
node scripts/release.mjs --yes              # 提交 → tag → 推 tag → 发三平台 → 构建并推送镜像
node scripts/release.mjs --yes --no-docker  # 本次不发镜像（其余照旧）
node scripts/publish-docker.mjs --tag 0.5.59 # 只补推镜像（幂等）
node scripts/publish-docker.mjs --dry-run    # 只打印计划，不碰 docker 与网络
```

**只做接线，不做第二套构建**：真正构建/推送仍是 `scripts/build_docker.sh --push`，
`publish-docker.mjs` 负责取令牌、登录、幂等判断、双架构校验。

### 令牌

| 项 | 值 |
|---|---|
| 环境变量 | `DOCKERHUB_USER=用户名` + `DOCKERHUB_TOKEN=dckr_pat_xxx`；或 `DOCKERHUB_TOKEN="用户名:令牌"` |
| 令牌文件 | `node scripts/release.mjs --set-token dockerhub 用户名:令牌` |
| **本机已登录（项目群约定，优先复用）** | 凭据留在 Docker 凭据助手（`docker-credential-desktop`），脚本只读用户名、不读不传口令。与 kwinkvault / KwinkOffice 同一套：`前置：本机已 docker login` |
| 存放位置 | `~/.workbuddy/credentials/fpk-release/tokens.enc`（Windows DPAPI 加密，账号级，不进项目） |
| 日志 | 登录用 `docker login --password-stdin`，令牌不进命令行参数，输出统一替换为 `***` |

### 退出码（必须分清「没做」与「做了没成」）

| 码 | 含义 | 发版链路的处理 |
|---|---|---|
| 0 | 成功，或远端已有同 tag 的**幂等跳过**（要覆盖须显式 `--force`） | 继续，打印镜像地址 |
| 2 | **没做**：缺令牌 / 缺 docker 引擎 / 缺 bash | 打警告「镜像未推送」，**fpk 与发行版不受影响**，整体仍算成功 |
| 1 | **做了没成**：登录失败、构建推送失败、双架构校验不过 | 整体以 1 结束，明确写「仅完成到发行版，镜像未更新」 |

### 当前实测状态（2026-12-18，本机）

**已推送成功**（`docker login` 凭据来自 Docker 凭据助手，用户 `kwink`；CLI 与 buildkit 都走 Clash `http://127.0.0.1:7897`）：

```
docker.io/kwink/kwinkguide:0.5.59  index sha256:75f50f080819ab7fbf081d36fe3a02b50bf2480dd1ce954c2d3644a8f4e18e7c
  ├─ linux/amd64  sha256:46d2f757f69284d7fad3b42e584c861981c50670dca57947438796c324401cfe
  └─ linux/arm64  sha256:ca850084a84d568d3a3ddff50a371f789b53b4b21b73b6a580b80d8c4e254d5b
docker.io/kwink/kwinkguide:latest  与 0.5.59 同 digest（同批构建）
```

校验命令（不构建、不推送，只看远端架构）：

```bash
node scripts/publish-docker.mjs --tag 0.5.59 --verify-only
# ✔ 远端 kwink/kwinkguide:0.5.59 架构齐全：linux/amd64, linux/arm64
```

**网络要点（实测）**：本机直连 `registry-1.docker.io` 是 `http=000`（不通），经 `http://127.0.0.1:7897` 返回 `401`（正常，未带 token）；
所以推送前需要 `HTTP_PROXY/HTTPS_PROXY=http://127.0.0.1:7897`（`build_docker.sh` 会把 `127.0.0.1` 改写成
`host.docker.internal` 填进 buildkitd `[worker.proxy]`，CLI 侧（login/manifest）直接读环境变量）。

**踩坑记录**：Docker 29.x 已移除 `docker manifest inspect --raw`（实测 `unknown flag: --raw`），
用它做推送后校验会把「已成功」误判成「读不回 manifest」；现改用 `docker buildx imagetools inspect` 解析 `Platform:` 行。

---

## 前置：本机 Docker Desktop

已确认本机条件（实测）：

| 项 | 值 | 结论 |
|---|---|---|
| 系统 | Windows 11 专业版 Build 26300 | ✅ 支持 WSL2 |
| 机型 | Dell G15 5530（物理机，非虚拟机） | ✅ |
| CPU 虚拟化固件 | `VirtualizationFirmwareEnabled = True` | ✅ WSL2 可用 |
| 内存 | 63.7 GB | ✅ 多架构构建绰绰有余 |
| Docker Desktop | 安装中 | 配置选 **Per-user installation**（默认 WSL2 后端） |

装完先确认：

```bash
docker version
docker buildx version
```

---

## 方式 A：直接在本机构建并推送（推荐）

本机既然有 Docker，直接构建 + 推送，不必绕 NAS。

### 1. 登录 Docker Hub

```bash
# 交互式输入密码（更安全，不进 shell history）
docker login -u kwink
# 粘贴 Token：dckr_pat_...
```

或用管道（**注意：密码会进 shell history**）：

```bash
echo 'dckr_pat_你的Token' | docker login -u kwink --password-stdin
```

### 2. 构建双架构镜像

```bash
cd E:/Project/FN/KwinkGuide

# 一条命令搞定（脚本会：检查前置 → 创建带镜像源的 builder → 交叉编译 → 推送）
bash scripts/build_docker.sh --push
```

它实际执行的是：

```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --build-arg VERSION=0.5.43 \
  --file app/docker/Dockerfile \
  --tag kwink/kwinkguide:0.5.43 \
  --tag kwink/kwinkguide:latest \
  --push app
```

### 3. 验证

```bash
# 看 manifest 列表（应含 amd64 + arm64）
docker buildx imagetools inspect kwink/kwinkguide:0.5.43

# 看各架构二进制是否正确（关键！manifest 有 arm64 ≠ 镜像里是 arm64 二进制）
docker buildx imagetools inspect --raw kwink/kwinkguide:0.5.43 | head -50
```

浏览器打开 <https://hub.docker.com/r/kwink/kwinkguide/tags> 应能看到两个 tag。

---

## 方式 B：从 NAS 导出，拿到本机推（NAS 构建产物复用）

如果不想在本机重新构建（NAS 上已有构建缓存）：

### 1. 在 NAS 上导出单架构镜像

```bash
# SSH 到 NAS
ssh -i ~/.ssh/id_ed25519_fn_nas root@192.168.31.204

cd /vol2/@appcenter/kwinkguide
docker buildx build --platform linux/amd64 \
  --build-arg VERSION=0.5.43 --build-arg BUILD_DATE=2026-10-21T00:00:00Z \
  -f docker/Dockerfile -t kwinkguide/kwinkguide:0.5.43 --load .

# 导出为 tar
docker save kwinkguide/kwinkguide:0.5.43 | gzip > /vol2/docker/kwinkguide-amd64.tar.gz
```

> ⚠️ **多架构镜像不能用 `docker save` 导出**（它只支持单架构）。
> 所以要分两次导出两个架构，再在本机用 `docker manifest create` 合成 manifest 列表。
> 或者直接用**方式 A**（本机构建，一步到位，推荐）。

### 2. 拉回本机

```bash
scp -i ~/.ssh/id_ed25519_fn_nas root@192.168.31.204:/vol2/docker/kwinkguide-amd64.tar.gz ./
```

### 3. 本机导入并推送

```bash
gunzip -c kwinkguide-amd64.tar.gz | docker load
docker tag kwinkguide/kwinkguide:0.5.43 kwink/kwinkguide:0.5.43
docker push kwink/kwinkguide:0.5.43
```

---

## 常见问题

### Q1：构建报 `dial tcp ...: i/o timeout`（拉基础镜像失败）

**加镜像源**。buildx 的 `docker-container` driver **不继承** `daemon.json` 的
`registry-mirrors`，必须单独配。`scripts/build_docker.sh` 已自动处理，
但如果你手动敲 `docker buildx build`，先建带镜像源的 builder：

```bash
cat > /tmp/buildkitd.toml <<'EOF'
[dns]
  nameservers = ['223.5.5.5', '119.29.29.29', '180.76.76.76']

[registry.'docker.io']
  mirrors = ['docker.fnnas.com', 'docker.1ms.run']
EOF

docker buildx create --name fn-push --driver docker-container --use \
  --config /tmp/buildkitd.toml
docker buildx use fn-push
```

> 项目群统一只用 `fn-push` 一个 builder（DNS + 镜像源写在同一份配置里）。
> 它同时支持 `linux/amd64` 与 `linux/arm64`，**不需要按架构分开建**。

### Q2：推送报 `context deadline exceeded`

网络仍被阻断。检查：

```bash
curl -s -m 10 -o /dev/null -w '%{http_code}\n' https://registry-1.docker.io/v2/
# 期望 401（正常未认证）；返回 000/超时 = 仍被阻断
```

此时改推**可达的替代仓库**（实测均通，401 = 协议正常）：

| registry | 需要什么 |
|---|---|
| 阿里云 ACR `registry.cn-hangzhou.aliyuncs.com` | 阿里云账号（命名空间 + 访问密码） |
| 腾讯云 CCR `ccr.ccs.tencentyun.com` | 腾讯云账号 |
| GitHub CR `ghcr.io` | GitHub PAT（`packages: write`） |
| Quay `quay.io` | Quay 账号 |

```bash
bash scripts/build_docker.sh --push \
  --image registry.cn-hangzhou.aliyuncs.com/<命名空间>/kwinkguide
```

### Q3：`manifest list 里有 arm64，但 arm64 设备上跑不了

**必须解包核对 ELF 头**（这个坑本项目真踩过）：

```bash
docker create --name tmpkw kwink/kwinkguide:0.5.43
docker cp tmpkw:/app/kwinkguide-server ./kgsrv
docker rm tmpkw
od -An -tx1 -N20 ./kgsrv | head -1
# 第 19-20 字节（e_machine）：
#   3e 00 → x86-64
#   b7 00 → AArch64
```

> 根因：`ARG TARGETARCH=amd64` 的默认值会覆盖 buildx 注入值，
> 必须写成不带默认值的 `ARG TARGETARCH`。仓库里已修 + 有守卫拦。

### Q4：推送完还要做什么

1. 在 Docker Hub 页面补 **Description / README**（可从 `README.md` 摘一段）；
2. 在 `releases/` 记录镜像 digest 与平台列表，随发版提交进 Git（项目纪律：版本化产物同步留档）；
3. 把 compose 里的镜像地址确认是 `kwink/kwinkguide:latest`（已同步）。

---

## 附：两个形态的关系（不影响原有开发）

| | fnOS 应用包（.fpk） | 独立 Docker 镜像 |
|---|---|---|
| 面向用户 | 飞牛 fnOS 用户 | 第三方 NAS / 普通 Linux / 云主机 |
| 入口 | fnOS 应用中心 | `docker compose up -d` |
| 访问通道 | 统一网关（Unix Socket）+ 设备直连 | 纯 TCP（`:8080`）+ 设备直连 |
| 数据目录 | `${TRIM_PKGVAR}`（fnOS 托管） | 具名卷 `kgdata` |
| 架构 | 仅 x86（宿主限制） | amd64 + arm64 |
| 授权 | fnOS 账号网页授权 | 配对码 |

**共用的部分（改任何一处，两边同时生效）**：

- `app/server/*.go`（19 个文件，Go + Gin + SQLite 单二进制）
- `app/www/`（前端构建产物）
- `app/docker/Dockerfile`（同一个 Dockerfile）
- `shared/*.js` / `shared/*.css`（Dock 逻辑、主题、控件样式）
- `extension/`（浏览器插件，**与部署形态无关**，装一次到处用）

**各自独立的只有编排文件**：

- `app/docker/docker-compose.yaml`（fnOS 专用：网关 + `${TRIM_*}` + 版本化 image 标签）
- `app/docker/docker-compose.standalone.yaml`（独立专用：纯 TCP + 具名卷）

服务端本来就是双形态设计（`app/server/main.go` 有 `SOCKET_PATH` 就走网关、
没有就降级 TCP），所以**独立形态没有为第三方改任何业务代码**。

> 唯一的差异点：`fnOS` 版靠 `cmd/main` 的 `compose up -d --build` 触发重建，
> 独立版靠 `docker compose pull && up -d`。两条线互不干扰。
