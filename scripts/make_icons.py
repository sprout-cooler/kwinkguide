#!/usr/bin/env python3
"""KwinkGuide 应用图标生成（纯标准库，无第三方依赖）。

用法:
    python3 scripts/make_icons.py

输出:
    ICON.PNG / ICON_256.PNG                  # fpk 根目录图标（fnpack 必需）
    app/ui/images/icon_{16,32,48,64,128,256}.png   # 桌面入口 + 插件图标

设计: 紫色圆角方底 + 白色火车头（正面视角：车头 + 前窗 + 两盏前灯 + 铁轨）。
2026-10-17 按用户要求由「指北针」改为「火车」。
⚠️ 小尺寸（16/32）必须靠超采样出抗锯齿，否则车头圆角与前灯会糊成一团：
   渲染按 SS 倍放大后逐像素取多数值缩回（box filter），纯标准库实现。
"""

import os
import struct
import zlib

BG = (0x53, 0x4A, 0xB7)      # purple-600（沿用原有底色，保持既有视觉识别）
WHITE = (255, 255, 255)
# 小尺寸用 3x 超采样，大尺寸 2x 即可（256 尺寸下 2x 已看不出锯齿，且纯 Python 更快）
SS_SMALL, SS_LARGE, SS_CUTOFF = 3, 2, 96

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def in_rounded_rect(x, y, x0, y0, x1, y1, r):
    """判断点 (x, y) 是否落在 [x0,x1]×[y0,y1] 的圆角矩形内（坐标为像素中心）。"""
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_circle(x, y, cx, cy, r):
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def train_layers(x, y, s):
    """返回该像素颜色：'bg' / 'white'（坐标与尺寸 s 均用归一化比例表达）。"""
    # —— 车头主体（白色圆角矩形）——
    body_x0, body_x1 = 0.235 * s, 0.765 * s
    body_y0, body_y1 = 0.165 * s, 0.735 * s
    in_body = in_rounded_rect(x, y, body_x0, body_y0, body_x1, body_y1, 0.115 * s)

    # —— 前窗（挖出底色，形成"玻璃"）——
    if in_body and in_rounded_rect(x, y, 0.305 * s, 0.245 * s, 0.695 * s, 0.475 * s, 0.055 * s):
        return "bg"

    # —— 两盏前灯（挖出底色）——
    if in_body and (in_circle(x, y, 0.385 * s, 0.585 * s, 0.052 * s)
                    or in_circle(x, y, 0.615 * s, 0.585 * s, 0.052 * s)):
        return "bg"

    # —— 车底裙边（挖一道底色细缝，让车头与车轮分层）——
    if in_body and 0.655 * s <= y <= 0.685 * s:
        return "bg"

    # —— 两个车轮（白色小圆，露出车体下沿）——
    if (in_circle(x, y, 0.36 * s, 0.795 * s, 0.078 * s)
            or in_circle(x, y, 0.64 * s, 0.795 * s, 0.078 * s)):
        return "white"

    # —— 铁轨（两条短横线，与车轮底部相接；小尺寸下也要能看出"火车"）——
    if (0.185 * s <= x <= 0.45 * s and 0.868 * s <= y <= 0.900 * s) or \
       (0.55 * s <= x <= 0.815 * s and 0.868 * s <= y <= 0.900 * s):
        return "white"

    if in_body:
        return "white"
    return "none"


def render_hi(size):
    """在 size×size 画布上直接采样（调用方负责超采样倍数已折算进 size）。"""
    radius_bg = size * 0.22
    bg = BG + (255,)          # 不透明：底色铺满圆角内区域
    white = WHITE + (255,)
    clear = (0, 0, 0, 0)      # 圆角外透明
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            if not in_rounded_rect(x, y, 0, 0, size - 1, size - 1, radius_bg):
                row += bytes(clear)
                continue
            row += bytes(white if train_layers(x + 0.5, y + 0.5, size) == "white" else bg)
        rows.append(bytes(row))
    return rows


def downsample(rows, size, factor):
    """把 factor 倍放大的 RGBA 行做 box filter 缩回 size×size（带 alpha 预乘）。"""
    out = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            r = g = b = a = 0
            for dy in range(factor):
                src = rows[y * factor + dy]
                for dx in range(factor):
                    i = (x * factor + dx) * 4
                    pa = src[i + 3]
                    r += src[i] * pa
                    g += src[i + 1] * pa
                    b += src[i + 2] * pa
                    a += pa
            n = factor * factor
            if a == 0:
                row += bytes((0, 0, 0, 0))
            else:
                # 预乘还原：颜色按实际覆盖到的 alpha 平均，避免边缘发黑
                row += bytes((round(r / a), round(g / a), round(b / a), round(a / n)))
        out.append(bytes(row))
    return out


def render(size):
    factor = SS_SMALL if size <= SS_CUTOFF else SS_LARGE
    hi = render_hi(size * factor)
    if factor == 1:
        return hi
    return downsample(hi, size, factor)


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