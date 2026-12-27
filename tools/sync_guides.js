#!/usr/bin/env node
// Porta nel sito le guide video di CatalystOnline.
// Sorgente: feed pubblico del canale. Filtro: #silverpalace nella descrizione
// oppure "Silver Palace" nel titolo. Si ferma se la rete non risponde: il sync
// del vault deve restare verde.
//
// Uso: node tools/sync_guides.js [--dry-run] [--feed <url o file>]

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '..');
const GUIDES_JSON = path.join(ROOT, 'data', 'guides.json');
const SITE_DATA_JS = path.join(ROOT, 'data', 'site-data.js');
const CHANNEL_ID = 'UC9GX7hm2MrDLsRh3l8VSXtA';
const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + CHANNEL_ID;
const START = '/*GUIDES_START*/';
const END = '/*GUIDES_END*/';
const LIVES_JSON = path.join(ROOT, 'data', 'lives.json');

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const feedFlag = args.indexOf('--feed');
const SOURCE = feedFlag !== -1 ? args[feedFlag + 1] : FEED;

const log = (msg) => console.log('[guide] ' + msg);

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function fetchOnce(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SilveriumDB/1.0)' } }, (res) => {
      if (res.statusCode !== 200) { reject(new Error('HTTP ' + res.statusCode)); res.resume(); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Un 503 o un errore di rete capita (YouTube rifiuta gli indirizzi dei runner di
// GitHub): prima di dire che il feed non risponde rifaccio la richiesta con una
// pausa. Un 404 invece e' definitivo e non si ritenta.
const RETRY_WAITS = [5000, 15000];

async function fetchText(url) {
  let last;
  for (let i = 0; i <= RETRY_WAITS.length; i++) {
    try {
      return await fetchOnce(url);
    } catch (err) {
      last = err;
      const msg = String((err && err.message) || '');
      const retryable = /^HTTP (5\d\d|429)$/.test(msg) || !/^HTTP \d+$/.test(msg);
      if (!retryable || i === RETRY_WAITS.length) break;
      await sleep(RETRY_WAITS[i]);
    }
  }
  throw last;
}

function loadFeed(src) {
  if (/^https?:\/\//i.test(src)) return fetchText(src);
  return Promise.resolve(fs.readFileSync(src, 'utf8'));
}

// Una diretta si riconosce dal testo del feed: Catalyst manda le live via Restream,
// che scrive "Made with Restream. Livestream on 30+ platforms..." in testa alla
// descrizione. Questo segnale arriva anche dal runner di GitHub, dove la pagina del
// video a volte non ha il player: li' il filtro sulla pagina non vedeva niente.
// Appena parte la diretta pero' il feed puo' non avere ancora il marchio Restream,
// quindi vale anche la parola "Live" nel titolo.
const LIVE_MARK = /restream\.io|made with restream|livestream on \d+/i;
const LIVE_TITLE = /\blive\b|\bdiretta\b|\blivestream\b/i;
function isLiveDesc(v) {
  return LIVE_MARK.test(v.desc || '') || LIVE_TITLE.test(v.title || '');
}

// Seconda rete, solo prove positive: la pagina dice "isLiveContent":true anche a
// diretta finita. Se la pagina non si legge non e' una prova, e il video passa.
async function pageIsLive(id) {
  let page = '';
  try {
    page = await fetchText('https://www.youtube.com/watch?v=' + id);
  } catch (err) {
    return false;
  }
  return /"isLive(Content)?":true/.test(page);
}

// Gli id delle dirette gia' viste restano in data/lives.json: il feed tiene solo gli
// ultimi 15 video, e una diretta vecchia non deve rientrare se ricompare.
function knownLives() {
  try {
    return new Set(JSON.parse(fs.readFileSync(LIVES_JSON, 'utf8')));
  } catch (err) {
    return new Set();
  }
}

function parseFeed(xml) {
  const out = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const e = m[1];
    const pick = (tag) => {
      const r = e.match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>'));
      return r ? r[1] : '';
    };
    const videoId = pick('yt:videoId').trim() || pick('id').replace(/^yt:video:/, '').trim();
    const title = decodeEntities(pick('title')).trim();
    const published = pick('published').trim();
    const desc = decodeEntities(pick('media:description'));
    const name = e.match(/<name>([\s\S]*?)<\/name>/);
    if (!videoId || !title) continue;
    out.push({
      id: videoId,
      title,
      date: (published.match(/^\d{4}-\d{2}-\d{2}/) || [''])[0],
      desc,
      author: decodeEntities(name ? name[1] : '').trim() || 'CatalystOnline'
    });
  }
  return out;
}

// Il tag nella descrizione è il segnale più preciso, ma alcuni video citano il gioco solo nel titolo.
// I riepiloghi multi-gioco (es. "Silver Palace / WUWA / HSR") restano esclusi.
function isSilverPalace(v) {
  return /#silver\s*palace\b/i.test(v.desc) ||
    (/\bsilver\s*palace\b/i.test(v.title) && !/\b(?:wuwa|hsr)\b/i.test(v.title));
}

function tagsFrom(desc) {
  const found = (desc.match(/#[\p{L}\p{N}_-]+/gu) || [])
    .map((x) => x.slice(1).toLowerCase())
    .filter((x) => !/^silverpalace/.test(x));
  return [...new Set(found)].slice(0, 3);
}

function slugify(text) {
  return String(text || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'guida';
}

function uniqueId(base, list) {
  const taken = new Set(list.map((g) => g.id));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(base + '-' + n)) n++;
  return base + '-' + n;
}

function writeBlock(list) {
  let js = fs.readFileSync(SITE_DATA_JS, 'utf8');
  const s = js.indexOf(START);
  const e = js.indexOf(END);
  if (s === -1 || e === -1 || e < s) {
    throw new Error('marker ' + START + ' / ' + END + ' non trovati in data/site-data.js');
  }
  const json = JSON.stringify(list, null, 2).split('\n')
    .map((line, i) => (i === 0 ? line : '    ' + line)).join('\n');
  const body = '\n    const GUIDES = ' + json + ';\n    ';
  js = js.slice(0, s + START.length) + body + js.slice(e);
  fs.writeFileSync(SITE_DATA_JS, js, 'utf8');
}

async function main() {
  const guides = JSON.parse(fs.readFileSync(GUIDES_JSON, 'utf8'));
  let xml;
  try {
    xml = await loadFeed(SOURCE);
  } catch (err) {
    log('feed non raggiungibile (' + err.message + '): guide invariate, esco senza errore.');
    // sync_spvault rigenera archive.json senza guides[]: qui le rimetto, altrimenti
    // un errore di rete del feed fa sparire le tappe dal file e la CI le committa.
    writeArchive(guides);
    // il guasto non ferma il sync del vault, ma non deve restare invisibile:
    // tools/check_vault_merge.js legge questo campo e avvisa su Telegram. Al primo
    // giro riuscito lo status viene riscritto senza feed_error.
    const statusFile = path.join(ROOT, 'data', 'guides-status.json');
    let status = {};
    try { status = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch (_) {}
    status.feed_error = String((err && err.message) || err);
    writeIfChanged(statusFile, JSON.stringify(status, null, 2) + '\n');
    return;
  }

  const videos = parseFeed(xml).filter(isSilverPalace);
  log(videos.length + ' video Silver Palace nel feed, ' + guides.length + ' gia in archivio.');

  const byVideo = new Map(guides.map((g) => [g.youtube_id, g]));
  let maxTappa = guides.reduce((n, g) => Math.max(n, Number(g.tappa) || 0), 0);
  const lives = knownLives();
  const livesBefore = lives.size;
  // una diretta gia' in archivio non passa dal filtro qui sotto: gli id del feed
  // entrano in lista prima, cosi' il ripasso finale la toglie
  videos.filter(isLiveDesc).forEach((v) => lives.add(v.id));
  const added = [];

  for (const v of videos) {
    const known = byVideo.get(v.id);
    if (known) {
      // Titolo e data seguono YouTube; riassunto e tag restano quelli scritti a mano.
      known.title = v.title;
      if (v.date) known.published_at = v.date;
      continue;
    }
    // il marchio nel feed e' la prova che vale sempre: l'id resta in lista
    if (isLiveDesc(v)) {
      lives.add(v.id);
      log('salto la live: ' + v.title);
      continue;
    }
    if (lives.has(v.id)) {
      log('salto la live in lista: ' + v.title);
      continue;
    }
    if (await pageIsLive(v.id)) {
      log('salto la live (pagina): ' + v.title);
      continue;
    }
    const entry = {
      id: uniqueId(slugify(v.title), guides),
      tappa: ++maxTappa,
      title: v.title,
      youtube_id: v.id,
      author: v.author,
      published_at: v.date,
      tags: tagsFrom(v.desc),
      summary_it: '',
      summary_en: ''
    };
    guides.push(entry);
    byVideo.set(v.id, entry);
    added.push(entry);
    log('nuova tappa ' + entry.tappa + ': ' + entry.title);
  }

  if (!added.length) log('nessuna novita dalle guide.');

  // Una diretta puo' essere entrata prima che il filtro la riconoscesse: esce
  // appena il suo id e' in lista. Solo gli id in lista, nessun'altra prova.
  for (let i = guides.length - 1; i >= 0; i--) {
    if (lives.has(guides[i].youtube_id)) {
      log('tolgo la live gia in archivio: ' + guides[i].title);
      guides.splice(i, 1);
    }
  }
  guides.forEach((g, i) => { g.tappa = i + 1; });

  guides.sort((a, b) => (Number(a.tappa) || 0) - (Number(b.tappa) || 0));

  if (DRY) {
    log('dry-run: non scrivo niente.');
    return;
  }

  fs.writeFileSync(GUIDES_JSON, JSON.stringify(guides, null, 2) + '\n', 'utf8');
  writeBlock(guides);
  log('data/guides.json e blocco GUIDES in data/site-data.js aggiornati.');

  // la lista delle dirette si mantiene da sola: nessun id da aggiungere a mano
  if (lives.size !== livesBefore) {
    writeIfChanged(LIVES_JSON, JSON.stringify([...lives].sort(), null, 2) + '\n');
    log('data/lives.json: ' + lives.size + ' dirette note.');
  }

  // Un video rimosso o privato lascia poster e play rotti. Rete giu' o errore
  // strano non contano come video morto: si segnala solo cio' che YouTube nega.
  const dead = [];
  for (const g of guides) {
    const why = await linkProblem(g);
    if (!why) continue;
    dead.push({ id: g.id, title: g.title, youtube_id: g.youtube_id, why });
    log('video non raggiungibile: ' + g.title + ' (' + why + ')');
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::warning::Guida non raggiungibile: ' + g.title + ' (' + why + ')');
  }
  // Se cadono tutte insieme e' quasi sempre YouTube che blocca il server, non il
  // canale svuotato: meglio nessun avviso che un allarme falso su tutte le guide.
  if (guides.length > 1 && dead.length === guides.length) {
    log('tutte le guide risultano non disponibili: probabile blocco di YouTube, non segnalo.');
    dead.length = 0;
  }

  const last = guides.length ? guides[guides.length - 1] : null;
  const status = {
    count: guides.length,
    last_tappa: last ? last.tappa : 0,
    last_title: last ? last.title : '',
    last_published_at: last ? last.published_at : '',
    dead
  };
  writeIfChanged(path.join(ROOT, 'data', 'guides-status.json'), JSON.stringify(status, null, 2) + '\n');
  writeStatusBlock(status);
  writeArchive(guides);
}

// Scrive solo se il contenuto cambia: un controllo senza novita' non fa commit.
function writeIfChanged(file, text) {
  try {
    if (fs.readFileSync(file, 'utf8') === text) return;
  } catch (_) {}
  fs.writeFileSync(file, text, 'utf8');
}

function writeStatusBlock(status) {
  const file = path.join(ROOT, 'status.html');
  let html;
  try { html = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
  const open = '/*GUIDE_STATUS_START*/';
  const close = '/*GUIDE_STATUS_END*/';
  const s = html.indexOf(open);
  const e = html.indexOf(close);
  if (s === -1 || e === -1 || e < s) { log('marker GUIDE_STATUS non trovati in status.html'); return; }
  writeIfChanged(file, html.slice(0, s + open.length) + JSON.stringify(status) + html.slice(e));
}

// Le stesse voci finiscono in archive.json: la notifica Telegram le vede da li'.
function writeArchive(guides) {
  const file = path.join(ROOT, 'data', 'archive.json');
  let archive;
  try {
    archive = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    log('archive.json non leggibile: ' + err.message);
    return;
  }
  archive.guides = guides.map((g) => ({ id: g.id, title: g.title, tappa: g.tappa, published_at: g.published_at, youtube_id: g.youtube_id }));
  archive.counts = archive.counts || {};
  archive.counts.guides = guides.length;
  writeIfChanged(file, JSON.stringify(archive, null, 2));
}

// Motivi con cui YouTube dice che il video non c'e' piu'. Tutto il resto
// (pagina di consenso, blocco anti-bot, errore di rete) non e' un video morto:
// un falso allarme direbbe che tutte le guide sono sparite.
const DEAD_REASONS = /video unavailable|no longer available|has been removed|is private|video is not available|account associated with this video has been terminated|does not exist/i;
const BOT_REASONS = /not a bot|unusual traffic|confirm you|sign in to confirm/i;

async function linkProblem(g) {
  try {
    const page = await fetchText('https://www.youtube.com/watch?v=' + g.youtube_id);
    const m = page.match(/"playabilityStatus":\{"status":"([A-Z_]+)"(?:,"reason":"((?:[^"\\]|\\.)*)")?/);
    if (!m) return '';
    const status = m[1];
    const reason = (m[2] || '').replace(/\\u0026/g, '&');
    if (status === 'OK') return '';
    if (BOT_REASONS.test(reason)) return '';
    if (DEAD_REASONS.test(reason)) return 'non disponibile';
    return '';
  } catch (err) {
    const msg = String(err && err.message ? err.message : '');
    return /HTTP (404|410)/.test(msg) ? 'video rimosso' : '';
  }
}

main().catch((err) => {
  console.error('[guide] errore: ' + err.message);
  process.exit(1);
});
