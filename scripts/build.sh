#!/usr/bin/env bash
# KwinkGuide fpk 构建脚本 —— 仅 amd64 (x86)，自动版本递增 + 版本化归档
# 用法: bash scripts/build.sh            （在仓库根目录或任意位置均可）
#       bash scripts/build.sh --tag      （构建成功后自动打注解 tag v<新版本号>）
#
# tag 与发行版发布：
#   --tag 打的 tag 推送到 GitHub 后，会触发 .github/workflows/publish-release.yml，
#   由 CI 把 releases/ 下的 fpk 与插件 zip 发布到 GitHub / Gitee / GitCode 的发行版。
#   版本号与 tag 强绑定：tag 已存在说明该版本发过，构建前直接报错退出。
#
# 版本纪律（用户 2026-10-15 要求，强制执行）：
#   · 每次打包自动递增 manifest 的 version（patch 位 +1），禁止复用旧版本号
#   · 产物归档 releases/kwinkguide_<版本>_x86_<YYYYMMDD>[_n].fpk，只新增不覆盖
#   · releases/CHECKSUMS.txt 追加 sha256/日期/Git 提交记录，保证可追溯
#   · 根目录不留 fpk（fnpack 的固定名输出只是中间产物，归档后即移走）
#
# 流程：递增版本 → 前端(Vue3) → Go(amd64) → 清理不入包二进制 → fnpack(签名) → 完整性校验 → 归档+校验
# 注意：fnpack build 签名后禁止对 fpk 做任何后处理，否则 checksums.json 与实际内容不一致会导致签名失效

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# ---- 参数：--tag 表示构建成功后自动打注解 tag（触发 CI 发发行版）----
MAKE_TAG=0
for arg in "$@"; do
  case "$arg" in
    --tag) MAKE_TAG=1 ;;
    -h|--help)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *)
      echo "ERROR: 未知参数 '$arg'（支持：--tag）" >&2
      exit 1
      ;;
  esac
done

FRONTEND_DIR="$ROOT/frontend"
SERVER_DIR="$ROOT/app/server"
TRANSIENT="$ROOT/kwinkguide.fpk"      # fnpack 固定输出名，仅作中间产物
REL_DIR="$ROOT/releases"

mkdir -p "$REL_DIR"

# ---- 工具链（fnpack 优先用项目内便携版 1.3.4，避免 PATH 缺省时回退到旧版 1.2.3） ----
NODE_BIN="$(command -v node || echo /c/Users/kwink/.workbuddy/binaries/node/versions/22.22.2-6/node.exe)"
NPM_BIN="$(command -v npm || echo /c/Users/kwink/.workbuddy/binaries/node/versions/22.22.2-6/npm)"
GO_BIN="$(command -v go || echo /c/Users/kwink/.workbuddy/binaries/go/bin/go)"
if [ -f "$ROOT/.tools/fnpack.exe" ]; then
  FNPACK="$ROOT/.tools/fnpack.exe"
else
  FNPACK="$(command -v fnpack || echo /c/Users/kwink/.workbuddy/binaries/fnpack.exe)"
fi
PY="${PYTHON:-$(command -v python3 || command -v python || echo /c/Users/kwink/.workbuddy/binaries/python/versions/3.13.12/python.exe)}"

export PATH="$(dirname "$NODE_BIN"):$PATH"
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export GOSUMDB="${GOSUMDB:-off}"
export GOCACHE="${GOCACHE:-/c/Users/kwink/.workbuddy/binaries/go/cache}"
export TMPDIR="${TMPDIR:-/c/Users/kwink/.workbuddy/binaries/go/tmp}"
export TEMP="$TMPDIR"
export TMP="$TMPDIR"
mkdir -p "$TMPDIR"

# ---- [0/7] 自动版本递增（BUMP=patch|minor|major，默认 patch） ----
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

# 版本号与 Git tag 强绑定：tag 已存在说明该版本发过，禁止复用。
# 与其余 5 个项目的 build-fpk.js 口径一致。
TAG="v$NEW"
if [ "$MAKE_TAG" = "1" ] && git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG" >/dev/null 2>&1; then
  echo "ERROR: tag $TAG 已存在（该版本已发过），拒绝复用版本号。" >&2
  echo "       请手工修正 manifest 的 version 后再打包，或改用 BUMP=minor/major。" >&2
  exit 1
fi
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
echo "==> [0/7] version: $CUR -> $NEW（manifest 已更新）"

# ---- [1/7] 前端 ----
echo "==> [1/7] build frontend (vue3 -> app/www)"
(
  cd "$FRONTEND_DIR"
  if [ ! -d node_modules ]; then
    echo "    node_modules 缺失，先 npm install（npmmirror）"
    "$NPM_BIN" install --registry=https://registry.npmmirror.com --no-audit --no-fund
  fi
  "$NPM_BIN" run build
)

