#!/usr/bin/env bash
# KwinkGuide fpk 构建脚本 —— 仅 amd64 (x86)，自动版本递增 + 版本化归档
# 用法: bash scripts/build.sh   （在仓库根目录或任意位置均可）
#
# 版本纪律（用户 2026-10-15 要求，强制执行）：
#   · 每次打包自动递增 manifest 的 version（patch 位 +1），禁止复用旧版本号
#   · 产物归档 releases/kwinkguide_<版本>_x86_<YYYYMMDD>[_n].fpk，只新增不覆盖
#   · releases/CHECKSUMS.txt 追加 sha256/日期/Git 提交记录，保证可追溯
#   · 根目录不留 fpk（fnpack 的固定名输出只是中间产物，归档后即移走）
#
# 流程：递增版本 → 前端(Vue3) → Go(amd64) → fnpack → 修执行位 → 归档+校验

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

FRONTEND_DIR="$ROOT/frontend"
SERVER_DIR="$ROOT/app/server"
TRANSIENT="$ROOT/kwinkguide.fpk"      # fnpack 固定输出名，仅作中间产物
REL_DIR="$ROOT/releases"
FIX="$ROOT/scripts/fix_fpk.py"

mkdir -p "$REL_DIR"

# ---- 工具链（优先 PATH，回退本机隔离目录） ----
NODE_BIN="$(command -v node || echo /c/Users/kwink/.workbuddy/binaries/node/versions/22.22.2-6/node.exe)"
NPM_BIN="$(command -v npm || echo /c/Users/kwink/.workbuddy/binaries/node/versions/22.22.2-6/npm)"
GO_BIN="$(command -v go || echo /c/Users/kwink/.workbuddy/binaries/go/bin/go)"
FNPACK="$(command -v fnpack || echo /c/Users/kwink/.workbuddy/binaries/fnpack.exe)"
PY="${PYTHON:-$(command -v python3 || command -v python || echo /c/Users/kwink/.workbuddy/binaries/python/versions/3.13.12/python.exe)}"

export PATH="$(dirname "$NODE_BIN"):$PATH"
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export GOSUMDB="${GOSUMDB:-off}"
export GOCACHE="${GOCACHE:-/c/Users/kwink/.workbuddy/binaries/go/cache}"
export TMPDIR="${TMPDIR:-/c/Users/kwink/.workbuddy/binaries/go/tmp}"
export TEMP="$TMPDIR"
export TMP="$TMPDIR"
mkdir -p "$TMPDIR"

# ---- [0/6] 自动版本递增（BUMP=patch|minor|major，默认 patch） ----
CUR="$(sed -n 's/^version[[:space:]]*=[[:space:]]*//p' manifest | head -n1 | tr -d '[:space:]')"
if ! [[ "$CUR" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
  echo "ERROR: manifest version='$CUR' 不符合 x.y.z，拒绝自动递增（请手工修正后再打包）" >&2
  exit 1
fi
MAJ="${BASH_REMATCH[1]}"; MIN="${BASH_REMATCH[2]}"; PAT="${BASH_REMATCH[3]}"
case "${BUMP:-patch}" in
  minor) NEW="$MAJ.$((MIN + 1)).0" ;;
  major) NEW="$((MAJ + 1)).0.0" ;;
  *)     NEW="$MAJ.$MIN.$((PAT + 1))" ;;
esac
# 版本单一事实来源：写入 version.txt（Go //go:embed 编进二进制，/api/health 返回）
printf '%s' "$NEW" > "$SERVER_DIR/version.txt"
# 版本化镜像标签：把版本号烧进 compose 的 image 标签，升级后强制重建镜像
sed -i "s|image: kwinkguide:[0-9][0-9.]*|image: kwinkguide:${NEW}|" "$ROOT/app/docker/docker-compose.yaml"
grep -n "image: kwinkguide:" "$ROOT/app/docker/docker-compose.yaml"
# 防御：即使 manifest 与 releases 脱节，也确保新版本号从未被任何历史包使用过
while compgen -G "$REL_DIR/kwinkguide_${NEW}_x86_*.fpk" >/dev/null; do
  echo "    版本 $NEW 已有历史归档，继续递增"
  NEW="$(bump "$NEW")"
