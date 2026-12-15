#!/usr/bin/env node
// Avvisa su Telegram quando il merge del fork del vault comincia a fallire.
// Il fork e' la sorgente del sito: se non si allinea all'originale, il sito resta
// fermo sul contenuto vecchio e nessuno se ne accorge.
//
// Uso: node tools/check_vault_merge.js [--dry-run]
// Env: GH_TOKEN (facoltativo), TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
// VAULT_RUNS_URL: solo per provare il percorso di guasto con un file locale.
'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const RUNS_URL = process.env.VAULT_RUNS_URL
  || 'https://api.github.com/repos/Bocelli/SPVault/actions/workflows/sync-upstream.yaml/runs?per_page=2';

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

async function main() {
  const data = await load(RUNS_URL);
  const runs = data && Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  if (!runs.length) {
    console.log('[vault] run del merge non leggibili: non segnalo niente.');
    return;
  }
  const last = runs[0] || {};
  const prev = runs[1] || {};
  console.log(`[vault] merge del fork: ultimo=${last.conclusion || last.status || '?'} precedente=${prev.conclusion || prev.status || '?'}`);

  // Solo quando il guasto comincia: se era gia' rosso il messaggio e' gia' partito,
  // e non si ripete a ogni ora.
  if (last.conclusion !== 'failure' || prev.conclusion === 'failure') {
    console.log('[vault] niente da segnalare.');
    return;
  }

  const args = [path.join(__dirname, 'notify_telegram.js'), '--status', 'vault'];
  if (last.html_url) args.push('--link', last.html_url);
  if (process.argv.includes('--dry-run')) args.push('--dry-run');
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (r.status !== 0) {
    console.log('::warning::avviso del merge non inviato');
  }
}

main();
