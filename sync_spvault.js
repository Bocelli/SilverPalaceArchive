/**
 * sync_spvault.js — SPVault (Obsidian) -> dati + index.html + status.html
 *
 * Regole:
 *  - il vault è l'unica fonte di verità: qui si legge e basta;
 *  - si valida prima di scrivere (se la validazione fallisce non si tocca nulla);
 *  - il push è manuale: questo script al massimo committa in locale;
 *  - tutto ciò che il sito non sa mostrare finisce in data/drift.json.
 *
 * Uso: node sync_spvault.js [--no-commit] [--no-pull] [--no-thumbs] [--allow-drop]
 *  --allow-drop: prosegui anche se il sync perde voci rispetto all'ultima pubblicazione.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync, spawnSync } = require('child_process');

const SITE_DIR = __dirname;
const VAULT_REPO = process.env.SPVLT_VAULT || 'C:/Users/Irvine/.gemini/antigravity/scratch/spvault_repo';
const INDEX_HTML = path.join(SITE_DIR, 'index.html');
const STATUS_HTML = path.join(SITE_DIR, 'status.html');
const LOG_FILE = path.join(SITE_DIR, 'sync.log');
const DATA_DIR = path.join(SITE_DIR, 'data');

const ARGV = process.argv.slice(2);
const NO_COMMIT = ARGV.includes('--no-commit');
const NO_PULL = ARGV.includes('--no-pull');
const NO_THUMBS = ARGV.includes('--no-thumbs');

const MISSING = [];
const DRIFT = [];
// Note segnaposto del vault (file vuoti): non sono contenuto da mappare.
const EMPTY_NOTES = [];
// Cartelle rinominate nel vault: stato riempito da detectRootRenames().
const ROOT_MAP = {};
let ROOT_RENAMES = [];
let ROOT_UNKNOWN = [];
let ROOT_MISSING = [];
let ROOT_CANDIDATES = [];

function renameHint() {
  const lines = [];
  if (ROOT_RENAMES.length) lines.push('Rinomini gestiti in questo run: ' + ROOT_RENAMES.map(r => `${r.from} -> ${r.to} (${r.items} voci)`).join('; '));
  if (ROOT_CANDIDATES.length) lines.push('Probabili rinomini: ' + ROOT_CANDIDATES.map(c => `${c.from} -> ${c.to} (${c.items} voci in comune)`).join('; '));
  if (ROOT_UNKNOWN.length) lines.push('Cartelle nuove non mappate: ' + ROOT_UNKNOWN.join(', '));
  if (ROOT_MISSING.length) lines.push('Cartelle attese mancanti: ' + ROOT_MISSING.join(', '));
  return lines.length ? '\n' + lines.join('\n') : '';
}

// Una nota senza prosa, immagini o tag: nel vault e' un file segnaposto vuoto.
function isEmptyNote(raw) {
  return !String(raw || '')
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, '')
    .replace(/\*?Nessuna nota presente in questa sezione\.?\*?/i, '')
    .trim();
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n', 'utf8'); } catch (_) {}
}

function fail(msg) {
  const full = msg + renameHint();
  log(`ERRORE: ${full}`);
  log('=== INTERROTTO: nessun file è stato scritto ===');
  // Il messaggio d'errore resta nel workspace per la notifica Telegram
  // (tools/notify_telegram.js lo legge e lo mette nel messaggio).
  try { fs.writeFileSync(path.join(SITE_DIR, '.sync-error.json'), JSON.stringify({ at: new Date().toISOString(), message: full }), 'utf8'); } catch (_) {}
  // Notifica di errore: un sync lanciato dalla pianificazione non ha nessuno
  // davanti al terminale, e senza questo il fallimento resta invisibile.
  const notifier = path.join(SITE_DIR, 'notify.ps1');
  if (fs.existsSync(notifier)) {
    const line = String(full).split('\n')[0].replace(/"/g, "'").slice(0, 180);
    try {
      execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${notifier}" -Title "Silverium DB: sync interrotto" -Message "${line}"`, { encoding: 'utf8' });
    } catch (_) {}
  }
  process.exit(1);
}

function drift(type, title, location, why, preview, extra) {
  DRIFT.push({ type, title, location: location || '', why: why || '', preview: (preview || '').slice(0, 240), ...(extra || {}) });
}

/** readdir con ordine stabile: NTFS ed ext4 non concordano, e l'ordine finiva nei
 *  dati (hash diversi tra PC e cloud, e art "principale" che cambiava macchina). */
function ls(dir, options) {
  return fs.readdirSync(dir, options).sort((a, b) => {
    const na = typeof a === 'string' ? a : a.name;
    const nb = typeof b === 'string' ? b : b.name;
    return na < nb ? -1 : na > nb ? 1 : 0;
  });
}

// ---------------------------------------------------------------- utils

/** JSON sicuro dentro <script>: niente </script> o commenti HTML che rompano il documento. */
function safeJson(value) {
  return JSON.stringify(value, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function frontmatterDate(raw) {
  const lines = String(raw || "").split(String.fromCharCode(10));
  if (lines[0].trim() !== "---") return "";
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "---") break;
    const lower = line.toLowerCase();
    for (const key of ["date:", "created:", "published:"]) {
      if (!lower.startsWith(key)) continue;
      const value = line.slice(key.length).trim().split(String.fromCharCode(39)).join("").split(String.fromCharCode(34)).join("");
      const iso = value.slice(0, 10);
      if (iso.length === 10 && iso[4] === "-" && iso[7] === "-" && !isNaN(Date.parse(iso))) return iso;
    }
  }
  return "";
}

// Una sola passata di git log su tutto il vault: path -> data dell'ultimo commit.
// Serve alle Novita: una data per contenuto, senza un processo git per file.
let COMMIT_DATES = null;
function commitDates() {
  if (COMMIT_DATES) return COMMIT_DATES;
  COMMIT_DATES = new Map();
  try {
    const out = execSync(`git -C "${VAULT_REPO}" -c core.quotePath=false log --format=%cs --name-only --no-renames`, {
      encoding: 'utf8', maxBuffer: 128 * 1024 * 1024
    });
    let date = '';
    out.split(String.fromCharCode(10)).forEach(line => {
      const l = line.trim();
      if (!l) return;
      if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(l)) { date = l; return; }
      if (!COMMIT_DATES.has(l)) COMMIT_DATES.set(l, date);
    });
  } catch (_) {}
  return COMMIT_DATES;
}

function changedAt(absPath) {
  const relPath = path.relative(VAULT_REPO, absPath).split(path.sep).join('/');
  return commitDates().get(relPath) || gitIsoDate(absPath) || '';
}

// Ultima risorsa: data dell'ultimo commit del vault. Nessun contenuto deve restare senza data.
let VAULT_HEAD = null;
function vaultHeadDate() {
  if (VAULT_HEAD !== null) return VAULT_HEAD;
  try { VAULT_HEAD = execSync(`git -C "${VAULT_REPO}" log -1 --format=%cs`, { encoding: 'utf8' }).trim(); }
  catch (_) { VAULT_HEAD = ''; }
  return VAULT_HEAD;
}

// Sha del vault pubblicato: il workflow del sito lo confronta con il main del
// fork per capire se c'e' contenuto nuovo da portare dentro.
let VAULT_SHA = null;
function vaultHeadSha() {
  if (VAULT_SHA !== null) return VAULT_SHA;
  try { VAULT_SHA = execSync(`git -C "${VAULT_REPO}" rev-parse HEAD`, { encoding: 'utf8' }).trim(); }
  catch (_) { VAULT_SHA = ''; }
  return VAULT_SHA;
}

function gitIsoDate(absPath) {
  const rel = path.relative(VAULT_REPO, absPath).replace(/\\/g, '/');
  try {
    const out = execSync(`git -C "${VAULT_REPO}" log -1 --format=%cs -- "${rel}"`, { encoding: 'utf8' }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : '';
  } catch (_) {
    return '';
  }
}

function thumbPath(relSrc) {
  if (!relSrc) return '';
  const rel = relSrc.replace(/^_multimedia\//, '').replace(/\\/g, '/');
  return '_thumbs/' + rel.replace(/\.[^.]+$/, '.jpg');
}

function rel(p) {
  return path.relative(SITE_DIR, p).replace(/\\/g, '/');
}

/** Larghezza e altezza di PNG, JPEG, WebP o GIF leggendo solo l'intestazione.
 *  Serve a prenotare lo spazio delle immagini dei racconti prima che arrivino. */
function imageSize(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const b = buf.subarray(0, n);
    if (b.length >= 24 && b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return [b.readUInt32BE(16), b.readUInt32BE(20)];
    if (b.length >= 10 && b.toString('ascii', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
    if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const kind = b.toString('ascii', 12, 16);
      if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
      if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
      if (kind === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
      }
      return null;
    }
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        const len = b.readUInt16BE(i + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
        }
        i += 2 + len;
      }
    }
    return null;
  } catch (_) { return null; }
}

// ---------------------------------------------------------------- markdown

const TRAILING_SECTION = /(?:^|\n)(?:#{1,6}[ \t]*)?(?:\*?Data di creazione:?\*?|Post|Video|Immagin[ie](?:\s+e\s+Link)?|Media|Fonti(?:\s+e\s+Crediti)?|Tags?|Links?|Note (?:Aggiuntive|Extra))[ \t]*(?:\n|$)/i;
// Una sezione finale (Tags, Data, Immagini...) chiude la prosa solo se dopo ci sono
// solo metadati. Es. `### Immagini` in 7 Apostles contiene la riga di credito Kuri Huang
// prima delle immagini: quella prosa non va tagliata.
function isTrailingMetadata(rest) {
  const lines = String(rest || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return lines.every(line =>
    /^(?:!\[\[[^\]]*\]\]\s*)+$/.test(line) ||
    /^(?:!\[[^\]]*\]\([^)]*\)\s*)+$/.test(line) ||
    /^https?:\/\/\S+$/.test(line) ||
    /^\[[^\]\n]+\]\([^)\n]+\)$/.test(line) ||
    /^#[a-zA-Z0-9_-]+(?:\s+#[a-zA-Z0-9_-]+)*$/.test(line) ||
    /^(?:#{1,6}\s*)?(?:Tags?|Links?|Post|Video|Media|Fonti(?:\s+e\s+Crediti)?|Immagini(?:\s+e\s+Link)?|Immagine|Screenshots|Data di creazione|Note (?:Aggiuntive|Extra)):?\s*$/i.test(line) ||
    /^\*?Data di creazione:?\*?(?:\s+\d{4}.*)?$/i.test(line) ||
    /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/.test(line) ||
    /^[-—–_*]{3,}$/.test(line)
  );
}
function proseBeforeTrailing(text) {
  if (!text) return '';
  const re = new RegExp(TRAILING_SECTION.source, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) {
    // Le note aggiuntive hanno una sezione e un campo propri (Appunti).
    if (/Note (?:Aggiuntive|Extra)/i.test(m[0])) return text.slice(0, m.index);
    if (isTrailingMetadata(text.slice(m.index + m[0].length))) return text.slice(0, m.index);
  }
  return text;
}
// Il confine fra la parte inglese e quella italiana del vault: definito una volta sola,
// lo usano sia la prosa (splitBilingual) sia l'estrazione delle note.
const TRADUZIONE_SPLIT = /(?:^|\n)(?:#{1,6}\s*)?Traduzion[ie](?:\s+Italian[ae])?\s*(?:\n|$)/i;
// Callout Obsidian con l'etichetta Traduzione (`>[!quote]- Traduzione`): a volte il
// vault mette la traduzione italiana in un callout invece che sotto `###### Traduzione`.
const CALLOUT_TRADUZIONE = /^[ \t]*>[ \t]*\[![^\]\n]+\][+-]?[ \t]*Traduzion[ie](?:\s+Italian[ae])?[ \t]*$/gim;

