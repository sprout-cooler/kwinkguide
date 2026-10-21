#!/usr/bin/env bash
# KwinkGuide Docker 镜像构建（多架构） —— 发布到 Docker Hub
#
# 用法:
#   bash scripts/build_docker.sh                      # 本地多架构构建（不推送）
#   bash scripts/build_docker.sh --push               # 构建并推送到 Docker Hub
#   bash scripts/build_docker.sh --push --tag 0.5.43  # 指定版本标签
#   bash scripts/build_docker.sh --platforms linux/amd64,linux/arm64
#   bash scripts/build_docker.sh --load               # 单架构载入本地 docker（调试用）
#
# 与 fpk 发布（scripts/build.sh）是**两条独立发布线**，互不干扰：
#   · fpk   → 飞牛 fnOS 应用中心（宿主仅 x86，compose 带统一网关）
#   · Docker Hub → 第三方 NAS / 普通 Linux（多架构，无网关）
#
# 关键设计：
#   · 多架构用 **buildx**（QEMU 模拟执行 arm64 的 alpine 阶段）；
#     Go 编译阶段是交叉编译（纯 Go sqlite，CGO_ENABLED=0），不依赖 QEMU 速度。
#   · 版本标签来自 app/server/version.txt（与 manifest 同源，单一事实来源），
#     额外打 `latest` 便于 `docker compose pull`。
#   · 标签只新增不覆盖语义由 Docker Hub 自身保证（同 tag 会被覆盖，
#     所以脚本在推送前会检查远端是否已存在同 tag，除非显式 --force）。

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

IMAGE="${KG_IMAGE:-kwinkguide/kwinkguide}"
PLATFORMS="linux/amd64,linux/arm64"
PUSH=0
LOAD=0
FORCE=0
TAG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --push)      PUSH=1 ;;
    --load)      LOAD=1 ;;
    --force)     FORCE=1 ;;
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
BUILDER="${KG_BUILDER:-kwinkguide-multiarch}"

# 🔴 关键：docker-container driver **不继承 daemon.json 的 registry-mirrors**。
#    国内网络直连 registry-1.docker.io 会 i/o timeout（实测 NAS 上：
#    "dial tcp 69.171.227.37:443: i/o timeout"），表现为"构建卡住不动"。
#    解决：给 builder 单独写一份 buildkitd.toml 配 mirrors。
#    镜像源可通过 KG_MIRRORS 覆盖（逗号分隔）。
MIRRORS="${KG_MIRRORS-docker.fnnas.com,docker.1ms.run}"
BUILDKITD="${TMPDIR:-/tmp}/kg-buildkitd.toml"
{
  echo "[registry.'docker.io']"
  echo "  mirrors = [$(echo "$MIRRORS" | sed "s/,/', '/g; s/^/'/; s/$/'/")]"
} > "$BUILDKITD"

if ! "$DOCKER" buildx inspect "$BUILDER" >/dev/null 2>&1; then
  echo "==> 创建 buildx builder: $BUILDER（镜像源: $MIRRORS）"
  "$DOCKER" buildx create --name "$BUILDER" --driver docker-container --use --config "$BUILDKITD"
else
  "$DOCKER" buildx use "$BUILDER"
  echo "==> 复用 builder: $BUILDER"
fi
"$DOCKER" buildx inspect --bootstrap >/dev/null 2>&1 || true
rm -f "$BUILDKITD"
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
