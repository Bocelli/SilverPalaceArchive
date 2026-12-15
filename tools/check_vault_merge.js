#!/usr/bin/env node
// Avvisa su Telegram quando il fork del vault resta indietro o il merge si rompe,
// e quando il feed YouTube delle guide non risponde.
//
// Il fork Bocelli/SPVault e' la sorgente del sito. Guasti possibili:
//  - il merge con catalystzzz/SPVault e' fallito (run rosso, di solito un conflitto);
//  - il fork e' indietro di commit ma nessun run rosso (per esempio un run saltato);
//  - il feed delle guide non risponde e le tappe restano ferme.
// Un messaggio quando il guasto comincia, poi un promemoria al giorno finche' dura.
// Lo stato sta in data/vault-alert.json, cosi' i run non si ripetono a ogni ora.
//
// Uso: node tools/check_vault_merge.js [--dry-run] [--self-test]
// Env: GH_TOKEN (facoltativo), TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawnSync, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const STATE_FILE = path.join(ROOT, 'data', 'vault-alert.json');
const GUIDES_STATUS = path.join(ROOT, 'data', 'guides-status.json');
const RUNS_URL = 'https://api.github.com/repos/Bocelli/SPVault/actions/workflows/sync-upstream.yaml/runs?per_page=2';
const UPSTREAM_URL = 'https://api.github.com/repos/catalystzzz/SPVault/commits/main';
const LIVE_ARCHIVE = 'https://bocelli.github.io/SilverPalaceArchive/data/archive.json';
const REMINDER_MS = 24 * 60 * 60 * 1000;
// Dopo un push il sito puo' metterci qualche minuto a ricostruirsi: sotto questa
// soglia una versione diversa non e' un guasto.
const SITE_LAG_MS = 20 * 60 * 1000;
// Il fork si allinea a :10 e :40: se resta indietro oltre questo tempo, un merge e' saltato.
const LAG_MS = 75 * 60 * 1000;

function load(url) {
  if (!/^https?:/i.test(url)) {
    try { return Promise.resolve(JSON.parse(fs.readFileSync(url, 'utf8'))); } catch (_) { return Promise.resolve(null); }
  }
  return new Promise((resolve) => {
    const headers = { 'User-Agent': 'SilveriumDB/1.0', Accept: 'application/vnd.github+json' };
    if (process.env.GH_TOKEN) headers.Authorization = 'Bearer ' + process.env.GH_TOKEN;
    https.get(url, { headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (_) { resolve(null); }
      });
    }).on('error', () => resolve(null));
  });
}

// Decide quali problemi mandare adesso. Pura: si prova senza rete.
// problems: [{ key, text }]; state: { <key>: { notified_at: iso } }; now: ms.
// Un problema nuovo parte subito; uno gia' noto riparte dopo 24 ore; i problemi
// risolti escono dallo stato, cosi' se tornano avvisano di nuovo.
function decide({ problems, state, now }) {
  const prev = state && typeof state === 'object' ? state : {};
  const due = [];
  const next = {};
  for (const p of problems) {
    const old = prev[p.key];
    const at = old && old.notified_at ? Date.parse(old.notified_at) : 0;
    const isNew = !old;
    const reminder = !isNew && (!(at > 0) || now - at >= REMINDER_MS);
    if (isNew || reminder) {
      due.push({ key: p.key, text: p.text, reminder, since: isNew ? now : at });
    }
    next[p.key] = { notified_at: isNew || reminder ? new Date(now).toISOString() : old.notified_at };
  }
  return { due, next };
}