# ---- [2/7] Go 服务端编译检查（Docker 形态：NAS 安装时由容器内构建，本地编译仅为验证） ----
echo "==> [2/7] compile check (GOOS=linux GOARCH=amd64 -> app/bin, 不入包)"
rm -f "$SERVER_DIR/kwinkguide-server"
( cd "$SERVER_DIR" && GOOS=linux GOARCH=amd64 "$GO_BIN" build -o "$ROOT/app/bin/kwinkguide-server" . )
# 冗余二进制不入包：必须在签名前从源目录移除，不能在签名后改写 fpk
rm -f "$ROOT/app/bin/kwinkguide-server"

# ---- [3/7] fnpack 打包并签名（读取 manifest 的 version，打进包内） ----
FNPACK_VER="$("$FNPACK" --help 2>&1 | grep -i -m1 '^Version')"
echo "==> [3/7] fnpack build (signed, $FNPACK_VER)"
"$FNPACK" build

# ---- [4/7] 校验签名完整性（checksums 必须与包内实际内容一致） ----
echo "==> [4/7] verify signature integrity"
"$PY" - "$TRANSIENT" <<'PYEOF'
import hashlib, json, sys, tarfile
f = sys.argv[1]
with tarfile.open(f, "r:gz") as t:
    sums = json.loads(t.extractfile("META-INF/checksums.json").read())
    rec = {x["path"]: x["sha256"] for x in sums["files"]}
    bad = []
    for n in rec:
        try:
            if hashlib.sha256(t.extractfile(n).read()).hexdigest() != rec[n]:
                bad.append(n)
        except Exception:
            bad.append(n + "(missing)")
    assert not bad, f"签名包校验和不一致: {bad}"
    print(f"    signature integrity OK ({len(rec)} files verified)")
PYEOF

# ---- [5/7] 版本化归档（只新增不覆盖） ----
echo "==> [5/7] archive to releases/"
DATE="$(date +%Y%m%d)"
BASE_NAME="kwinkguide_${NEW}_x86_${DATE}"
OUT_NAME="${BASE_NAME}.fpk"
n=1
while [ -e "$REL_DIR/$OUT_NAME" ]; do
  OUT_NAME="${BASE_NAME}_$n.fpk"
  n=$((n + 1))
done
mv "$TRANSIENT" "$REL_DIR/$OUT_NAME"

# 落点纪律：最终包只准留在 releases/，其余目录不留残骸。
# fnpack 打包时会在工作目录留下 app.tgz（内层 tar，未版本化的中间物）——
# 它不是最终包，留在项目根只会让人误判「根目录那个才是最新」（铁律 0-E）。
for RESIDUE in "$ROOT/app.tgz" "$ROOT/appdir" "$ROOT/output"; do
  if [ -e "$RESIDUE" ]; then
    rm -rf "$RESIDUE"
    echo "    🧹 已清理中间产物: $(basename "$RESIDUE")"
  fi
done

# ---- [6/7] 校验与追溯记录 ----
echo "==> [6/7] checksum + trace"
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

# ---- 打注解 tag（--tag 时）----
# tag 推送到 GitHub 后会触发 .github/workflows/publish-release.yml，
# 由 CI 把 releases/ 下的产物发布到三平台发行版。
if [ "$MAKE_TAG" = "1" ]; then
  if git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG" >/dev/null 2>&1; then
    echo "==> tag $TAG 已存在，跳过"
  elif git -C "$ROOT" rev-parse -q --verify HEAD >/dev/null 2>&1; then
    git -C "$ROOT" tag -a "$TAG" -m "release $TAG ($OUT_NAME)" >/dev/null 2>&1 \
      && echo "==> 已打 tag: $TAG（推送后触发 CI 发发行版）" \
      || echo "WARN: 打 tag 失败（不影响已产出的 fpk），请手动 git tag -a $TAG -m 'release $TAG'"
  else
    echo "WARN: 不是 git 仓库或无提交，跳过打 tag"
  fi
fi

echo "==> done"
echo "    归档: releases/$OUT_NAME ($((SIZE / 1024 / 1024))MB)"
echo "    sha256: $SUM"
echo "    最近归档："
ls -1 "$REL_DIR"/*.fpk | tail -5
if [ "$MAKE_TAG" = "1" ]; then
  echo
  echo "==> 下一步：提交并推送 tag 触发 CI 发发行版"
  echo "    git -C $ROOT add -A && git -C $ROOT commit -m 'release: $TAG'"
  echo "    git -C $ROOT push <remote> main --tags"
fi
