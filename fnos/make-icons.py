#!/usr/bin/env python3
"""Generate the fnOS package icons (ICON.PNG 64px, ICON_256.PNG 256px) from the brand mark.

The mark mirrors frontend/src/components/brand/brand-logo.tsx: a lightning bolt on a dark
rounded square (oklch(14.9% 0.024 285.8)). Pure standard library so the icons can be
regenerated anywhere; run from the repository root:

    python3 fnos/make-icons.py

fnOS icon rules (developer.fnnas.com/docs/core-concepts/icon): PNG, sRGB, square canvas,
rounded-rectangle subject with margin, <= 1024 KB.
"""

from __future__ import annotations

import math
import os
import struct
import zlib

# Brand background: oklch(14.9% 0.024 285.8) from brand-logo.tsx, converted below.
OKLCH_L = 0.149
OKLCH_C = 0.024
OKLCH_H = 285.8

# Bolt path "M13 2 3 14h9l-1 8 10-12h-9l1-8z" (24x24 box) as a closed polygon.
BOLT = [(13, 2), (3, 14), (12, 14), (11, 22), (21, 10), (12, 10)]
BOLT_STROKE = 2.5  # stroke-width in the 24-unit box (round joins and caps)

SUPERSAMPLE = 4
SQUARE_INSET = (
    0.06  # transparent margin around the rounded square, fraction of the canvas
)
CORNER_RADIUS = 0.22  # fraction of the square side
GLYPH_SCALE = 0.62  # bolt box size, fraction of the square side


def oklch_to_srgb8(l: float, c: float, h_deg: float) -> tuple[int, int, int]:
    """Convert OKLCH to an 8-bit sRGB triple (D65)."""
    h = math.radians(h_deg)
    a = c * math.cos(h)
    b = c * math.sin(h)
    l_ = l + 0.3963377774 * a + 0.2158037573 * b
    m_ = l - 0.1055613458 * a - 0.0638541728 * b
    s_ = l - 0.0894841775 * a - 1.2914855480 * b
    l3, m3, s3 = l_**3, m_**3, s_**3
    r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3
    g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3
    bl = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3

    def gamma(v: float) -> float:
        v = max(0.0, min(1.0, v))
        return 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055

    return tuple(round(gamma(v) * 255) for v in (r, g, bl))  # type: ignore[return-value]


def point_in_polygon(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    j = len(poly) - 1
    for i, (xi, yi) in enumerate(poly):
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def segment_distance(
    px: float, py: float, ax: float, ay: float, bx: float, by: float
) -> float:
    dx, dy = bx - ax, by - ay
    if dx == dy == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def coverage(
    x: float, y: float, poly: list[tuple[float, float]], stroke: float
) -> bool:
    """Bolt coverage: inside the polygon or within half the stroke of an edge."""
    if point_in_polygon(x, y, poly):
        return True
    half = stroke / 2
    for i, (ax, ay) in enumerate(poly):
        bx, by = poly[(i + 1) % len(poly)]
        if segment_distance(x, y, ax, ay, bx, by) <= half:
            return True
    return False


def rounded_rect_coverage(
    x: float, y: float, x0: float, y0: float, side: float, r: float
) -> bool:
    if not (x0 <= x <= x0 + side and y0 <= y <= y0 + side):
        return False
    cx = min(max(x, x0 + r), x0 + side - r)
    cy = min(max(y, y0 + r), y0 + side - r)
    return math.hypot(x - cx, y - cy) <= r


def write_png(path: str, size: int, pixels: list[tuple[int, int, int, int]]) -> None:
    raw = bytearray()
    for y in range(size):
        raw.append(0)  # filter: none
        row = pixels[y * size : (y + 1) * size]
        for px in row:
            raw.extend(px)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"sRGB", b"\x00")
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)


def render(size: int, bg: tuple[int, int, int]) -> list[tuple[int, int, int, int]]:
    inset = size * SQUARE_INSET
    side = size - 2 * inset
    radius = side * CORNER_RADIUS
    # Bolt geometry: the 24-unit glyph box centered on the square, scaled to GLYPH_SCALE.
    glyph = side * GLYPH_SCALE
    offset = inset + (side - glyph) / 2
    scale = glyph / 24
    poly = [(offset + px * scale, offset + py * scale) for px, py in BOLT]
    stroke = BOLT_STROKE * scale

    pixels: list[tuple[int, int, int, int]] = []
    steps = SUPERSAMPLE
    for y in range(size):
        for x in range(size):
            bg_hits = glyph_hits = 0
            for sy in range(steps):
                for sx in range(steps):
                    px = x + (sx + 0.5) / steps
                    py = y + (sy + 0.5) / steps
                    if not rounded_rect_coverage(px, py, inset, inset, side, radius):
                        continue
                    bg_hits += 1
                    if coverage(px, py, poly, stroke):
                        glyph_hits += 1
            if bg_hits == 0:
                pixels.append((0, 0, 0, 0))
                continue
            alpha = round(255 * bg_hits / (steps * steps))
            # Composite the white glyph over the background by coverage ratio.
            g = glyph_hits / bg_hits
            rgb = tuple(round(bg[i] * (1 - g) + 255 * g) for i in range(3))
            pixels.append((*rgb, alpha))  # type: ignore[misc]
    return pixels


def main() -> None:
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "wakewake-agent")
    bg = oklch_to_srgb8(OKLCH_L, OKLCH_C, OKLCH_H)
    for name, size in (("ICON.PNG", 64), ("ICON_256.PNG", 256)):
        path = os.path.join(here, name)
        write_png(path, size, render(size, bg))
        print(
            f"{path}: {size}x{size}, {os.path.getsize(path)} bytes, background rgb{bg}"
        )


if __name__ == "__main__":
    main()
