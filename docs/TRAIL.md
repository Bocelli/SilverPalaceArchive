# TRAIL — dove mettere le mani

Mappa dei punti di contatto del progetto, pensata per non rileggere 5000 righe la volta dopo.
Flusso completo e schema dei dati: [`ARCHITECTURE.md`](ARCHITECTURE.md), [`DATA-CONTRACT.md`](DATA-CONTRACT.md).

**Uso**: prima di toccare qualcosa, trova la riga giusta qui sotto; a lavoro finito aggiungi una riga al
[registro](#7-registro). Le righe sono indicative (cambiano a ogni modifica): cerca il nome della funzione,
non il numero.

## 1. Catena dei dati

```
spvault_repo/content/  →  sync_spvault.js  →  data/archive.json + drift.json
                                            →  DEFAULT_* iniettati in index.html / status.html
                                            →  commit locale  →  push  →  Actions (sync.yml)  →  gh-pages
```

Il browser legge solo `data/*.json` e i `DEFAULT_*`: non scrive mai. Se un contenuto non arriva nel sito,
il problema è in `sync_spvault.js`, non nella UI.

## 2. `sync_spvault.js` (sezioni numerate)

| Sezione | Contenuto | Quando ci vai |
|---|---|---|
| `// 1.` | copia `_Multimedia` del vault | nuovi asset |
| `// 2.` | parse personaggi, `resolveLinks` | campi scheda, legami |
| `// 3.` | fazioni derivate dai tag | nuove fazioni |
| `// 4.` | lessico (Dizionario, Distretti, Terminologia) | nuove categorie di card |
| `// 4b.` | NPC & Menzionati | tab NPC |
| `// 4c.` | Concetti Chiave (prosa o soli tag) | nuova categoria glossario |
| `// 5.` | dispatch da `Post Ufficiali` | post, trailer, eventi |
| `// 6.` | scansione multimedia | gallerie, sticker |
| `// 7.` | `knownRoots` + drift strutturale | nuova cartella nel vault |
| `// 8.` | validazione bloccante (assert) | schema dati |
| `// 9.` | scrittura JSON + iniezione `DEFAULT_*` | output |
| `// 10.` | thumbs WebP | immagini pesanti |
| `// 11.` | commit locale | — |

Ancore utili: `FACTION_TAGS` (~L193), `slugify` (~L212), `resolveLinks` (~L219), `noteTags` (~L244),
`knownRoots` (~L847), `fingerprint` + `version` (~L916). La versione è `spvault_sync_<sha1(fingerprint)>`:
se i dati non cambiano, il bot non committa.

## 3. `index.html`

Due `<script>`: config Tailwind e app (quella lunga). Nell'app, in ordine:

| Blocco | Funzioni / id | Note |
|---|---|---|
| i18n | `I18N.it`, `I18N.en`, `t()`, `setLanguage` | ogni chiave va in **entrambe** le lingue |
| markup | `#roster-tabs`, `#char-search`, `#faction-filter`, `#tag-drawer`, `#lightbox`, `#char-drawer` | z-index: scheda 50, sommario tag 60, lightbox 70 |
| router | `setHash`, `route`, `consumeHistoryEntry` | `routeSilent` evita doppie voci; la chiusura consuma la voce solo se `history.state` è nostro |
| viste | `setView`, `renderRoster`, `renderTimeline`, `renderFactions`, `renderLexicon`, `renderMultimedia` | una vista = un `render*` |
| roster | `renderRosterTabs`, `setRosterTab`, `renderNpcs`, `populateFactionFilter`, `updateRosterCount` | la tendina fazioni è tab-aware |
| scheda | `_openCharacterDrawer`, `_closeCharacterDrawer`, `drawerCloseTimer` | annulla il timer di chiusura all'apertura |
| sommario tag | `tagIndex`, `openTagDrawer`, `closeTagDrawer`, `openLinked{Character,Faction,Npc,Concept}`, `openMediaFromTag` | hash `#/tag/<tag>` |
| media | `openLightbox`, `closeLightbox`, `openImageLightbox`, `openVideoLightbox` | hash `#/art/<src>` |

## 4. Ricette

- **Nuovo campo dal vault**: parse in sezione 2 → `validate` (8) → `DATA-CONTRACT.md` → render nello stesso blocco → indice di ricerca (`searchableText` / `npcSearchableText`).
- **Nuovo tipo di nota**: cartella in `knownRoots` (7) → sezione di parse (2–6) → `categoryLabel`/`LEXICON_CATEGORY` se è una card → render.
- **Nuova vista**: voce in nav → `SLUG_VIEW` → `setView` → `render*` → i18n.
- **Nuovo link a un'entità**: `slugifyClient` + `esc` nell'`onclick` → `openLinked*` → aggiungi la voce in `tagIndex` così compare anche nelle diramazioni.
- **Nuovo asset**: file in `_multimedia/` → `tools/thumbs.py` → sezione 6.

## 5. Trappole già pagate

1. **Storico**: un click = una voce. Indietro deve tornare al sommario, mai alla scheda sotto; il sommario resta aperto sotto il lightbox (z 60 < 70) per non far lampeggiare la pagina. La chiusura passa da `consumeHistoryEntry('tag'|'art', chiave)`: se lo stato non è nostro (link incollato, `history.state` nullo) sostituisce la voce con `#/personaggi` invece di fare `back()`, altrimenti si esce dal sito.
2. **Cache**: GitHub Pages e il browser tengono `index.html` vecchio. Verifica sempre con `?cb=<numero>`.
3. **CRLF**: i file hanno `\r\n`. Le patch Python devono tollerarlo (`-->\r\n`), e `write_file`/`str_replace` non scrivono sul path reale del progetto: si passa da script in `$TEMP`.
4. **`drawerCloseTimer`**: 320 ms; se riapri prima, va azzerato o la scheda si richiude da sola.
5. **Tag**: un tag non censito in `FACTION_TAGS` non è un legame: resta chip cliccabile. Non forzare la mappatura.
6. **Zero dipendenze**: niente npm nel sito; il sync usa solo la stdlib di Node.
7. **Esc e livelli**: il listener `Escape` chiude **un livello per volta** — lightbox, poi sommario tag, poi scheda. Non richiamare tutti i `close*` insieme: sopra una foto chiudeva anche la scheda sotto e lasciava una voce di storico in più (il Back riapriva l'immagine).

## 6. Verifiche minime

```bash
node sync_spvault.js --no-pull --no-commit --no-thumbs   # rigenera e validata i dati
node --check <estratto dell'ultimo <script> di index.html> # sintassi app
curl -s "https://bocelli.github.io/SilverPalaceArchive/?cb=$(date +%s)" | grep -c roster-tab-npcs
node tools/notify_telegram.js --status success --dry-run  # messaggio Telegram senza inviarlo
```

## 7. Registro

| Data | Commit | Punti toccati | Perché |
|---|---|---|---|
| 2026-11-26 | `d01e22b` | sync 2–9 | ordine di lettura stabile, niente gitlink del vault |
| 2026-11-27 | `78232b5` | sync 2/4b/4c/7/9, `index.html` (roster, sommario tag, router, drawer), `status.html`, docs | tab NPC, tag e legami cliccabili, storico proprio |
| 2026-11-27 | locale | `index.html` `renderRosterTabs`, listener `Escape`, `consumeHistoryEntry` | `aria-label` coerente con la tab; Esc un livello per volta; i link incollati non portano fuori dal sito |
| 2026-11-29 | `fb68583` | sync 1–10, `data/*.json`, `DEFAULT_*`, 3 asset + miniature | Skink e Susan Hidden Pages, Official Launch Special Preview e Lore Trailer dal vault; post 21 → 23, asset 85 → 88 |
| 2026-11-29 | `ca63020` + `939b194` (fork `Bocelli/SPVault`) | `.github/workflows/sync-upstream.yaml` | `--ff-only` impossibile: il fork ha un commit suo, quindi il sync si fermava appena upstream avanzava; ora merge normale |
| 2026-11-29 | `c4a89f4` | `index.html` `renderTimeline` | i tag dei post erano `<span>` morti, ora aprono il sommario come nel resto del sito |
| 2026-11-30 | `17f5a47` (fork `Bocelli/SPVault`) | `.github/workflows/sync-upstream.yaml` | il merge di upstream moriva in 13 s con `empty ident name`: nel runner non esiste identità git. I run "verdi" erano solo quelli senza nulla da mergiare |
| 2026-11-30 | `2e9b357` (fork `Bocelli/SPVault`) | `.github/workflows/sync-upstream.yaml` | input `force`: a upstream fermo costruisce un merge vuoto con `commit-tree` (per `merge` non esiste `--allow-empty`) e una guardia sui due parent rende rosso il run se il merge commit non nasce. **Prova**: un run `force` verde significa che il percorso di merge è stato davvero eseguito |
| 2026-11-30 | `dad6809` | `sync_spvault.js` 4c + `POST_CATEGORY`, `index.html` `renderLexicon`, `data/*.json`, `status.html` | due drift chiusi: Silverium (nota di soli tag) ora è card del Glossario con i tag; `Trailers/Lore` → `Lore Trailer`, così il post ha un tipo nel filtro Timeline |
| 2026-11-30 | `aeb2adf` | `index.html` `tagIndex`, `openTagDrawer`, `renderLexicon`, `openLinkedConcept`, i18n, `docs/DATA-CONTRACT.md` | i tag della card di soli tag aprivano un sommario vuoto: ora `lexicon` è indicizzato e il drawer ha la sezione Glossario che porta alla card |
| 2026-11-30 | `b14b2a1` (sito), poi `0098143` | `.github/workflows/sync.yml` | input `force`: senza drift fa `git commit --allow-empty` e una guardia su `HEAD` fa fallire il run se il commit non nasce. **Prova**: un run `force` verde significa che commit e push su `main`+`gh-pages` sono passati, non il solo ramo "niente da fare" |
| 2026-12-01 | `ee26a54` | `index.html` `factionHasText`, `renderFactions`, `tagIndex`, `renderHeaderRegister`, `docs/DATA-CONTRACT.md` | le fazioni con `index.md` segnaposto uscivano con "nessuna scheda dedicata": ora una fazione senza `desc_it`/`desc_en` non compare (tab, registro, sommario tag) e riappare da sola al sync che riempie la prosa |
| 2026-12-05 | `ad07ba1` | `sync_spvault.js` `notesIn`/`bilingualSegments`/`knownSections`, `index.html` `creator_notes_*` + tab Appunti, `docs/DATA-CONTRACT.md` | la sezione `###### Note Aggiuntive` dei file di personaggio non era mappata: ora diventa `creator_notes_it`/`creator_notes_en` e la tab Appunti del fascicolo (che c'era ma mostrava sempre la frase fissa) la rende. Drift 1 -> 0 |
| 2026-12-05 | `a37650d` | `sync_spvault.js` `TRADUZIONE_SPLIT`, `bilingualSegments`, `splitBilingual` | la regex del confine en/it era duplicata fra prosa e note: ora e' una costante sola, `splitBilingual` fa solo pulizia e taglio sezioni finali. Sync rigenerato: dati identici, drift 0 |
| 2026-12-05 | `5914796` | `index.html` `renderCreatorNotes`, `#drawer-creator-notes-lang`, `setLanguage`, `docs/DATA-CONTRACT.md` | in EN la nota italiana di Tinsley si leggeva come se fosse inglese: ora il fallback dichiara la lingua originale e si aggiorna anche al cambio lingua a fascicolo aperto |
| 2026-12-05 | `8fa40dc` | `index.html` `bilingualText`, `renderFactions`, `renderCreatorNotes`, `docs/DATA-CONTRACT.md` | in EN una descrizione fazione solo italiana passava per inglese: ora la scelta della lingua e l'etichetta stanno in un helper solo, condiviso con la tab Note |
| 2026-12-05 | `e6c67a0` | `index.html` `I18N` `bilingual.original.it/en`, `bilingualText` | le etichette della lingua originale erano stringhe inline: ora passano da `t()` come il resto dell'interfaccia, una voce per lingua in IT e in EN |
| 2026-12-05 | `47fee84` | `index.html` `renderHiddenSection`, `#drawer-hidden-lang`, `I18N` `hidden.title.fallback`/`hidden.empty`, `setLanguage`, `docs/DATA-CONTRACT.md` | la tab Segrete aveva titolo di riserva e segnaposto inline e in EN non dichiarava la prosa solo italiana: ora vale la regola di `bilingualText`, con i testi nel dizionario |
| 2026-12-05 | `212dfea` | `index.html` `#drawer-hidden-story`/`#drawer-hidden-source`, `renderHiddenSection`, `bilingualText` (`lang`), `I18N` `hidden.source.it/en`, `applyChrome`, `docs/DATA-CONTRACT.md` | la colonna unica visibile diceva 'Testo Originale Elementa (EN)' sopra prosa italiana: ora il pannello e' uno e l'intestazione segue la lingua del testo mostrato |
| 2026-12-05 | `782be4d` | `sync_spvault.js` casi `hidden_story_*`, `index.html` `SEARCH_FIELDS`/`drawerSectionHasContent`, `data/*.json`, `docs/DATA-CONTRACT.md` | `hidden_bio_*` duplicava `hidden_story_*` ma solo in italiano: l'inglese era invisibile. Unificato su `hidden_story_it/en`, che ora il sync scrive in entrambe le lingue |
| 2026-12-05 | `2abb177` | `sync_spvault.js` blocco NPC, `index.html` card NPC, `data/*.json`, `docs/DATA-CONTRACT.md` | `bio_en` era la copia dell'italiano (nota senza `Traduzione` → tutto in `en`). Ora il campo si scrive solo con una traduzione vera e la card mostra la lingua dichiarata |
| 2026-12-05 | `7bb5b76` | `index.html` (`titleOf`, `setDrawerQuote`, card post, card glossario) | Audit completo del sito: titolo/citazione senza fallback, post e glossario senza lingua dichiarata, `<p>` vuoti nei post senza descrizione, def del glossario non escapata |
| 2026-12-05 | `cc36dcc` | `sync_spvault.js` (`changed_at`, `drift_count`, `recent`), `index.html` (tasto Novità, pannelli, pallini), `status.html` (gate password, ultime aggiunte), `docs/DATA-CONTRACT.md` | Le aggiunte del vault ora sono consultabili e cliccabili, e la pagina di stato dice quando qualcosa cambia |
| 2026-12-05 | `eb6822d` | `sync_spvault.js` (`changedAt`, `vaultHeadDate`, fazioni derivate), `index.html` pannello Novità | Le 6 voci senza `changed_at` (2 fazioni derivate, 2 post, 2 termini) sparivano: ora 71/71 hanno una data e l'elenco non è più tagliato a 40 |
| 2026-12-05 | `f62b63a` | `index.html` (filtri Novità: `whatsnew-filters`, `whatsNewFilter`, chiavi i18n) | Con l'archivio che cresce l'elenco diventava lungo: chip per tipo con conteggio, reset su Tutti all'apertura |
| 2026-12-05 | `96bf5fb` | `sync_spvault.js` (date asset: post/copertina/YouTube, commit file, HEAD), `index.html` (Novità multimediale, `openMultimediaCard`, id card), `docs/DATA-CONTRACT.md` | Gli asset non avevano data e restavano fuori dalle Novità: ora 90/90 datati (14 dal post che li annuncia, 5 dal post del trailer, 71 dal commit del file, 0 dal ripiego HEAD) |
| 2026-12-05 | `09bf76b` | `sync_spvault.js` (`recent` con multimedia), `status.html` (testo sezione, etichetta Asset) | Le ultime aggiunte dello status promettevano le voci di Novità senza gli asset: ora li includono e il testo corrisponde |
| 2026-12-05 | `11e745e` | `index.html` (`whatsnew-count`, `unreadWhatsNew`, `markWhatsNewSeen`, visto per id) | Il pallino non diceva quante novità ci fossero: ora è un contatore (99+ oltre 99) che si azzera all'apertura |
| 2026-12-05 | `ec2361c` | `index.html` (`whatsNewUnread`, pill sulle chip, `whatsnew.unread`) | Le chip mostravano solo il totale: ora dicono anche quante voci di quel tipo erano non viste all'apertura |
| 2026-12-05 | `e0e4117` | `sync_spvault.js`, `data/*.json`, `docs/DATA-CONTRACT.md` | Il sync copiava l'inglese in `desc_it`/`def_it`: ora i campi restano vuoti e la UI etichetta la lingua dell'originale |
| 2026-12-05 | `dd74ebf` | `index.html` (gruppi per giorno, routine `#/novita`, focus trap) | 161 voci in un elenco piatto: ora intestazioni di giorno, asset in fondo a parità di data, back che chiude il pannello |
| 2026-12-05 | `dbe5202` | `status.html` (`renderLastRun`) | La pagina di stato non distingueva 'sync mai girato' da 'contenuto invariato': ora mostra l'ultimo run del workflow |
| 2026-12-05 | `2be8562` | `index.html` (`article.is-new`, `markSeenKey`, `fadeCardGlow`, chip live) | Il contatore non diceva dove guardare: ora la scheda non aperta ha un alone discreto che si spegne all'apertura, senza azzerare tutto dal pannello |
| 2026-12-05 | `78dcd2b` | `index.html` (`roster.new`, `aria-label` con `data-base-label`) | L'alone era solo visivo: ora l'etichetta accessibile dice che la scheda è nuova e si aggiorna all'apertura |
| 2026-12-05 | `4c6dfce` | `index.html` (`#whatsnew-filters` con `flex-wrap`, `whatsnew-markall`, `markAllWhatsNewSeen`, chiave `whatsnew.markall`) | Le chip oltre "Post" finivano fuori dal pannello sotto una scrollbar invisibile: ora vanno a capo. Un tasto segna tutte le voci come lette e svuota il counter |
| 2026-12-05 | `a82ff08` | `index.html` (righe Novità a due livelli con `is-fresh`, chip con un solo numero, conteggio nell'intestazione, `p-3` sui tasti icona, `whatsNewScroll`) | Revisione unslop: la lista non diceva quali voci erano nuove e le chip due numeri; bersagli da 24 px su telefono. Resta da chiedere prima: X al posto di Indietro, Tailwind fuori da CDN |
| 2026-12-05 | `7657029` | `index.html` (role/tabindex sulle card media, `a11y.openimage`, gestore Invio/Spazio, pallino con `sm:pr-8`, biografia `max-w-[70ch]`, `showAbout` in fazioni), `status.html` (ritorno all'archivio dal gate) | Visita unslop su tutto il sito: da tastiera 90 asset e le copertine non si aprivano, e il contatore copriva la parola Novità. Solo UI: sync e dati invariati |
| 2026-12-05 | `af2c4bd` | `index.html` (CTA timeline `whitespace-nowrap`, IT/EN `py-1`, `data-i18n-aria` nel chrome) | Passaggio mobile a 375 px: etichetta che va a capo, toggle lingua sotto i 24 px, link del visore senza nome accessibile. Solo UI, sync invariato |
| 2026-12-05 | `fca760a` | `index.html` (`.scroll-fade`, `data-scrollfade`, `syncScrollFades`) | Le strisce che scorrono (navigazione in alto, pill Multimedia) si tagliavano a metà parola: ora sfumano sul bordo destro solo se resta contenuto, senza andare a capo |
| 2026-12-05 | `693dfe6` | `index.html` (`#header-register` a una colonna sotto 360px, celle con `flex-wrap`) | A 320 px il registro dell'header sovrapponeva le cifre alle etichette; da 360 px in su identico. Verificato in Gecko e WebKit |
| 2026-12-09 | `7b433fb` | `sync_spvault.js` (walk ricorsivo su `Mappe`, `findAsset` per le copertine, sezione `Motives`, 4 cartelle asset nuove, post `New Version`), `index.html` (categoria `Misteri` con link video, pill `Concetti` e `Concept & Outfit`) | Il vault ha spostato le mappe per citta': i percorsi fissi facevano sparire 11 voci in silenzio e 4 cartelle di art nuove restavano fuori archivio. Drift da 11 a 3 |
| 2026-12-10 | `763d5e4` | `sync_spvault.js` (guardia anti-perdita dopo il blocco 8, `fail()` con notifica desktop, flag `--allow-drop`) | Il run del 9/12 alle 22:02 ha pubblicato un dataset senza 11 voci, con 11 drift, e ha chiuso verde: nessun confronto con l'ultima pubblicazione. Ora se una voce sparisce il sync esce con errore, non scrive niente e la CI non pusha |
| 2026-12-10 | `60a485b` | `status.html` (sezione `#vault-behind`, `renderVaultBehind()` in `init`) | La riga dell'ultimo run non diceva che il sito era indietro. L'avviso confronta l'ultimo commit del vault che tocca `content/` con l'inizio dell'ultimo sync riuscito: i commit fuori da `content/` (README, .obsidian, configurazione) non lo accendono |
| 2026-12-10 | `dcad105` | `sync_spvault.js` (`notesIn` accetta `Note Extra`, `note extra` in `knownSections`, salto del drift `fazione-da-classificare` quando la fazione e' il default `Indipendente`) | Drift da 3 a 1: la nota «Odia House Luna» ora arriva nella card di Red Rose invece di restare fuori, e il default dello script non genera piu' un secondo avviso. Resta Bentham: manca il tag `#umi` nel vault |
| 2026-12-10 | `4ae6dd9` | `data/archive.json`, `data/drift.json`, `index.html`, `status.html` (generati); vault: `Personaggi/Bentham/Betham Drip Marketing.md` (tag `#umi`, commit `b3345cd`) | Bentham entra in UMI e il drift scende da 1 a 0: 21 personaggi, 2 NPC, 11 fazioni, 42 termini, 24 post, 127 asset |
| 2026-12-11 | `e7796b5` | `.github/workflows/sync.yml` (passi "Notifica Telegram"), `tools/notify_telegram.js`, `docs/TRAIL.md` | Il run di GitHub era muto: un successo senza novita e un fallimento non avvisavano nessuno. Ora un messaggio Telegram dice quali voci sono state pubblicate (delta contro `HEAD~1:data/archive.json`) o che il sync e' fallito, con il link al run. Servono i secrets `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`: senza, il passo lascia un warning e il run resta verde |
| 2026-12-11 | `1a0199e` | `sync_spvault.js` (`POST_CATEGORY['Skins']`, `KNOWN_MM_DIRS` + `scanMediaDir` per `Battlepass` e `Art Per Eventi/Release Countdown`), `index.html` (pill `battlepass` in `MM_CATEGORIES`), `data/*.json`; vault: merge `737175b` (commit `80aba3d`) | Il fork era fermo prima del push dell'11: il sito non vedeva TGA 2026, la skin Pegasus, il countdown e l'art del battlepass. Ora 21 personaggi, 2 NPC, 11 fazioni, 42 termini, 26 post, 135 asset, 0 drift |
| 2026-12-11 | `59ca7ed` | `index.html` (`linkify`, paragrafo descrizione in `renderTimeline`, `[overflow-wrap:anywhere]`) | Nel post Secret Trailer su telefono l'URL di silverpalace.elementagames.com usciva dalla card e tagliava il testo. Ora l'URL va a capo e apre il link |
| 2026-12-12 | `d0dc892` | `index.html` (nav `nav-guide`, `#view-guide`, `GUIDES`, `renderGuides`, `playGuide`, `focusGuideStep`, `VIEW_SLUG`/`SLUG_VIEW`, i18n IT/EN) | Nuova tab «Guide» tra Glossario Lore e Multimedia: le due video guide di Catalyst (12 dic 2026) su una pista numerata con linea tratteggiata, poster pigro e lettore YouTube al clic; link diretti `#/guida` e `#/guida/<id>` |
| 2026-12-12 | `54c4045` | `index.html` (pillola in `renderGuides`, numero nodo) | La pillola diceva «TAPPA 01 · VIDEO GUIDA». Ora dice solo «TAPPA 1», senza la parte sul video e senza zero davanti, nel nodo e nella pillola |
| 2026-12-12 | `11846c2` | `index.html` (i18n `nav.guide`, `view.guide.subtitle`, bottone nav) | La tab si chiama ora CataZone in IT e EN. Il sottotitolo non elenca piu' i temi dei primi due video: dice «Video di CatalystOnline, tappa dopo tappa», cosi' vale anche per i prossimi |
| 2026-12-12 | `8fcacec` | `tools/sync_guides.js`, `data/guides.json`, `index.html` (marker `GUIDES_START`/`GUIDES_END`), `.github/workflows/sync.yml` (passo «Sync guide YouTube») | Le guide arrivano da sole: il workflow legge il feed del canale due volte al giorno e aggiunge i video con `#silverpalace` nella descrizione. I recap multi-gioco con Silver Palace nel titolo ma senza tag restano fuori. Titolo e data seguono YouTube, riassunti e tag si scrivono in `data/guides.json` |
| 2026-12-12 | `b98ae8f` | `tools/sync_guides.js` (`fetchText`, `isLive`) | Le live con `#silverpalace` nella descrizione entravano come tappe. Ora il sync apre la pagina del video e scarta `"isLiveContent":true`; se la pagina non risponde usa i segnali nel testo (live, watchparty, Restream) |
| 2026-12-12 | `ac24772` | `index.html` (header `#search-btn`, pannello `#search-panel`, `buildSearchIndex`/`runSearch`; `WHATSNEW_TYPES` + `guide`; `openPost`/`focusPost`/`copyPostLink`; router `#/timeline/<id>`) | Un campo solo cerca in personaggi, NPC, fazioni, glossario, post, asset e guide. Le tappe CataZone entrano in Novita (chip «Guida»). Ogni post ha «Copia link» e si apre da `#/timeline/<id>` |
| 2026-12-12 | `e99052d` | `tools/sync_guides.js` (`linkProblem`, `writeStatusBlock`, `writeArchive`, `writeIfChanged`), `status.html` (`#guides-box`), `tools/notify_telegram.js` (`guides`), `data/guides-status.json` | La pagina Stato mostra tappe, ultima tappa e video non raggiungibili: il sync apre la pagina di ogni video e segnala solo quelli rimossi o non disponibili, senza far fallire il run. Le guide entrano in `data/archive.json`, cosi' il messaggio Telegram le conta |
| 2026-12-12 | `8d5ca19` | `sync_spvault.js` (`extra_videos[]` dalle pagine `.md` del personaggio con un link YouTube), `index.html` (`renderDrawerMedia`, `showDrawerClip`, `drawerDefaultClip`, markup `#drawer-media-text` e `#drawer-extra-videos`, tab Media visibile anche senza `trailer_url`, chiavi `drawer.media.heading`/`drawer.media.official`/`drawer.extra.title`), `docs/DATA-CONTRACT.md` | La card di Cinderella non mostrava niente di DEMO, trailer e Night of Enchantment: le loro pagine hanno prosa e video propri. Ora la tab Media elenca i 3 filmati, ognuno con la sua prosa bilingue e il link YouTube. **Prova**: DOM del drawer a tab Media aperta, titolo «Notte d'incanto» e testo IT; dopo il click sulla voce DEMO titolo «DEMO» e video `Is9TcB-yKTA` |
| 2026-12-12 | `16c972c` (+ bot `e190ea3`), fork vault `38bee5e` | `sync_spvault.js` (`POST_CATEGORY` per `Calendario` e `Game Guides`, `screenshots` in `knownSections`, `KNOWN_MM_DIRS` + `scanMediaDir` per `Calendario Eventi` e per le sottocartelle di `Trailers`), `_multimedia/Trailers` (via i 5 webp duplicati), `data/*.json` | Il vault upstream aveva 3 commit del 12/12 (Cinderella DEMO e trailer, 2 Detective Field Manual, Calendario Patch 1.0) che il fork non aveva: il sito era fermo a 26 post. Ora 29 post, 173 asset, 0 drift. I trailer sono divisi in sottocartelle: la scansione piatta ne perdeva le immagini, ora `Trailers/Cinderella` (36 screenshot) e `Trailers/Secret Trailer` sono indicizzati. Il rinomino dei 5 Secret Trailer conta come perdita: serve `--allow-drop` |
| 2026-12-12 | `6c2e6cb` | `data/guides.json` (tappa 3) | Il video «Guardiamo i nuovi Trailer e Demo di CINDERELLA» e' entrato dal sync con `summary_it/en` vuoti e la card restava senza descrizione: ora ha il riassunto in IT e EN. La tappa 3 e' gia' online, 3 video, 0 link rotti |
| 2026-12-12 | `1511cad` | `.github/workflows/sync.yml` (`schedule.cron`), `docs/ROADMAP.md` | Il sync girava 2 volte al giorno (`20 6,18`): ora `20 */3`, cioe' 8 run al giorno al minuto 20 UTC (01:20, 04:20, ... 22:20 in Italia d'inverno). Cosi' vault e guide CataZone arrivano prima |
| 2026-12-12 | `eca6f39` | `index.html` (`globalSearchIndex = null` in `setLanguage`), `docs/ROADMAP.md` | Dopo IT/EN l'indice di ricerca restava nella lingua vecchia: ora si rifa' al primo uso. Le due idee parcheggiate (filtri CataZone oltre 10 tappe, recupero video persi) stanno scritte in `docs/ROADMAP.md` |
| 2026-12-13 | `1930fe1` | `tools/sync_guides.js` (`writeArchive` nel ramo di errore del feed), `data/guides*.json`, `index.html`, `status.html` (generati) | I due video del 13/12 restavano fuori: il run automatico delle 06:20 UTC e partito alle 07:34 e il passo guide non ha raggiunto il feed, quindi il commit del bot ha tolto `guides[]` da `archive.json`. Ora un errore di rete rimette la lista invece di cancellarla, e le tappe 4 e 5 (5 Stelle Standard, Danni da Resonance) sono online con riassunto IT/EN |
| 2026-12-13 | `365444a` | `.github/workflows/sync.yml` (due cron orari e job `check` di freschezza), `docs/ROADMAP.md` | Il sync ogni 3 ore ha lasciato 6 ore di buco: GitHub ha saltato i run delle 09:20 e 12:20 UTC. Ora due tentativi all ora (:20 e :50) e un gate che parte solo se l ultimo run riuscito ha piu di 40 minuti, cosi il buco massimo resta di un ora e non ci sono doppioni |
| 2026-12-14 | `04228b1` | `tools/sync_guides.js` (`isLive`), `data/guides.json` (via la tappa 7), `index.html`, `status.html`, `data/guides-status.json`, `data/archive.json` (generati) | Il run `workflow_dispatch` delle 15:49 UTC ha messo in archivio la diretta «Primo Giorno di Silver Palace»: la pagina di YouTube puo` arrivare senza player e il controllo cadeva sul solo titolo. Ora `isLive` legge anche `"isLive":true` e, se la pagina non si legge, salta il video per quel giro. Tappe 1-7, `dead: []`, riassunti IT/EN per BEGINNER BANNER e Cinderella. **Prova**: `node tools/sync_guides.js` due volte, la live viene saltata e la tappa non rientra |
| 2026-12-14 | `0e2311c` | `tools/sync_guides.js` (`isStream`, ripasso dell archivio), `data/guides.json` (via la tappa 8), `index.html`, `status.html`, `data/guides-status.json`, `data/archive.json` (generati) | Il run 93 ha rimesso la diretta «Primo Giorno di Silver Palace» come tappa 8: dal runner di GitHub la pagina di YouTube puo arrivare senza player o dare la diretta per finita appena chiusa. Ora ogni run ripassa le tappe in archivio e toglie quelle che risultano una diretta, solo con prove positive: pagina illeggibile non toglie niente. Tappe 1-7, `dead: []`. **Prova**: due run di `node tools/sync_guides.js` in fila, la tappa 8 esce al primo e al secondo i file restano identici (md5) |
| 2026-12-14 | `e1412a8` | `tools/sync_guides.js` (`knownLives`), `data/lives.json` (nuovo), `data/guides.json` (via la tappa 8), `index.html`, `status.html`, `data/guides-status.json`, `data/archive.json` (generati) | Dal runner di GitHub la pagina di YouTube puo dare una diretta per un video normale: il run 94 ha rimesso «Primo Giorno di Silver Palace» come tappa 8 subito dopo la tolta. Ora gli id delle dirette stanno in `data/lives.json` e valgono sempre, in ingresso e nel ripasso dell archivio. Tappe 1-7, `dead: []`. **Prova**: `node tools/sync_guides.js` stampa «salto la live in lista» e «tolgo la live gia in archivio», e i file non cambiano al giro dopo |
| 2026-12-15 | `218cb45` | `tools/sync_guides.js` (`LIVE_MARK`, `isLiveDesc`, `pageIsLive`, `data/lives.json` che si aggiorna da solo), `sync_spvault.js` (passeggiata ricorsiva su `_multimedia`, `MM_FOLDERS`, `findAssetLike`, `Eventi Importanti`, `Sintesi Patch`, pulizia dei file non piu' nel vault, guardia anti-perdita per nome file), `index.html` (categoria `Altro`, etichetta `Eventi Importanti`, pill vuote nascoste), `data/*.json`, `_multimedia`, `_thumbs` (generati); vault: merge `4f2b444` (commit `7abc9d1`) | Due guasti: la diretta del 15/12 e' rientrata come tappa 8 perche' dal runner la pagina del video non ha il player, e il sito mostrava solo una parte delle novita' perche' 24 asset (Transparent Art, Loghi Fazioni) non erano in nessun percorso fisso e il vault ha rinominato le cartelle (`Art Per Fazioni` -> `Fazioni`, `Art Per Eventi` -> `Post Ufficiali Eventi`). Ora il filtro live usa il marchio Restream nella descrizione del feed (arriva anche dal runner) e gli id si accumulano in `data/lives.json`; il sync cammina tutta `_multimedia`, ricava la categoria dal nome cartella e toglie i file che il vault non ha piu'. 227 asset (erano 173), 3 NPC, 12 fazioni, 1 drift (Cinderella Case vuota nel vault). **Prova**: `node tools/sync_guides.js` due volte, la live non entra e i file restano identici; `node sync_spvault.js --allow-drop` porta 227 asset e nessun file su disco resta fuori dall'archivio |
| 2026-12-15 | `4899f24` | `.github/workflows/sync.yml` (gate che confronta `vault_sha`), `sync_spvault.js` (`vaultHeadSha`, `noteFiles` ricorsivo per Dizionario/NPC/Concetti/Motives), `tools/notify_telegram.js` (elenco del drift), `data/*.json`, `index.html`, `status.html` (generati); vault: `.github/workflows/sync-upstream.yaml` (cron `10,40 * * * *`, commit `d9ec3b2`) | Il fork si allineava a upstream due volte al giorno, quindi il sito poteva restare indietro fino a 12 ore: ora il merge gira a :10 e :40 e il gate del sito parte subito se lo sha del vault e' diverso da quello pubblicato. In piu' `Concetti Chiave/Collective Nightmares/index.md` non arrivava (le sezioni una-nota-per-voce leggevano solo la cartella principale): ora leggono anche le sottocartelle, 43 termini. Telegram elenca le voci di drift, cosi' non serve aprire la pagina Stato. **Prova**: `node sync_spvault.js` porta 43 termini e drift 1 (Cinderella Case vuota); `node tools/notify_telegram.js --dry-run` mostra la voce di drift |
| 2026-12-15 | `271ce96` | `sync_spvault.js` (Eventi Importanti e Sintesi Patch con lo stesso lettore, salto del disegno Excalidraw), `index.html` (etichetta `Sintesi Patch`), `data/*.json`, `status.html` (generati) | Una nota di Sintesi Patch con prosa sarebbe rimasta fuori in silenzio: ora le due cartelle nuove usano lo stesso lettore e solo il disegno Excalidraw resta fuori, perche' il suo contenuto e' il PNG che entra tra gli asset. 43 termini, 227 asset, drift 1 (Cinderella Case vuota). **Prova**: `node sync_spvault.js` lascia 43 termini e la card di Assassinio di Auguria, senza card Excalidraw |
| 2026-12-15 | `7619c16` | `tools/check_vault_merge.js` (nuovo), `tools/notify_telegram.js` (stato `vault` + `--link`), `.github/workflows/sync.yml` (passo «Controlla il merge del fork del vault» con `if: always()`) | Il fork e' la sorgente del sito: se il merge con l'originale falliva (conflitto) nessuno lo sapeva e il sito restava sul contenuto vecchio. Ora il sync del sito controlla gli ultimi due run di `sync-upstream` e manda un Telegram con il link al run rosso quando il guasto comincia, non a ogni ora. **Prova**: `node tools/check_vault_merge.js` sui run veri (tutto verde, nessun messaggio) e con tre file di prova: guasto appena iniziato manda il messaggio, guasto gia' in corso e merge riuscito no |
