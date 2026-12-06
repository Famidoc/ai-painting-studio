"""Build and sync Chrome MV3 Side Panel extension from web/ sources and generate PNG icons."""

import math
import os
import re
import shutil
import struct
import sys
import zlib

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(BASE_DIR, "web")
EXT_DIR = os.path.join(BASE_DIR, "chrome-extension")
SIDEPANEL_DIR = os.path.join(EXT_DIR, "sidepanel")
ICONS_DIR = os.path.join(EXT_DIR, "icons")
DOCS_DIR = os.path.join(BASE_DIR, "docs")


def encode_png_rgba(width, height, rgba_bytes):
    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)  # filter type 0
        raw_rows.extend(rgba_bytes[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), 9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def render_studio_icon_png(size):
    """Render an anti-aliased obsidian + gold brush + cyan cloud emblem at exact pixel size."""
    buf = bytearray(size * size * 4)
    s = float(size)
    cx = (s - 1.0) / 2.0
    cy = (s - 1.0) / 2.0
    radius = s * 0.48
    corner = s * 0.22

    for y in range(size):
        for x in range(size):
            # Rounded-rect SDF
            dx = max(abs(x - cx) - (radius - corner), 0.0)
            dy = max(abs(y - cy) - (radius - corner), 0.0)
            dist_rect = math.hypot(dx, dy) - corner
            if dist_rect > 0.8:
                alpha = 0.0
            elif dist_rect > -0.6:
                alpha = max(0.0, min(1.0, (0.8 - dist_rect) / 1.4))
            else:
                alpha = 1.0

            if alpha <= 0.0:
                continue

            # Obsidian gradient background
            t = (x + y) / (2.0 * s)
            r = 11 + 14 * t
            g = 20 + 24 * t
            b = 32 + 34 * t

            # Gold ring
            ring_d = abs(math.hypot(x - cx, y - cy) - s * 0.36)
            if ring_d < max(1.0, s * 0.028):
                k = 0.55 * (1.0 - ring_d / max(1.0, s * 0.028))
                r = r * (1 - k) + 245 * k
                g = g * (1 - k) + 185 * k
                b = b * (1 - k) + 66 * k

            # Cyan wave/cloud arc near lower third
            nx = (x - cx) / s
            ny = (y - cy) / s
            wave_y = 0.16 - 0.06 * math.sin(nx * 7.5)
            wave_d = abs(ny - wave_y)
            if abs(nx) < 0.28 and wave_d < max(0.035, 1.3 / s):
                r, g, b = 78, 242, 210

            # Diagonal gold brush stroke from bottom-left to top-right
            # Line: (x - cx) + (y - cy) ~ 0? No, bottom-left (-0.18, +0.18) to top-right (+0.18, -0.18) => nx + ny = 0
            u = (nx + ny) / 1.4142
            v = (nx - ny) / 1.4142
            if -0.22 <= v <= 0.24 and abs(u) <= 0.055:
                r, g, b = 245, 185, 66
            # Brush tip highlight
            if -0.28 <= v < -0.20 and abs(u) <= 0.045 * ((v + 0.28) / 0.08):
                r, g, b = 254, 243, 199

            idx = (y * size + x) * 4
            buf[idx] = max(0, min(255, int(r)))
            buf[idx + 1] = max(0, min(255, int(g)))
            buf[idx + 2] = max(0, min(255, int(b)))
            buf[idx + 3] = max(0, min(255, int(alpha * 255)))

    return encode_png_rgba(size, size, bytes(buf))


def verify_png_dimensions(path, expected_size):
    with open(path, "rb") as f:
        header = f.read(24)
    if header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR":
        raise RuntimeError(f"Invalid PNG header in {path}")
    w, h = struct.unpack(">II", header[16:24])
    if w != expected_size or h != expected_size:
        raise RuntimeError(f"PNG {path} has size {w}x{h}, expected {expected_size}x{expected_size}")


def main():
    os.makedirs(SIDEPANEL_DIR, exist_ok=True)
    os.makedirs(ICONS_DIR, exist_ok=True)

    # Sync web files into sidepanel/
    for name in ("style.css", "app.js", "icon.svg"):
        shutil.copy2(os.path.join(WEB_DIR, name), os.path.join(SIDEPANEL_DIR, name))

    with open(os.path.join(WEB_DIR, "index.html"), "r", encoding="utf-8") as f:
        html = f.read()
    # Remove PWA manifest & apple-touch-icon links in sidepanel copy to prevent harmless 404 warnings inside chrome-extension://
    html = re.sub(r'\s*<link rel="manifest" href="\./manifest\.json"\s*/?>', "", html)
    html = re.sub(r'\s*<link rel="apple-touch-icon" href="\./icon-192\.png"\s*/?>', "", html)
    with open(os.path.join(SIDEPANEL_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)

    # Generate exact-dimension PNG icons for Chrome Extension
    for sz in (16, 48, 128):
        out_path = os.path.join(ICONS_DIR, f"icon-{sz}.png")
        png_bytes = render_studio_icon_png(sz)
        with open(out_path, "wb") as f:
            f.write(png_bytes)
        verify_png_dimensions(out_path, sz)
        print(f"Generated & verified {out_path} ({sz}x{sz}, {len(png_bytes)} bytes)")

    # Generate PWA PNG icons in web/ (for iOS apple-touch-icon & manifest)
    for sz in (192, 512):
        out_path = os.path.join(WEB_DIR, f"icon-{sz}.png")
        png_bytes = render_studio_icon_png(sz)
        with open(out_path, "wb") as f:
            f.write(png_bytes)
        verify_png_dimensions(out_path, sz)
        print(f"Generated & verified {out_path} ({sz}x{sz}, {len(png_bytes)} bytes)")

    # Sync web files into docs/ for GitHub Pages (main /docs)
    os.makedirs(DOCS_DIR, exist_ok=True)
    for name in ("index.html", "style.css", "app.js", "manifest.json", "sw.js", "icon.svg", "icon-192.png", "icon-512.png"):
        shutil.copy2(os.path.join(WEB_DIR, name), os.path.join(DOCS_DIR, name))
    with open(os.path.join(DOCS_DIR, ".nojekyll"), "w", encoding="utf-8") as f:
        f.write("")
    print(f"Synced web/ -> {DOCS_DIR} (with .nojekyll)")

    print("Chrome Side Panel extension & GitHub Pages docs/ build complete.")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
