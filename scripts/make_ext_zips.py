#!/usr/bin/env python3
# 浏览器扩展三端交付包：把 extension/dist-* 打成可直接加载/上架的 zip。
#
# 用法：python scripts/make_ext_zips.py            （版本取 extension/manifest.json）
#      python scripts/make_ext_zips.py 0.4.16     （显式指定版本）
#
# 纪律（用户 2026-10-15 要求）：产物只新增不覆盖——同名即报错退出，
# 避免"复用旧版本号"导致用户装下去发现没变。CHECKSUMS.txt 追加记录（与 fpk 共用追溯文件）。
#
# ⚠️ 最终打包产物唯一落点（铁律 0-E）：
#    扩展 zip 是「能直接发给用户 / 上传商店」的成品包 —— 只准落在 releases/，
#    extension/dist-* 只留解包目录形态（构建输入）。
#    命名 <appname>-ext-<version>-<target>_<YYYYMMDD>.zip（带日期，便于回溯与判重）。
#
# 目录结构必须是扁平的（zip 根直接放 manifest.json），否则 Chrome 加载时报
# "manifest.json 缺失"——早期版本多包了一层目录导致此坑。
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXT = os.path.join(ROOT, "extension")
REL = os.path.join(ROOT, "releases")

TARGETS = [
    ("chrome", "dist-chrome"),
    ("edge", "dist-chrome"),  # Edge 与 Chrome 同包：MV3 + service worker 一致
    ("firefox", "dist-firefox"),
]


def version_of(explicit=None):
    if explicit:
        return explicit
    with open(os.path.join(EXT, "manifest.json"), encoding="utf-8") as f:
        return json.load(f)["version"]


def git_head():
    try:
        return subprocess.check_output(
            ["git", "-C", ROOT, "rev-parse", "--short", "HEAD"], text=True
        ).strip()
    except Exception:
        return "unknown"


def zip_dir(src, out):
    if os.path.exists(out):
        raise SystemExit(f"ERROR: 产物已存在，拒绝覆盖：{out}（请递增版本号后重新打包）")
    n = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for base, _dirs, files in os.walk(src):
            for name in files:
                full = os.path.join(base, name)
                rel = os.path.relpath(full, src).replace("\\", "/")
                z.write(full, rel)
                n += 1
    return n


def main():
    ver = version_of(sys.argv[1] if len(sys.argv) > 1 else None)
    if not re.fullmatch(r"\d+\.\d+\.\d+", ver):
        raise SystemExit(f"ERROR: 版本号不合规范 x.y.z：{ver}")
    os.makedirs(REL, exist_ok=True)
    sums = []
    for target, dist in TARGETS:
        src = os.path.join(EXT, dist)
        if not os.path.isdir(src):
            raise SystemExit(f"ERROR: 构建产物目录不存在：{src}（先跑 node build.mjs）")
        # 命名带日期：同名不覆盖（同日同版本重名追加 _n）
        base = f"kwinkguide-ext-{ver}-{target}_{datetime.now():%Y%m%d}"
        out = os.path.join(REL, f"{base}.zip")
        k = 1
        while os.path.exists(out):
            out = os.path.join(REL, f"{base}_{k}.zip")
            k += 1
        n = zip_dir(src, out)
        size = os.path.getsize(out)
        print(f"    {os.path.basename(out)}: {n} files, {size // 1024}KB")
        sums.append(out)
    head = git_head()
    with open(os.path.join(REL, "CHECKSUMS.txt"), "a", encoding="utf-8") as f:
        for out in sums:
            h = hashlib.sha256(open(out, "rb").read()).hexdigest()
            f.write(
                f"{h}  {os.path.basename(out)}  version={ver} "
                f"date={datetime.now():%Y-%m-%d %H:%M:%S} git={head}\n"
            )
    print(f"==> done: extension {ver} ({len(sums)} packages)")


if __name__ == "__main__":
    main()
