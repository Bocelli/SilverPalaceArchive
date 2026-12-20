"""Thumbnail leggere per le card (Pillow). Originali intatti.

Uso: python tools/thumbs.py
Output: _thumbs/<stesso path relativo>.jpg  (larghezza max 420, q74, senza EXIF)
        _thumbs/<stesso path relativo>.w.jpg  (copertina 16:9 1280x720 per la card
        grande "In evidenza"; solo per Storia, Sintesi Patch e Fazioni)
"""
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "_multimedia")
DST = os.path.join(ROOT, "_thumbs")
MAX_W = 420
QUALITY = 74
WIDE_DIRS = ("Storia", "Sintesi Patch", "Fazioni")
WIDE_W, WIDE_H = 1280, 720
WIDE_QUALITY = 78
WIDE_FOCUS = 0.35
EXTS = (".jpg", ".jpeg", ".png", ".webp")


def save_wide(im, out):
    """Ritaglio 16:9 con lo stesso fuoco (centro, 35% in alto) della card In evidenza."""
    w, h = im.size
    if w * 9 >= h * 16:
        cw = max(1, round(h * 16 / 9))
        x0 = round((w - cw) / 2)
        im = im.crop((x0, 0, x0 + cw, h))
    else:
        ch = max(1, round(w * 9 / 16))
        y0 = round((h - ch) * WIDE_FOCUS)
        im = im.crop((0, y0, w, y0 + ch))
    im = im.resize((WIDE_W, WIDE_H), Image.LANCZOS)
    im.save(out, "JPEG", quality=WIDE_QUALITY, optimize=True, progressive=True)


made = made_wide = skipped = failed = 0

for base, _dirs, files in os.walk(SRC):
    for name in files:
        if not name.lower().endswith(EXTS):
            continue
        src = os.path.join(base, name)
        rel = os.path.relpath(src, SRC)
        out = os.path.join(DST, os.path.splitext(rel)[0] + ".jpg")
        out_wide = os.path.splitext(out)[0] + ".w.jpg"
        want_wide = rel.split(os.sep)[0] in WIDE_DIRS
        os.makedirs(os.path.dirname(out), exist_ok=True)
        mtime = os.path.getmtime(src)
        need = not (os.path.exists(out) and os.path.getmtime(out) >= mtime)
        need_wide = want_wide and not (os.path.exists(out_wide) and os.path.getmtime(out_wide) >= mtime)
        if not need and not need_wide:
            skipped += 1
            continue
        try:
            with Image.open(src) as im:
                im = im.convert("RGB")
                if need:
                    thumb = im
                    if thumb.width > MAX_W:
                        thumb = thumb.resize((MAX_W, max(1, round(thumb.height * MAX_W / thumb.width))), Image.LANCZOS)
                    thumb.save(out, "JPEG", quality=QUALITY, optimize=True, progressive=True)
                if need_wide:
                    save_wide(im, out_wide)
            if need:
                made += 1
            if need_wide:
                made_wide += 1
        except Exception as exc:  # noqa: BLE001 - un file rotto non deve fermare il sync
            failed += 1
            print(f"ERRORE {rel}: {exc}", file=sys.stderr)

print(f"thumbs: {made} create, {made_wide} copertine, {skipped} già aggiornate, {failed} errori")
