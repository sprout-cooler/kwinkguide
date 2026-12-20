#!/usr/bin/env bash
# KwinkGuide Docker 镜像构建（多架构） —— 发布到 Docker Hub
#
# 用法:
#   bash scripts/build_docker.sh                      # 本地多架构构建（不推送）
#   bash scripts/build_docker.sh --push               # 构建并推送到 Docker Hub
#   bash scripts/build_docker.sh --push --tag 0.5.43  # 指定版本标签
#   bash scripts/build_docker.sh --platforms linux/amd64,linux/arm64
#   bash scripts/build_docker.sh --load               # 单架构载入本地 docker（调试用）
#   bash scripts/build_docker.sh --push --keep-intermediate  # 推送后保留本机 :<标签>-<arch> 中间镜像
#
# 与 fpk 发布（scripts/build.sh）是**两条独立发布线**，互不干扰：
#   · fpk   → 飞牛 fnOS 应用中心（宿主仅 x86，compose 带统一网关）
#   · Docker Hub → 第三方 NAS / 普通 Linux（多架构，无网关）
#
# 关键设计：
#   · 多架构用 **buildx**；Go 编译阶段是**交叉编译**（纯 Go sqlite，CGO_ENABLED=0），
#     只有运行阶段的 alpine 需要 QEMU → 避免 arm64 编译靠模拟（实测 >20 分钟未完成）。
#   · 版本标签来自 app/server/version.txt（与 manifest 同源，单一事实来源），
#     额外打 `latest` 便于 `docker compose pull`。
#   · 标签只新增不覆盖语义由 Docker Hub 自身保证（同 tag 会被覆盖，
#     所以脚本在推送前会检查远端是否已存在同 tag，除非显式 --force）。
#
# 🔴 builder 纪律（2026-12-21 定稿，项目群统一，见 FN/AGENTS.md 铁律 0-K）：
#   · 本机只保留**一个** docker-container builder：`fn-push`（current），
#     同时支持 linux/amd64 + linux/arm64（QEMU）。**不要再按项目或架构新建 builder**，
#     BUILDER 默认值就是 fn-push（KG_BUILDER 可覆盖）。
#   · 它的 buildkitd.toml 内含 [dns] nameservers 与 [registry.'docker.io'] mirrors；
#     该配置在 `buildx create` 时**固化** —— 改配置只能 `buildx rm fn-push` 后按新配置重建。
#   · 构建必须带 --network host（apt/npm 类构建不加会因容器网络差失败 exit 100）；
#     本脚本的 buildx 调用统一走 --network host。
#   · 合并 index 且远端回读验证通过后，删除本机 :<标签>-amd64 / :<标签>-arm64 中间镜像
#     （这两个曾把 Docker 数据盘顶到 89.83GB，压缩后降到 17.30GB）；远端分架构 tag 保留。
#     `--keep-intermediate` 可跳过清理。
#
# 🔴 代理三条通路（2026-10-22 Windows + Clash Verge 实测，务必分清）：
#   ① CLI（docker login / push）→ 读 HTTP_PROXY/HTTPS_PROXY 环境变量 ✅
#   ② Docker 引擎拉镜像 → Docker Desktop 有**独立**代理设置
#      （Settings → Resources → Proxies），不读终端环境变量
#   ③ buildkit 容器拉镜像 → 只认 buildkitd.toml 的 [worker.proxy]，
#      不继承宿主环境变量；且**与 Clash TUN 会打架**（TUN 开时再配代理 = 双代理 502）
#   典型症状对照：
#     "context deadline exceeded"  → 通路 ① 没挂代理
#     "Bad Gateway"                → 通路 ②/③ 代理不通，或 ③ 配了双代理
#     "failed to fetch oauth token" → 同上（拉取阶段拿不到 token）

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

IMAGE="${KG_IMAGE:-kwink/kwinkguide}"
PLATFORMS="linux/amd64,linux/arm64"
PUSH=0
LOAD=0
FORCE=0
KEEP_INTERMEDIATE=0
TAG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --push)      PUSH=1 ;;
    --load)      LOAD=1 ;;
    --force)     FORCE=1 ;;
    --keep-intermediate) KEEP_INTERMEDIATE=1 ;;
    --tag)       TAG="${2:-}"; shift ;;
    --image)     IMAGE="${2:-}"; shift ;;
    --platforms) PLATFORMS="${2:-}"; shift ;;
    -h|--help)   sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "未知参数：$1（--help 看用法）" >&2; exit 1 ;;
  esac
  shift
