# Architettura — Silverium Archive

## Flusso

```
Bocelli/SPVault  (Obsidian, git)            <- unica fonte di verità
        │
        │  git pull + copia content/_Multimedia -> _multimedia/
        ▼
sync_spvault.js  (Node, zero dipendenze)
        │  1. parse markdown bilingue + tag
        │  2. deriva fazioni, lessico, dispatch, multimedia
        │  3. rileva drift (contenuto che la UI non sa mostrare)
        │  4. valida lo schema (assert) — se fallisce NON scrive
        ▼
data/archive.json  data/drift.json  data/site-data.js
data/media.json    (dal sync)       (GUIDES, DEFAULT_*, MEDIA_META)
        │                     │
        ▼                     ▼
index.html (guscio + app)   status.html (drift iniettato)
        │
        ▼
git commit  →  push manuale  →  GitHub Pages (main + gh-pages)
```

`push` è manuale: il sync non pubblica più da solo.

## index.html

File unico, nessun bundler. CSS Tailwind statico inline (nessun CDN), font in `fonts/`. I dati della wiki
(`GUIDES`, `DEFAULT_*`, `MEDIA_META` con le misure delle immagini dei racconti) stanno in
`data/site-data.js`, caricato prima dello script dell'app; in `index.html` restano solo `SDB_VERSION` e
`SDB_DRIFT_COUNT`. All'avvio `index.html` mostra uno scheletro statico (`.boot-skel` + `html.app-booting`)
che viene rimosso al primo disegno della pagina. `sync_spvault.js` e `tools/sync_guides.js` scrivono
`data/site-data.js`; il sync non inietta più i dati in `index.html`.

| Blocco | Contenuto |
|---|---|
| `<head>` | font Playfair/Inter, meta, OG/Twitter, JSON-LD |
| header | brand centrato, utility (lingua + link `status.html`), nav |
| `main` | 5 viste: `characters` (tab roster + NPC), `timeline`, `factions`, `lexicon`, `multimedia` |
| drawer | scheda personaggio, 5 tab: bio, hidden, gallery, media, notes |
| lightbox | immagini e video YouTube |
| script | dati `DEFAULT_*` iniettati + rendering + router hash |

Routing: `#/personaggi`, `#/personaggi/npc`, `#/personaggi/<id>`, `#/timeline`, `#/fazioni`, `#/lessico`, `#/multimedia`.
Il back del browser funziona perché ogni vista e ogni scheda scrivono nell'hash.

## Funzioni del front-end

- `setView(v)` — cambia vista, aggiorna nav e hash.
- `renderRoster` / `filterRoster` / `setFactionFilter` — griglia, ricerca, pillole.
- `setRosterTab` / `renderNpcs` — tab Personaggi / NPC & Menzionati, card compatte senza drawer.
- `openCharacterDrawer(id)` / `closeCharacterDrawer()` — scheda, popola i 5 tab.
- `renderTimeline` / `renderFactions` / `renderLexicon` / `renderMultimedia` — viste dati.
- `setLanguage(l)` — IT/EN, persistito in `localStorage.sdb_lang`, aggiorna `<html lang>` e la chrome.
- `esc(v)` — escaping HTML di ogni stringa proveniente dal vault.

## Vincoli tecnici
- GitHub Pages: solo file statici, `.nojekyll` presente (necessario per `_multimedia/`).
- Asset originali in `_multimedia/`: le card usano le thumb in `_thumbs/` (420 px, o `.w.jpg` 16:9 per Storia/Sintesi/Fazioni), voci e gallerie usano `srcset` con WebP piccolo (480 px) e medio (960 px), il lightbox e lo zoom usano il WebP grande (1600 px) con ripiego sull'originale; le immagini dei racconti hanno `width`/`height` da `MEDIA_META.dims`. La lista multimediale (`data/media.json`) e l'indice di ricerca si caricano solo quando servono; il portale Media mostra 36 elementi alla volta.
- Fluidità: memoria di posizione e filtri per voce di cronologia (`scrollMem`, `sessionStorage` `sdb_scroll_mem`, `history.scrollRestoration = 'manual'`), View Transitions scheda→voce quando supportate, preload dell'immagine della voce al passaggio/tocco/focus, `content-visibility: auto` su righe elenco, figure e gallerie, barra in alto senza `backdrop-filter`, tutto spento con `prefers-reduced-motion`.
- Nessun backend: se in futuro serve scrittura da browser, serve un host con Worker/Node (Sites + D1 o Keystatic).
