# Contratto dati — vault → sito

Il parser legge `content/` del repo `Bocelli/SPVault`. Tutto ciò che non rispetta questo contratto
finisce in `data/drift.json` e viene mostrato in `status.html`.

## File del vault

| Percorso | Ruolo | Regola |
|---|---|---|
| `content/Personaggi/<Nome>/<Nome> Drip Marketing.md` | scheda pubblica | obbligatorio; contiene testo EN, `###### Traduzione` (IT), `###### Tags` |
| `content/Personaggi/<Nome>/<Nome> Hidden Page.md` | lore segreta | opzionale |
| `content/Fazioni/<NOME>/*.md` | fazione | prosa dal file col nome della cartella (`UMI.md` in `UMI/`, `Purists.md` in `PURISTS/`) o da quello che inizia con `ATOTS`; immagini da tutti i `.md` della cartella. Una sottocartella con `.md` (es. `PURISTS/FABLEBORNE/Fableborne.md`) o una nota figlia con prosa censita in `FACTION_TAGS` (es. `ROYALTY AND ARISTOCRACY/House Flora.md`) è una fazione a sé con la sua prosa, le sue immagini e i suoi tag; le altre note con prosa nella cartella (es. `UMI/Evermore.md`, `PURISTS/Marchio.md`) sono card del Glossario in `Concetti Chiave`; i file di servizio (`ATOTS`, `Acronimo`, `Logo`, `Sede`) e le note senza prosa restano di supporto; una cartella che contiene solo sottocartelle non è vuota |
| `content/Dizionario/*.md` | termine | un termine per file, nome file = termine; embed `![[immagine]]` opzionali |
| `content/Concetti Chiave/*.md` | concetto chiave | card del Glossario; senza prosa la card mostra i soli tag o la sola immagine; file segnaposto vuoto (senza prosa, immagini o tag) → elenco **Note vuote nel vault** in `status.html`, non drift; embed `![[immagine]]` opzionali |
| `content/NPC & Menzionati/*.md` | NPC | nota breve: bio + `###### Tags`; i tag diventano legami; embed `![[immagine]]` opzionali; file segnaposto vuoto → **Note vuote nel vault** (non drift) |
| `content/Avvenimenti e Casi/**/*.md` (ex `Eventi Importanti`) | racconto | sempre nei Racconti, anche senza immagini; file segnaposto vuoto ignorato; nota senza prosa né tag = `drift` `nota-vuota` |
| `content/Motives/**/*.md` | escluso | non entra nei Racconti: i Racconti contengono solo Eventi Importanti |
| `content/Storia/<Patch>/*.md` | racconto a capitoli | ogni cartella sotto `Storia/` è un racconto (titolo = nome cartella, categoria `Storia`): `index.md` è l'introduzione e gli altri `.md` diventano capitoli in ordine naturale; i tag si uniscono nel racconto; le immagini accanto ai capitoli sono copiate in `_multimedia/Storia/` |
| `content/Oggetti e Documenti/**/*.md` | termine (Glossario) | una voce per nota, categoria `Oggetti e Documenti`; anche con la sola immagine; embed `![[immagine]]` opzionali; una nota segnaposto (`*Nessuna nota presente in questa sezione.*`) resta fuori senza drift |
| Altra nota con prosa + strisce di immagini | racconto automatico | se contiene almeno 2 righe con 2+ embed `![[...]]`, 4+ immagini e 300+ caratteri di prosa, va nei Racconti (es. le note `(Quest)` in `Personaggi/<Nome>/`); restano esclusi i file Drip Marketing, Acquaintance Intel, Hidden, Concept Design, Profile Art e le raccolte già mappate |
| `content/Mappe/**/*.md` | distretto o luogo | nota del Glossario, anche annidata. Se una riga è `Footnotes // <Titolo>` (es. `Footnotes.md`, `High Peers/High Peers.md`) il termine è quel titolo, la riga non entra nella prosa e la categoria è `Mappe & Ambientazione`; altrimenti termine = nome file (o nome cartella per `index.md`), categoria `Distretti & Aree Notabili`. Senza prosa la card mostra i soli tag o la sola immagine; file segnaposto vuoto (senza prosa, immagini o tag) → elenco **Note vuote nel vault** in `status.html`, non drift; nota senza prosa, immagini o tag ma non segnaposto → `drift` `nota-vuota`; embed `![[immagine]]` opzionali |
| `content/Post Ufficiali/**/*.md` | dispatch | la cartella padre determina il tipo |
| `content/_Multimedia/**` | immagini | copiate in `_multimedia/`, indicizzate per cartella |