done

DOCKER="${DOCKER:-$(command -v docker || true)}"
if [ -z "$DOCKER" ]; then
  echo "ERROR: 找不到 docker 可执行文件（Docker Desktop 或 docker-ce）" >&2
  exit 1
fi

if ! "$DOCKER" info >/dev/null 2>&1; then
  echo "ERROR: docker 守护进程不可用（Docker Desktop 未启动？）" >&2
  exit 1
fi

# ---- 版本标签：与 manifest / version.txt 同源 ----
if [ -z "$TAG" ]; then
  TAG="$(tr -d '[:space:]' < app/server/version.txt)"
fi
if ! [[ "$TAG" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: 版本标签 '$TAG' 不符合 x.y.z（来源 app/server/version.txt）" >&2
  exit 1
fi

# ---- 前端产物必须是最新的（镜像里 COPY www，产物旧了就是旧界面）----
if [ ! -f app/www/index.html ]; then
  echo "ERROR: app/www/index.html 不存在，先跑 npm run build（frontend/）" >&2
  exit 1
fi

# ---- buildx builder 准备 ----
if ! "$DOCKER" buildx version >/dev/null 2>&1; then
  echo "ERROR: docker buildx 不可用（Docker Desktop 自带；Linux 需 docker-buildx-plugin）" >&2
  exit 1
fi
# 全项目群统一使用同一个 builder（见 FN/AGENTS.md 铁律 0-K）：
#   · 一个 docker-container builder 就能同时构建 linux/amd64 + linux/arm64（QEMU 由 Docker Desktop 内置）
#   · 统一后不再按"每个项目/每种网络策略"各建一个，避免配置分散与重复占用
BUILDER="${KG_BUILDER:-fn-push}"

# 🔴 关键 1：docker-container driver **不继承 daemon.json 的 registry-mirrors**
#    （它跑在独立 buildkit 容器里，只认自己的 buildkitd.toml）。
#    → 加速器必须配在 **builder 级**，这是 buildx 构建能否成功的关键。
#    实测（2026-10-23，Windows + Docker Desktop）：
#      不配 mirrors → `failed to fetch oauth token: Post "https://auth.docker.io/token": Bad Gateway`
#                     （注意：同一台机器上 `docker pull` 是通的，走的是 Docker Desktop
#                      内部代理 http.docker.internal:3128；buildkit 不走那条路）
#      配了 mirrors → 双架构构建全部 DONE，无 ERROR ✅
#    镜像源可通过 KG_MIRRORS 覆盖（逗号分隔）；设 KG_MIRRORS= 即禁用加速器。
MIRRORS="${KG_MIRRORS-docker.fnnas.com,docker.1ms.run}"

# 🔴 关键 2：**代理**（不是 buildx 的主解法，主解法是上面的 mirrors）
#   · CLI（docker login / push）→ 读 HTTP_PROXY/HTTPS_PROXY 环境变量 ✅
#   · buildkit 容器 → **不继承宿主环境变量**，需在 buildkitd.toml 写 [worker.proxy]
#   · 代理地址可用 KG_PROXY 覆盖；自动探测顺序：
#     ① KG_PROXY 显式指定 ② 宿主 HTTP_PROXY/HTTPS_PROXY ③ 不配代理
#
# 🔴🔴 **Clash TUN 模式下的双代理坑（2026-10-22 实测）**：
#   Clash Verge 的 `tun.enable: true` 时，**容器流量已被 TUN 接管**，
#   此时 buildkit 再配 worker.proxy = 双重代理 → 502 Bad Gateway。
#   反过来 `tun.enable: false` 时容器**不经过** Clash，容器内直连反而能通。
#   → **TUN 开着就别配 worker.proxy**（KG_PROXY= 显式置空）。
#   → 判据：`curl -s -x http://127.0.0.1:7897 https://api.ipify.org` 对比直连 IP，
#     相同 → TUN 已接管 → 不要配代理。
#
# 🔴 **修正一处此前的错误方向（2026-10-23）**：
#   之前把「给 buildkit 配 worker.proxy」当成本机构建失败的主解法 → 方向错了。
#   本机 `docker pull` 一直通（走 Docker Desktop 内部代理 http.docker.internal:3128），
#   只有 buildx 挂 → 根因是 buildkit **不继承 registry-mirrors**，
#   **正解是 mirrors（关键 1），不是 proxy**。配 mirrors 后本机双架构构建实测通过。
#   加速器还**不代理认证**（实测 /token 端点 403/404）→ 推送无法靠加速器绕过阻断。
PROXY="${KG_PROXY:-${HTTPS_PROXY:-${HTTP_PROXY:-}}}"
# 容器内不能写 127.0.0.1（那是容器自己），要换成 host.docker.internal
PROXY_IN_CTR="${PROXY/127.0.0.1/host.docker.internal}"
PROXY_IN_CTR="${PROXY_IN_CTR/localhost/host.docker.internal}"
[ -n "$PROXY" ] && [ "$PROXY_IN_CTR" = "$PROXY" ] && [ "$PROXY" != "http://host.docker.internal:7897" ] \
  && PROXY_IN_CTR="http://host.docker.internal:${PROXY##*:}"

# 临时配置文件路径：
#   ⚠️ Windows 的 TMPDIR 常是 "C:\Users\...\Temp"（带盘符），拼成 "/tmp" 风格
#      在 Git Bash 下会变成混合路径，某些工具会报 "embedded drive prefix" 类错误。
#      这里统一用相对路径（放在仓库根的 .tmp-docker/ 下），跨平台都安全。
BUILDER_TMP_DIR="$ROOT/.tmp-docker"
mkdir -p "$BUILDER_TMP_DIR"
BUILDKITD="$BUILDER_TMP_DIR/buildkitd.toml"
# 🔴 关键 3：DNS（2026-12-21 定稿）
#   buildkit 容器的 DNS 不跟随宿主；国内网络下解析常被污染到无效 IPv6 段
#   （实测形态：dial tcp [2a03:2880:...]:443 死等 / auth.docker.io 取 token 失败）。
#   在 builder 级固定三个国内公共 DNS，与 mirrors 一起构成"单一 builder"的完整网络配置。
#   地址可用 KG_DNS 覆盖（逗号分隔）。
DNS_SERVERS="${KG_DNS-223.5.5.5,119.29.29.29,180.76.76.76}"
{
  if [ -n "$DNS_SERVERS" ]; then
    echo "[dns]"
    echo "  nameservers = [$(echo "$DNS_SERVERS" | sed "s/,/', '/g; s/^/'/; s/$/'/")]"
  fi
  if [ -n "$MIRRORS" ]; then
    echo "[registry.'docker.io']"
    echo "  mirrors = [$(echo "$MIRRORS" | sed "s/,/', '/g; s/^/'/; s/$/'/")]"
  fi
  if [ -n "$PROXY_IN_CTR" ]; then
    echo "[worker.proxy]"
    echo "  http  = \"$PROXY_IN_CTR\""
    echo "  https = \"$PROXY_IN_CTR\""
    echo "  no_proxy = \"localhost,127.0.0.1,::1,*.local\""
  fi
} > "$BUILDKITD"

if ! "$DOCKER" buildx inspect "$BUILDER" >/dev/null 2>&1; then
  echo "==> 创建 buildx builder: $BUILDER"
  [ -n "$MIRRORS" ] && echo "    镜像源: $MIRRORS"
  [ -n "$PROXY_IN_CTR" ] && echo "    代理:   $PROXY_IN_CTR（buildkit 容器内）"
  "$DOCKER" buildx create --name "$BUILDER" --driver docker-container --use --config "$BUILDKITD"
else
  "$DOCKER" buildx use "$BUILDER"
  echo "==> 复用 builder: $BUILDER"
  # 已有 builder 的配置是**创建时固化**的 → 代理/镜像源变了必须重建。
  # ⚠️ 不能用 `grep -q "$PROXY_IN_CTR"`：当 PROXY_IN_CTR 为空时，
  #    grep 的空模式恒匹配 → 永远判定"一致" → 旧的代理配置永远清不掉。
  #    正确做法：把"期望的代理串"与"容器内实际配置"都比对（实际配置为空时也要能判不等）。
  WANT_PROXY="${PROXY_IN_CTR}"
  GOT_PROXY="$("$DOCKER" buildx inspect "$BUILDER" --bootstrap 2>/dev/null \
    | sed -n 's/.*https = .\(http[^'"'"']*\).*/\1/p' | head -n1)"
  if [ "$WANT_PROXY" != "$GOT_PROXY" ]; then
    echo "    代理配置不一致（现: ${GOT_PROXY:-无} → 期望: ${WANT_PROXY:-无}）→ 重建 builder"
    "$DOCKER" buildx rm "$BUILDER" >/dev/null 2>&1 || true
    "$DOCKER" buildx create --name "$BUILDER" --driver docker-container --use --config "$BUILDKITD"
  fi