done
sed -i -E "s/^version([[:space:]]*)=([[:space:]]*).*/version\1=\2${NEW}/" manifest
echo "==> [0/6] version: $CUR -> $NEW（manifest 已更新）"

# ---- [1/6] 前端 ----
echo "==> [1/6] build frontend (vue3 -> app/www)"
(
  cd "$FRONTEND_DIR"
  if [ ! -d node_modules ]; then
    echo "    node_modules 缺失，先 npm install（npmmirror）"
    "$NPM_BIN" install --registry=https://registry.npmmirror.com --no-audit --no-fund
  fi
  "$NPM_BIN" run build
)

# ---- [2/6] Go 服务端编译检查（Docker 形态：NAS 安装时由容器内构建，本地编译仅为验证） ----
echo "==> [2/6] compile check (GOOS=linux GOARCH=amd64 -> app/bin, 不入包)"
rm -f "$SERVER_DIR/kwinkguide-server"
( cd "$SERVER_DIR" && GOOS=linux GOARCH=amd64 "$GO_BIN" build -o "$ROOT/app/bin/kwinkguide-server" . )

# ---- [3/6] fnpack 打包（读取 manifest 的 version，打进包内） ----
echo "==> [3/6] fnpack build"
"$FNPACK" build

# ---- [4/6] 修执行位 ----
echo "==> [4/6] fix fpk modes"
"$PY" "$FIX" "$TRANSIENT"

# ---- [5/6] 版本化归档（只新增不覆盖） ----
echo "==> [5/6] archive to releases/"
DATE="$(date +%Y%m%d)"
BASE_NAME="kwinkguide_${NEW}_x86_${DATE}"
OUT_NAME="${BASE_NAME}.fpk"
n=1
while [ -e "$REL_DIR/$OUT_NAME" ]; do
  OUT_NAME="${BASE_NAME}_$n.fpk"
  n=$((n + 1))
done
mv "$TRANSIENT" "$REL_DIR/$OUT_NAME"

# ---- [6/6] 校验与追溯记录 ----
echo "==> [6/6] checksum + trace"
SIZE="$(stat -c %s "$REL_DIR/$OUT_NAME" 2>/dev/null || stat -f %z "$REL_DIR/$OUT_NAME")"
if [ "$SIZE" -lt 20000 ]; then
  echo "ERROR: 产物异常过小($SIZE bytes)，请检查构建日志" >&2
  exit 1
fi
# Docker 形态体积守卫（约 60-70KB）：断言关键成员存在、本地二进制不入包
"$PY" - "$REL_DIR/$OUT_NAME" <<'PYEOF'
import tarfile, io, sys
f = sys.argv[1]
with tarfile.open(f, 'r:gz') as t:
    app = t.extractfile("app.tgz").read()
with tarfile.open(fileobj=io.BytesIO(app), mode='r:gz') as ti:
    names = ti.getnames()
    need = ["docker/docker-compose.yaml", "docker/Dockerfile", "server/main.go", "server/go.mod", "www/index.html"]
    missing = [n for n in need if not any(x.endswith(n) for x in names)]
    assert not missing, f"包内缺关键文件: {missing}"
    assert not any(x.endswith("/kwinkguide-server") for x in names), "本地二进制不应入包（NAS 端构建）"
print(f"    content check OK ({len(names)} members)")
PYEOF
SUM="$(sha256sum "$REL_DIR/$OUT_NAME" | cut -d' ' -f1)"
HEAD="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "${SUM}  ${OUT_NAME}  version=${NEW} date=$(date '+%Y-%m-%d %H:%M:%S') git=${HEAD}" >> "$REL_DIR/CHECKSUMS.txt"

echo "==> done"
echo "    归档: releases/$OUT_NAME ($((SIZE / 1024 / 1024))MB)"
echo "    sha256: $SUM"
echo "    最近归档："
ls -1 "$REL_DIR"/*.fpk | tail -5
