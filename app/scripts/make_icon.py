"""Draws the 1024x1024 source icon (no dependencies). Then run: npx tauri icon <png>."""

import struct
import sys
import zlib

N = 1024


def inside_rounded(x: float, y: float, margin: float, radius: float) -> bool:
    lo, hi = margin, N - margin
    if not (lo <= x <= hi and lo <= y <= hi):
        return False
    cx = min(max(x, lo + radius), hi - radius)
    cy = min(max(y, lo + radius), hi - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius**2


def inside_triangle(x: float, y: float) -> bool:
    # play triangle, slightly right of centre
    ax, ay, bx, by, cx, cy = 400, 300, 400, 724, 740, 512

    def sign(px, py, qx, qy, rx, ry):
        return (px - rx) * (qy - ry) - (qx - rx) * (py - ry)

    d1 = sign(x, y, ax, ay, bx, by)
    d2 = sign(x, y, bx, by, cx, cy)
    d3 = sign(x, y, cx, cy, ax, ay)
    has_neg = d1 < 0 or d2 < 0 or d3 < 0
    has_pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (has_neg and has_pos)


def pixel(x: int, y: int) -> tuple[int, int, int, int]:
    # 2x2 supersampling for smooth edges
    bg = tri = 0
    for dx in (0.25, 0.75):
        for dy in (0.25, 0.75):
            px, py = x + dx, y + dy
            if inside_rounded(px, py, 64, 200):
                bg += 1
                if inside_triangle(px, py):
                    tri += 1
    if bg == 0:
        return (0, 0, 0, 0)
    t = (x + y) / (2 * N)
    r = round(47 + (20 - 47) * t)
    g = round(111 + (45 - 111) * t)
    b = round(235 + (110 - 235) * t)
    w = tri / 4
    r, g, b = (round(c + (255 - c) * w) for c in (r, g, b))
    # a thin dark "cut" line across the triangle
    if 498 <= y <= 526 and 380 <= x <= 760 and tri:
        r, g, b = 11, 13, 18
    return (r, g, b, round(255 * bg / 4))


def main(path: str) -> None:
    rows = bytearray()
    for y in range(N):
        rows.append(0)
        for x in range(N):
            rows.extend(pixel(x, y))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(
            ">I", zlib.crc32(kind + data) & 0xFFFFFFFF
        )

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", N, N, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(rows), 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(png)


if __name__ == "__main__":
    main(sys.argv[1])
