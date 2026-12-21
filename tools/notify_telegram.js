#!/usr/bin/env node
// Notifica Telegram per il workflow di sync (.github/workflows/sync.yml).
//
//   node tools/notify_telegram.js --status success   # il run ha pubblicato qualcosa
//   node tools/notify_telegram.js --status failure   # un passo del run e' fallito
//   node tools/notify_telegram.js --status vault     # il merge del fork del vault e' fallito
//   aggiungi --dry-run per stampare il messaggio senza inviarlo
//
// Secrets del repository: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
// Best effort: senza secrets, o se Telegram non risponde, esce 0 e lascia un warning
// nel run. La notifica non deve mai far fallire il sync.
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ITEMS_LIMIT = 12;

// id e etichetta di ogni elenco di data/archive.json
const LISTS = [
  ['cases', 'Personaggi'],
  ['npcs', 'NPC'],
  ['factions', 'Fazioni'],
  ['lexicon', 'Glossario'],
  ['dispatches', 'Post'],
  ['multimedia', 'Asset'],
  ['guides', 'Guide'],
];

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith('--' + name + '='));
  return inline ? inline.slice(name.length + 3) : fallback;
}

const STATUS = arg('status', 'success');
// link al run da mostrare nel messaggio (per lo stato "vault" e' il run del fork)
const LINK = arg('link', '');
const DRY = process.argv.includes('--dry-run');

function warn(text) {
  console.warn(text);
  if (process.env.GITHUB_ACTIONS === 'true') console.log('::warning::' + text);
}

function idOf(item) {
  return item.id || item.name || item.term || '';
}