function cleanObsidianProse(text) {
  if (!text) return '';
  let t = text;
  // frontmatter YAML: non è prosa e finiva dentro le descrizioni delle fazioni
  t = t.replace(/^\s*---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, '');
  t = t.replace(/!\[.*?\]\(.*?\)/g, '');
  t = t.replace(/!\[\[.*?\]\]/g, '');
  t = t.replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1');
  // Il template del vault apre con "#### Informazioni": etichetta di sezione, non prosa.
  t = t.replace(/^#{1,6}[ \t]*Informazioni[ \t]*$/gim, '');
  // Le sezioni Immagini sono gia' mostrate in galleria: la loro prosa (crediti) resta.
  t = t.replace(/^#{1,6}[ \t]*(?:Immagini|Immagine|Immagini e Link|Immagini & Link)[ \t]*$/gim, '');
  t = t.replace(/^#{1,6}\s+/gm, '');
  t = t.replace(/^#+\s*$/gm, '');
  t = t.replace(/^[ \t]*[-—–_*]{3,}[ \t]*$/gm, '');
  // I link markdown diventano il loro testo (il sito non mostra URL nel corpo).
  t = t.replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1');
  // Callout e citazioni Obsidian (`> [!quote]- Traduzione`): l'intestazione sparisce,
  // il `>` davanti alle righe e' sintassi di citazione e non si mostra.
  t = t.replace(/^[ \t]*(?:>[ \t]*)+\[![^\]\n]+\][+-]?[^\n]*$/gm, '');
  t = t.replace(/^(?:[ \t]*>[ \t]?)+/gm, '');
  t = t.replace(/==(.*?)==/g, '$1');
  t = t.replace(/\*\*(.*?)\*\*/g, '$1');
  t = t.replace(/\*(.*?)\*/g, '$1');
  t = t.replace(/(^|\s)#[a-zA-Z0-9_-]+/g, '$1');
  t = t.replace(/[ \t]+$/gm, '');
  t = t.replace(/\n{3,}/g, '\n\n').trim();
  return t;
}

// Spezzoni grezzi en/it: prosa non ancora pulita, sezioni finali comprese.
function bilingualSegments(raw) {
  if (!raw) return { en: '', it: '' };
  const split = raw.match(TRADUZIONE_SPLIT);
  if (split) return { en: raw.slice(0, split.index), it: raw.slice(split.index + split[0].length) };
  // Un solo callout "Traduzione", senza immagini prima: vale come separatore EN/IT
  // (es. Mappe/Silvernia). Le note italiane con piu' citazioni tradotte (es. Reliving
  // The Past, Silverfist) non si spezzano: li' il callout e' solo un'intestazione.
  const marks = [...raw.matchAll(CALLOUT_TRADUZIONE)];
  if (marks.length === 1) {
    const before = raw.slice(0, marks[0].index);
    const after = raw.slice(marks[0].index + marks[0][0].length);
    if (!/!\[\[/.test(before) && before.trim() && after.trim()) return { en: before, it: after };
  }
  return { en: raw, it: '' };
}

function splitBilingual(raw) {
  if (!raw) return { en: '', it: '' };
  const seg = bilingualSegments(raw);
  // Tag, Link, Data di creazione chiudono la prosa: il taglio non riguarda le note
  const tail = seg.it || seg.en;
  const prose = proseBeforeTrailing(tail);
  return seg.it
    ? { en: cleanObsidianProse(seg.en), it: cleanObsidianProse(prose) }
    : { en: cleanObsidianProse(prose), it: '' };
}

function extractQuote(text) {
  if (!text) return '';
  const m = text.match(/--\s*["«]([\s\S]*?)["»]\s*--/) || text.match(/["«]([\s\S]*?)["»]/);
  return m ? cleanObsidianProse(m[1].replace(/\n/g, ' ')) : '';
}

/** Toglie dal corpo titolo, sottotitolo, citazione già mostrata e nome ripetuto in coda. */
function cleanBio(text, title, name) {
  if (!text) return '';
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9à-ÿ]+/gi, ' ').trim();
  let lines = text.split('\n');
  const titleN = norm(title);
  const nameN = norm(name);

  while (lines.length && !lines[0].trim()) lines.shift();
  if (lines.length && titleN) {
    const first = norm(lines[0]);
    if (first === titleN || (nameN && first.startsWith(nameN) && first.length <= titleN.length + 6)) lines.shift();
  }

  // righe decorative tipo "—— Una storia tutta vostra ——"
  lines = lines.filter(l => !/^\s*[—–-]{2,}.*[—–-]{2,}\s*$/.test(l));

  // sottotitolo senza decorazioni ("Grandi aspettative", "L'Occhio di Argos")
  while (lines.length && !lines[0].trim()) lines.shift();
  const isSubtitle = (s) => {
    const v = s.trim();
    return v.length > 0 && v.length < 70 && !/[.!?:…]$/.test(v) && !/^["«'—–-]/.test(v);
  };
  if (lines.length > 1 && isSubtitle(lines[0])) {
    const rest = lines.slice(1).join('\n').trim();
    const words = lines[0].trim().split(/\s+/).length;
    if (/^(--|"|«|_)/.test(rest) || words <= 6) lines.shift();
  }

  let body = lines.join('\n').trim();
  // citazione già mostrata nel drawer: -- "…" --
  body = body.replace(/^(\s*)--\s*["«][\s\S]*?["»]\s*--\s*/i, '').trim();

  const tail = body.split('\n');
  while (tail.length > 1 && nameN && norm(tail[tail.length - 1]) === nameN) tail.pop();
  return tail.join('\n').trim();
}


// ---------------------------------------------------------------- mapping

const FACTION_TAGS = [
  ['miss', 'MISS'],
  ['riverconstabulary', 'River Constabulary'],
  ['stats', 'S.T.A.T.S.'],
  ['umi', 'UMI'],
  ['houseluna', 'House Luna'],
  ['houseflora', 'House Flora'],
  ['queen', 'Casa Reale & Nobiltà'],
  ['royaltyandaristocracy', 'Casa Reale & Nobiltà'],
  ['cragedgers', 'Crag Edgers'],
  ['middensea', 'Crag Edgers'],
  ['huntersguild', "Hunter's Guild"],
  ['ozschoolofmetallurgy', 'Oz School of Metallurgy'],
  ['fableborne', 'Fableborne'],
  ['ivorytower', 'Ivory Tower']
];

// ---------------------------------------------------------------- link dai tag

/** "Queen Feliana" -> "queen-feliana": id stabili per gli NPC. */
function slugify(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Tag -> entità: prima i personaggi del roster, poi le fazioni censite. */
function resolveLinks(tags) {
  const out = [];
  const seen = new Set();
  const push = (kind, label, tag) => {
    const key = kind + ':' + label;
    if (!label) return;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ kind: kind, label: label, tags: [] });
    }
    const link = out.find(l => l.kind === kind && l.label === label);
    if (link && tag && !link.tags.includes(tag)) link.tags.push(tag);
  };
  (tags || []).forEach(tag => {
    const t = String(tag || '').toLowerCase();
    const char = cases.find(c => slugify(c.name) === slugify(t));
    if (char) return push('character', char.name, t);
    const fac = FACTION_TAGS.find(pair => pair[0] === t);
    if (fac) push('faction', fac[1], t);
  });
  // personaggi prima, poi fazioni; ordine stabile dentro i due gruppi
  return out.filter(l => l.kind === 'character').concat(out.filter(l => l.kind === 'faction'));
}

/** Tag della nota: solo la sezione "Tags", non gli hashtag dentro la prosa. */
function noteTags(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const out = [];
  let inTags = false;
  for (const line of lines) {
    const t = line.trim();
    if (!inTags) {
      if (/^#{0,6}\s*tags?\s*$/i.test(t)) inTags = true;
      continue;
    }
    if (!t) { if (out.length) break; continue; }
    if (/^#{1,6}\s/.test(t) || /^\*?data di creazione/i.test(t)) break;
    const found = t.match(/#[A-Za-z0-9_-]+/g) || [];
    if (!found.length) break;
    found.forEach(tag => out.push(tag.slice(1).toLowerCase()));
  }
  return [...new Set(out)];
}

const ROLE_MAP = {
  'maid': 'Cameriera', 'bartender': 'Barista', 'secretary': 'Segretaria', 'technician': 'Tecnico',
  'host': 'Host / Albergatrice', 'doctor': 'Medico', 'knight': 'Cavaliere', 'journalist': 'Giornalista',
  'apprentice': 'Apprendista', 'chief inspector': 'Ispettore Capo', 'dancer': 'Ballerina',
  'superintendent': 'Sovrintendente', 'messenger': 'Messaggera', 'star student': 'Studentessa modello',
  'studentessa modello': 'Studentessa modello'
};

const POST_CATEGORY = {
  'Presentazione Gioco': 'Trailer Ufficiale',
  'Trailer': 'Trailer Ufficiale',
  'Annunci': 'Annuncio Ufficiale',
  'Annuncio': 'Annuncio Ufficiale',
  'Live Events': 'Live Event Internazionale',
  'Characters Extra Stories': 'Extra Lore Story',
  'Festività': 'Evento Festività',
  'Festivita': 'Evento Festività',
  'Post Social': 'Post Social / X',
  'Stickers': 'Extra Multimediali',
  'Skins': 'Extra Multimediali',
  'Drip Marketing': 'Drip Marketing',
  'Extra Multimediali': 'Extra Multimediali',
  'Character Trailer': 'Character Trailer',
  'Lore': 'Lore Trailer',
  'New Version': 'Trailer Ufficiale',
  'Calendario': 'Calendario Eventi',
  'Game Guides': 'Game Guide'
};

const FOLDER_LABELS = {
  'MISS': ['Maid Institute Society and Services', 'Maid Institute Society and Services'],
  'UMI': ['United Mining Industry', 'United Mining Industry'],
  'STATS': ['Surveillance, Tracking and Troubleshooting Services', 'Surveillance, Tracking and Troubleshooting Services'],
  'RIVER CONSTABULARY': ['Polizia Fluviale di Silvernia', 'River Constabulary'],
  'FABLEBORNE': ['Popolo delle Favole', 'Popolo delle Favole']
};

// ---------------------------------------------------------------- run

log('=== INIZIO SYNC SPVAULT ===');
// L'errore del run precedente non vale piu': se questo run fallisce lo riscrive.
try { fs.rmSync(path.join(SITE_DIR, '.sync-error.json'), { force: true }); } catch (_) {}
if (!fs.existsSync(VAULT_REPO)) fail(`vault non trovato: ${VAULT_REPO}`);

if (!NO_PULL) {
  try {
    const out = execSync(`git -C "${VAULT_REPO}" pull --ff-only`, { encoding: 'utf8' }).trim();
    log(`git pull: ${out.split('\n').pop() || 'ok'}`);
  } catch (e) {
    fail(`git pull fallito (${e.message.split('\n')[0]}). Vault non aggiornato: non sincronizzo dati potenzialmente vecchi. Usa --no-pull per forzare.`);
  }
}

// 1. multimedia
const mmSrc = path.join(VAULT_REPO, 'content/_Multimedia');
const mmDest = path.join(SITE_DIR, '_multimedia');
let copied = 0;
function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
  ls(src).forEach(item => {
    const s = path.join(src, item);
    const d = path.join(dest, item);
    if (fs.statSync(s).isDirectory()) return copyRecursive(s, d);
    if (!fs.existsSync(d) || fs.statSync(s).size !== fs.statSync(d).size) {
      fs.copyFileSync(s, d);
      copied++;
    }
  });
}
copyRecursive(mmSrc, mmDest);
log(`Asset copiati: ${copied}`);

// il vault e' la fonte: un asset spostato o tolto non resta al vecchio percorso.
// 'Sintesi Patch' non viene dal vault in _Multimedia, quindi si salta.
let pruned = 0;
if (fs.existsSync(mmSrc)) {
  (function prune(dir) {
    ls(dir, { withFileTypes: true }).forEach(f => {
      const full = path.join(dir, f.name);
      const relPath = path.relative(mmDest, full);
      if (f.isDirectory()) {
        if (relPath === 'Sintesi Patch' || relPath === 'Storia') return;
        prune(full);
        if (ls(full).length === 0) fs.rmdirSync(full);
        return;
      }
      if (!fs.existsSync(path.join(mmSrc, relPath))) { fs.unlinkSync(full); pruned++; }
    });
  })(mmDest);
}
if (pruned) log(`Asset rimossi (non piu' nel vault): ${pruned}`);

const repoContent = path.join(VAULT_REPO, 'content');

// 0. cartelle rinominate nel vault. Il vault puo' cambiare nome a una cartella
// di contenuti (es. "Eventi Importanti" -> "Avvenimenti e Casi"): se una cartella
// attesa manca e una nuova con contenuti ha le stesse voci dell'ultima
// pubblicazione, il sync la mappa da solo e lo segnala (log, status.html, Telegram).
const CANONICAL_ROOTS = ['Personaggi', 'Fazioni', 'Dizionario', 'Mappe', 'Post Ufficiali', 'NPC & Menzionati', 'Concetti Chiave', 'Motives', 'Avvenimenti e Casi', 'Sintesi Patch', 'Storia', 'Oggetti e Documenti', '_Multimedia', '!Indici', 'Template', 'Note Recenti', 'Tag'];
function rootName(name) { return ROOT_MAP[name] || name; }
function rootPath(name) { return path.join(repoContent, rootName(name)); }
(function detectRootRenames() {
  if (!fs.existsSync(repoContent)) return;
  const actual = ls(repoContent).filter(f => fs.statSync(path.join(repoContent, f)).isDirectory());
  const canonical = new Set(CANONICAL_ROOTS);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'archive.json'), 'utf8')); } catch (_) {}
  // Le rinomine gia' riconosciute restano valide finche' la cartella letta esiste:
  // la mappa sta in data/archive.json (root_map), cosi' il run dopo la ricorda.
  const prevMap = (prev && prev.root_map && typeof prev.root_map === 'object') ? prev.root_map : {};
  Object.keys(prevMap).forEach(c => {
    if (canonical.has(c) && !actual.includes(c) && prevMap[c]) ROOT_MAP[c] = prevMap[c];
  });
  const mappedTargets = () => new Set(Object.values(ROOT_MAP));
  const present = (r) => actual.includes(r) || (ROOT_MAP[r] && actual.includes(ROOT_MAP[r]));
  ROOT_MISSING = CANONICAL_ROOTS.filter(r => r !== '_Multimedia' && !present(r));
  const unknown = actual.filter(r => !canonical.has(r) && !mappedTargets().has(r) && rootHasContent(path.join(repoContent, r)));
  ROOT_UNKNOWN = unknown;
  if (!prev) return;
  const LIST_ROOT = { cases: 'Personaggi', npcs: 'NPC & Menzionati', dispatches: 'Post Ufficiali', factions: 'Fazioni' };
  const prevByRoot = new Map();
  ['cases', 'npcs', 'factions', 'lexicon', 'dispatches', 'stories'].forEach(k => (prev[k] || []).forEach(it => {
    const root = String(it.source_file || '').split('/')[0] || it.folder || LIST_ROOT[k] || '';
    const key = slugify(it.term || it.title || it.name || '');
    if (!root || !key) return;
    if (!prevByRoot.has(root)) prevByRoot.set(root, new Set());
    prevByRoot.get(root).add(key);
  }));
  // Una radice dell'archivio precedente corrisponde a una radice canonica: se stessa,
  // oppure quella che una rinomina precedente aveva mappato li'.
  const canonicalOf = (root) => {
    if (canonical.has(root)) return root;
    const hit = Object.keys(prevMap).find(c => prevMap[c] === root);
    return hit || '';
  };
  // Nella segnalazione entrano solo le cartelle che l'archivio precedente usava davvero
  // (Dizionario, !Indici e simili possono non esistere nel vault senza essere un problema).
  const prevCanon = new Set([...prevByRoot.keys()].map(canonicalOf).filter(Boolean));
  ROOT_MISSING = ROOT_MISSING.filter(m => prevCanon.has(m));
  if (!ROOT_MISSING.length || !unknown.length) return;
  const keysOf = (dir) => {
    const out = new Set();
    (function walk(d, depth) {
      ls(d, { withFileTypes: true }).forEach(e => {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 2) out.add(slugify(e.name)); walk(full, depth + 1); }
        else out.add(slugify(path.basename(e.name, path.extname(e.name))));
      });
    })(dir, 0);
    return out;
  };
  const cands = [];
  unknown.forEach(u => {
    const keys = [...keysOf(path.join(repoContent, u))].filter(Boolean);
    prevByRoot.forEach((prevKeys, root) => {
      const from = canonicalOf(root);
      if (!from || !ROOT_MISSING.includes(from)) return;
      let hits = 0;
      keys.forEach(k => {
        for (const pk of prevKeys) { if (k === pk || k.startsWith(pk + ' ')) { hits++; break; } }
      });
      if (hits <= 0) return;
      const same = cands.find(c => c.from === from && c.to === u);
      if (same) same.items = Math.max(same.items, hits);
      else cands.push({ from, to: u, items: hits });
    });
  });
  cands.sort((a, b) => b.items - a.items || a.from.localeCompare(b.from));
  const takenFrom = new Set(), takenTo = new Set();
  cands.forEach(c => {
    if (takenFrom.has(c.from) || takenTo.has(c.to)) return;
    takenFrom.add(c.from); takenTo.add(c.to);
    ROOT_MAP[c.from] = c.to;
    ROOT_RENAMES.push({ from: c.from, to: c.to, items: c.items });
  });
  ROOT_CANDIDATES = cands.filter(c => !takenFrom.has(c.from) && !takenTo.has(c.to));
  ROOT_UNKNOWN = unknown.filter(u => !takenTo.has(u));
  ROOT_MISSING = ROOT_MISSING.filter(m => !takenFrom.has(m));
  ROOT_RENAMES.forEach(r => log(`Cartella rinominata nel vault: ${r.from} -> ${r.to} (${r.items} voci riconosciute)`));
})();

// Sintesi Patch: le immagini stanno accanto alla nota Excalidraw, non in _Multimedia
const patchSrc = rootPath('Sintesi Patch');
if (fs.existsSync(patchSrc)) {
  const patchDest = path.join(mmDest, 'Sintesi Patch');
  fs.mkdirSync(patchDest, { recursive: true });
  ls(patchSrc).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).forEach(f => {
    const from = path.join(patchSrc, f);
    const to = path.join(patchDest, f);
    if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(from).size) fs.copyFileSync(from, to);
  });
}
// Storia: le immagini (es. Appunti 1.0.png) stanno accanto ai capitoli, non in _Multimedia
const storiaAttachSrc = rootPath('Storia');
if (fs.existsSync(storiaAttachSrc)) {
  (function copyStoriaAttachments(srcDir, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    ls(srcDir, { withFileTypes: true }).forEach(e => {
      const from = path.join(srcDir, e.name);
      const to = path.join(destDir, e.name);
      if (e.isDirectory()) return copyStoriaAttachments(from, to);
      if (!/\.(jpe?g|png|webp|gif)$/i.test(e.name)) return;
      if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(from).size) fs.copyFileSync(from, to);
    });
  })(storiaAttachSrc, path.join(mmDest, 'Storia'));
}
const charBase = rootPath('Personaggi');

