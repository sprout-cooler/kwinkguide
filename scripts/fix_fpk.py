#!/usr/bin/env python3
"""fix_fpk.py —— 对 fnpack 产出的 .fpk 做后处理，补上执行位。

fnpack 在 Windows 上打包时无法设置 Unix 执行位，导致：
  - 顶层 cmd/* 生命周期脚本无 +x，fnOS 无法调用 start/stop/status
  - app.tgz 内的 Go 二进制 app/server/kwinkguide-server 无 +x，服务无法启动
同时裁掉 app/bin/ 下的冗余构建产物（本包只发 app/server/kwinkguide-server，仅 amd64）。

用法: python3 fix_fpk.py <input.fpk> [output.fpk]
"""
import io
import os
import sys
import tarfile

SRC = sys.argv[1] if len(sys.argv) > 1 else "kwinkguide.fpk"
DST = sys.argv[2] if len(sys.argv) > 2 else "kwinkguide.tmp.fpk"


def rewrite_app_tgz(data: bytes) -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tin:
        members = tin.getmembers()
        with tarfile.open(fileobj=out, mode="w:gz") as tout:
            for m in members:
                name = m.name
                # 丢弃冗余的双架构二进制（当前包只发 app/server/kwinkguide-server）
                if "/bin/" in name or name.startswith("bin/"):
                    continue
                if m.isdir():
                    m.mode = 0o755
                    tout.addfile(m)
                    continue
                content = tin.extractfile(m).read()
                info = tarfile.TarInfo(name)
                info.size = len(content)
                info.mtime = m.mtime
                info.uid = m.uid
                info.gid = m.gid
                info.uname = m.uname
                info.gname = m.gname
                info.type = m.type
                info.mode = 0o755 if "kwinkguide-server" in name else 0o644
                tout.addfile(info, io.BytesIO(content))
    return out.getvalue()


with tarfile.open(SRC, "r:gz") as tin:
    members = tin.getmembers()
    with tarfile.open(DST, "w:gz") as tout:
        for m in members:
            name = m.name
            if name == "app.tgz":
                newdata = rewrite_app_tgz(tin.extractfile(m).read())
                info = tarfile.TarInfo("app.tgz")
                info.size = len(newdata)
                info.mode = 0o644
                info.mtime = m.mtime
                info.uid = m.uid
                info.gid = m.gid
                info.uname = m.uname
                info.gname = m.gname
                info.type = m.type
                tout.addfile(info, io.BytesIO(newdata))
            elif name.startswith("cmd/") and m.isfile():
                content = tin.extractfile(m).read()
                info = tarfile.TarInfo(name)
                info.size = len(content)
                info.mode = 0o755
                info.mtime = m.mtime
                info.uid = m.uid
                info.gid = m.gid
                info.uname = m.uname
                info.gname = m.gname
                info.type = m.type
                tout.addfile(info, io.BytesIO(content))
            else:
                if m.isfile():
                    content = tin.extractfile(m).read()
                    info = tarfile.TarInfo(name)
                    info.size = len(content)
                    info.mode = m.mode
                    info.mtime = m.mtime
                    info.uid = m.uid
                    info.gid = m.gid
                    info.uname = m.uname
                    info.gname = m.gname
                    info.type = m.type
                    tout.addfile(info, io.BytesIO(content))
                else:
                    m.mode = 0o755
                    tout.addfile(m)

os.replace(DST, SRC)
print(f"fixed: {SRC}")
