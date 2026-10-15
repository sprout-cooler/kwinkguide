#!/usr/bin/env python3
"""KwinkGuide 应用图标生成（纯标准库，无第三方依赖）。

用法:
    python3 scripts/make_icons.py

输出:
    ICON.PNG / ICON_256.PNG                  # fpk 根目录图标（fnpack 必需）
    app/ui/images/icon_{16,32,48,64,128,256}.png   # 桌面入口图标

设计: 紫色圆角方底 + 白色指北针（导航意象），扁平纯色。
⚠️ 这是 M0 骨架用的程序生成图标；正式上架应用中心前应替换为
设计稿（见 docs/），当前版本仅用于开发期安装验证。
"""

import os
import struct
import zlib

BG = (0x53, 0x4A, 0xB7)      # purple-600
WHITE = (255, 255, 255)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def in_rounded_rect(x, y, w, h, radius):
    if x < radius and y < radius:
        return (x - radius) ** 2 + (y - radius) ** 2 <= radius ** 2
    if x >= w - radius and y < radius:
        return (x - (w - radius - 1)) ** 2 + (y - radius) ** 2 <= radius ** 2
    if x < radius and y >= h - radius:
        return (x - radius) ** 2 + (y - (h - radius - 1)) ** 2 <= radius ** 2
    if x >= w - radius and y >= h - radius:
        return (x - (w - radius - 1)) ** 2 + (y - (h - radius - 1)) ** 2 <= radius ** 2
    return True


def in_triangle(px, py, ax, ay, bx, by, cx, cy):
    def sign(x1, y1, x2, y2, x3, y3):
        return (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3)
    d1 = sign(px, py, ax, ay, bx, by)
    d2 = sign(px, py, bx, by, cx, cy)
    d3 = sign(px, py, cx, cy, ax, ay)
    has_neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    has_pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (has_neg and has_pos)


def render(size):
    cx = cy = (size - 1) / 2.0
    radius_bg = size * 0.22
    r_out = size * 0.36
    r_in = size * 0.30
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            dist = ((x - cx) ** 2 + (y - cy) ** 2) ** 0.5
            if not in_rounded_rect(x, y, size, size, radius_bg):
                color = (0, 0, 0, 0)  # 透明四角 —— 以 RGB+alpha 输出
            elif r_in <= dist <= r_out:
                color = WHITE  # 外圈圆环
            elif in_triangle(x, y,
                             cx, cy - size * 0.24,
                             cx + size * 0.15, cy + size * 0.16,
                             cx - size * 0.15, cy + size * 0.16):
                color = WHITE  # 指北针
            elif dist <= size * 0.05:
                color = BG     # 针心圆点（挖出底色）
            else:
                color = BG
            row += bytes(color)
        rows.append(bytes(row))
    return rows


def write_png(path, size, rgba_rows):
    def chunk(typ, data):
        return (struct.pack(">I", len(data)) + typ + data +
                struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF))

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    raw = b"".join(b"\x00" + row for row in rgba_rows)
    idat = zlib.compress(raw, 9)
    with open(path, "wb") as f:
        f.write(sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))


def main():
    os.makedirs(os.path.join(ROOT, "app", "ui", "images"), exist_ok=True)
    targets = [
        (64, os.path.join(ROOT, "ICON.PNG")),
        (256, os.path.join(ROOT, "ICON_256.PNG")),
    ]
    for s in (16, 32, 48, 64, 128, 256):
        targets.append((s, os.path.join(ROOT, "app", "ui", "images", f"icon_{s}.png")))
    for size, path in targets:
        write_png(path, size, render(size))
        print(f"written {os.path.relpath(path, ROOT)} ({size}x{size})")


if __name__ == "__main__":
    main()