// 2. personaggi
const charFolders = fs.existsSync(charBase)
  ? ls(charBase).filter(f => fs.statSync(path.join(charBase, f)).isDirectory())
  : [];
if (charFolders.length === 0) fail('nessuna cartella in content/Personaggi');

const cases = [];
charFolders.forEach(name => {
  const cDir = path.join(charBase, name);
  const files = ls(cDir);
  const dripFile = files.find(f => f.toLowerCase().includes('drip') && f.endsWith('.md'));
  const hiddenFile = files.find(f => f.toLowerCase().includes('hidden') && f.endsWith('.md'));

  if (!dripFile) {
    drift('file-non-mappato', `${name}: manca il file Drip Marketing`, `content/Personaggi/${name}`, 'Senza `<Nome> Drip Marketing.md` il personaggio non entra nel database.', files.join(', '));
    return;
  }

  const dripRaw = fs.readFileSync(path.join(cDir, dripFile), 'utf8');
  const hiddenRaw = hiddenFile ? fs.readFileSync(path.join(cDir, hiddenFile), 'utf8') : '';
  const drip = splitBilingual(dripRaw);
  const hidden = hiddenRaw ? splitBilingual(hiddenRaw) : { en: '', it: '' };
  // "Note Aggiuntive": appunti liberi del vault, non prosa della bio. La voce "Appunti"
  // del fascicolo mostra questo campo: senza estrarlo la sezione finiva solo nel drift.
  const notesIn = raw => {
    const lines = raw.split('\n');
    const i = lines.findIndex(l => /^######\s*(?:note aggiuntive|note extra)\s*$/i.test(l.trim()));
    if (i < 0) return '';
    const out = [];
    for (let j = i + 1; j < lines.length && !/^######\s/.test(lines[j]); j++) out.push(lines[j]);
    return cleanObsidianProse(out.join('\n')).trim();
  };
  const charNotes = { it: '', en: '' };
  files.filter(f => f.endsWith('.md')).forEach(f => {
    const seg = bilingualSegments(fs.readFileSync(path.join(cDir, f), 'utf8'));
    if (!charNotes.en) charNotes.en = notesIn(seg.en);
    if (seg.it && !charNotes.it) charNotes.it = notesIn(seg.it);
  });

  // Pagine "hero" del personaggio (DEMO, trailer, Night of Enchantment): ognuna ha
  // prosa propria e un video. Diventano i filmati extra della tab Media.
  const extraVideos = [];
  const nameRx = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Pagine extra del fascicolo (Character Introduction, Acquaintance Intel,
  // Concept, Profilo): prosa e immagini che non sono bio, segrete o filmati.
  const extraPages = [];
  const pageDates = [];
  const pageFiles = [];
  (function walkPages(dir, relDir) {
    ls(dir, { withFileTypes: true }).forEach(e => {
      const full = path.join(dir, e.name);
      const relFile = relDir ? relDir + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (/trailer/i.test(e.name)) return; // i trailer sono gia' dispatch o filmati extra
        walkPages(full, relFile);
      } else if (e.name.endsWith('.md')) {
        pageFiles.push({ full, rel: relFile });
      }
    });
  })(cDir, '');
  pageFiles.forEach(({ full, rel: relFile }) => {
    const file = path.basename(relFile);
    if (/^index\.md$/i.test(file) || /drip/i.test(file) || /hidden/i.test(file)) return;
    const raw = fs.readFileSync(full, 'utf8');
    if (!raw.trim()) return;
    if (/https?:\/\/[^\s)"'>]*youtu/i.test(raw)) return; // gia' in extra_videos o dispatch
    if (looksLikeStoryDocument(raw)) return; // gia' nei Racconti automatici
    const pageProse = splitBilingual(raw);
    const textIt = pageProse.it || pageProse.en;
    if (!textIt) return;
    const images = noteImages(raw);
    const stem = path.basename(file, '.md');
    const short = stem.toLowerCase().startsWith(name.toLowerCase() + ' ') ? stem.slice(name.length).trim() : stem;
    let titleIt, titleEn, order;
    if (/character introduction/i.test(stem)) { titleIt = 'Presentazione'; titleEn = 'Character Introduction'; order = 1; }
    else if (/acquaintance intel/i.test(stem)) { titleIt = 'Conoscenze'; titleEn = 'Acquaintance Intel'; order = 3; }
    else if (/prima parte/i.test(stem)) { titleIt = 'Prima Parte'; titleEn = 'First Part'; order = 4; }
    else if (!short || short.toLowerCase() === name.toLowerCase()) { titleIt = 'Profilo'; titleEn = 'Profile'; order = 2; }
    else { titleIt = short; titleEn = short; order = 5; }
    extraPages.push({
      id: slugify(relFile.replace(/\.md$/i, '')),
      title_it: titleIt,
      title_en: titleEn,
      text_it: textIt,
      text_en: pageProse.it ? (pageProse.en || '') : '',
      images,
      _order: order
    });
    pageDates.push(changedAt(full));
  });
  extraPages.sort((a, b) => a._order - b._order || a.id.localeCompare(b.id));
  extraPages.forEach(page => { delete page._order; });
  files.filter(f => f.endsWith('.md') && f !== dripFile && f !== hiddenFile && f.toLowerCase() !== 'index.md').forEach(f => {
    const raw = fs.readFileSync(path.join(cDir, f), 'utf8');
    const linkMatch = raw.match(/https?:\/\/[^\s)"'>]*youtu[^\s)"'>]*/);
    const ytId = linkMatch ? ((linkMatch[0].match(/[?&]v=([A-Za-z0-9_-]{11})/) || [])[1] || '') : '';
    if (!ytId) return;
    const seg = splitBilingual(raw);
    // la prima riga, se corta e senza punteggiatura finale, e' il titolo della pagina
    const takeTitle = (text) => {
      const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
      const first = lines[0] || '';
      const isTitle = !!first && first.length <= 70 && !/[.!?,;:]$/.test(first);
      return { title: isTitle ? first : '', body: isTitle ? lines.slice(1).join('\n\n') : text };
    };
    const en = takeTitle(seg.en);
    const it = takeTitle(seg.it);
    const fallback = path.basename(f, '.md').replace(new RegExp('^' + nameRx + '\\s+', 'i'), '').trim() || path.basename(f, '.md');
    extraVideos.push({
      title_en: en.title || fallback,
      title_it: it.title || en.title || fallback,
      youtube_id: ytId,
      url: linkMatch[0],
      text_en: en.body.trim(),
      text_it: it.body.trim()
    });
  });

  const enLines = drip.en.split('\n').map(l => l.trim()).filter(Boolean);
  const itLines = drip.it.split('\n').map(l => l.trim()).filter(Boolean);
  const rawTitleEn = enLines[0] || name;
  const rawTitleIt = itLines[0] || name;

  const quoteEn = extractQuote(drip.en);
  const quoteIt = extractQuote(drip.it);

  const hiddenTitleEn = (hidden.en.split('\n').map(l => l.trim()).filter(Boolean)[0] || '').replace(/^#+\s*/, '');
  const hiddenTitleIt = (hidden.it.split('\n').map(l => l.trim()).filter(Boolean)[0] || '').replace(/^#+\s*/, '');

  // tags
  const tags = [];
  const tagRegex = /(^|\s)#([a-zA-Z0-9_-]+)/g;
  let tm;
  const tagSource = dripRaw + '\n' + hiddenRaw;
  while ((tm = tagRegex.exec(tagSource)) !== null) {
    const t = tm[2].toLowerCase();
    if (!tags.includes(t)) tags.push(t);
  }

  let faction = 'Indipendente';
  for (const [tag, factionName] of FACTION_TAGS) {
    if (tags.includes(tag)) { faction = factionName; break; }
  }
  if (faction === 'Indipendente') {
    drift('fazione-da-classificare', `${name}: nessun tag di fazione riconosciuto`, `content/Personaggi/${name}/${dripFile}`,
      `Tag presenti: ${tags.join(', ') || 'nessuno'}. Aggiungi il tag canonico o una riga in FACTION_TAGS.`, dripRaw.slice(0, 160));
  }

  // immagini: embed espliciti, poi fallback su disco
  const dripEmbed = dripRaw.match(/!\[\[([^|\]]*?Drip Marketing[^|\]]*?\.[a-zA-Z0-9]+)(?:\|.*?)?\]\]/i);
  const profileEmbed = (dripRaw + '\n' + hiddenRaw).match(/!\[\[([^|\]]*?Profile Art[^|\]]*?\.[a-zA-Z0-9]+)(?:\|.*?)?\]\]/i);

  let dripImg = dripEmbed ? `_multimedia/Personaggi/Drip Marketing/${dripEmbed[1].trim()}` : `_multimedia/Personaggi/Drip Marketing/${name} Drip Marketing.jpg`;
  let profileImg = profileEmbed ? `_multimedia/Personaggi/Profile Art/${profileEmbed[1].trim()}` : `_multimedia/Personaggi/Profile Art/${name} Profile Art.jpg`;
  const rawDripPath = dripEmbed ? path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Drip Marketing', dripEmbed[1].trim()) : path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Drip Marketing', `${name} Drip Marketing.jpg`);
  const rawProfilePath = profileEmbed ? path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Profile Art', profileEmbed[1].trim()) : path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Profile Art', `${name} Profile Art.jpg`);

  if (!fs.existsSync(rawDripPath)) {
    if (fs.existsSync(rawProfilePath)) dripImg = profileImg;
    else drift('immagine-mancante', `${name}: manca il Drip Marketing`, `content/Personaggi/${name}`, 'Embed `![[… Drip Marketing.jpg]]` assente e nessun file su disco: la card resterà vuota.', dripEmbed ? dripEmbed[1] : `${name} Drip Marketing.jpg`);
  }
  if (!fs.existsSync(rawProfilePath)) {
    drift('immagine-mancante', `${name}: manca la Profile Art`, `content/Personaggi/${name}`, 'La card usa il fallback Drip Marketing; il tarocco 1:2 non è disponibile.', `${name} Profile Art.jpg`);
  }

  // hidden / official art
  const cleanCharName = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const baseCharName = cleanCharName.replace(/ii$/, '');
  const hiddenImgs = [];
  const hiddenDir = path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Hidden Pages');
  if (fs.existsSync(hiddenDir)) {
    ls(hiddenDir).forEach(f => {
      const cf = f.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (cf.includes(cleanCharName) || (baseCharName && cf.includes(baseCharName))) hiddenImgs.push(`_multimedia/Personaggi/Hidden Pages/${f}`);
    });
  }
  // le pagine "Acquaintance Intel" hanno una loro art, distinta dalle Pagine Nascoste
  const intelImgs = [];
  const intelDir = path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Acquaintance Intel');
  if (fs.existsSync(intelDir)) {
    ls(intelDir).forEach(f => {
      const cf = f.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (cf.includes(cleanCharName) || (baseCharName && cf.includes(baseCharName))) intelImgs.push(`_multimedia/Personaggi/Acquaintance Intel/${f}`);
    });
  }
  let officialArt = '';
  const officialDir = path.join(SITE_DIR, '_multimedia', 'Personaggi', 'Official Art');
  if (fs.existsSync(officialDir)) {
    const match = ls(officialDir).find(f => {
      const cf = f.toLowerCase().replace(/[^a-z0-9]/g, '');
      return cf.includes(cleanCharName) || (baseCharName && cf.includes(baseCharName));
    });
    if (match) officialArt = `_multimedia/Personaggi/Official Art/${match}`;
  }

  // link
  const links = [];
  const linkRegex = /https?:\/\/[^\s)"'>]+/g;
  let lm;
  while ((lm = linkRegex.exec(tagSource)) !== null) if (!links.includes(lm[0])) links.push(lm[0]);
  const ytLink = links.find(l => l.includes('youtube.com') || l.includes('youtu.be')) || '';
  const xLink = links.find(l => l.includes('x.com') || l.includes('twitter.com')) || '';

  // titolo e ruolo
  const stripEdges = (s) => s.replace(/^[—–-]+\s*/, '').replace(/\s*[—–-]+.*$/, '').trim();
  const titleItFull = stripEdges(rawTitleIt);
  const titleEnFull = stripEdges(rawTitleEn);
  const roleMatchIt = titleItFull.match(/\((.*?)\)/);
  const roleMatchEn = titleEnFull.match(/\((.*?)\)/);
  let role = '';
  if (roleMatchIt) role = roleMatchIt[1].trim();
  else if (roleMatchEn) role = ROLE_MAP[roleMatchEn[1].trim().toLowerCase()] || roleMatchEn[1].trim();
  else role = titleItFull || name;


  cases.push({
    id: 'case_' + name.toLowerCase().replace(/[^a-z0-9]/g, '_'),
    name,
    faction,
    role,
    title_it: (titleItFull && !titleItFull.includes(name)) ? `${name} (${role})` : (titleItFull || `${name} (${role})`),
    title_en: titleEnFull || titleItFull || name,
    quote_it: quoteIt,
    quote_en: quoteEn,
    bio_it: cleanBio(drip.it, rawTitleIt, name),
    bio_en: cleanBio(drip.en, rawTitleEn, name),
    has_hidden: !!hiddenRaw,
    hidden_title_it: hiddenTitleIt,
    hidden_title_en: hiddenTitleEn,
    hidden_story_it: cleanBio(hidden.it, hiddenTitleIt, name),
    hidden_story_en: cleanBio(hidden.en, hiddenTitleEn, name),
    creator_notes_it: charNotes.it,
    creator_notes_en: charNotes.en,
    drip_img: dripImg,
    profile_img: profileImg,
    thumb: thumbPath(profileImg || dripImg),
    thumb_hidden: hiddenImgs[0] ? thumbPath(hiddenImgs[0]) : '',
    thumb_official: officialArt ? thumbPath(officialArt) : '',
    hidden_img: hiddenImgs[0] || '',
    hidden_imgs: hiddenImgs,
    intel_img: intelImgs[0] || '',
    intel_imgs: intelImgs,
    official_art: officialArt,
    trailer_url: ytLink,
    extra_videos: extraVideos,
    pages: extraPages,
    x_url: xLink,
    x_post_url: xLink,
    // ultimo commit del vault sui file del personaggio (drip + pagine nascoste)
    changed_at: [changedAt(path.join(cDir, dripFile)), hiddenFile ? changedAt(path.join(cDir, hiddenFile)) : '', ...pageDates]
      .filter(Boolean).sort().pop() || '',
    tags
  });
});