Le categorie Multimedia vengono dal nome della cartella: `MM_FOLDERS` per il primo livello e
`MM_CHARACTER_FOLDERS` per `Personaggi/<sottocartella>` (per esempio `_Multimedia/Personaggi/In Game Screenshot/**`
diventa `personaggi_screenshot`, «Screenshot in Gioco» / «In-Game Screenshots», nel gruppo Personaggi). `_Multimedia/Documenti/**` va sotto `concetti` (gruppo Concetti) con etichette «Documenti» / «Documents».
Una cartella con immagini non mappata finisce sotto `Altro` e produce il drift `categoria-asset-nuova`.

## Struttura di un file bilingue

```
Nome (Ruolo)                     <- titolo, prima riga
—— Sottotitolo ——
-- "Citazione" -- Descrizione…

###### Traduzione                  <- separatore: da qui in poi è italiano
Nome (Ruolo)
...

###### Immagini
![[Nome Drip Marketing.jpg]]

###### Tags
#alf #miss #maid
```

Il parser **scarta**: titolo, sottotitolo `—— … ——`, citazione, ripetizione del nome in coda,
sezione `###### Immagini` (equivalenti: `###### Immagine`, `###### Immagini e Link`), `###### Tags`, link markdown, `==evidenziazioni==`, `**grassetti**`.
Le date non sono nel markdown: vengono prese dal commit git del file.

Anche i callout e le citazioni Obsidian non compaiono nella prosa: l'intestazione `> [!quote]`
(o `> [!quote]- Traduzione`) sparisce e il `>` davanti alle righe si toglie. Un callout con etichetta
`Traduzione` vale come separatore EN/IT al posto di `###### Traduzione` quando è l'unico della nota e
prima non ci sono immagini (es. `Mappe/Silvernia/Silvernia.md`); nelle note italiane con più citazioni
tradotte (es. `Reliving The Past`, `Silverfist`) resta un'intestazione e la nota non si spezza.
L'etichetta di sezione `#### Informazioni` del template del vault si toglie dalla prosa.
Una sezione `Immagini` / `Immagini e Link` chiude la prosa solo se dopo restano solo metadati
(embed, tag, data, link): se contiene testo (es. i crediti Kuri Huang in `7 Apostles` o il testo
di un trailer) quel testo resta nella descrizione. `Note Aggiuntive` / `Note Extra` non entrano
nella prosa: vanno nel campo Appunti. I link markdown diventano il loro testo.

Nei Racconti il sito rende i wikilink, il grassetto (`**…**`) e il corsivo (`*…*`); le anteprime
(home, portali, ricerca) usano testo semplice senza segni di markdown.

L'estrazione delle immagini **non dipende dal titolo della sezione**: si cercano i pattern di nome file
(`*Drip Marketing*` → `drip_img`, `*Profile Art*` → `profile_img`) in tutto il documento. Un titolo
`###### Immagini e Link` non aggiunge né toglie nulla alla scheda, quindi non serve una UI dedicata:
il drift detector lo accetta come equivalente di `###### Immagini`.

## Schema `data/archive.json`

