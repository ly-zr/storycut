"""sRGB ↔ CIE Lab (D65) in NumPy, as DDColor and scikit-image use them.

Colorization keeps the picture's own lightness (L) and takes only the colors (a, b) from the
model, so the details of the original stay exactly as they were.
"""

from __future__ import annotations

import numpy as np

_RGB_TO_XYZ = np.array(
    [
        [0.412453, 0.357580, 0.180423],
        [0.212671, 0.715160, 0.072169],
        [0.019334, 0.119193, 0.950227],
    ],
    dtype=np.float32,
)
_XYZ_TO_RGB = np.linalg.inv(_RGB_TO_XYZ).astype(np.float32)
_WHITE = np.array([0.950456, 1.0, 1.088754], dtype=np.float32)
_EPS = 0.008856
_KAPPA = 7.787


def _to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.maximum(c, 0.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def rgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """HxWx3 sRGB 0..1 → HxWx3 Lab (L 0..100, a and b about -128..127)."""
    xyz = (_to_linear(rgb.astype(np.float32)) @ _RGB_TO_XYZ.T) / _WHITE
    f = np.where(xyz > _EPS, np.cbrt(xyz), _KAPPA * xyz + 16 / 116)
    y = xyz[..., 1]
    lightness = np.where(y > _EPS, 116 * np.cbrt(y) - 16, 903.3 * y)
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([lightness, a, b], axis=-1).astype(np.float32)


def lab_to_rgb(lab: np.ndarray) -> np.ndarray:
    """HxWx3 Lab → HxWx3 sRGB 0..1 (colors outside sRGB are clipped)."""
    fy = (lab[..., 0] + 16) / 116
    f = np.stack([fy + lab[..., 1] / 500, fy, fy - lab[..., 2] / 200], axis=-1)
    xyz = np.where(f > 0.2068966, f**3, (f - 16 / 116) / _KAPPA) * _WHITE
    return np.clip(_to_srgb(xyz @ _XYZ_TO_RGB.T), 0.0, 1.0).astype(np.float32)


def gray_of(lab: np.ndarray) -> np.ndarray:
    """The lightness alone, as an sRGB picture (what DDColor is given)."""
    zeros = np.zeros_like(lab[..., 0])
    return lab_to_rgb(np.stack([lab[..., 0], zeros, zeros], axis=-1))


def color_spread(lab: np.ndarray) -> float:
    """How many hues the picture has, in Lab units.

    The colors (a, b) of a black-and-white photo are all near 0. Those of a sepia or cyanotype
    one lie along a single hue: stronger or weaker, but the same tint. A color photo has hues
    that point in different directions. So the measure is the spread of (a, b) across their
    main direction: the square root of the smaller eigenvalue of their second moment.
    """
    ab = lab[..., 1:].reshape(-1, 2).astype(np.float64)
    moment = ab.T @ ab / max(len(ab), 1)
    return float(np.sqrt(max(np.linalg.eigvalsh(moment)[0], 0.0)))