// 3. fazioni
const factionsBase = rootPath('Fazioni');
const factionFolders = fs.existsSync(factionsBase)
  ? ls(factionsBase).filter(f => fs.statSync(path.join(factionsBase, f)).isDirectory())
  : [];
const factions = [];
// note di lore dentro le cartelle delle fazioni (es. Evermore in UMI/): card del Glossario
const factionNotes = [];
// le cartelle senza contenuto hanno un index.md segnaposto: meglio vuoto che quella frase
const FACTION_PLACEHOLDER = /nessuna nota presente in questa sezione|no notes? (?:present )?in this section/i;
const factionProse = s => FACTION_PLACEHOLDER.test(s) ? '' : s;
// file di servizio della fazione: non sono sotto-fazioni anche se hanno testo
const AUX_FACTION_FILE = /^(?:ATOTS|Acronimo|Logo|Sede)\b/i;

function addFaction(fName, dirPath, mainFile, allFiles, opts) {
  const raw = fs.readFileSync(path.join(dirPath, mainFile), 'utf8');
  const p = splitBilingual(raw);
  // immagini da tutti i .md della cartella: il file principale (ATOTS) per primo,
  // poi logo, sede e gli altri documenti della fazione
  const images = [];
  [mainFile, ...allFiles.filter(f => f !== mainFile)].forEach(f => {
    noteImages(fs.readFileSync(path.join(dirPath, f), 'utf8')).forEach(img => {
      if (!images.includes(img)) images.push(img);
    });
  });
  // la cartella dell'art cambia nome nel vault ("Art Per Fazioni" -> "Fazioni")
  const cleanFName = fName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const banner = images[0] || findAssetLike(cleanFName, /(^|\/)(Art Per Fazioni|Fazioni)\//);
  // il vault nuovo nomina le cartelle in maiuscolo: qui si riportano ai nomi canonici dei tag
  const cleanDir = fName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const folderTag = FACTION_TAGS.find(([t]) => t === cleanDir || cleanDir.startsWith(t) || t.startsWith(cleanDir));
  const display = folderTag ? folderTag[1] : fName;
  // l'alias è solo il nome esteso della fazione: quello della cartella del vault,
  // spesso TUTTO MAIUSCOLO, non aggiunge nulla e sporcava la card
  const labels = FOLDER_LABELS[fName];
  // le sotto-fazioni (sottocartella o nota figlia) tengono anche i propri tag,
  // così i personaggi collegati (es. #redrose per House Flora) risultano affiliati
  const tags = opts && opts.noteTags ? [...new Set([cleanDir, ...noteTags(raw)])] : [cleanDir];
  factions.push({
    name: display,
    alias: labels ? labels[0] : '',
    desc_it: factionProse(p.it),
    desc_en: factionProse(p.en),
    images,
    banner,
    thumb: banner ? thumbPath(banner) : '',
    changed_at: changedAt(path.join(dirPath, mainFile)),
    tags
  });
}

// cartelle annidate sotto una fazione (es. Fazioni/PURISTS/FABLEBORNE): sono fazioni a sé
function nestedFactionDirs(dir) {
  const out = [];
  ls(dir, { withFileTypes: true }).forEach(e => {
    if (!e.isDirectory()) return;
    const sub = path.join(dir, e.name);
    if (ls(sub).some(f => f.endsWith('.md'))) out.push(sub);
    nestedFactionDirs(sub).forEach(d => out.push(d));
  });
  return out;
}

factionFolders.forEach(fDirName => {
  const fPath = path.join(factionsBase, fDirName);
  const files = ls(fPath).filter(f => f.endsWith('.md'));
  const nested = nestedFactionDirs(fPath);
  if (files.length === 0) {
    if (!nested.length) drift('file-non-mappato', `Fazione vuota: ${fDirName}`, `content/Fazioni/${fDirName}`, 'Nessun .md nella cartella: la fazione non ha descrizione.', '');
  } else {
    // il file principale e' quello col nome della cartella (UMI.md in UMI/, Purists.md in
    // PURISTS/) o quello ATOTS: con altre note in cartella il primo in ordine alfabetico
    // non va bene (Evermore.md non e' la prosa di UMI).
    const normName = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const mainFile = files.find(f => /^ATOTS/i.test(f))
      || files.find(f => normName(path.basename(f, '.md')) === normName(fDirName))
      || files[0];
    addFaction(fDirName, fPath, mainFile, files);
    // note figlie con prosa: sono sotto-fazioni solo quelle censite in FACTION_TAGS
    // (es. House Flora); le altre (Evermore, Marchio) sono card del Glossario;
    // i file di servizio (ATOTS, Acronimo, Logo, Sede) e le note senza prosa restano di supporto
    files.filter(f => f !== mainFile && !AUX_FACTION_FILE.test(f) && normName(path.basename(f, '.md')) !== normName(fDirName)).forEach(f => {
      const full = path.join(fPath, f);
      const raw = fs.readFileSync(full, 'utf8');
      const p = splitBilingual(raw);
      if (!(factionProse(p.it) || factionProse(p.en))) return;
      const base = path.basename(f, '.md');
      if (FACTION_TAGS.some(([, name]) => normName(name) === normName(base))) {
        addFaction(base, fPath, f, [f], { noteTags: true });
        return;
      }
      const images = noteImages(raw);
      const image = images[0] || '';
      factionNotes.push({
        term: base,
        category: 'Concetti Chiave',
        def_it: factionProse(p.it || p.en),
        def_en: p.it ? factionProse(p.en || '') : '',
        tags: noteTags(raw),
        images: images,
        image: image,
        thumb: image ? thumbPath(image) : '',
        date: gitIsoDate(full),
        changed_at: changedAt(full),
        source_file: rootName('Fazioni') + '/' + path.relative(factionsBase, full).replace(/\\/g, '/')
      });
    });
  }
  nested.forEach(sub => {
    const subFiles = ls(sub).filter(f => f.endsWith('.md'));
    if (!subFiles.length) return;
    const subMain = subFiles.find(f => f.startsWith('ATOTS')) || subFiles[0];
    addFaction(path.basename(sub), sub, subMain, subFiles);
  });
});

// fazioni derivate dai tag (senza cartella nel vault)
const derived = [];
const pushDerived = (name, alias, it, en, tags) => {
  if (factions.some(f => f.name.toLowerCase() === name.toLowerCase()) || derived.some(f => f.name === name)) return;
  derived.push({ name, alias, desc_it: it, desc_en: en, banner: '', thumb: '', tags, derived: true });
};
pushDerived('Casa Reale & Nobiltà', 'La Corona di Silvernia', 'Casa reale e aristocrazia di Silvernia.', 'Royal house and aristocracy of Silvernia.', ['queen', 'royaltyandaristocracy']);
pushDerived('House Luna', 'La Casata Reale di Silvernia', 'Casata nobiliare e dinastia reale di Silvernia.', 'Royal house of Silvernia.', ['houseluna']);
pushDerived('Crag Edgers', 'Fazione Portuale di Middensea', 'Organizzazione portuale del distretto di Middensea.', 'Harbor organization of the Middensea district.', ['cragedgers', 'middensea']);
pushDerived('Fableborne', 'Popolo delle Favole', 'Fazione citata negli atti dei personaggi Fableborne.', 'Faction referenced in Fableborne character records.', ['fableborne']);
pushDerived('Ivory Tower', 'La Torre d’Avorio', 'Accademia e circolo di studiosi di Silvernia.', 'Academy and scholars circle of Silvernia.', ['ivorytower']);
pushDerived('Oz School of Metallurgy', 'Accademia di Metallurgia', 'Accademia di metallurgia citata negli atti di Tinsley e Cordelia.', 'Academy of Metallurgy referenced in Tinsley and Cordelia records.', ['ozschoolofmetallurgy']);

// le fazioni derivate non hanno cartella nel vault: la data e' quella dei personaggi che le citano
derived.forEach(f => {
  if (f.changed_at) return;
  const dates = cases
    .filter(c => (c.tags || []).some(tag => (f.tags || []).includes(String(tag).toLowerCase())))
    .map(c => c.changed_at).filter(Boolean).sort();
  f.changed_at = dates.pop() || '';
});

const allFactions = factions.concat(derived);
const knownFactionNames = new Set(allFactions.map(f => f.name.toLowerCase()));
cases.forEach(c => {
  // "Indipendente" è il valore di default quando nessun tag di fazione è riconosciuto:
  // quel caso ha già la sua voce di drift, e non è una fazione che deve avere una scheda.
  if (c.faction === 'Indipendente') return;
  if (!knownFactionNames.has(c.faction.toLowerCase())) {
    drift('fazione-da-classificare', `${c.name}: fazione "${c.faction}" senza scheda`, `content/Personaggi/${c.name}`, 'La fazione compare nel roster ma non tra le fazioni censite (o derivate).', c.tags.join(', '));
  }
});

// tag "di fazione" usati da più personaggi ma non mappati
const tagUsage = {};
cases.forEach(c => (c.tags || []).forEach(t => { tagUsage[t] = (tagUsage[t] || 0) + 1; }));
const mappedTags = new Set(FACTION_TAGS.map(([t]) => t));
Object.entries(tagUsage).forEach(([tag, count]) => {
  if (count >= 2 && !mappedTags.has(tag) && !tag.includes(' ') && tag.length > 4) {
    const suspicious = /(society|guild|house|order|school|constabulary|agency|club|association|council|institute|academy|royal|noble|clan|crew|family)/i.test(tag);
    if (suspicious) drift('tag-fazione-non-mappato', `Tag di fazione non mappato: #${tag}`, 'content/Personaggi/*', `Usato da ${count} personaggi ma non presente in FACTION_TAGS: la fazione non esiste nel sito.`, tag);
  }
});

// 4. lessico
const lexicon = [];
factionNotes.forEach(n => lexicon.push(n));
// Le sezioni "una nota per voce" possono annidare (Concetti Chiave/Collective
// Nightmares/index.md): si cammina la cartella e per index.md vale il nome della
// cartella. L'index.md della cartella principale e' un indice, non una voce.
function noteFiles(dir) {
  const out = [];
  (function walk(d) {
    ls(d, { withFileTypes: true }).forEach(e => {
      const full = path.join(d, e.name);
      if (e.isDirectory()) return walk(full);
      if (!e.name.endsWith('.md')) return;
      const base = path.basename(e.name, '.md');
      if (/^index$/i.test(base)) {
        if (d === dir) return;
        out.push({ full, term: path.basename(d) });
        return;
      }
      out.push({ full, term: base });
    });
  })(dir);
  return out;
}

const dizDir = rootPath('Dizionario');
if (fs.existsSync(dizDir)) {
  noteFiles(dizDir).forEach(({ full, term }) => {
    const raw = fs.readFileSync(full, 'utf8');
    const p = splitBilingual(raw);
    const images = noteImages(raw);
    const image = images[0] || '';
    lexicon.push({
      term: term,
      category: 'Terminologia & Concetti',
      def_it: p.it || p.en,
      def_en: p.it ? p.en : '',
      images: images,
      image: image,
      thumb: image ? thumbPath(image) : '',
      date: gitIsoDate(full),
      changed_at: changedAt(full),
      source_file: rootName('Dizionario') + '/' + path.relative(dizDir, full).replace(/\\/g, '/')
    });
  });
}

// Mappe: il vault annida le mappe per citta' (Mappe/<Citta>/...). Un walk
// ricorsivo regge gli spostamenti: prima i percorsi fissi facevano sparire le voci.
const mapsRoot = rootPath('Mappe');
function mapFiles(dir) {
  const out = [];
  ls(dir, { withFileTypes: true }).forEach(e => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mapFiles(full));
    else if (e.name.endsWith('.md')) out.push(full);
  });
  return out;
}
if (fs.existsSync(mapsRoot)) {
  mapFiles(mapsRoot).forEach(full => {
    const base = path.basename(full, '.md');
    const folder = path.basename(path.dirname(full));
    // nota di design sulla citta', non una voce del lessico
    if (/^ispirazione$/i.test(base)) return;
    let raw = fs.readFileSync(full, 'utf8');
    // "Footnotes // High Peers & Spinotrode": la prima riga e' il nome della voce.
    // Il vault ha rinominato Footnotes.md in High Peers.md: vale per qualsiasi nota.
    const fnMatch = raw.match(/^[ \t]*Footnotes[ \t]*\/\/[ \t]*(.+)$/mi);
    const fnTitle = fnMatch ? fnMatch[1].trim() : '';
    if (fnMatch) raw = raw.replace(fnMatch[0], '');
    const p = splitBilingual(raw);
    const images = noteImages(raw);
    const image = images[0] || '';
    const imgMatch = raw.match(/!\[\[(.*?)\]\]/);
    if (imgMatch && !images.length) {
      drift('immagine-mancante', `Mappa ${base}: art assente`, 'content/Mappe/' + path.relative(mapsRoot, full).replace(/\\/g, '/'), 'Embed `![[…]]` presente ma il file non esiste in nessuna cartella di `_multimedia`.', imgMatch[1]);
    }
    const it = p.it || p.en;
    const en = p.it ? p.en : '';
    const tags = noteTags(raw);
    // alcune note di Mappe hanno i tag da soli in cima, senza intestazione "Tags"
    if (tags.length === 0) {
      raw.split(/\r?\n/).forEach(line => {
        const s = line.trim();
        if (!/^(?:#[A-Za-z0-9_-]+\s*)+$/.test(s)) return;
        (s.match(/#[A-Za-z0-9_-]+/g) || []).forEach(x => {
          const v = x.slice(1).toLowerCase();
          if (!tags.includes(v)) tags.push(v);
        });
      });
    }
    const isFootnotes = /^footnotes$/i.test(base) || !!fnTitle;
    const term = isFootnotes ? (fnTitle || folder) : (/^index$/i.test(base) ? folder : base);
    // Una nota senza prosa, immagini o tag non diventa una card segnaposto:
    // il file vuoto va in Note vuote nel vault (non drift), il resto e' drift.
    if (!it && images.length === 0 && tags.length === 0) {
      if (isEmptyNote(raw)) { EMPTY_NOTES.push({ title: term, location: rel(full) }); return; }
      drift('nota-vuota', `${term}: nota senza prosa`, rel(full),
        'La nota non contiene prosa, immagini o tag: niente da mostrare.', '');
      return;
    }
    lexicon.push({
      term: term,
      category: isFootnotes ? 'Mappe & Ambientazione' : 'Distretti & Aree Notabili',
      def_it: it || '',
      def_en: en || '',
      tags: tags,
      images: images,
      image: image,
      thumb: image ? thumbPath(image) : '',
      changed_at: changedAt(full),
      source_file: rootName('Mappe') + '/' + path.relative(mapsRoot, full).replace(/\\/g, '/')
    });
  });
}


// 4b. NPC & Menzionati: note brevi su personaggi secondari (card compatta, senza art)
const npcs = [];
const npcDir = rootPath('NPC & Menzionati');
if (fs.existsSync(npcDir)) {
  noteFiles(npcDir).forEach(({ full, term }) => {
    const raw = fs.readFileSync(full, 'utf8');
    const p = splitBilingual(raw);
    const name = term;
    // nota bilingue solo se il file ha davvero il blocco Traduzione: senza,
    // il testo e' monolingua e non va copiato anche nell'altro campo (EN finto)
    const hasTranslation = !!p.it;
    const bioIt = hasTranslation ? p.it : p.en;
    const bioEn = hasTranslation ? p.en : '';
    const tags = noteTags(raw);
    if (!bioIt) {
      // senza prosa la tab NPC non la mostra, ma se ha un'immagine o un tag
      // entra nel Glossario come card (solo immagine/tag). Il vuoto totale resta drift.
      const images = noteImages(raw);
      const image = images[0] || '';
      if (image || tags.length) {
        lexicon.push({
          term: name,
          category: 'NPC & Menzionati',
          def_it: '',
          def_en: '',
          tags: tags,
          images: images,
          image: image,
          thumb: image ? thumbPath(image) : '',
          date: gitIsoDate(full),
          changed_at: changedAt(full),
          source_file: rootName('NPC & Menzionati') + '/' + path.relative(npcDir, full).replace(/\\/g, '/')
        });
      } else if (isEmptyNote(raw)) {
        // file segnaposto vuoto: nel vault non c'e' ancora niente da mostrare
        EMPTY_NOTES.push({ title: name, location: rel(full) });
      } else {
        drift('nota-vuota', `${name}: nota senza prosa`, rel(full),
          'La nota non contiene prosa, immagini o tag: niente da mostrare.', '');
      }
      return;
    }
    const images = noteImages(raw);
    const image = images[0] || '';
    npcs.push({
      id: 'npc_' + slugify(name),
      name: name,
      bio_it: bioIt,
      bio_en: bioEn,
      images: images,
      image: image,
      thumb: image ? thumbPath(image) : '',
      changed_at: changedAt(full),
      tags: tags,
      links: resolveLinks(tags),
      source_file: rootName('NPC & Menzionati') + '/' + path.relative(npcDir, full).replace(/\\/g, '/')
    });
  });
}

// 4c. Concetti Chiave: card del Glossario. Anche una nota di soli tag è una
// card (nome e tag sono contenuto): senza prosa si mostrano solo i tag.
const concettiDir = rootPath('Concetti Chiave');
if (fs.existsSync(concettiDir)) {
  noteFiles(concettiDir).forEach(({ full, term }) => {
    const raw = fs.readFileSync(full, 'utf8');
    const p = splitBilingual(raw);
    const it = p.it || p.en;
    const tags = noteTags(raw);
    const images = noteImages(raw);
    // come per gli NPC: una nota con la sola immagine resta una card (es. Logo Pianta Carnivora)
    if (!it && tags.length === 0 && images.length === 0) {
      if (isEmptyNote(raw)) { EMPTY_NOTES.push({ title: term, location: rel(full) }); return; }
      drift('nota-vuota', `${term}: nota senza prosa`, rel(full),
        'La nota non ha né prosa né tag: niente da mostrare.', '');
      return;
    }
    const image = images[0] || '';
    lexicon.push({
      term: term,
      category: 'Concetti Chiave',
      def_it: it || '',
      def_en: p.it ? (p.en || '') : '',
      tags: tags,
      images: images,
      image: image,
      thumb: image ? thumbPath(image) : '',
      date: gitIsoDate(full),
      changed_at: changedAt(full),
      source_file: rootName('Concetti Chiave') + '/' + path.relative(concettiDir, full).replace(/\\/g, '/')
    });
  });
}

// 4d. Racconti: solo Eventi Importanti (i Motives restano fuori). Il testo
// (en/it) resta grezzo: il sito lo legge in blocchi. Le note senza Traduzione
// seguono la convenzione del vault: sono italiane.
const stories = [];
function storyProse(txt) {
  return proseBeforeTrailing(txt).trim();
}
function addStory(folder, full, term, raw, category, opts) {
  if (!raw.trim()) return; // file segnaposto vuoti
  const seg = bilingualSegments(raw);
  const hasTranslation = !!seg.it;
  const enRaw = hasTranslation ? storyProse(seg.en) : '';
  const itRaw = storyProse(hasTranslation ? seg.it : seg.en);
  if (!enRaw && !itRaw && noteTags(raw).length === 0) {
    drift('nota-vuota', `${term}: nota senza prosa`, rel(full), 'La nota non ha ne prosa ne tag: niente da mostrare.', '');
    return;
  }
  const links = [...new Set((raw.match(/https?:\/\/[^\s)"'>\]]+/g) || []).map(u => u.replace(/[.,;]+$/, '')))];
  stories.push({
    id: 'racconto-' + slugify(term),
    title: term,
    category: category,
    folder: folder,
    ...(opts && opts.auto ? { auto: true } : {}),
    raw_en: enRaw,
    raw_it: itRaw,
    tags: noteTags(raw),
    links: links,
    date: gitIsoDate(full),
    changed_at: changedAt(full),
    source_file: path.relative(repoContent, full).replace(/\\/g, '/')
  });
}
// Avvenimenti e Casi (ex Eventi Importanti): il rinomino lo gestisce detectRootRenames().
const eventiDir = fs.existsSync(rootPath('Avvenimenti e Casi')) ? rootPath('Avvenimenti e Casi') : '';
if (eventiDir) {
  noteFiles(eventiDir).forEach(({ full, term }) => addStory(path.basename(eventiDir), full, term, fs.readFileSync(full, 'utf8'), 'Eventi importanti'));
}

// 4d-ter. Storia: ogni cartella sotto content/Storia (es. Patch 1.0) e' un
// racconto a capitoli. index.md e' l'introduzione, i file numerati diventano
// i capitoli in ordine; i tag si uniscono in quelli del racconto.
const storiaDir = rootPath('Storia');
if (fs.existsSync(storiaDir)) {
  ls(storiaDir, { withFileTypes: true }).filter(e => e.isDirectory()).forEach(entry => {
    const title = entry.name;
    const dir = path.join(storiaDir, title);
    const mdFiles = ls(dir).filter(f => f.endsWith('.md'))
      .sort((a, b) => a.localeCompare(b, 'it', { numeric: true, sensitivity: 'base' }));
    const indexFile = mdFiles.find(f => /^index$/i.test(path.basename(f, '.md')));
    const chapters = mdFiles.filter(f => f !== indexFile);
    const noFront = (s) => String(s || '').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, '');
    const introRaw = indexFile ? noFront(fs.readFileSync(path.join(dir, indexFile), 'utf8')) : '';
    const introSeg = introRaw ? bilingualSegments(introRaw) : { en: '', it: '' };
    const intro = introRaw ? storyProse(introSeg.it || introSeg.en).trim() : '';
    const parts = [], tags = [], links = [], sources = [];
    chapters.forEach(f => {
      const full = path.join(dir, f);
      const raw = noFront(fs.readFileSync(full, 'utf8'));
      const seg = bilingualSegments(raw);
      const body = storyProse(seg.it || seg.en).trim();
      if (!body) return;
      parts.push('## ' + path.basename(f, '.md') + '\n' + body);
      noteTags(raw).forEach(tg => { if (!tags.includes(tg)) tags.push(tg); });
      (raw.match(/https?:\/\/[^\s)"'>\]]+/g) || []).forEach(u => {
        u = u.replace(/[.,;]+$/, '');
        if (!links.includes(u)) links.push(u);
      });
      sources.push(full);
    });
    if (!parts.length) return;
    const rawIt = [intro, ...parts].filter(Boolean).join('\n\n');
    const dates = sources.map(f => changedAt(f)).filter(Boolean).sort();
    const changed = dates[dates.length - 1] || gitIsoDate(sources[0]);
    stories.push({
      id: 'racconto-' + slugify(title),
      title: title,
      category: 'Storia',
      folder: 'Storia',
      raw_en: '',
      raw_it: rawIt,
      tags: tags,
      links: links,
      date: changed,
      changed_at: changed,
      source_file: path.relative(repoContent, dir).replace(/\\/g, '/')
    });
  });
}

// 4d-bis. Regola racconti automatici: una nota del vault con prosa e strisce
// di immagini (piu' embed sulla stessa riga, alternate a paragrafi) va nei
// Racconti anche fuori da Eventi Importanti. I Motives e le raccolte gia'
// mappate restano esclusi.
function looksLikeStoryDocument(raw) {
  const seg = bilingualSegments(raw);
  const bodies = [storyProse(seg.en), seg.it ? storyProse(seg.it) : ''];
  return bodies.some(txt => {
    if (!txt) return false;
    let images = 0, strips = 0, proseChars = 0, proseLines = 0;
    txt.split(/\r?\n/).forEach(rawLine => {
      const line = rawLine.trim();
      if (!line) return;
      if (/!\[\[[^\]]*\]\]/.test(line) && line.replace(/!\[\[[^\]]*\]\]/g, '').trim() === '') {
        const n = (line.match(/!\[\[[^\]]*\]\]/g) || []).length;
        images += n;
        if (n >= 2) strips++;
        return;
      }
      if (/^#{1,6}\s+/.test(line)) return;
      proseLines++;
      proseChars += line.length;
    });
    return strips >= 2 && images >= 4 && proseChars >= 300 && proseLines >= 2;
  });
}
const STORY_AUTO_SKIP_ROOTS = new Set([
  '_Multimedia', 'Template', 'Tag', 'Note Recenti', '!Indici', 'Post Ufficiali',
  'Motives', 'Eventi Importanti', 'Avvenimenti e Casi', 'Dizionario', 'Fazioni', 'Mappe',
  'NPC & Menzionati', 'Concetti Chiave', 'Sintesi Patch', 'Storia', 'Oggetti e Documenti'
]);
const STORY_AUTO_SKIP_FILE = /drip marketing|acquaintance intel|hidden|concept design|profile art/i;
const storySlugs = new Set(stories.map(s => slugify(s.title)));
let autoStories = 0;
// anche le cartelle rinominate (es. Avvenimenti e Casi) restano fuori dai racconti automatici
const STORY_AUTO_SKIP_ACTUAL = new Set([...STORY_AUTO_SKIP_ROOTS, ...Object.values(ROOT_MAP)]);
ls(repoContent).filter(f => fs.statSync(path.join(repoContent, f)).isDirectory()).forEach(root => {
  if (STORY_AUTO_SKIP_ACTUAL.has(root)) return;
  (function walkStoryNotes(dir) {
    ls(dir, { withFileTypes: true }).forEach(e => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return walkStoryNotes(full);
      if (!e.name.endsWith('.md')) return;
      const term = path.basename(e.name, '.md');
      if (/^index$/i.test(term) || STORY_AUTO_SKIP_FILE.test(term)) return;
      const slug = slugify(term);
      if (storySlugs.has(slug)) return;
      const raw = fs.readFileSync(full, 'utf8');
      if (!looksLikeStoryDocument(raw)) return;
      addStory('Racconti', full, term, raw, 'Eventi importanti', { auto: true });
      storySlugs.add(slug);
      autoStories++;
    });
  })(path.join(repoContent, root));
});
if (autoStories) log(`Racconti automatici da note con testo e immagini: ${autoStories}`);

// 4e. Sintesi Patch: note di lore con immagini. Sono cartelle
// nuove del vault: senza questa mappa restavano fuori dal sito.
['Sintesi Patch'].forEach(category => {
  const root = rootPath(category);
  if (!fs.existsSync(root)) return;
  noteFiles(root).forEach(({ full, term }) => {
    const raw = fs.readFileSync(full, 'utf8');
    if (/excalidraw/i.test(raw.slice(0, 400))) return;
    const p = splitBilingual(raw);
    const it = p.it || p.en;
    const tags = noteTags(raw);
    if (!it && tags.length === 0) {
      drift('nota-vuota', `${term}: nota senza prosa`, rel(full), 'La nota non ha ne prosa ne tag: niente da mostrare.', '');
      return;
    }
    const images = noteImages(raw);
    const image = images[0] || '';
    lexicon.push({
      term: term,
      category: category,
      def_it: it || '',
      def_en: p.it ? (p.en || '') : '',
      tags: tags,
      images: images,
      image: image,
      thumb: image ? thumbPath(image) : '',
      date: gitIsoDate(full),
      changed_at: changedAt(full),
      source_file: path.relative(repoContent, full).replace(/\\/g, '/')
    });
  });
});

// 4f. Oggetti e Documenti: manifesti, lettere e oggetti. Una voce del Glossario
// per nota con prosa, immagine o tag; l'indice segnaposto ("Nessuna nota
// presente in questa sezione.") resta fuori senza drift.
const oggettiDir = rootPath('Oggetti e Documenti');
if (fs.existsSync(oggettiDir)) {
  noteFiles(oggettiDir).forEach(({ full, term }) => {
    const raw = fs.readFileSync(full, 'utf8');
    const bare = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
      .replace(/\*?Nessuna nota presente in questa sezione\.?\*?/i, '').trim();
    if (!bare) return;
    const p = splitBilingual(raw);
    const it = p.it || p.en;
    const tags = noteTags(raw);
    const images = noteImages(raw);
    if (!it && tags.length === 0 && images.length === 0) {
      drift('nota-vuota', `${term}: nota senza prosa`, rel(full),
        'La nota non ha ne prosa ne tag: niente da mostrare.', '');
      return;
    }
    const image = images[0] || '';
    lexicon.push({
      term: term,
      category: 'Oggetti e Documenti',
      def_it: it || '',
      def_en: p.it ? (p.en || '') : '',
      tags: tags,
      images: images,
      image: image,
      thumb: image ? thumbPath(image) : '',
      date: gitIsoDate(full),
      changed_at: changedAt(full),
      source_file: path.relative(repoContent, full).replace(/\\/g, '/')
    });
  });
}

// le mappe del glossario hanno gia' la loro date: niente seconda passata git
lexicon.forEach(l => { if (!l.changed_at) l.changed_at = l.date || ''; });

// 5. dispatch
const dispatches = [];
let dispId = 1;

function categoryFor(folder) {
  if (!folder) return 'Post Ufficiale';
  if (POST_CATEGORY[folder]) return POST_CATEGORY[folder];
  const lower = folder.toLowerCase();
  const hit = Object.keys(POST_CATEGORY).find(k => k.toLowerCase() === lower);
  if (hit) return POST_CATEGORY[hit];
  drift('categoria-post-nuova', `Nuova categoria di post: ${folder}`, 'content/Post Ufficiali/' + folder, `La cartella non è in POST_CATEGORY: il post usa il nome cartella "${folder}" come tipo e il filtro Timeline non lo conosce.`, folder);
  return folder;
}

/** Copertina per nome in tutta _multimedia: le sottocartelle cambiano
 *  (Release Countdown, Trailers, Concetti...) e l'immagine non deve sparire. */
function findAsset(fileName) {
  const root = path.join(SITE_DIR, '_multimedia');
  const wanted = fileName.toLowerCase();
  const hits = [];
  (function walk(dir) {
    ls(dir, { withFileTypes: true }).forEach(e => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.toLowerCase() === wanted) hits.push(path.relative(SITE_DIR, full).replace(/\\/g, '/'));
    });
  })(root);
  return hits[0] || '';
}