function utc(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function buildMessage({ due, now }) {
  const remindersOnly = due.every((d) => d.reminder);
  const lines = [remindersOnly ? 'Promemoria: il sync ha ancora problemi — ' + utc(now) : 'Problema con il sync — ' + utc(now), ''];
  due.forEach((d) => {
    lines.push('- ' + d.text + (d.reminder ? ' (aperto dal ' + utc(d.since) + ')' : ''));
  });
  lines.push('');
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const repo = process.env.GITHUB_REPOSITORY || 'Bocelli/SilverPalaceArchive';
  const id = process.env.GITHUB_RUN_ID || '';
  if (id) lines.push('Log del run: ' + server + '/' + repo + '/actions/runs/' + id);
  lines.push('Merge del vault: https://github.com/Bocelli/SPVault/actions/workflows/sync-upstream.yaml');
  lines.push('Sito: https://bocelli.github.io/SilverPalaceArchive/');
  return lines.join('\n');
}

function readJson(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch (_) {
    return {};
  }
}

async function main() {
  const DRY = process.argv.includes('--dry-run');
  const runsData = await load(RUNS_URL);
  const runs = runsData && Array.isArray(runsData.workflow_runs) ? runsData.workflow_runs : [];
  const lastRun = runs[0] || null;

  let behindBy = 0;
  let upstreamDate = 0;
  const upstream = await load(UPSTREAM_URL);
  if (upstream && upstream.sha) {
    upstreamDate = Date.parse((upstream.commit && upstream.commit.committer && upstream.commit.committer.date) || '') || 0;
    const cmp = await load('https://api.github.com/repos/Bocelli/SPVault/compare/' + upstream.sha + '...main');
    if (cmp && typeof cmp.behind_by === 'number') behindBy = cmp.behind_by;
  }

  const now = Date.now();
  const state = readJson(STATE_FILE);
  const guidesStatus = readJson(GUIDES_STATUS);

  const problems = [];

  // La pubblicazione e' andata? Il sito deve servire la stessa versione che sta
  // su main. Se resta indietro (build Pages fallita, richiesta persa) non si vede
  // da nessun'altra parte.
  let siteNote = '';
  try {
    const live = await load(LIVE_ARCHIVE);
    const mainVersion = JSON.parse(execSync('git show origin/main:data/archive.json', { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).version || '';
    const mainTime = Number(execSync('git log -1 --format=%ct origin/main', { cwd: ROOT, encoding: 'utf8' }).trim()) * 1000;
    if (live && live.version && mainVersion && live.version !== mainVersion && now - mainTime > SITE_LAG_MS) {
      problems.push({
        key: 'site',
        text: 'il sito pubblicato non ha l\'ultima versione (' + live.version + ' invece di ' + mainVersion + '): la pubblicazione non e\' passata',
      });
    } else if (live && live.version) {
      siteNote = 'sito ' + (live.version === mainVersion ? 'allineato' : 'in costruzione');
    }
  } catch (_) {}

  if (lastRun && lastRun.conclusion === 'failure') {
    problems.push({
      key: 'red',
      text: 'il merge del fork con catalystzzz/SPVault e\' fallito' + (lastRun.html_url ? ' (' + lastRun.html_url + ')' : ''),
    });
  }
  if (behindBy > 0 && upstreamDate && now - upstreamDate > LAG_MS) {
    problems.push({
      key: 'behind',
      text: 'il fork e\' indietro di ' + behindBy + ' commit rispetto a catalystzzz/SPVault e il merge non e\' partito',
    });
  }
  if (guidesStatus.feed_error) {
    problems.push({
      key: 'guides',
      text: 'il feed YouTube non risponde: le guide restano ferme (' + guidesStatus.feed_error + ')',
    });
  }
  // Una guida tolta o privata lascia un video morto nella pagina Guide. La chiave
  // contiene gli id, cosi' una guida diversa che muore avvisa di nuovo.
  const dead = Array.isArray(guidesStatus.dead) ? guidesStatus.dead : [];
  if (dead.length) {
    const names = dead.slice(0, 3).map((d) => '«' + (d.title || d.youtube_id || '?') + '»' + (d.why ? ' (' + d.why + ')' : ''));
    problems.push({
      key: 'dead:' + dead.map((d) => d.youtube_id || d.id || '').sort().join(','),
      text: (dead.length === 1 ? 'una guida non e\' piu\' raggiungibile su YouTube: ' : dead.length + ' guide non sono piu\' raggiungibili su YouTube: ')
        + names.join(', ') + (dead.length > 3 ? ' e altre ' + (dead.length - 3) : ''),
    });
  }

  console.log('[vault] ultimo merge: ' + (lastRun ? (lastRun.conclusion || lastRun.status) : '?')
    + ' | indietro: ' + behindBy + ' | guide: ' + (guidesStatus.feed_error ? 'feed ko' : (dead.length ? dead.length + ' morte' : 'ok'))
    + (siteNote ? ' | ' + siteNote : '')
    + ' | problemi: ' + (problems.map((p) => p.key).join(', ') || 'nessuno'));

  const d = decide({ problems, state, now });

  if (!d.due.length) {
    console.log(problems.length ? '[vault] problemi gia\' segnalati, il promemoria non e\' ancora dovuto.' : '[vault] niente da segnalare.');
  } else {
    const text = buildMessage({ due: d.due, now });
    console.log('[vault] da mandare: ' + d.due.map((x) => x.key + (x.reminder ? ' (promemoria)' : ' (nuovo)')).join(', '));
    if (DRY) {
      console.log('--- messaggio (dry-run) ---\n' + text + '\n---------------------------');
    } else {
      const r = spawnSync(process.execPath, [path.join(__dirname, 'notify_telegram.js'), '--status', 'vault'], {
        stdio: 'inherit',
        env: { ...process.env, VAULT_MSG: text },
      });
      if (r.status !== 0) console.log('::warning::avviso del vault non inviato');
    }
  }

  const changed = JSON.stringify(state) !== JSON.stringify(d.next);
  if (DRY) {
    if (changed) console.log('[vault] dry-run: stato che cambierebbe -> ' + JSON.stringify(d.next));
    return;
  }
  if (changed) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(d.next, null, 2) + '\n', 'utf8');
    console.log('[vault] stato aggiornato: ' + JSON.stringify(d.next));
  }
}

// Prova di decide() senza rete: node tools/check_vault_merge.js --self-test
function selfTest() {
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  const H = 60 * 60 * 1000;
  const P = (key) => ({ key, text: key });
  const aged = (ms) => ({ [ms.key]: { notified_at: new Date(NOW - ms.age).toISOString() } });
  const cases = [
    ['nuovo problema', [P('red')], {}, ['red:new']],
    ['gia segnalato da 1 ora', [P('red')], aged({ key: 'red', age: H }), []],
    ['segnalato da 25 ore: promemoria', [P('red')], aged({ key: 'red', age: 25 * H }), ['red:reminder']],
    ['due problemi nuovi insieme', [P('red'), P('behind')], {}, ['red:new', 'behind:new']],
    ['uno nuovo e uno gia segnalato', [P('red'), P('behind')], aged({ key: 'red', age: H }), ['behind:new']],
    ['problema risolto: esce dallo stato', [], aged({ key: 'red', age: H }), []],
    ['guida ko nuovo', [P('guides')], {}, ['guides:new']],
    ['guida ko da 25 ore', [P('guides')], aged({ key: 'guides', age: 25 * H }), ['guides:reminder']],
    ['video morto nuovo', [P('dead:abc,def')], {}, ['dead:abc,def:new']],
    ['video morto gia segnalato', [P('dead:abc,def')], aged({ key: 'dead:abc,def', age: H }), []],
    ['muore un altro video', [P('dead:abc,def,ghi')], aged({ key: 'dead:abc,def', age: H }), ['dead:abc,def,ghi:new']],
  ];
  let bad = 0;
  for (const [name, problems, state, want] of cases) {
    const got = decide({ problems, state, now: NOW });
    const tag = got.due.map((x) => x.key + ':' + (x.reminder ? 'reminder' : 'new')).join(',');
    const okCase = tag === want.join(',');
    if (!okCase) bad++;
    console.log((okCase ? 'ok   ' : 'FAIL ') + name + ' -> [' + tag + '] stato=' + JSON.stringify(got.next));
  }
  console.log(bad ? bad + ' casi falliti' : 'tutti i casi ok');
  return bad;
}

if (require.main === module) {
  if (process.argv.includes('--self-test')) process.exit(selfTest() ? 1 : 0);
  main().catch((err) => {
    console.log('::warning::controllo del vault fallito: ' + (err && err.message ? err.message : err));
  });
}
module.exports = { decide, buildMessage };
