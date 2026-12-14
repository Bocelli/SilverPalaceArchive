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
const INDEX_HTML = path.join(ROOT, 'index.html');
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

function fetchText(url) {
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

function loadFeed(src) {
  if (/^https?:\/\//i.test(src)) return fetchText(src);
  return Promise.resolve(fs.readFileSync(src, 'utf8'));
}

// Una live resta una live anche da registrata. Il feed non lo dice, la pagina del
// video si': "isLive":true mentre e' in onda, "isLiveContent":true anche dopo.
// Se la pagina non si legge (YouTube a volte risponde senza player) il video resta
// fuori per questo giro e il run dopo riprova: meglio una tappa in ritardo che una
// diretta in archivio.
async function isLive(v) {
  let page = '';
  try {
    page = await fetchText('https://www.youtube.com/watch?v=' + v.id);
  } catch (err) {}
  if (!/"videoDetails"/.test(page)) {
    log('pagina non leggibile, salto per ora: ' + v.title);
    return true;
  }
  return /"isLive(Content)?":true/.test(page);
}

// Dal runner di GitHub la pagina del video a volte non dice se e una diretta: gli id
// noti stanno in data/lives.json e valgono sempre. Il resto lo dice la pagina.
function knownLives() {
  try {
    return new Set(JSON.parse(fs.readFileSync(LIVES_JSON, 'utf8')));
  } catch (err) {
    return new Set();
  }
}

// Solo prove positive: se la pagina non si legge, la tappa resta dove sta.
async function isStream(id) {
  let page = '';
  try {
    page = await fetchText('https://www.youtube.com/watch?v=' + id);
  } catch (err) {}
  return /"isLive(Content)?":true/.test(page);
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

// Il titolo non basta: Catalyst mette il tag del gioco nella descrizione.
// Il titolo da solo prende anche i recap multi-gioco ("Silver Palace / WUWA / HSR"),
// che non hanno #silverpalace: restano fuori.
function isSilverPalace(v) {
  return /#silver\s*palace\b/i.test(v.desc);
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
  let html = fs.readFileSync(INDEX_HTML, 'utf8');
  const s = html.indexOf(START);
  const e = html.indexOf(END);
  if (s === -1 || e === -1 || e < s) {
    throw new Error('marker ' + START + ' / ' + END + ' non trovati in index.html');
  }
  const json = JSON.stringify(list, null, 2).split('\n')
    .map((line, i) => (i === 0 ? line : '    ' + line)).join('\n');
  const body = '\n    const GUIDES = ' + json + ';\n    ';
  html = html.slice(0, s + START.length) + body + html.slice(e);
  fs.writeFileSync(INDEX_HTML, html, 'utf8');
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
    return;
  }

  const videos = parseFeed(xml).filter(isSilverPalace);
  log(videos.length + ' video Silver Palace nel feed, ' + guides.length + ' gia in archivio.');

  const byVideo = new Map(guides.map((g) => [g.youtube_id, g]));
  let maxTappa = guides.reduce((n, g) => Math.max(n, Number(g.tappa) || 0), 0);
  const lives = knownLives();
  const added = [];

  for (const v of videos) {
    const known = byVideo.get(v.id);
    if (known) {
      // Titolo e data seguono YouTube; riassunto e tag restano quelli scritti a mano.
      known.title = v.title;
      if (v.date) known.published_at = v.date;
      continue;
    }
    if (lives.has(v.id)) {
      log('salto la live in lista: ' + v.title);
      continue;
    }
    if (await isLive(v)) {
      log('salto la live: ' + v.title);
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

  // Una diretta puo' entrare se la pagina non si leggeva nel momento giusto (o se
  // YouTube la dava per finita appena chiusa): al controllo dopo esce da sola.
  for (let i = guides.length - 1; i >= 0; i--) {
    if (lives.has(guides[i].youtube_id) || (await isStream(guides[i].youtube_id))) {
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
  log('data/guides.json e blocco GUIDES in index.html aggiornati.');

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

async function linkProblem(g) {
  try {
    const page = await fetchText('https://www.youtube.com/watch?v=' + g.youtube_id);
    return /"playabilityStatus":\{"status":"(ERROR|UNPLAYABLE)"/.test(page) ? 'non disponibile' : '';
  } catch (err) {
    const msg = String(err && err.message ? err.message : '');
    return /HTTP (404|410)/.test(msg) ? 'video rimosso' : '';
  }
}

main().catch((err) => {
  console.error('[guide] errore: ' + err.message);
  process.exit(1);
});