/** Primo file il cui nome contiene `needle`, cercato solo sotto `folderRe`.
 *  Le art di fazioni e mappe cambiano cartella nel vault: il nome resta. */
function findAssetLike(needle, folderRe) {
  const root = path.join(SITE_DIR, '_multimedia');
  const hits = [];
  (function walk(dir) {
    ls(dir, { withFileTypes: true }).forEach(e => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return walk(full);
      const p = rel(full);
      if (!folderRe.test(p)) return;
      if (e.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(needle)) hits.push(p);
    });
  })(root);
  return hits[0] || '';
}

/** Immagini incorporate in una nota (embed Obsidian ![[file.ext|width]]), nell'ordine in cui compaiono. */
function noteImages(raw) {
  const out = [];
  const re = /!\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(String(raw || ''))) !== null) {
    const name = m[1].trim();
    if (!/\.(jpe?g|png|webp|gif|svg|avif)$/i.test(name)) continue;
    const asset = findAsset(name);
    if (asset && !out.includes(asset)) out.push(asset);
  }
  return out;
}

function parsePost(fullPath, folder) {
  const fileName = path.basename(fullPath, '.md');
  const raw = fs.readFileSync(fullPath, 'utf8');
  const p = splitBilingual(raw);

  const images = noteImages(raw);
  const imgMatch = raw.match(/!\[\[(.*?)\]\]/);
  if (imgMatch && !images.length) {
    const imgName = imgMatch[1].replace(/\|.*$/, '').trim();
    drift('immagine-mancante', `${fileName}: copertina non trovata`, rel(fullPath), 'Embed `![[…]]` presente ma il file non esiste in nessuna cartella indicizzata.', imgName);
  }

  const links = raw.match(/https?:\/\/[^\s)"'>]+/g) || [];
  const yt = links.find(l => l.includes('youtube.com') || l.includes('youtu.be')) || '';
  const ytId = yt ? ((yt.match(/[?&]v=([A-Za-z0-9_-]{11})/) || [])[1] || '') : '';
  // senza immagini nel vault, i post con solo video usano la miniatura YouTube
  const img = images[0] || (ytId ? 'https://i.ytimg.com/vi/' + ytId + '/hqdefault.jpg' : '');
  const tags = [];
  const tagRegex = /(^|\s)#([a-zA-Z0-9_-]+)/g;
  let tm;
  while ((tm = tagRegex.exec(raw)) !== null) {
    const t = tm[2].toLowerCase();
    if (!tags.includes(t)) tags.push(t);
  }

  dispatches.push({
    id: 'disp_' + (dispId++),
    title: fileName,
    type: categoryFor(folder),
    date: frontmatterDate(raw) || gitIsoDate(fullPath),
    desc_en: p.en,
    desc_it: p.it,
    changed_at: changedAt(fullPath),
    images,
    cover_img: img,
    thumb: img ? (/^https?:/i.test(img) ? img : thumbPath(img)) : '',
    link: yt || (links[0] || ''),
    tags
  });
}

function scanPosts(dir, folder) {
  if (!fs.existsSync(dir)) return;
  ls(dir).forEach(item => {
    const full = path.join(dir, item);
    if (fs.statSync(full).isDirectory()) return scanPosts(full, item);
    if (item.endsWith('.md')) parsePost(full, folder);
  });
}
scanPosts(rootPath('Post Ufficiali'), '');

// trailer nelle cartelle personaggio
charFolders.forEach(cName => {
  const cDir = path.join(charBase, cName);
  ls(cDir).forEach(sub => {
    const subPath = path.join(cDir, sub);
    if (fs.statSync(subPath).isDirectory() && sub.toLowerCase().includes('trailer')) {
      ls(subPath).filter(f => f.endsWith('.md')).forEach(f => parsePost(path.join(subPath, f), 'Character Trailer'));
    }
  });
});

// ordinamento cronologico reale (il più recente in alto)
dispatches.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));

