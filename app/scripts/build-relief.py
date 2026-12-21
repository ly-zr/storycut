"""Builds the terrain relief under motion-graphics maps (ADR 0090) from Natural Earth's
"Shaded Relief" raster (SR_50M, public domain).

Usage (from the repo root, with the engine's venv, which has Pillow and NumPy):
    engine/.venv/Scripts/python -I app/scripts/build-relief.py <path to SR_50M.tif>

The raster (naciscdn.org/naturalearth/50m/raster/SR_50M.zip) is equirectangular, lit from the
north-west. The output is reprojected to the maps' Mercator (map/geo.ts: x is the longitude,
y = -mercator(lat), poles clamped to 84 degrees) and normalised so that flat land is mid-grey
(128): themes lay it over their land with "soft-light", which leaves flat ground as it is and
only lights and shades the slopes. It goes to src/assets/maps/relief.webp and is committed.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

MAX_LAT = 84.0
OUT_W = 6144


def merc_y(lat: float) -> float:
    phi = math.radians(max(-MAX_LAT, min(MAX_LAT, lat)))
    return -math.degrees(math.log(math.tan(math.pi / 4 + phi / 2)))


def lat_of(y: np.ndarray) -> np.ndarray:
    return np.degrees(2 * np.arctan(np.exp(-np.radians(y))) - np.pi / 2)


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: build-relief.py <SR_50M.tif>")
    src = np.asarray(Image.open(sys.argv[1]).convert("L"), dtype=np.float32)
    h, w = src.shape
    # Flat land is the commonest light value of the land (the sea is one flat value too: the
    # mode of everything; land is what differs from it).
    values, counts = np.unique(src.astype(np.uint8), return_counts=True)
    sea = values[np.argmax(counts)]
    land = src[np.abs(src - sea) > 1]
    hist = np.bincount(land.astype(np.uint8), minlength=256)
    flat = float(np.argmax(hist))
    # Shading below flat goes to 0..128, light above it to 128..255; the sea is flat.
    out = np.where(src <= flat, 128 * src / max(flat, 1), 128 + 127 * (src - flat) / max(255 - flat, 1))
    out[np.abs(src - sea) <= 1] = 128
    top = merc_y(MAX_LAT)
    bottom = merc_y(-MAX_LAT)
    out_h = round(OUT_W * (bottom - top) / 360)
    # Rows of the output sample the source at the latitude of their middle.
    ys = top + (np.arange(out_h) + 0.5) * (bottom - top) / out_h
    rows = np.clip(((90 - lat_of(ys)) / 180 * h).astype(int), 0, h - 1)
    small = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).resize((OUT_W, h), Image.LANCZOS)
    merc = np.asarray(small)[rows]
    dest = Path(__file__).resolve().parent.parent / "src" / "assets" / "maps" / "relief.webp"
    Image.fromarray(merc).save(dest, "WEBP", quality=72, method=6)
    print(f"{dest}: {OUT_W}x{out_h}, flat={flat:.0f}, sea={sea}, {dest.stat().st_size / 1024:.0f} KiB")


if __name__ == "__main__":
    main()
