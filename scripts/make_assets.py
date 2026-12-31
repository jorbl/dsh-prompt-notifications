"""Generate the taskbar-pill overlay sprites and developer previews.

Run from the repository root with the bundled Python runtime:
  python scripts/make_assets.py

The helper draws these transparent sprites into a tiny click-through layered
window positioned over the Windows 11 taskbar pill under the DSH icon:
  - running:  blue pill with a slight breathing glow (10 frames, 2 s loop)
  - awaiting: amber pill
  - error:    red pill
  - completed: green pill (same shape as the other pills)

Sprite canvas is 28 x 12 logical px at 8x resolution; the pill is the Windows 11
active-taskbar pill size (16 x 3 logical px) centered in the canvas.
"""

from __future__ import annotations

import math
import textwrap
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
PREVIEWS = ROOT / "native" / "preview"
ASSETS.mkdir(exist_ok=True)
PREVIEWS.mkdir(parents=True, exist_ok=True)

# Logical canvas (taskbar button is 44 x 48 logical px at 100% scaling).
SPRITE_W_LOGICAL = 28
SPRITE_H_LOGICAL = 12
SPRITE_SCALE = 8
SPRITE_SIZE = (SPRITE_W_LOGICAL * SPRITE_SCALE, SPRITE_H_LOGICAL * SPRITE_SCALE)
# Supersample for cleaner edges in the 224 px sprites and the developer sheet.
WORK = 4

RUNNING_FRAMES = 10
RUNNING_FRAME_MS = 200

PILL_W_LOGICAL = 16
PILL_H_LOGICAL = 3
TASKBAR_BUTTON_W_LOGICAL = 44
TASKBAR_BUTTON_H_LOGICAL = 48
TASKBAR_ICON_LOGICAL = 24
TASKBAR_PILL_BOTTOM_MARGIN = 5.0

FONT_REGULAR = "C:/Windows/Fonts/segoeui.ttf"
FONT_BOLD = "C:/Windows/Fonts/segoeuib.ttf"

COLORS = {
    "running": {"top": "#A9DCFF", "bottom": "#2D8CFF", "glow": "#4FA8FF"},
    "awaiting": {"top": "#FFD46A", "bottom": "#F0A116", "glow": "#F7B02D"},
    "error": {"top": "#FF9299", "bottom": "#E23A47", "glow": "#F45A64"},
    "completed": {"top": "#9AF5B7", "bottom": "#34BD67", "glow": "#4EDB82"},
}


def rgba(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    hex_color = hex_color.lstrip("#")
    return (
        int(hex_color[0:2], 16),
        int(hex_color[2:4], 16),
        int(hex_color[4:6], 16),
        alpha,
    )


def vertical_gradient(size: tuple[int, int], top: str, bottom: str) -> Image.Image:
    width, height = size
    c1 = np.array(rgba(top)[:3], dtype=np.float32)
    c2 = np.array(rgba(bottom)[:3], dtype=np.float32)
    t = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None, None]
    arr = (c1[None, None, :] * (1.0 - t) + c2[None, None, :] * t).astype(np.uint8)
    arr = np.repeat(arr, width, axis=1)
    alpha = np.full((height, width, 1), 255, dtype=np.uint8)
    return Image.fromarray(np.concatenate([arr, alpha], axis=2), "RGBA")


def rounded_mask(size: tuple[int, int], box: tuple[int, int, int, int], radius: int) -> Image.Image:
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=radius, fill=255)
    return mask


def paste_rounded_gradient(
    layer: Image.Image,
    box: tuple[int, int, int, int],
    radius: int,
    top: str,
    bottom: str,
) -> None:
    mask = rounded_mask(layer.size, box, radius)
    fill = vertical_gradient(layer.size, top, bottom)
    layer.alpha_composite(Image.composite(fill, Image.new("RGBA", layer.size, (0, 0, 0, 0)), mask))


def glow_rounded(
    size: tuple[int, int],
    box: tuple[int, int, int, int],
    radius: int,
    color: str,
    alpha: int,
    blur: float,
) -> Image.Image:
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle(box, radius=radius, fill=rgba(color, alpha))
    return layer.filter(ImageFilter.GaussianBlur(blur))


