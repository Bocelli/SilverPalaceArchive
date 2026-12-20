# Silverium Archive // Silver Palace Database

Database statico e bilingue (IT/EN) di **Silver Palace**, costruito sui contenuti del vault Obsidian
[`Bocelli/SPVault`](https://github.com/Bocelli/SPVault) e pubblicato su GitHub Pages:
<https://bocelli.github.io/SilverPalaceArchive/>.

Progetto personale, non il sito ufficiale di CatalystOnline (`silveriumdb.cc` è il loro dominio).

## Come funziona

```
SPVault (Obsidian, git)  →  node sync_spvault.js  →  index.html + data/site-data.js + status.html + data/*.json  →  push manuale
```

Il **vault è l'unica fonte di verità**. Il sito non scrive mai contenuti: nessun editor, nessuna
password, nessun salvataggio dal browser. I dati vengono rigenerati dal vault.

| File | Ruolo |
|---|---|
| `index.html` | wiki completa (home, portali, voci, ricerca, lightbox, Novità, Stato) più le viste legacy Timeline e Guida; guscio con scheletro di avvio e codice dell'app |
| `data/site-data.js` | dati della wiki generati dal sync: `GUIDES`, `DEFAULT_*`, `MEDIA_META` (misure delle immagini incorporate nei racconti); caricato prima del codice dell'app |
| `status.html` | diagnostica: cosa c'è nel vault e non ha ancora una UI (**drift**) + prompt da copiare |
| `sync_spvault.js` | estrae il vault, valida, genera dati e pagine |
| `data/archive.json` `data/drift.json` `data/media.json` | dati generati, leggibili e diffabili; `media.json` è la lista multimediale caricata on demand |
| `_multimedia/` | asset originali (130 MB) |
| `_thumbs/` | versioni leggere: card (420 px, q74), WebP piccolo 480 px, medio 960 px, grande 1600 px (lightbox e zoom), copertine 16:9 (1280×720) |
| `_stickers/` | 48 sticker "Only in Silvernia" (512 px) con varianti telefono 384 px e poster statici |
| `fonts/` | Playfair Display e Inter in WOFF2, ospitati in locale |
| `tools/thumbs.py` `tools/stickers_variants.py` | rigenerano thumb, versioni WebP piccole/medie/grandi, copertine e varianti sticker con Pillow |
| `docs/` | architettura, contratto dati e `TRAIL.md` (mappa dei punti di contatto + registro) |

## Uso

```powershell
# 1. sincronizza dal vault (genera dati, pagine, thumb, commit locale)
.\sync.bat

# 2. pubblica (manuale, di proposito)
git push origin main
git push origin main:gh-pages

# anteprima locale
python -m http.server 3000
# → http://localhost:3000
```

Il sync non fa push: controlli il risultato su `http://localhost:3000` e pubblichi quando sei convinto.

## Cosa c'è nel sito

- **Personaggi** — 19 dossier con card 1:2, ricerca live, filtro per fazione, scheda a 5 tab
  (lore bilingue, pagine segrete, galleria, trailer, note).
- **Timeline** — 21 dispatch con data reale (dal commit git del file), raggruppati per mese.
- **Fazioni** — 10 fazioni, incluse quelle presenti nel vault solo tramite tag.
- **Glossario** — termini, luoghi, distretti.
- **Multimedia** — 75 asset indicizzati per categoria, con lightbox e player YouTube.
- **Deep link** — ogni vista e ogni scheda hanno un indirizzo: `#/personaggi/case_alf`, `#/fazioni`, `#/multimedia`.
- **Bilingue** — IT/EN salvo in `localStorage`, `<html lang>` aggiornato, chrome tradotta.

## Quando il vault cambia

Apri `status.html`: se compare qualcosa lì, il content creator ha aggiunto un file, una sezione o un
tag che il sito non mostra ancora. Il bottone **Copia prompt** produce il testo pronto da incollare in
chat per far mappare la UI; poi si rilancia il sync e il contatore scende.

Le regole di mappatura stanno in `docs/DATA-CONTRACT.md`.
