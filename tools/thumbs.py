"""Thumbnail leggere per le card e versioni medie per voci e gallerie (Pillow). Originali intatti.

Uso: python tools/thumbs.py
Output: _thumbs/<stesso path relativo>.jpg      (larghezza max 420, q74, senza EXIF)
        _thumbs/<stesso path relativo>.m.webp   (larghezza max 960, q76, per voci e gallerie;
                                                 l'originale resta nel lightbox e nello zoom)
        _thumbs/<stesso path relativo>.w.jpg    (copertina 16:9 1280x720 per la card
                                                 grande "In evidenza"; solo per Storia,
                                                 Sintesi Patch e Fazioni; le immagini molto
                                                 lunghe mostrano l'inizio, dove c'e' il titolo)
"""
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "_multimedia")
DST = os.path.join(ROOT, "_thumbs")
MAX_W = 420
QUALITY = 74
MID_W = 960
MID_QUALITY = 76
WIDE_DIRS = ("Storia", "Sintesi Patch", "Fazioni")
WIDE_W, WIDE_H = 1280, 720
WIDE_QUALITY = 78
WIDE_FOCUS = 0.35
# Le tavole lunghe (es. Appunti 1.0, 3960x19396) hanno titolo e incipit in alto:
# il ritaglio a 35% mostrava solo una fascia di testo poco leggibile.
TALL_RATIO = 1.6
EXTS = (".jpg", ".jpeg", ".png", ".webp")


def save_wide(im, out):
    """Ritaglio 16:9: inizio per le immagini molto lunghe, altrimenti 35% in alto."""
    w, h = im.size
    if w * 9 >= h * 16:
        cw = max(1, round(h * 16 / 9))
        x0 = round((w - cw) / 2)
        im = im.crop((x0, 0, x0 + cw, h))
    else:
        ch = max(1, round(w * 9 / 16))
        focus = 0.0 if h > w * TALL_RATIO else WIDE_FOCUS
        y0 = round((h - ch) * focus)
        im = im.crop((0, y0, w, y0 + ch))
    im = im.resize((WIDE_W, WIDE_H), Image.LANCZOS)
    im.save(out, "JPEG", quality=WIDE_QUALITY, optimize=True, progressive=True)


made = made_wide = made_mid = skipped = failed = 0

for base, _dirs, files in os.walk(SRC):
    for name in files:
        if not name.lower().endswith(EXTS):
            continue
        src = os.path.join(base, name)
        rel = os.path.relpath(src, SRC)
        out = os.path.join(DST, os.path.splitext(rel)[0] + ".jpg")
        out_wide = os.path.splitext(out)[0] + ".w.jpg"
        out_mid = os.path.splitext(out)[0] + ".m.webp"
        want_wide = rel.split(os.sep)[0] in WIDE_DIRS
        os.makedirs(os.path.dirname(out), exist_ok=True)
        mtime = os.path.getmtime(src)
        need = not (os.path.exists(out) and os.path.getmtime(out) >= mtime)
        need_wide = want_wide and not (os.path.exists(out_wide) and os.path.getmtime(out_wide) >= mtime)
        need_mid = not (os.path.exists(out_mid) and os.path.getmtime(out_mid) >= mtime)
        if not need and not need_wide and not need_mid:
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
                if need_mid:
                    mid = im
                    if mid.width > MID_W:
                        mid = mid.resize((MID_W, max(1, round(mid.height * MID_W / mid.width))), Image.LANCZOS)
                    mid.save(out_mid, "WEBP", quality=MID_QUALITY, method=4)
            if need:
                made += 1
            if need_wide:
                made_wide += 1
            if need_mid:
                made_mid += 1
        except Exception as exc:  # noqa: BLE001 - un file rotto non deve fermare il sync
            failed += 1
            print(f"ERRORE {rel}: {exc}", file=sys.stderr)

print(f"thumbs: {made} create, {made_mid} medie, {made_wide} copertine, {skipped} già aggiornate, {failed} errori")
