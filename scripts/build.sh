#!/usr/bin/env bash
# KwinkGuide fpk 构建脚本 —— 仅 amd64 (x86)
# 用法: bash scripts/build.sh   （在仓库根目录或任意位置均可）
#
# 做了三件事：
#   1) GOOS=linux GOARCH=amd64 编译 Go 服务端（fnOS 是 Debian Linux，二进制必须是 Linux 的）
#   2) fnpack build 产出 kwinkguide.fpk
#   3) python scripts/fix_fpk.py 补执行位（Windows 上 fnpack 不保留 +x）
#
# 不做 arm：用户 2026-10-15 决定仅适配 amd64（x86）。

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_DIR="$ROOT/app/server"
OUT="$ROOT/app/server/kwinkguide-server"
FPK="$ROOT/kwinkguide.fpk"
FIX="$ROOT/scripts/fix_fpk.py"

# 优先用 PATH 里的工具，否则回退到本机隔离工具链（Windows 开发环境）
GO_BIN="$(command -v go || echo /c/Users/kwink/.workbuddy/binaries/go/bin/go)"
FNPACK="$(command -v fnpack || echo /c/Users/kwink/.workbuddy/binaries/fnpack.exe)"
PY="${PYTHON:-$(command -v python3 || command -v python || echo /c/Users/kwink/.workbuddy/binaries/python/versions/3.13.12/python.exe)}"

export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export GOSUMDB="${GOSUMDB:-off}"
export GOCACHE="${GOCACHE:-/c/Users/kwink/.workbuddy/binaries/go/cache}"
export TMPDIR="${TMPDIR:-/c/Users/kwink/.workbuddy/binaries/go/tmp}"
export TEMP="$TMPDIR"
export TMP="$TMPDIR"
mkdir -p "$TMPDIR"

echo "==> [1/3] build amd64  (GOOS=linux GOARCH=amd64)"
( cd "$SERVER_DIR" && GOOS=linux GOARCH=amd64 "$GO_BIN" build -o "$OUT" . )

echo "==> [2/3] fnpack build"
( cd "$ROOT" && "$FNPACK" build )

echo "==> [3/3] fix fpk modes"
"$PY" "$FIX" "$FPK"

echo "==> done: $FPK"
ls -la "$FPK"