function titleOf(item) {
  return item.name || item.title || item.term || idOf(item);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// archivio com'era prima del commit di questo run: serve per l'elenco delle novita'
function previousArchive() {
  try {
    const out = execFileSync('git', ['show', 'HEAD~1:data/archive.json'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

function headShort() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function findings(current, previous) {
  const out = [];
  for (const [key, label] of LISTS) {
    const before = new Set((previous && previous[key] ? previous[key] : []).map(idOf));
    const added = (current[key] || []).filter((item) => !before.has(idOf(item)));
    if (added.length) out.push({ label, names: added.map(titleOf) });
  }
  return out;
}

function utcNow() {
  return new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function runUrl() {
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const repo = process.env.GITHUB_REPOSITORY || '';
  const id = process.env.GITHUB_RUN_ID || '';
  return repo && id ? `${server}/${repo}/actions/runs/${id}` : `${server}/${repo}`;
}

function successMessage() {
  const current = readJson(path.join(ROOT, 'data', 'archive.json'));
  if (!current) return 'Silverium Database: il sync ha pubblicato un aggiornamento.\n\n' + runUrl();

  const c = current.counts || {};
  const lines = ['Nuove voci sul sito — ' + utcNow(), ''];

  const added = findings(current, previousArchive());
  if (!added.length) {
    lines.push('Contenuto invariato: il run ha solo rifatto commit e push.');
  } else {
    let left = ITEMS_LIMIT;
    for (const group of added) {
      const shown = group.names.slice(0, left);
      left -= shown.length;
      const more = group.names.length - shown.length;
      lines.push(`${group.label}: ${group.names.length}` + (shown.length ? ' — ' + shown.join(', ') + (more > 0 ? ` (+${more})` : '') : ''));
      if (left <= 0) break;
    }
  }

  const renames = Array.isArray(current.root_renames) ? current.root_renames : [];
  if (renames.length) {
    lines.push('');
    lines.push('Cartelle rinominate nel vault (lette in automatico):');
    renames.forEach((r) => lines.push('• ' + r.from + ' → ' + r.to + ' (' + r.items + ' voci riconosciute)'));
  }

  // quello che il vault ha ma il sito non sa mostrare: si legge qui, senza aprire
  // la pagina Stato.
  const drift = readJson(path.join(ROOT, 'data', 'drift.json'));
  const driftItems = drift && Array.isArray(drift.items) ? drift.items : [];
  if (driftItems.length) {
    lines.push('');
    lines.push('Da sistemare nel vault (' + driftItems.length + '):');
    driftItems.slice(0, 5).forEach((it) => lines.push('• ' + (it.title || it.type || '?')));
    if (driftItems.length > 5) lines.push('… e altri ' + (driftItems.length - 5));
  }

  lines.push('');
  lines.push(
    `Totale: ${c.cases ?? '?'} personaggi, ${c.npcs ?? '?'} NPC, ${c.factions ?? '?'} fazioni, ` +
      `${c.lexicon ?? '?'} termini, ${c.dispatches ?? '?'} post, ${c.multimedia ?? '?'} asset, ${c.guides ?? '?'} guide. Drift ${current.drift_count ?? '?'}.`
  );
  const sha = headShort();
  if (sha) lines.push('Commit ' + sha);
  lines.push('https://bocelli.github.io/SilverPalaceArchive/');
  return lines.join('\n');
}

// Un commit che cambia solo lo stato degli avvisi (o lo stato delle guide) non
// e' una novita' per il sito: meglio non mandare un messaggio "contenuto invariato".
function contentChanged() {
  try {
    const out = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    const files = out.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!files.length) return true;
    const stateFiles = new Set(['data/vault-alert.json', 'data/guides-status.json', 'status.html']);
    return files.some((f) => !stateFiles.has(f));
  } catch (_) {
    return true;
  }
}

function failureMessage() {
  const lines = ['Sync SPVault fallito — ' + utcNow(), ''];
  // Il messaggio del sync (scritto in .sync-error.json) dice cosa non torna,
  // compreso un probabile rinomino di cartella nel vault.
  const err = readJson(path.join(ROOT, '.sync-error.json'));
  if (err && err.message) {
    lines.push(...String(err.message).split('\n').slice(0, 12));
    lines.push('');
  }
  lines.push('Il sito non e stato aggiornato: guarda il log del run.');
  lines.push(runUrl());
  return lines.join('\n');
}

// Il fork del vault e' la sorgente del sito: se il merge con l'originale fallisce
// (di solito per un conflitto) il sito resta fermo sul contenuto vecchio.
function vaultMessage() {
  // il testo lo costruisce tools/check_vault_merge.js (run rosso, fork indietro,
  // promemoria): qui si invia soltanto
  if (process.env.VAULT_MSG) return process.env.VAULT_MSG;
  return [
    'Problema con il vault — ' + utcNow(),
    '',
    'Il fork Bocelli/SPVault non si e allineato a catalystzzz/SPVault: il sito resta sul contenuto vecchio.',
    LINK || runUrl(),
  ].join('\n');
}

async function main() {
  if (STATUS === 'success' && !contentChanged()) {
    console.log('Nessun contenuto nuovo: il commit tocca solo lo stato degli avvisi, non invio.');
    return;
  }
  const text = STATUS === 'failure' ? failureMessage() : STATUS === 'vault' ? vaultMessage() : successMessage();

  if (DRY) {
    console.log('--- messaggio (dry-run) ---\n' + text + '\n---------------------------');
    return;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  const chat = process.env.TELEGRAM_CHAT_ID || '';
  if (!token || !chat) {
    warn('Telegram non configurato: mancano TELEGRAM_BOT_TOKEN e/o TELEGRAM_CHAT_ID nei secrets del repository.');
    return;
  }

  let res;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
    });
  } catch (err) {
    warn('Telegram non raggiungibile: ' + (err && err.message ? err.message : err));
    return;
  }

  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body || body.ok !== true) {
    const why = body && body.description ? body.description : 'HTTP ' + res.status;
    warn('Telegram ha rifiutato il messaggio: ' + why);
    return;
  }
  console.log('Telegram: messaggio inviato (' + STATUS + ').');
}

main();