def render_pill(kind: str, frame: int = 0) -> Image.Image:
    """Render one 224x96 transparent sprite (28x12 logical px at 8x)."""
    w, h = SPRITE_SIZE[0] * WORK, SPRITE_SIZE[1] * WORK
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    palette = COLORS[kind]
    sx = SPRITE_SCALE * WORK
    cx, cy = w / 2.0, h / 2.0

    pill_w = PILL_W_LOGICAL * sx
    pill_h = PILL_H_LOGICAL * sx
    x0 = round(cx - pill_w / 2.0)
    x1 = round(cx + pill_w / 2.0)
    y0 = round(cy - pill_h / 2.0)
    y1 = round(cy + pill_h / 2.0)
    radius = max(1, round(pill_h / 2.0))

    if kind == "running":
        t = frame / RUNNING_FRAMES
        pulse = 0.5 - 0.5 * math.cos(2.0 * math.pi * t)
        # Slight breathing: the pill stays still and its glow only swells gently.
        wide_alpha = 68 + round(58 * pulse)
        tight_alpha = 56 + round(66 * pulse)
    else:
        pulse = 0.35
        wide_alpha = 34
        tight_alpha = 42

    # Soft halo: wide then tight; the pill core itself never moves or scrolls.
    pad = 2 * sx
    layer.alpha_composite(
        glow_rounded((w, h), (x0 - pad, y0 - pad, x1 + pad, y1 + pad), radius + pad,
                     palette["glow"], wide_alpha, 1.55 * sx)
    )
    layer.alpha_composite(
        glow_rounded((w, h), (x0 - sx // 2, y0 - sx // 2, x1 + sx // 2, y1 + sx // 2), radius + sx // 2,
                     palette["top"], tight_alpha, 0.55 * sx)
    )

    paste_rounded_gradient(layer, (x0, y0, x1, y1), radius, palette["top"], palette["bottom"])

    # Thin specular highlight adds a luminous core without any motion.
    highlight = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    hd = ImageDraw.Draw(highlight)
    inset = round(0.55 * sx)
    highlight_alpha = 150 if kind == "running" else 105
    if kind == "running":
        highlight_alpha += round(35 * pulse)
    hd.rounded_rectangle(
        (x0 + inset, y0 + round(0.35 * sx), x1 - inset, y0 + round(1.05 * sx)),
        radius=max(1, round(0.3 * sx)),
        fill=(255, 255, 255, highlight_alpha),
    )
    layer.alpha_composite(highlight.filter(ImageFilter.GaussianBlur(0.16 * sx)))
    return layer.resize(SPRITE_SIZE, Image.Resampling.LANCZOS)


# ---------------------------------------------------------------------------------------
# Developer preview sheet. Mock taskbar buttons mirror Windows 11 geometry; the mock base
# icon is preview context only (DSH supplies its own icon on the real taskbar).
# ---------------------------------------------------------------------------------------


def draw_bot_tile(size: int) -> Image.Image:
    w = 512
    layer = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    mask = Image.new("L", (w, w), 0)
    ImageDraw.Draw(mask).rounded_rectangle((22, 22, w - 22, w - 22), radius=104, fill=255)
    fill = vertical_gradient((w, w), "#2C3A60", "#2A1D3C")
    layer.alpha_composite(Image.composite(fill, Image.new("RGBA", (w, w), (0, 0, 0, 0)), mask))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle((22, 22, w - 22, w - 22), radius=104, outline=(97, 206, 238, 255), width=12)
    d.rounded_rectangle((248, 92, 264, 172), radius=6, fill=(215, 238, 255, 255))
    d.ellipse((226, 66, 286, 126), fill=(236, 248, 255, 255), outline=(107, 217, 243, 255), width=8)
    d.rounded_rectangle((126, 158, 386, 366), radius=60, fill=(240, 248, 255, 255), outline=(97, 206, 238, 255), width=14)
    ink = (84, 65, 157, 255)
    d.line([(224, 232), (190, 266), (224, 300)], fill=ink, width=24, joint="curve")
    d.line([(292, 232), (326, 266), (292, 300)], fill=ink, width=24, joint="curve")
    d.rounded_rectangle((238, 326, 286, 338), radius=6, fill=(138, 122, 209, 255))
    return layer.resize((size, size), Image.Resampling.LANCZOS)


def render_mock_button(base: Image.Image, sprite: Image.Image, scale: int) -> Image.Image:
    """Render a taskbar button at the given DPI scale (1 = 44x48, 2 = 88x96)."""
    w = TASKBAR_BUTTON_W_LOGICAL * scale
    h = TASKBAR_BUTTON_H_LOGICAL * scale
    button = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(button)
    # Subtle dark taskbar button behind the icon.
    d.rounded_rectangle((2 * scale, 4 * scale, w - 2 * scale, h - 4 * scale),
                        radius=8 * scale, fill=(40, 42, 47, 255))
    icon_size = TASKBAR_ICON_LOGICAL * scale
    icon_x = (w - icon_size) // 2
    icon_y = 12 * scale
    button.alpha_composite(base.resize((icon_size, icon_size), Image.Resampling.LANCZOS), (icon_x, icon_y))
    sprite_w = SPRITE_W_LOGICAL * scale
    sprite_h = SPRITE_H_LOGICAL * scale
    pill_center_y = h - round(TASKBAR_PILL_BOTTOM_MARGIN * scale) - round((PILL_H_LOGICAL * scale) / 2.0)
    sprite_top = pill_center_y - sprite_h // 2
    sprite_left = (w - sprite_w) // 2
    button.alpha_composite(sprite.resize((sprite_w, sprite_h), Image.Resampling.LANCZOS), (sprite_left, sprite_top))
    return button


def draw_contact_sheet(frames: dict[str, Image.Image]) -> None:
    W, H = 1460, 1100
    sheet = Image.new("RGBA", (W, H), (13, 15, 20, 255))
    d = ImageDraw.Draw(sheet)
    title_font = ImageFont.truetype(FONT_BOLD, 34)
    subtitle_font = ImageFont.truetype(FONT_REGULAR, 17)
    heading_font = ImageFont.truetype(FONT_BOLD, 21)
    caption_font = ImageFont.truetype(FONT_REGULAR, 16)
    small_font = ImageFont.truetype(FONT_BOLD, 14)

    d.text((56, 38), "Taskbar pill status — under the DSH taskbar icon", font=title_font, fill=(244, 245, 247, 255))
    d.text(
        (56, 86),
        "A click-through overlay replaces the Windows 11 running pill under the DSH icon: glowing blue while running, amber/red for attention, green pill when done.",
        font=subtitle_font,
        fill=(165, 170, 181, 255),
    )
    d.text(
        (56, 112),
        "No status card, no badge icon, no native progress line. The mock taskbar buttons mirror the real 44×48 logical button and 16×3 active-pill geometry.",
        font=subtitle_font,
        fill=(130, 135, 147, 255),
    )

    base = draw_bot_tile(512)
    states = [
        ("running", "Running / Thinking", "Blue pill with a slight breathing glow; the pill stays still and only its glow swells gently."),
        ("awaiting", "Awaiting Approval", "Amber pill: action is needed."),
        ("error", "Blocked / Build Error", "Red pill: error, blocked, or output limit."),
        ("completed", "Task Completed", "Green pill: same shape as the others, completed normally."),
    ]
    col_w = (W - 112) / 4
    for index, (key, label, note) in enumerate(states):
        x = round(56 + col_w * index)
        d.text((x, 156), label, font=heading_font, fill=(238, 240, 244, 255))
        # Raw sprite on a dark plate.
        plate = Image.new("RGBA", (232, 112), (25, 28, 36, 255))
        ImageDraw.Draw(plate).rounded_rectangle((0, 0, 231, 111), radius=16, outline=(55, 59, 70, 255), width=1)
        plate.alpha_composite(frames[key].resize((224, 96), Image.Resampling.LANCZOS), (4, 8))
        sheet.alpha_composite(plate, (x, 202))
        d.text((x + 116, 322), "overlay sprite · 28×12 logical px", font=caption_font, fill=(134, 139, 150, 255), anchor="ma")

        # 200% and 100% taskbar buttons.
        b200 = render_mock_button(base, frames[key], 2)
        b100 = render_mock_button(base, frames[key], 1)
        sheet.alpha_composite(b200, (x + 8, 374))
        sheet.alpha_composite(b100, (x + 132, 398))
        d.text((x + 8, 482), "200% button", font=small_font, fill=(134, 139, 150, 255))
        d.text((x + 128, 482), "100% button", font=small_font, fill=(134, 139, 150, 255))
        for line_index, line in enumerate(textwrap.wrap(note, width=42)[:3]):
            d.text((x, 520 + line_index * 23), line, font=caption_font, fill=(190, 194, 202, 255))

    y = 658
    d.text((56, y), "Running / Thinking — softly breathing glow (10 frames, 2 s loop, no scrolling)", font=heading_font, fill=(238, 240, 244, 255))
    phases = [0, 2, 4, 6, 8]
    for index, frame in enumerate(phases):
        x = 56 + index * 270
        button = render_mock_button(base, frames[f"running-{frame}"], 2)
        sheet.alpha_composite(button, (x, y + 46))
        d.text((x + 44, y + 152), f"frame {frame} · {frame * RUNNING_FRAME_MS} ms", font=small_font, fill=(134, 139, 150, 255), anchor="ma")
    d.text(
        (56, H - 58),
        "Generated from the same PNG sprites status-companion.exe loads. The mock bot tile is preview context only; DSH supplies its own taskbar icon.",
        font=caption_font,
        fill=(134, 139, 150, 255),
    )
    sheet.save(PREVIEWS / "taskbar-pill-contact-sheet.png", optimize=True)


def main() -> None:
    frames: dict[str, Image.Image] = {}
    for frame in range(RUNNING_FRAMES):
        image = render_pill("running", frame)
        frames[f"running-{frame}"] = image
        image.save(ASSETS / f"pill-running-{frame}.png", optimize=True)
        if frame == 0:
            frames["running"] = image
        print(f"wrote pill-running-{frame}.png")

    for kind in ("awaiting", "error", "completed"):
        image = render_pill(kind)
        frames[kind] = image
        image.save(ASSETS / f"pill-{kind}.png", optimize=True)
        print(f"wrote pill-{kind}.png")

    draw_contact_sheet(frames)
    print(f"wrote {PREVIEWS / 'taskbar-pill-contact-sheet.png'}")


if __name__ == "__main__":
    main()
