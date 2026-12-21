# Silverium Archive // Silver Palace Database

Database statico e bilingue (IT/EN) di **Silver Palace**, costruito sui contenuti del vault Obsidian
[`Bocelli/SPVault`](https://github.com/Bocelli/SPVault) e pubblicato su GitHub Pages:
<https://bocelli.github.io/SilverPalaceArchive/>.

Progetto personale, non il sito ufficiale di CatalystOnline (`silveriumdb.cc` è il loro dominio).

## Come funziona

```
SPVault (Obsidian, git)  →  node sync_spvault.js  →  index.html + data/site-data.js + status.html + data/*.json  →  commit (locale o GitHub Actions)
```

Il **vault è l'unica fonte di verità**. Il sito non scrive mai contenuti: nessun editor, nessuna
password, nessun salvataggio dal browser. I dati vengono rigenerati dal vault.

Lo stesso sync gira in GitHub Actions (`.github/workflows/sync.yml`) a ogni push su `main` e a orari
fissi: se il vault è cambiato, il workflow rigenera i file e li committa da solo. In locale il sync
non fa push: controlli il risultato e pubblichi tu.

| File | Ruolo |
|---|---|
| `index.html` | guscio con scheletro di avvio e codice dell'app; tutte le pagine sono wiki (home, portali, voci, ricerca, lightbox, Novità, tag), generate dai dati |
| `data/site-data.js` | dati della wiki generati dal sync: `GUIDES`, `DEFAULT_*`, `MEDIA_META` (misure delle immagini incorporate nei racconti); caricato prima del codice dell'app |
| `status.html` | diagnostica: **drift** (contenuto del vault senza UI), note vuote nel vault, wikilink senza pagina, cartelle rinominate nel vault, con prompt da copiare |
| `sync_spvault.js` | estrae il vault, riconosce le cartelle rinominate, valida, genera dati e pagine |
| `data/archive.json` `data/drift.json` `data/media.json` | dati generati, leggibili e diffabili; `media.json` è la lista multimediale caricata on demand |
| `_multimedia/` | asset originali (~130 MB) |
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

- **Wiki a portali e voci** — Home con ricerca, poi i portali: Personaggi (21 dossier), NPC (20),
  Fazioni (12, comprese le derivate dai tag), Racconti (5 tra Avvenimenti e Casi, Storia e Quest),
  Sintesi storia, Glossario (45 termini, luoghi, distretti, concetti), Luoghi, Dispacci (30 post
  ufficiali), Guide (18 video), Media (403 asset). Ogni voce ha la sua pagina con codice (`P-01`,
  `D-01`, …), scheda, galleria, collegamenti e tag cliccabili.
- **Novità** — le ultime aggiunte del vault: un post apre la sua voce Dispaccio, una guida la sua
  voce Guida, un asset il lightbox.
- **Ricerca globale** e **sommario tag**: ogni risultato porta alla pagina wiki giusta.
- **Deep link** — `#/voce/<tipo>/<slug>` per le voci, `#/portale/<id>` per i portali. I vecchi
  indirizzi (`#/timeline`, `#/timeline/<id>`, `#/guida`, `#/guida/<id>`, `#/personaggi…`) reindirizzano
  alla pagina corrispondente.
- **Bilingue** — IT/EN salvo in `localStorage`, `<html lang>` aggiornato, chrome tradotta.
- **Stato** (`status.html`) — protetto da password; dice cosa nel vault non ha ancora una UI.

## Quando il vault cambia

Apri `status.html`:

- **Drift**: contenuto del vault che il sito non mostra ancora. Il bottone **Copia prompt** produce il
  testo pronto da incollare in chat per far mappare la UI; poi si rilancia il sync e il contatore scende.
- **Cartelle rinominate nel vault**: se il vault cambia nome a una cartella mappata (è successo con
  `Eventi Importanti` → `Avvenimenti e Casi`), il sync la riconosce dai nomi delle note e la legge lo
  stesso; la rinomina compare nel log, in `status.html` e su Telegram.
- **Note vuote nel vault**: file segnaposto senza testo, immagini o tag. Non sono drift: il sito le
  mostra appena il vault le riempie.
- **Wikilink senza pagina**: link nei racconti a voci che il sito non ha (nota mancante o vuota),
  con i racconti che li citano e un prompt da copiare.

Le regole di mappatura stanno in `docs/DATA-CONTRACT.md`.
