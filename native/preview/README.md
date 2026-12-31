# Taskbar pill previews

[taskbar-pill-contact-sheet.png](taskbar-pill-contact-sheet.png) is a developer preview of the taskbar-status overlay. It shows the four states on a mock Windows 11 taskbar button at 200% and 100% scaling, plus the running glow phases. The mock base icon is preview context only; in DSH the pill is drawn underneath DeepSeek Harness's own taskbar icon.

The overlay artwork is in `assets/`:

- `pill-running-0.png` … `pill-running-9.png` — 10 frames of the blue pill with a slight breathing glow (2-second loop, 16×3 logical px pill in a 28×12 logical canvas, 224×96 px sprites)
- `pill-awaiting.png` — amber pill
- `pill-error.png` — red pill
- `pill-completed.png` — green pill, same shape as the others

These PNG sprites are what `status-companion.exe` loads. The helper draws them into a tiny click-through layered window at the Windows 11 running-pill position under the DSH taskbar icon (16×3 logical px pill, 5 px bottom margin, centered). It covers the system pill with a taskbar-background capsule sampled from the taskbar button, so the system pill does not show through. There is no badge glyph, no native progress line, and no status-card paint code. The settings key renders matching pills in CSS rather than embedding image files.

## Regenerating

```powershell
python scripts/make_assets.py
```

The script uses Pillow and NumPy, regenerates every PNG in `assets/`, and rewrites `native/preview/taskbar-pill-contact-sheet.png`.
