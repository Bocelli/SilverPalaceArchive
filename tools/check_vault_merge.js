#!/usr/bin/env node
// Avvisa su Telegram quando il fork del vault resta indietro o il merge si rompe.
//
// Il fork Bocelli/SPVault e' la sorgente del sito. Due guasti possibili:
//  - il merge con catalystzzz/SPVault e' fallito (run rosso, di solito un conflitto);
//  - il fork e' indietro di commit ma nessun run rosso (per esempio un run saltato).
// Un messaggio quando il guasto comincia, poi un promemoria al giorno finche' dura.
// Lo stato sta in data/vault-alert.json, cosi' i run non si ripetono a ogni ora.
//
// Uso: node tools/check_vault_merge.js [--dry-run]
// Env: GH_TOKEN (facoltativo), TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const STATE_FILE = path.join(ROOT, 'data', 'vault-alert.json');
const RUNS_URL = 'https://api.github.com/repos/Bocelli/SPVault/actions/workflows/sync-upstream.yaml/runs?per_page=2';
const UPSTREAM_URL = 'https://api.github.com/repos/catalystzzz/SPVault/commits/main';
const REMINDER_MS = 24 * 60 * 60 * 1000;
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

// Decide se mandare il messaggio. Pura: si prova senza rete.
// state: { key, notified_at } dell'ultimo avviso; key vale 'red', 'behind' o ''.
function decide({ lastRun, behindBy, upstreamDate, state, now }) {
  const problems = [];
  let key = '';
  if (lastRun && lastRun.conclusion === 'failure') {
    key = 'red';
    problems.push('il merge del fork con catalystzzz/SPVault e\' fallito (run rosso: ' + (lastRun.html_url || 'guarda i run del fork') + ')');
  } else if (behindBy > 0 && upstreamDate && now - upstreamDate > LAG_MS) {
    key = 'behind';
    problems.push('il fork e\' indietro di ' + behindBy + ' commit rispetto a catalystzzz/SPVault e il merge non e\' partito');
  }

  const prevKey = (state && state.key) || '';
  const notifiedAt = state && state.notified_at ? Date.parse(state.notified_at) : 0;
  let send = false;
  let reminder = false;
  if (key) {
    if (key !== prevKey) send = true;
    else if (!(notifiedAt > 0) || now - notifiedAt >= REMINDER_MS) { send = true; reminder = true; }
  }

  const next = key
    ? {
        key,
        notified_at: send ? new Date(now).toISOString() : (state && state.notified_at) || new Date(now).toISOString(),
      }
    : {};
  return { key, problems, send, reminder, next };
}

function utc(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function buildMessage({ problems, reminder, state, now }) {
  const lines = [];
  if (reminder) {
    lines.push('Promemoria: il vault e\' ancora indietro — ' + utc(now));
    lines.push('');
    const since = state && state.notified_at ? ' (segnalato dal ' + utc(Date.parse(state.notified_at)) + ')' : '';
    lines.push('Il problema e\' aperto da piu\' di un giorno' + since + ': il sito mostra ancora il contenuto vecchio.');
    lines.push('');
  } else {
    lines.push('Problema con il vault — ' + utc(now));
    lines.push('');
  }
  problems.forEach((p) => lines.push('- ' + p));
  lines.push('');
  lines.push('Controlla i run: https://github.com/Bocelli/SPVault/actions/workflows/sync-upstream.yaml');
  lines.push('Sito: https://bocelli.github.io/SilverPalaceArchive/');
  return lines.join('\n');
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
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

  const state = readState();
  const now = Date.now();
  const d = decide({ lastRun, behindBy, upstreamDate, state, now });

  console.log('[vault] ultimo merge: ' + (lastRun ? (lastRun.conclusion || lastRun.status) : '?')
    + ' | indietro: ' + behindBy + ' | stato: ' + (state.key || 'nessuno'));

  if (!d.send) {
    console.log(d.key ? '[vault] problema gia\' segnalato, il promemoria non e\' ancora dovuto.' : '[vault] niente da segnalare.');
  } else {
    const text = buildMessage({ problems: d.problems, reminder: d.reminder, state, now });
    console.log('[vault] ' + (d.reminder ? 'promemoria' : 'nuovo avviso') + ': ' + d.problems.join('; '));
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
  const red = { conclusion: 'failure', html_url: 'https://example/run/1' };
  const ok = { conclusion: 'success' };
  const cases = [
    ['rosso nuovo', { lastRun: red, behindBy: 0, upstreamDate: 0, state: {}, now: NOW }, true, false, 'red'],
    ['rosso gia segnalato', { lastRun: red, behindBy: 0, upstreamDate: 0, state: { key: 'red', notified_at: new Date(NOW - H).toISOString() }, now: NOW }, false, false, 'red'],
    ['rosso da piu di un giorno', { lastRun: red, behindBy: 0, upstreamDate: 0, state: { key: 'red', notified_at: new Date(NOW - 25 * H).toISOString() }, now: NOW }, true, true, 'red'],
    ['indietro ma upstream appena uscito', { lastRun: ok, behindBy: 2, upstreamDate: NOW - 10 * 60 * 1000, state: {}, now: NOW }, false, false, ''],
    ['indietro da 2 ore', { lastRun: ok, behindBy: 2, upstreamDate: NOW - 2 * H, state: {}, now: NOW }, true, false, 'behind'],
    ['indietro da piu di un giorno', { lastRun: ok, behindBy: 2, upstreamDate: NOW - 2 * H, state: { key: 'behind', notified_at: new Date(NOW - 25 * H).toISOString() }, now: NOW }, true, true, 'behind'],
    ['tutto a posto, stato vecchio', { lastRun: ok, behindBy: 0, upstreamDate: NOW, state: { key: 'red', notified_at: new Date(NOW - H).toISOString() }, now: NOW }, false, false, ''],
    ['rosso e indietro insieme', { lastRun: red, behindBy: 5, upstreamDate: NOW - 3 * H, state: {}, now: NOW }, true, false, 'red'],
  ];
  let bad = 0;
  for (const [name, input, send, reminder, key] of cases) {
    const got = decide(input);
    const okCase = got.send === send && got.reminder === reminder && got.key === key;
    if (!okCase) bad++;
    console.log((okCase ? 'ok   ' : 'FAIL ') + name + ' -> ' + JSON.stringify({ key: got.key, send: got.send, reminder: got.reminder }));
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