// 6. multimedia
const multimedia = [];
let mmId = 1;
// Le cartelle del vault cambiano nome ("Art Per Fazioni" -> "Fazioni") e si
// annidano per citta': una lista fissa di percorsi faceva sparire gli asset senza
// avviso (Transparent Art, Loghi Fazioni). Qui si cammina tutta _multimedia e la
// categoria viene dal nome della cartella.
const MM_FOLDERS = {
  'eventi': ['eventi', 'Art Eventi', 'Event Art'],
  'calendario eventi': ['eventi', 'Calendario Eventi', 'Patch Calendar'],
  'avvenimenti': ['eventi', 'Avvenimenti', 'Lore Events'],
  'sintesi patch': ['eventi', 'Sintesi Patch', 'Patch Summaries'],
  'storia': ['eventi', 'Storia', 'Story'],
  'festivita': ['festivita', 'Festività', 'Holiday Art'],
  'fazioni': ['fazioni_mappe', 'Fazioni & Mappe', 'Factions & Maps'],
  'mappe': ['fazioni_mappe', 'Fazioni & Mappe', 'Factions & Maps'],
  'battlepass': ['battlepass', 'Battlepass', 'Battle Pass'],
  'concetti': ['concetti', 'Concetti', 'Concepts'],
  'documenti': ['concetti', 'Documenti', 'Documents'],
  'trailers': ['trailers', 'Trailer', 'Trailers'],
  'web event': ['webevent', 'Web Event', 'Web Event'],
  'quest': ['quest', 'Quest', 'Quest'],
  'altro': ['altro', 'Altro', 'Other']
};
const MM_CHARACTER_FOLDERS = {
  'drip marketing': ['personaggi_drip', 'Drip Marketing', 'Drip Marketing'],
  'profile art': ['personaggi_profile', 'Profile Art (Tarocchi)', 'Profile Art (Tarot)'],
  'hidden pages': ['personaggi_hidden', 'Pagine Segrete', 'Hidden Pages Art'],
  'official art': ['personaggi_official', 'Official Art Personaggi', 'Official Character Art'],
  'transparent art': ['personaggi_official', 'Official Art Personaggi', 'Official Character Art'],
  'acquaintance intel': ['personaggi_intel', 'Acquaintance Intel', 'Acquaintance Intel'],
  'concept design': ['personaggi_concept', 'Concept Design', 'Concept Design'],
  'outfit art': ['personaggi_outfit', 'Outfit Art', 'Outfit Art'],
  'in game screenshot': ['personaggi_screenshot', 'Screenshot in Gioco', 'In-Game Screenshots'],
  'npc': ['personaggi_npc', 'Personaggi NPC', 'NPC Characters']
};
const mmNorm = s => String(s || '').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/^(art per|post ufficiali)\s+/, '').trim();
function mmCategory(relDir) {
  const parts = relDir.split('/').filter(Boolean);
  if (mmNorm(parts[0]) === 'personaggi') return MM_CHARACTER_FOLDERS[mmNorm(parts[1])] || null;
  return MM_FOLDERS[mmNorm(parts[0])] || null;
}