fi
"$DOCKER" buildx inspect --bootstrap >/dev/null 2>&1 || true
rm -f "$BUILDKITD" 2>/dev/null || true
# QEMU 模拟：只有**运行阶段**的基础镜像（alpine）需要在目标架构下执行 shell 命令时用得上。
# Go 编译阶段已改为交叉编译（Dockerfile 用 TARGETARCH），不依赖 QEMU 速度。
"$DOCKER" run --privileged --rm tonistiigi/binfmt --install arm64,arm 2>/dev/null \
  || echo "    （binfmt 已是最新或无权限，忽略）"

TAGS="$IMAGE:$TAG"
if [ "$TAG" != "latest" ]; then
  TAGS="$TAGS $IMAGE:latest"
fi

echo "==> 镜像: $TAGS"
echo "==> 架构: $PLATFORMS"

# ---- 🔴 推送前连通性预检（必须在 push 之前做）----
# 真实事故（2026-10-21）：国内网络下 registry-1.docker.io 走不通，
#   症状是 docker login 直接 "context deadline exceeded"，
#   而 buildx 的拉取走镜像加速器是通的 → 极易误判成"构建慢"而干等几十分钟。
#   ⚠️ 阻断形态实测是 **SNI 定向阻断**：同一 IP 下
#      SNI=registry-1.docker.io → TLS 握手被重置（no peer certificate）
#      SNI=gitee.com / cloudflare.com → 握手正常
#   所以必须单独探测 Docker Hub 的 API 端点，不能只看 TCP 能不能连。
if [ "$PUSH" = "1" ]; then
  # 从镜像地址推导 registry 主机（没有显式主机就是 Docker Hub）
  REG_HOST="$(printf '%s' "$IMAGE" | awk -F/ '{if (NF>=2 && $1 ~ /[.:]/ || $1 ~ /^(localhost|registry)/) print $1; else print "registry-1.docker.io"}')"
  case "$IMAGE" in
    */*) : ;;
  esac
  echo "==> 预检 $REG_HOST 连通性"
  HUB_OK=0
  # 🔴 **必须在容器内测**：buildkit 跑在容器里，宿主 curl 通 ≠ 容器通。
  #    实测（2026-10-22，Clash TUN 关）：宿主 curl 经代理 200，
  #    但容器内经 host.docker.internal:7897 → 502（双代理）。
  #    反过来（TUN 开）容器内直连反而通。
  #    判据用「有没有收到 HTTP 响应」而不是 wget 退出码：
  #    wget 遇 401 返回 exit=1（HTTP 错误）、连不上返回 4（网络失败），
  #    两者都非 0 → 只能看有没有 "HTTP/" 响应行。
  if "$DOCKER" run --rm alpine:3.20 sh -c \
       "wget -S -T 12 -O /dev/null https://$REG_HOST/v2/ 2>&1 | grep -q 'HTTP/'" >/dev/null 2>&1; then
    HUB_OK=1
    echo "    容器内连通正常"
  else
    # 退化：宿主测（只作为参考信息，不据此判定失败）
    if command -v curl >/dev/null 2>&1; then
      if curl -s -m 10 -o /dev/null "https://$REG_HOST/v2/" 2>/dev/null; then
        echo "    宿主可达但容器内不可达 → 构建会失败" >&2
        echo "    （Clash TUN 开启时：buildkit 别再配 worker.proxy，容器流量已被 TUN 接管）" >&2
      else
        echo "    宿主与容器内均不可达" >&2
      fi
    fi
  fi
  if [ "$HUB_OK" = "0" ]; then
    echo "ERROR: 容器内无法连接 $REG_HOST，无法完成构建/推送。" >&2
    echo "       实测形态（2026-10-21）：国内网络对 registry-1.docker.io 是 **SNI 定向阻断**" >&2
    echo "       —— 同一 IP 下 SNI=registry-1.docker.io 握手被重置，SNI=gitee.com 正常；" >&2
    echo "       DNS 还被污染到 Facebook 的 IPv6 段（face:b00c），连公共 DNS 查出来都是错的。" >&2
    echo "       拉取不受影响（daemon.json 的 registry-mirrors 走加速器），只有推送受影响。" >&2
    echo "       可行替代（实测均可达，HTTP 401 = 协议正常）：" >&2
    echo "         · 阿里云 ACR  registry.cn-hangzhou.aliyuncs.com/<命名空间>/<仓库>" >&2
    echo "         · 腾讯云 CCR  ccr.ccs.tencentyun.com/<命名空间>/<仓库>" >&2
    echo "         · GitHub CR  ghcr.io/<用户名>/<仓库>" >&2
    echo "         · Quay       quay.io/<用户名>/<仓库>" >&2
    echo "       用 --image 指定完整地址即可（脚本已支持），例如：" >&2
    echo "         bash scripts/build_docker.sh --push --image registry.cn-hangzhou.aliyuncs.com/<你的命名空间>/kwinkguide" >&2
    exit 1
  fi
fi

# ---- 同标签已存在检查（避免误覆盖已发布版本）----
if [ "$PUSH" = "1" ] && [ "$FORCE" != "1" ]; then
  if "$DOCKER" manifest inspect "$IMAGE:$TAG" >/dev/null 2>&1; then
    echo "ERROR: 远端已存在 $IMAGE:$TAG。要覆盖请显式加 --force（版本号本应只增不减）" >&2
    exit 1
  fi
fi

# ---- 构建 ----
OUT_ARGS=(--platform "$PLATFORMS" --tag "$IMAGE:$TAG")
if [ "$TAG" != "latest" ]; then
  OUT_ARGS+=(--tag "$IMAGE:latest")
fi
if [ "$PUSH" = "1" ]; then
  OUT_ARGS+=(--push)
elif [ "$LOAD" = "1" ]; then
  # 多架构无法 --load 到本地 docker（只支持单架构），自动收敛为 amd64
  echo "    --load 只支持单架构，收敛为 linux/amd64"
  OUT_ARGS=(--platform "linux/amd64" --tag "$IMAGE:$TAG" --load)
else
  OUT_ARGS+=(--output "type=oci,dest=$ROOT/releases/kwinkguide-$TAG.oci.tar")
  echo "    未指定 --push/--load，输出 OCI 归档：releases/kwinkguide-$TAG.oci.tar"
fi

"$DOCKER" buildx build \
  --network host \
  --file app/docker/Dockerfile \
  --build-arg "VERSION=$TAG" \
  --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  "${OUT_ARGS[@]}" \
  app

echo "==> done"
if [ "$PUSH" = "1" ]; then
  echo "    已推送：$TAGS"
  echo "    拉取：docker pull $IMAGE:$TAG"
  echo "    部署：docker compose -f app/docker/docker-compose.standalone.yaml up -d"
else
  echo "    本地构建完成（未推送）"
fi

# ---- 清理本机分架构中间镜像（必须在推送 + 远端回读之后）----
#   · 本脚本 --push 是 buildx 直接推送，正常情况下**不会**在本机留下 :<标签>-amd64 / :<标签>-arm64；
#     这里清的是用「分架构 --load 构建」（FN/AGENTS.md 铁律 0-K）留下的同名中间镜像。
#   · 先回读远端 manifest，读得回架构列表才动本机镜像；
#   · 镜像不存在直接跳过，**不因不存在而报错退出**；
#   · 只删本机，远端分架构 tag 一律保留；--keep-intermediate 可跳过。
if [ "$PUSH" = "1" ] && [ "$KEEP_INTERMEDIATE" != "1" ]; then
  echo "==> 清理本地中间镜像（远端回读验证之后）"
  REMOTE_PLATS="$("$DOCKER" buildx imagetools inspect "$IMAGE:$TAG" 2>/dev/null \
    | grep -o 'Platform: *linux/[a-z0-9]*' | sed 's#.*linux/##' | sort -u | tr '\n' ' ' || true)"
  if [ -z "$REMOTE_PLATS" ]; then
    echo "    ⚠️ 读不回远端 $IMAGE:$TAG 的 manifest → 本次跳过清理" >&2
    echo "       先跑：node scripts/publish-docker.mjs --tag $TAG --verify-only" >&2
  else
    echo "    远端 $IMAGE:$TAG 架构：$REMOTE_PLATS"
    for arch in amd64 arm64; do
      REF="$IMAGE:$TAG-$arch"
      case " $REMOTE_PLATS " in
        *" $arch "*) ;;
        *) echo "    跳过 $REF（远端未确认该架构）"; continue ;;
      esac
      if "$DOCKER" image inspect "$REF" >/dev/null 2>&1; then
        if "$DOCKER" rmi "$REF" >/dev/null 2>&1; then
          echo "    已删除本地：$REF"
        else
          echo "    ⚠️ 删除失败（不中断，稍后手工 docker rmi）：$REF" >&2
        fi
      else
        echo "    跳过（本机无此镜像）：$REF"
      fi
    done
  fi
fi
