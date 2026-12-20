"""Varianti leggere degli sticker "Only in Silvernia" (Pillow). Originali 512px intatti.

Uso: python tools/stickers_variants.py
Output:
  _stickers/only-in-silvernia/sm/vol-XX/NN.webp      384px, animazione conservata (q60, alpha 60)
  _stickers/only-in-silvernia/poster/vol-XX/NN.webp  primo fotogramma 512px (per prefers-reduced-motion)
"""
import os
import shutil
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "_stickers", "only-in-silvernia")
VOLS = ("vol-01", "vol-02", "vol-03")
SIZE = 384
QUALITY = 60
ALPHA_QUALITY = 60
POSTER_QUALITY = 80
POSTER_ALPHA_QUALITY = 80


def needs(src, dst):
    return not (os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src))


made_sm = made_poster = skipped = failed = 0

for vol in VOLS:
    for i in range(1, 17):
        name = f"{i:02d}.webp"
        src = os.path.join(SRC, vol, name)
        if not os.path.exists(src):
            continue
        sm = os.path.join(SRC, "sm", vol, name)
        poster = os.path.join(SRC, "poster", vol, name)
        os.makedirs(os.path.dirname(sm), exist_ok=True)
        os.makedirs(os.path.dirname(poster), exist_ok=True)
        want_sm = needs(src, sm)
        want_poster = needs(src, poster)
        if not want_sm and not want_poster:
            skipped += 1
            continue
        try:
            with Image.open(src) as im:
                animated = getattr(im, "is_animated", False) and getattr(im, "n_frames", 1) > 1
                if want_poster:
                    if animated:
                        im.seek(0)
                        frame = im.convert("RGBA").resize((512, 512), Image.LANCZOS)
                        frame.save(poster, "WEBP", quality=POSTER_QUALITY, alpha_quality=POSTER_ALPHA_QUALITY, method=4)
                    else:
                        shutil.copyfile(src, poster)
                    made_poster += 1
                if want_sm:
                    if animated:
                        frames, durations = [], []
                        for idx in range(im.n_frames):
                            im.seek(idx)
                            frames.append(im.convert("RGBA").resize((SIZE, SIZE), Image.LANCZOS))
                            durations.append(im.info.get("duration", 100))
                        frames[0].save(
                            sm, "WEBP", save_all=True, append_images=frames[1:],
                            duration=durations, loop=im.info.get("loop", 0),
                            quality=QUALITY, alpha_quality=ALPHA_QUALITY, method=4,
                        )
                    else:
                        im.convert("RGBA").resize((SIZE, SIZE), Image.LANCZOS).save(
                            sm, "WEBP", quality=72, alpha_quality=80, method=4
                        )
                    made_sm += 1
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print(f"ERRORE {vol}/{name}: {exc}", file=sys.stderr)

print(f"stickers: {made_sm} sm, {made_poster} poster, {skipped} già aggiornati, {failed} errori")