const mmUnknown = new Set();
function walkMedia(dir, relDir) {
  ls(dir, { withFileTypes: true }).forEach(f => {
    const full = path.join(dir, f.name);
    const relPath = relDir ? relDir + '/' + f.name : f.name;
    if (f.isDirectory()) return walkMedia(full, relPath);
    if (f.name === 'index.md' || f.name.startsWith('.')) return;
    if (!/\.(jpe?g|png|webp|gif)$/i.test(f.name)) return;
    const cat = mmCategory(relDir);
    if (!cat && relDir && !mmUnknown.has(relDir)) {
      mmUnknown.add(relDir);
      drift('categoria-asset-nuova', `Nuova cartella di asset: ${relDir}`, `_multimedia/${relDir}`,
        'Cartella non mappata in sync_spvault.js: gli asset finiscono sotto "Altro". Aggiungila a MM_FOLDERS (o a MM_CHARACTER_FOLDERS se è sotto Personaggi/).', '');
    }
    const [category, labelIt, labelEn] = cat || MM_FOLDERS.altro;
    const ext = path.extname(f.name).toUpperCase().replace('.', '');
    const baseName = path.basename(f.name, path.extname(f.name));
    const src = rel(full);
    const tags = [category];
    baseName.toLowerCase().split(/[\s\-_]+/).forEach(w => { if (w.length > 2 && !tags.includes(w)) tags.push(w); });
    multimedia.push({
      id: 'mm_' + (mmId++),
      title: baseName,
      category,
      category_label_it: labelIt,
      category_label_en: labelEn,
      type: 'image',
      src,
      thumb: thumbPath(src),
      format: ext,
      tags
    });
  });
}
walkMedia(mmDest, '');


