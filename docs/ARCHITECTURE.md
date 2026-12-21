# Architettura — Silverium Archive

## Flusso

```
Bocelli/SPVault  (Obsidian, git)            <- unica fonte di verità
        │
        │  git pull + copia content/_Multimedia -> _multimedia/
        ▼
sync_spvault.js  (Node, zero dipendenze)
        │  0. riconosce le cartelle rinominate nel vault (dai nomi delle note)
        │  1. parse markdown bilingue + tag
        │  2. deriva fazioni, lessico, dispatch, multimedia
        │  3. rileva drift (contenuto che la UI non sa mostrare)
        │  4. valida lo schema e il calo di voci — se fallisce NON scrive
        ▼
data/archive.json  data/drift.json  data/site-data.js
data/media.json    (dal sync)       (GUIDES, DEFAULT_*, MEDIA_META)
        │                     │
        ▼                     ▼
index.html (guscio + app)   status.html (drift, note vuote, wikilink, rinomine)
        │
        ▼
commit  →  push su main e gh-pages  →  GitHub Pages
```

In GitHub Actions (`.github/workflows/sync.yml`) il sync gira a ogni push su `main` e a orari fissi
(con un gate che salta i doppioni): se il vault è cambiato, il workflow committa da solo i file
rigenerati. In locale il sync non fa push: si controlla e si pubblica a mano.

## Rinomini di cartella nel vault

Se il vault cambia nome a una cartella mappata (es. `Eventi Importanti` → `Avvenimenti e Casi`), il
sync confronta i nomi delle note della cartella nuova con le voci dell'ultima pubblicazione
(`data/archive.json`) e la mappa da solo. La mappa resta in `archive.json` (`root_map`), il rinomino
del run corrente in `root_renames`: finiscono nel log, in `status.html` e nel messaggio Telegram. Se
una cartella non si riconosce, il sync si ferma senza scrivere e il messaggio d'errore (anche su
Telegram, via `.sync-error.json`) elenca le cartelle nuove non mappate e quelle attese mancanti.

## index.html

File unico, nessun bundler. CSS Tailwind statico inline (nessun CDN), font in `fonts/`. I dati della
wiki (`GUIDES`, `DEFAULT_*`, `MEDIA_META` con le misure delle immagini dei racconti) stanno in
`data/site-data.js`, caricato prima dello script dell'app; in `index.html` restano solo `SDB_VERSION` e
`SDB_DRIFT_COUNT`. All'avvio `index.html` mostra uno scheletro statico (`.boot-skel` + `html.app-booting`)
che viene rimosso al primo disegno della pagina. `sync_spvault.js` e `tools/sync_guides.js` scrivono
`data/site-data.js` e gli script iniettano in `status.html` drift, meta, note vuote e wikilink.

| Blocco | Contenuto |
|---|---|
| `<head>` | font Playfair/Inter, meta, OG/Twitter, JSON-LD |
| `#wiki-shell` | barra in alto (ricerca, lingua, Novità, Stato), ricerca globale, `#app` (pagine wiki), piede |
| overlay | lightbox immagini (`#lightbox`), sommario tag (`#tag-drawer`), Novità (`#whatsnew-drawer`) |
| script 1 | `I18N`, Novità, sommario tag, lightbox, overlay (`#/art/`, `#/tag/`, `#/novita`) |
| script 2 (`#wiki-script`) | dati (`buildData`), pagine e voci, ricerca, router wiki |

Routing: `#/` home, `#/portale/<id>` portali (`personaggi`, `npc`, `fazioni`, `racconti`, `sintesi`,
`glossario`, `luoghi`, `dispacci`, `guide`, `media`), `#/voce/<tipo>/<slug>` voci, `#/tutte`,
`#/modifiche`, `#/cerca?q=…`. Gli overlay hanno indirizzi propri: `#/art/<src>`, `#/tag/<tag>`,
`#/novita`. I vecchi indirizzi delle viste legacy (`#/timeline`, `#/timeline/<id>`, `#/guida`,
`#/guida/<id>`, `#/personaggi…`) vengono reindirizzati da `legacyRedirect()` alla pagina wiki
corrispondente. Il back del browser funziona perché ogni pagina e ogni overlay scrivono nell'hash.

## Funzioni del front-end

- `buildData()` — costruisce voci, media e `linkMap` (wikilink) dai dati di `site-data.js`; si rigenera al cambio lingua.
- `renderBaseRoute(h)` / `renderEntry(e)` / `renderPortal(id)` — disegnano pagine e voci wiki.
- `legacyRedirect(h)` — mappa i vecchi hash sulle pagine wiki.
- `openSearch` / `renderSearch` / `selectSearchResult` — ricerca globale.
- `openTagDrawer` / `closeTagDrawer` — sommario tag (`#/tag/<tag>`); le righe Dispaccio aprono `#/voce/dispaccio/<slug>`.
- `openImageLightbox` / `openLightbox` / `closeLightbox` — lightbox asset (`#/art/<src>`).
- `openWhatsNew` / `renderWhatsNew` — Novità: ogni riga apre il lightbox o la voce esatta (`#/voce/dispaccio/…`, `#/voce/guida/…`).
- `setLanguage(l)` — IT/EN, persistito in `localStorage.sdb_lang`, aggiorna `<html lang>`, la chrome e i contenuti.
- `esc(v)` — escaping HTML di ogni stringa proveniente dal vault.

## Vincoli tecnici
- GitHub Pages: solo file statici, `.nojekyll` presente (necessario per `_multimedia/`).
- Asset originali in `_multimedia/`: le card usano le thumb in `_thumbs/` (420 px, o `.w.jpg` 16:9 per Storia/Sintesi/Fazioni), voci e gallerie usano `srcset` con WebP piccolo (480 px) e medio (960 px), il lightbox e lo zoom usano il WebP grande (1600 px) con ripiego sull'originale; le immagini dei racconti hanno `width`/`height` da `MEDIA_META.dims`. La lista multimediale (`data/media.json`) e l'indice di ricerca si caricano solo quando servono; il portale Media mostra 36 elementi alla volta.
- Fluidità: memoria di posizione e filtri per voce di cronologia (`scrollMem`, `sessionStorage` `sdb_scroll_mem`, `history.scrollRestoration = 'manual'`), View Transitions scheda→voce quando supportate, preload dell'immagine della voce al passaggio/tocco/focus, `content-visibility: auto` su righe elenco, figure e gallerie, barra in alto senza `backdrop-filter`, tutto spento con `prefers-reduced-motion`.
- Nessun backend: se in futuro serve scrittura da browser, serve un host con Worker/Node (Sites + D1 o Keystatic).