Ogni record di `cases`, `npcs`, `factions`, `dispatches`, `lexicon` e `multimedia` porta `changed_at` (`YYYY-MM-DD`):
data dell'ultimo commit del vault sul file sorgente. È la data usata dal tasto **Novità** e dalla
pagina di stato (non è la data di pubblicazione del post, che resta in `date`). Per gli asset viene dal post
che li annuncia (copertina o video YouTube), altrimenti dal commit del file immagine nel vault. Il meta ha
`version`, `generated_at`, `counts`, `drift_count`, `root_map` e `root_renames`. `data/archive.json` porta anche
`root_map` (cartelle canoniche → cartelle lette nel vault dopo un rinomino, es. `{"Avvenimenti e Casi": "Casi e Avvenimenti"}`)
e `root_renames` (rinomini riconosciuti nell'ultimo run, `{from, to, items}`).

`status.html` riceve anche, iniettati dal sync:

- `SYNC_META` (`recent`, `root_map`, `root_renames`) per le ultime aggiunte e il riquadro delle cartelle rinominate;
- `EMPTY_NOTES` = `[{ title, location }]`: file segnaposto vuoti del vault (NPC, Concetti Chiave e Mappe/Distretti senza prosa, immagini o tag); non sono drift;
- `MISSING_LINKS` = `[{ target, from, note }]`: wikilink dei racconti che non corrispondono a nessuna voce del sito; `from` elenca fino a 3 racconti che li citano, `note` è il percorso della nota vuota nel vault se esiste (altrimenti stringa vuota).

Se il sync si ferma, scrive `.sync-error.json` (`{ at, message }`, ignorato da git): `tools/notify_telegram.js` lo legge per il messaggio di errore.

### cases[]
| Campo | Tipo | Obbligatorio | Note |
|---|---|---|---|
| `id` | string | sì | `case_<nome_normalizzato>` |
| `name` | string | sì | |
| `faction` | string | sì | derivata dai tag (sotto); default `Indipendente` |
| `role` | string | sì | dal titolo tra parentesi |
| `title_it` / `title_en` | string | sì | |
| `quote_it` / `quote_en` | string | no | |
| `bio_it` / `bio_en` | string | sì | senza titolo/citazione |
| `has_hidden` | bool | sì | |
| `hidden_title_*`, `hidden_story_*` | string | se `has_hidden` | la tab Segrete segue la regola bilingue: mostra la prosa disponibile e l'intestazione dichiara da dove viene (traduzione IT o originale EN) |
| `profile_img`, `drip_img`, `hidden_imgs[]`, `intel_imgs[]`, `official_art` | path | no | relativi alla root del sito; `intel_imgs[]` = art delle pagine Acquaintance Intel |
| `thumb`, `thumb_hidden`, `thumb_official` | path | no | generati in `_thumbs/` |
| `creator_notes_it` / `creator_notes_en` | string | no | da `###### Note Aggiuntive` nei `.md` della cartella (voce **Appunti** del fascicolo); la lingua dipende dallo spezzone in cui compare la sezione. Se la lingua dell'interfaccia manca, la UI mostra l'originale con l'etichetta della lingua («Testo originale in inglese»), non lo spaccia per traduzione |
| `trailer_url`, `x_url` | url | no | |
| `extra_videos[]` | array | no | `{title_it, title_en, youtube_id, url, text_it, text_en}`. Un elemento per ogni altro `.md` della cartella del personaggio che contiene un link YouTube (pagine DEMO, trailer dedicati): la tab Media li elenca sotto al lettore e mostra la prosa della pagina scelta, con la lingua dichiarata |
| `pages[]` | array | no | `{id, title_it, title_en, text_it, text_en, images[]}`. Pagine extra della cartella del personaggio (Character Introduction, Acquaintance Intel, Prima Parte, Concept, Profilo): il sito le mostra come sezioni della voce e aggiunge le loro immagini alla galleria; il testo entra anche nella ricerca. Le pagine già usate come Racconti automatici o filmati restano fuori |
| `date` | `YYYY-MM-DD` | no | dal commit del file |
| `tags[]` | string | sì | |

### factions[]
`name`, `alias`, `desc_it`, `desc_en`, `images[]`, `banner`, `thumb`, `tags`.
`images[]` contiene tutte le immagini incorporate nei `.md` della cartella (file principale/`ATOTS` per primo, poi gli altri,
in ordine e senza duplicati), risolte in `_multimedia/`; `banner` e `thumb` sono la prima immagine e la sua miniatura,
con fallback sull'asset della cartella `Fazioni/` se non ci sono embed. Vuoti se la fazione non ha immagini.
Come le note del fascicolo, la descrizione si mostra nella lingua disponibile: se manca quella dell'interfaccia,
la card dichiara la lingua originale invece di far passare l'italiano per inglese.
Con `desc_it` e `desc_en` entrambe vuote la fazione non compare (tab Fazioni, registro in testa, sezione Fazioni del sommario tag):
non serve nasconderla a mano, riappare al primo sync che riempie la prosa.
Le fazioni senza cartella nel vault ma presenti nei tag dei personaggi esistono solo come
**fazione derivata**: la UI mostra comunque la pillola e la card (descrizione vuota).

### dispatches[]
`id`, `title`, `type`, `date` (`YYYY-MM-DD`), `desc_it`, `desc_en`, `images[]`, `cover_img`, `thumb`, `link`, `tags[]`.
`images[]` contiene tutte le immagini incorporate nella nota (`![[file.ext]]` con eventuale larghezza), in ordine e
senza duplicati, risolte in `_multimedia/`; `cover_img` è la prima voce e `thumb` la sua miniatura in `_thumbs/`.
Se la nota non ha immagini ma ha un link YouTube, `cover_img` e `thumb` usano la miniatura del video
(`https://i.ytimg.com/vi/<id>/hqdefault.jpg`); vuoti se mancano sia embed sia video.
`link` può essere vuoto: in quel caso la UI non mostra un bottone cliccabile.
`type` viene dalla cartella padre del file, tradotta da `POST_CATEGORY` in `sync_spvault.js`
(es. `Trailers/Lore` → `Lore Trailer`). Una cartella nuova non mappata produce `drift`
`categoria-post-nuova`: va aggiunta a `POST_CATEGORY`, non alla UI (`type` compare nella sottovoce
del dispaccio e nella sua scheda).

### npcs[]
`id` (`npc_<slug>`), `name`, `bio_it`, `bio_en` (vuota quando la nota non ha il blocco `Traduzione`:
la prosa monolingua resta in `bio_it` e la UI la mostra con l'etichetta della lingua), `tags[]`,
`links[]` = `{ kind: 'character'|'faction', label }` ricavati dai tag (`#firtho` → personaggio,
`#queen`/`#royaltyandaristocracy` → Casa Reale & Nobiltà), `images[]`, `image`, `thumb`.
`images[]` contiene tutte le immagini incorporate nella nota (`![[file.ext]]`, in ordine e senza duplicati),
`image` è la prima (copertina) e `thumb` la sua miniatura in `_thumbs/`; vuoti se la nota non ha embed.
Un tag non censito resta in `tags[]` ma non diventa un legame. Nota senza prosa ma con immagine o tag → card nel Glossario (`category: 'NPC & Menzionati'`), con gli stessi campi `images[]`, `image`, `thumb`; file segnaposto vuoto (senza prosa, immagini o tag) → `EMPTY_NOTES` (riquadro **Note vuote nel vault** in `status.html`), nessuna voce e nessun drift; nota con contenuto che non entra in nessuna categoria → `drift` `nota-vuota`.

### lexicon[]
| Campo | Tipo | Obbligatorio | Note |
|---|---|---|---|
| `term` | string | sì | nome del file |
| `category` | string | sì | `Terminologia & Concetti`, `Mappe & Ambientazione`, `Distretti & Aree Notabili`, `Concetti Chiave`, `Eventi Importanti`, `Sintesi Patch`, `Misteri`, `NPC & Menzionati`, `Oggetti e Documenti` |
| `def_it` / `def_en` | string | no | vuote su una nota di soli tag |
| `tags[]` | string | no | nel Glossario sono chip cliccabili (`openTagDrawer`) |
| `images[]` | path[] | no | tutte le immagini incorporate nella nota (`![[file.ext]]` con eventuale larghezza), in ordine e senza duplicati; risolte in `_multimedia/`; vuoto se assenti. Alimenta copertina e galleria |
| `image` | path | no | prima voce di `images[]` (copertina); vuoto se assente |
| `thumb` | path | no | miniatura in `_thumbs/` della copertina; vuoto se assente |
| `date`, `source_file` | string | no | |

Una nota di `Concetti Chiave`, `Oggetti e Documenti` o `Mappe`/`Distretti` senza prosa ma con tag o immagine produce comunque la card (solo tag o sola immagine), con `def_it`/`def_en` vuote: niente testo segnaposto.
Per tutte le voci del Glossario (Dizionario, Mappe/Distretti, Concetti Chiave, NPC senza prosa, Sintesi Patch, Oggetti e Documenti)
ogni embed `![[file.ext]]` con estensione immagine viene risolto in `_multimedia/` e salvato in `images[]`;
`image` e `thumb` sono la copertina e la sua miniatura. Il sito mostra `image` nell'infobox e tutte le
voci di `images[]` nella galleria della voce.

### multimedia[]
`multimedia[].thumb` punta a `_thumbs/` (varianti `.jpg`, `.s.webp` 480 px, `.m.webp` 960 px, `.l.webp` 1600 px e `.w.jpg` 16:9). In `data/site-data.js`, `MEDIA_META.dims` riporta `[larghezza, altezza]` delle immagini incorporate nei racconti (lette dall'intestazione PNG/JPEG/WebP/GIF) per riservare lo spazio prima del caricamento. Le immagini accanto ai capitoli di `Storia/` sono copiate in `_multimedia/Storia/` e indicizzate con categoria `eventi` ed etichette `Storia` / `Story` (usate nei Racconti tramite il nome file dell'embed).

## Derivazione fazione dai tag

Ordine di priorità (primo match vince): `miss` → MISS, `riverconstabulary` → River Constabulary,
`stats` → S.T.A.T.S., `umi` → UMI, `houseluna` → House Luna, `houseflora` → House Flora,
`queen`/`royaltyandaristocracy` → Casa Reale & Nobiltà, `cragedgers`/`middensea` → Crag Edgers,
`ozschoolofmetallurgy`, `fableborne`, `ivorytower`. Nessun match → `Indipendente`.

Aggiungere una fazione = aggiungere una riga a `FACTION_TAGS` in `sync_spvault.js`
(altrimenti il tag finisce in drift).

## Lingue: quale campo e' l'originale

Il vault non dichiara la lingua di una nota. La regola e' per collezione:

- **schede personaggio, post, fazioni**: l'inglese e' l'originale, `Traduzione` produce l'italiano;
- **note** (NPC & Menzionati, Dizionario, Mappe, Distretti, Concetti Chiave, Avvenimenti e Casi, Storia, Oggetti e Documenti, Racconti automatici): il testo senza `Traduzione` e' italiano.

Un campo non viene mai copiato nell'altra lingua per riempire un vuoto: se manca la
traduzione resta vuoto e la UI mostra il testo originale dichiarando la lingua. Copiare
`desc_it = p.it || p.en` faceva passare l'inglese per italiano.