// trailer come asset video
const trailersDir = path.join(rootPath('Post Ufficiali'), 'Trailers/Presentazione Gioco');
if (fs.existsSync(trailersDir)) {
  ls(trailersDir).filter(f => f.endsWith('.md')).forEach(tf => {
    const raw = fs.readFileSync(path.join(trailersDir, tf), 'utf8');
    const m = raw.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]+)/);
    const ytId = m ? m[1] : '';
    if (!ytId) return;
    multimedia.push({
      id: 'mm_' + (mmId++),
      title: path.basename(tf, '.md'),
      category: 'trailers',
      category_label_it: 'Trailer & Video',
      category_label_en: 'Official Trailers',
      type: 'video',
      youtube_id: ytId,
      video_url: m[0],
      src: `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`,
      thumb: `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
      format: 'YouTube HD',
      tags: ['trailer', 'video', 'ufficiale']
    });
  });
}

// 6b. data degli asset: prima il post che li annuncia, poi il file nel vault.
// Un asset senza data non comparirebbe tra le Novita.
const ytIdOf = url => (String(url || '').match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{6,})/) || [])[1] || '';
const postDateByCover = new Map();
const postDateByYt = new Map();
dispatches.forEach(d => {
  const when = d.changed_at || d.date || '';
  if (!when) return;
  if (d.cover_img) postDateByCover.set(d.cover_img, when);
  const id = ytIdOf(d.link);
  if (id) postDateByYt.set(id, when);
});
multimedia.forEach(m => {
  if (m.changed_at) return;
  const yt = m.youtube_id || (String(m.src).match(/\/vi\/([A-Za-z0-9_-]{6,})\//) || [])[1] || '';
  m.changed_at = postDateByCover.get(m.src) || (yt ? (postDateByYt.get(yt) || '') : '');
  if (!m.changed_at) {
    const vaultPath = path.join(mmSrc, ...m.src.replace(/^_multimedia\//, '').split('/'));
    if (fs.existsSync(vaultPath)) m.changed_at = changedAt(vaultPath);
  }
});
const mmUndated = multimedia.filter(m => !m.changed_at).length;
if (mmUndated) log(`Novita: ${mmUndated} asset senza data propria, usata la data HEAD del vault.`);

// 7. drift strutturale
// 'Note Recenti' e 'Tag' sono indici generati dagli script del vault, non contenuto
// una cartella nuova che contiene solo il segnaposto ("Nessuna nota presente...")
// non ha ancora niente da mostrare: niente drift finché non arriva una nota vera.
function rootHasContent(dir) {
  return ls(dir, { withFileTypes: true }).some(f => {
    if (f.name.startsWith('.')) return false;
    const full = path.join(dir, f.name);
    if (f.isDirectory()) return rootHasContent(full);
    if (!f.name.endsWith('.md')) return true;
    const raw = fs.readFileSync(full, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    return raw.replace(/\*?Nessuna nota presente in questa sezione\.?\*?/i, '').trim().length > 0;
  });
}
const knownRoots = new Set([...CANONICAL_ROOTS, ...Object.values(ROOT_MAP)]);
ls(repoContent).filter(f => fs.statSync(path.join(repoContent, f)).isDirectory()).forEach(r => {
  if (!knownRoots.has(r) && rootHasContent(path.join(repoContent, r))) drift('cartella-vault', `Nuova cartella nel vault: ${r}`, `content/${r}`, 'Non è mappata in sync_spvault.js: il contenuto non arriverà nel sito.', '');
});


const knownSections = new Set(['traduzione', 'traduzioni', 'immagini', 'immagine', 'tags', 'tag', 'post', 'video', 'media', 'fonti', 'link', 'data di creazione', 'note aggiuntive', 'note extra', 'screenshots']);
// "Immagini e Link", "Immagini & Link", "Immagini/Link": ogni parte deve essere nota.
// L'estrazione asset non dipende dal titolo (va per nome file), qui conta solo il rumore nel drift.
function isKnownSection(heading) {
  const parts = heading.toLowerCase().replace(/\s+/g, ' ').trim()
    .split(/\s+(?:e|and|&|\/)\s+|\s*[\/&]\s*/)
    .map(p => p.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every(p => knownSections.has(p));
}
function scanHeadings(file) {
  const raw = fs.readFileSync(file, 'utf8');
  if (/^---\n/.test(raw)) drift('frontmatter-ignorato', `Frontmatter in ${path.basename(file)}`, rel(file), 'Del frontmatter il parser legge solo `date:` (fallback: data del commit). Gli altri campi vanno aggiunti a DATA-CONTRACT.md prima di usarli in UI.', raw.slice(0, 120));
  const hs = raw.match(/^######\s*(.+)$/gm) || [];
  hs.map(h => h.replace(/^######\s*/, '').trim()).forEach(h => {
    if (!isKnownSection(h)) {
      drift('sezione-non-mappata', `Sezione "${h}" in ${path.basename(path.dirname(file))}/${path.basename(file)}`, rel(file), 'Questa sezione del vault non ha una UI dedicata: va aggiunta una tab o mappata.', h);
    }
  });
}
charFolders.forEach(name => {
  const cDir = path.join(charBase, name);
  ls(cDir).filter(f => f.endsWith('.md')).forEach(f => scanHeadings(path.join(cDir, f)));
});


// 8. validazione (bloccante)
function validate() {
  const problems = [];
  if (cases.length === 0) problems.push('nessun personaggio estratto');
  cases.forEach(c => {
    if (!c.name || !c.title_it) problems.push(`personaggio senza nome/titolo: ${c.name || '?'}`);
    if (!c.bio_it) problems.push(`${c.name}: bio italiana vuota`);
    if (!c.drip_img && !c.profile_img) problems.push(`${c.name}: nessuna immagine`);
  });
  if (dispatches.length === 0) problems.push('nessun dispatch estratto');
  dispatches.forEach(d => {
    if (!d.title) problems.push('dispatch senza titolo');
    if (d.date && !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) problems.push(`${d.title}: data non ISO (${d.date})`);
  });
  if (factions.length === 0) problems.push('nessuna fazione estratta');
  if (lexicon.length === 0) problems.push('nessun termine di lessico');
  if (multimedia.length === 0) problems.push('nessun asset multimediale');
  const missingImg = [...cases.map(c => c.profile_img), ...cases.map(c => c.drip_img), ...multimedia.filter(m => m.type === 'image').map(m => m.src)]
    .filter(Boolean)
    .filter(p => !fs.existsSync(path.join(SITE_DIR, p)));
  if (missingImg.length) problems.push(`immagini referenziate ma assenti: ${missingImg.slice(0, 5).join(', ')}${missingImg.length > 5 ? ` (+${missingImg.length - 5})` : ''}`);
  if (problems.length) fail('validazione dati fallita:\n  - ' + problems.join('\n  - '));
}
validate();

// 9. scritture
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
// la versione è l'impronta del contenuto: se il vault non è cambiato resta uguale,
// così un sync pianificato non produce commit vuoti né redeploy inutili
const fingerprint = JSON.stringify({ cases, dispatches, factions: allFactions, lexicon, stories, multimedia, npcs });
const version = 'spvault_sync_' + crypto.createHash('sha1').update(fingerprint).digest('hex').slice(0, 12);
let generatedAt = new Date().toISOString();
try {
  const prev = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'archive.json'), 'utf8'));
  if (prev.version === version && prev.generated_at) generatedAt = prev.generated_at;
} catch (_) {}
// Ultima risorsa: nessun record senza data (una voce senza data sparisce dalle Novita).
let headFallbacks = 0;
[cases, npcs, allFactions, dispatches, lexicon, multimedia].forEach(list => {
  list.forEach(r => {
    if (r.changed_at) return;
    r.changed_at = vaultHeadDate();
    if (r.changed_at) headFallbacks++;
  });
});
if (headFallbacks) log(`Novita: ${headFallbacks} record senza data propria, usata la data HEAD del vault.`);

// Novita: le ultime aggiunte del vault, con il link esatto a ogni contenuto.
const recent = [
  ...cases.map(c => ({ kind: 'character', name: c.name, date: c.changed_at, hash: '#/voce/personaggio/' + slugify(c.name) })),
  ...npcs.map(n => ({ kind: 'npc', name: n.name, date: n.changed_at, hash: '#/voce/npc/' + slugify(n.name) })),
  ...allFactions.filter(f => !f.derived).map(f => ({ kind: 'faction', name: f.name, date: f.changed_at, hash: '#/voce/fazione/' + slugify(f.name) })),
  ...dispatches.map(d => ({ kind: 'post', name: d.title, date: d.changed_at, hash: '#/voce/dispaccio/' + slugify(d.id || d.title) })),
  ...lexicon.map(l => ({ kind: 'term', name: l.term, date: l.changed_at, hash: '#/voce/termine/' + slugify(l.term) })),
  ...stories.map(s => ({ kind: 'story', name: s.title, date: s.changed_at, hash: '#/voce/racconto/' + slugify(s.title) })),
  ...multimedia.map(m => ({ kind: 'multimedia', name: m.title, date: m.changed_at, hash: '#/portale/media' }))
].filter(r => r.date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
const archive = { version, vault_sha: vaultHeadSha(), generated_at: generatedAt, drift_count: DRIFT.length, root_map: ROOT_MAP, root_renames: ROOT_RENAMES, counts: { cases: cases.length, npcs: npcs.length, dispatches: dispatches.length, factions: allFactions.length, lexicon: lexicon.length, stories: stories.length, multimedia: multimedia.length }, cases, npcs, dispatches, factions: allFactions, lexicon, stories, multimedia };

// 8b. fermo macchina se il sync perde voci. Un percorso sbagliato o un file
// letto male svuota una categoria in silenzio: exit 0, zero drift, push verde,
// e il sito perde contenuto che nel vault c'e' ancora. Confronto con l'ultima
// pubblicazione per nome, non solo per totale: 5 aggiunte e 6 perse danno lo
// stesso conteggio.
const ALLOW_DROP = ARGV.includes('--allow-drop');
const PREV_KEY = { cases: 'id', npcs: 'id', dispatches: 'id', factions: 'name', lexicon: 'term', stories: 'title', multimedia: 'src' };
// un asset che cambia cartella nel vault non e' un asset perso: conta il nome file
const prevKeyOf = (k, r) => k === 'multimedia' ? String(r.src || '').split('/').pop() : r[PREV_KEY[k]];
let prevArchive = null;
try {
  prevArchive = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'archive.json'), 'utf8'));
} catch (e) {
  if (e && e.code !== 'ENOENT') fail('data/archive.json illeggibile (' + e.message.split('\n')[0] + '): non so con cosa confrontare il sync.');
}
if (prevArchive) {
  const lost = [];
  // Un file che il vault non ha piu' (rinominato o tolto a monte) non e' una perdita
  // del sync: il nome del file vecchio non sta piu' in content/. Se invece il file
  // esiste ancora ma la voce manca, il sync non lo legge piu': errore vero.
  const vaultFiles = new Set();
  (function walkVault(dir) {
    if (!fs.existsSync(dir)) return;
    ls(dir, { withFileTypes: true }).forEach(e => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return walkVault(full);
      vaultFiles.add(e.name);
    });
  })(repoContent);
  // Una nota svuotata nel vault (ora in Note vuote) non e' una voce persa.
  const emptyNoteFiles = new Set(EMPTY_NOTES.map(e => path.basename(String(e.location || ''))));
  const vaultRemoved = [];
  for (const k of Object.keys(PREV_KEY)) {
    if (!Array.isArray(prevArchive[k])) continue;
    const now = new Set((archive[k] || []).map(r => prevKeyOf(k, r)));
    const storyTitles = new Set((archive.stories || []).map(s => s.title));
    const npcNames = new Set((archive.npcs || []).map(n => n.name));
    // Gli Eventi Importanti passano dal glossario ai Racconti: non sono voci perse.
    // Le note NPC senza prosa stanno nel glossario e passano alla tab NPC quando
    // il vault aggiunge il testo: stessa voce, sezione diversa.
    // I vecchi Motives nei Racconti sono stati rimossi apposta (solo Eventi Importanti).
    const moved = (r) => k === 'lexicon' && (
      ((r.category === 'Misteri' || r.category === 'Eventi Importanti') && storyTitles.has(r.term))
      || (r.category === 'NPC & Menzionati' && npcNames.has(r.term))
    );
    const dropOldMotive = (r) => k === 'stories' && (r.category === 'Misteri' || r.folder === 'Motives');
    // una nota il cui file ora produce un'altra voce (es. High Peers + Footnotes fusi in
    // "High Peers & Spinotrode") non e' persa: il file c'e' e il lessico lo legge gia'.
    const nowLexSources = new Set((archive.lexicon || []).map(r => path.basename(String(r.source_file || ''))));
    const stillInVault = (r) => {
      if (k === 'multimedia') return vaultFiles.has(String(r.src || '').split('/').pop());
      if (k !== 'lexicon') return true;
      const base = path.basename(String(r.source_file || ''));
      if (!base) return true;
      if (emptyNoteFiles.has(base)) return false;
      return vaultFiles.has(base) && !nowLexSources.has(base);
    };
    const gone = [];
    prevArchive[k].filter(r => !moved(r) && !dropOldMotive(r)).forEach(r => {
      const key = prevKeyOf(k, r);
      if (!key || now.has(key)) return;
      if (!stillInVault(r)) { vaultRemoved.push(key); return; }
      gone.push(key);
    });
    if (gone.length) lost.push(k + ': -' + gone.length + ' (' + gone.slice(0, 6).join(', ') + (gone.length > 6 ? ', ...' : '') + ')');
  }
  if (vaultRemoved.length) log(`Tolti o cambiati nel vault (non sono perdite): ${vaultRemoved.join(', ')}`);
  if (lost.length) {
    const msg = "il sync perde voci che c'erano nell'ultima pubblicazione:\n  " + lost.join('\n  ');
    if (ALLOW_DROP) log('ATTENZIONE: ' + msg + '\n  --allow-drop attivo: continuo.');
    else fail(msg + '\n  Se le cancellazioni nel vault sono volute, rilancia con --allow-drop.');
  }
}

fs.writeFileSync(path.join(DATA_DIR, 'archive.json'), JSON.stringify(archive, null, 2), 'utf8');
fs.writeFileSync(path.join(DATA_DIR, 'drift.json'), JSON.stringify({ version, generated_at: archive.generated_at, count: DRIFT.length, items: DRIFT }, null, 2), 'utf8');
fs.writeFileSync(path.join(DATA_DIR, 'media.json'), JSON.stringify(multimedia), 'utf8');
log(`data/archive.json + data/drift.json + data/media.json scritti (${DRIFT.length} voci di drift).`);

// I dati stanno in data/site-data.js (caricato subito dopo lo scheletro della pagina):
// index.html resta leggero e il browser puo' disegnare la cornice mentre arrivano i dati.
// La lista multimedia (circa 140 KB) sta in data/media.json e si carica solo quando
// serve (portale Media, ricerca, Novita, tag). In pagina restano solo conteggio,
// primi titoli e i nomi file usati dagli embed dei racconti.
const storyRaw = stories.map(s => String(s.raw_it || '') + '\n' + String(s.raw_en || '')).join('\n');
const usedMediaBase = new Set();
let storyEmbed;
const storyEmbedRe = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
while ((storyEmbed = storyEmbedRe.exec(storyRaw))) usedMediaBase.add(storyEmbed[1].trim());
const mediaMeta = { count: multimedia.length, samples: multimedia.slice(0, 3).map(m => m.title), base: {}, dims: {} };
multimedia.forEach(m => {
  if (!m.src) return;
  const baseName = m.src.split('/').pop();
  if (!usedMediaBase.has(baseName)) return;
  mediaMeta.base[baseName] = m.src;
  const size = imageSize(path.join(SITE_DIR, m.src));
  if (size) mediaMeta.dims[baseName] = size;
});
if (!Object.keys(mediaMeta.dims).length) delete mediaMeta.dims;
const compactJson = (v) => JSON.stringify(v)
  .replace(/</g, '\\u003c')
  .replace(/>/g, '\\u003e')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029');

let guides = [];
try {
  guides = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'guides.json'), 'utf8'));
} catch (e) {
  if (e && e.code !== 'ENOENT') fail('data/guides.json illeggibile (' + e.message.split('\n')[0] + ').');
}
if (!Array.isArray(guides)) guides = [];

// 9a-bis. wikilink senza pagina: i link dei racconti a voci che il sito non ha
// (nota non ancora creata, nota vuota nel vault, cartella non mappata). Elenco
// in status.html: dice al vault quali pagine mancano. Non e' drift: il testo del
// racconto si vede gia', il link resta grigio.
const MISSING_LINKS = (function () {
  const normLink = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const known = new Set();
  const addKnown = (value) => { const k = normLink(value); if (k) known.add(k); };
  const addEntry = (title, slugText, tags) => {
    addKnown(title); addKnown(slugText); (tags || []).forEach(addKnown);
  };
  cases.forEach(c => addEntry(c.name, slugify(c.name).replace(/-/g, ' '), c.tags));
  npcs.forEach(n => addEntry(n.name, slugify(n.name).replace(/-/g, ' '), n.tags));
  allFactions.forEach(f => { addEntry(f.name, slugify(f.name).replace(/-/g, ' '), f.tags); addKnown(f.alias || ''); });
  addKnown('Royalty and Aristocracy');
  lexicon.filter(l => l.category !== 'Eventi Importanti' && l.category !== 'Misteri').forEach(l => addEntry(l.term, slugify(l.term).replace(/-/g, ' '), l.tags));
  dispatches.forEach(d => addEntry(d.title, slugify(d.id || d.title).replace(/-/g, ' '), d.tags));
  stories.filter(s => s.category !== 'Misteri').forEach(s => addEntry(s.title, slugify(s.title).replace(/-/g, ' '), s.tags));
  guides.forEach(g => addEntry(g.title, slugify(g.id || g.title).replace(/-/g, ' '), null));
  const emptyByKey = new Map();
  EMPTY_NOTES.forEach(e => { const k = normLink(e.title); if (k && !emptyByKey.has(k)) emptyByKey.set(k, e.location); });
  const missing = new Map();
  stories.filter(s => s.category !== 'Misteri').forEach(s => {
    [s.raw_it, s.raw_en].forEach(raw => {
      const re = /(?<!!)\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
      let m;
      while ((m = re.exec(String(raw || '')))) {
        const target = m[1].trim();
        if (!target || /\.(png|jpe?g|webp|gif|svg)$/i.test(target)) continue;
        if (known.has(normLink(target))) continue;
        if (!missing.has(target)) missing.set(target, { target, from: [], note: emptyByKey.get(normLink(target)) || '' });
        const rec = missing.get(target);
        if (!rec.from.includes(s.title)) rec.from.push(s.title);
      }
    });
  });
  return [...missing.values()]
    .sort((a, b) => b.from.length - a.from.length || a.target.localeCompare(b.target, 'it'))
    .map(r => ({ target: r.target, from: r.from.slice(0, 3), note: r.note }));
})();
if (MISSING_LINKS.length) log(`Wikilink senza pagina: ${MISSING_LINKS.length} (${MISSING_LINKS.filter(x => x.note).length} verso note vuote nel vault).`);
if (EMPTY_NOTES.length) log(`Note vuote nel vault (segnaposto, non drift): ${EMPTY_NOTES.length}.`);

const siteData = [
  '// Generato da sync_spvault.js e tools/sync_guides.js. Non modificare a mano.',
  '/*GUIDES_START*/',
  '    const GUIDES = ' + safeJson(guides) + ';',
  '    /*GUIDES_END*/',
  '',
  'const DEFAULT_CASES = ' + safeJson(cases) + ';',
  '',
  'const DEFAULT_DISPATCHES = ' + safeJson(dispatches) + ';',
  '',
  'const DEFAULT_FACTIONS = ' + safeJson(allFactions) + ';',
  '',
  'const DEFAULT_LEXICON = ' + safeJson(lexicon) + ';',
  '',
  'const DEFAULT_NPCS = ' + safeJson(npcs) + ';',
  '',
  'const DEFAULT_MULTIMEDIA = [];',
  '',
  'const MEDIA_META = ' + compactJson(mediaMeta) + ';',
  '',
  'const DEFAULT_STORIES = ' + safeJson(stories) + ';',
  ''
].join('\n');
fs.writeFileSync(path.join(DATA_DIR, 'site-data.js'), siteData, 'utf8');
log('data/site-data.js aggiornato (' + Math.round(Buffer.byteLength(siteData) / 1024) + ' KB)');

let html = fs.readFileSync(INDEX_HTML, 'utf8');
if (!/const SDB_VERSION = "[^"]+";/.test(html) || !/const SDB_DRIFT_COUNT = [0-9]+;/.test(html)) {
  fail('marker SDB_VERSION / SDB_DRIFT_COUNT non trovati in index.html');
}
html = html.replace(/const SDB_VERSION = "[^"]+";/, `const SDB_VERSION = "${version}";`);
html = html.replace(/const SDB_DRIFT_COUNT = [0-9]+;/, `const SDB_DRIFT_COUNT = ${DRIFT.length};`);
fs.writeFileSync(INDEX_HTML, html, 'utf8');
log(`index.html aggiornato a ${version}`);

if (fs.existsSync(STATUS_HTML)) {
  let st = fs.readFileSync(STATUS_HTML, 'utf8');
  const ds = st.indexOf('/*DRIFT_START*/');
  const de = st.indexOf('/*DRIFT_END*/');
  if (ds !== -1 && de !== -1) {
    st = st.slice(0, ds) + '/*DRIFT_START*/' + safeJson(DRIFT) + '/*DRIFT_END*/' + st.slice(de + '/*DRIFT_END*/'.length);
    const ms = st.indexOf('/*META_START*/');
    const me = st.indexOf('/*META_END*/');
    if (ms !== -1 && me !== -1) {
      const meta = JSON.stringify({ version, generated_at: archive.generated_at, counts: archive.counts, drift_count: DRIFT.length, root_map: ROOT_MAP, root_renames: ROOT_RENAMES, recent: recent.slice(0, 12) });
      st = st.slice(0, ms) + '/*META_START*/' + meta + '/*META_END*/' + st.slice(me + '/*META_END*/'.length);
    } else {
      log('ATTENZIONE: marker META non trovati in status.html');
    }
    const inject = (str, start, end, value) => {
      const a = str.indexOf(start), b = str.indexOf(end);
      return a !== -1 && b > a ? str.slice(0, a + start.length) + value + str.slice(b) : null;
    };
    const withEmpty = inject(st, '/*EMPTY_START*/', '/*EMPTY_END*/', safeJson(EMPTY_NOTES));
    if (withEmpty === null) log('ATTENZIONE: marker EMPTY non trovati in status.html'); else st = withEmpty;
    const withMissing = inject(st, '/*MISSING_START*/', '/*MISSING_END*/', safeJson(MISSING_LINKS));
    if (withMissing === null) log('ATTENZIONE: marker MISSING non trovati in status.html'); else st = withMissing;
    fs.writeFileSync(STATUS_HTML, st, 'utf8');
    log('status.html aggiornato.');
  } else {
    log('ATTENZIONE: marker drift non trovati in status.html');
  }
}

// 10. thumbs
if (!NO_THUMBS) {
  const r = spawnSync('python', [path.join(SITE_DIR, 'tools', 'thumbs.py')], { encoding: 'utf8' });
  if (r.error) log('thumbs: python non disponibile, salto.');
  else if (r.status !== 0) log('thumbs: errore\n' + (r.stderr || '').slice(0, 400));
  else log('thumbs: ' + (r.stdout || '').trim().split('\n').pop());
  const sv = spawnSync('python', [path.join(SITE_DIR, 'tools', 'stickers_variants.py')], { encoding: 'utf8' });
  if (sv.error) log('stickers: python non disponibile, salto.');
  else if (sv.status !== 0) log('stickers: errore\n' + (sv.stderr || '').slice(0, 400));
  else log('stickers: ' + (sv.stdout || '').trim().split('\n').pop());
}

// 11. commit locale (mai push)
if (!NO_COMMIT) {
  try {
    execSync(`git -C "${SITE_DIR}" add index.html status.html 404.html favicon.svg robots.txt sitemap.xml data _multimedia _thumbs _stickers fonts docs tools AGENTS.md CHANGELOG.md README.md sync_spvault.js sync.bat .gitignore`, { encoding: 'utf8' });
    const dirty = execSync(`git -C "${SITE_DIR}" status --porcelain`, { encoding: 'utf8' }).trim();
    if (dirty) {
      execSync(`git -C "${SITE_DIR}" commit -m "chore(sync): vault ${version}"`, { encoding: 'utf8' });
      log('Commit locale creato. Push manuale: git push origin main && git push origin main:gh-pages');
    } else {
      log('Nessuna modifica da committare.');
    }
  } catch (e) {
    log('commit saltato: ' + e.message.split('\n')[0]);
  }
}

// 12. notifica Windows se c'è drift
if (DRIFT.length > 0 && fs.existsSync(path.join(SITE_DIR, 'notify.ps1'))) {
  const msg = `${DRIFT.length} elementi del vault non sono mappati nella UI. Apri status.html`;
  try {
    execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(SITE_DIR, 'notify.ps1')}" -Title "Silverium DB" -Message "${msg}"`, { encoding: 'utf8' });
    log('Notifica desktop inviata.');
  } catch (e) {
    log('notifica non inviata: ' + e.message.split('\n')[0]);
  }
}

log(`Riepilogo: ${cases.length} personaggi, ${npcs.length} NPC, ${allFactions.length} fazioni (${derived.length} derivate), ${lexicon.length} termini, ${dispatches.length} post, ${multimedia.length} asset, ${DRIFT.length} drift, ${EMPTY_NOTES.length} note vuote, ${MISSING_LINKS.length} wikilink senza pagina.`);
log('=== COMPLETATO ===');
