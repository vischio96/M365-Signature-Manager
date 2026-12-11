'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./config');
const { logHistory } = require('./db');
const { HttpError } = require('./http');

const parse = v => String(v || '').replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

let cache = null;

function ghHeaders() {
  const h = { 'User-Agent': 'email-signature-manager', Accept: 'application/vnd.github+json' };
  if (config.GITHUB_TOKEN) h.Authorization = `Bearer ${config.GITHUB_TOKEN}`;
  return h;
}

/** Release più recenti di quella in esecuzione (con changelog). Cache di 6 ore. */
async function check(force = false) {
  if (!config.UPDATE_CHECK) return { enabled: false, current: config.VERSION, updates: [] };
  if (!force && cache && Date.now() - cache.at < 6 * 3600 * 1000) return cache.data;
  const r = await fetch(`https://api.github.com/repos/${config.UPDATE_REPO}/releases?per_page=30`, { headers: ghHeaders() });
  if (!r.ok) throw new HttpError(502, `GitHub ha risposto ${r.status} durante il controllo aggiornamenti`);
  const releases = await r.json();
  const updates = releases
    .filter(x => !x.draft && !x.prerelease && compare(x.tag_name, config.VERSION) > 0)
    .sort((a, b) => compare(b.tag_name, a.tag_name))
    .map(x => ({ tag: x.tag_name, name: x.name || x.tag_name, body: x.body || '', publishedAt: x.published_at, url: x.html_url }));
  const data = {
    enabled: true,
    current: config.VERSION,
    latest: updates[0]?.tag || null,
    updates,
    canApply: process.env.MSM_LAUNCHER === '1',
    repo: config.UPDATE_REPO,
    checkedAt: new Date().toISOString(),
  };
  cache = { at: Date.now(), data };
  return data;
}

function tar(args) {
  return new Promise((resolve, reject) => {
    execFile('tar', args, { timeout: 120000 }, (err, so, se) => (err ? reject(new Error(se || err.message)) : resolve()));
  });
}

/**
 * Scarica il codice della release indicata in DATA_DIR/app/releases/<tag> e chiede al launcher di riavviare.
 * Aggiorna il codice dell'applicazione; le dipendenze di sistema (PowerShell, modulo Exchange) richiedono una nuova immagine Docker.
 */
async function apply(tag, actor) {
  if (process.env.MSM_LAUNCHER !== '1') throw new HttpError(400, 'L\'aggiornamento automatico è disponibile solo eseguendo l\'app tramite launcher (immagine Docker)');
  if (!/^v?\d+\.\d+\.\d+$/.test(tag)) throw new HttpError(400, 'Versione non valida');
  if (compare(tag, config.VERSION) <= 0) throw new HttpError(400, 'La versione indicata non è più recente di quella installata');
  const base = path.join(config.DATA_DIR, 'app');
  const dest = path.join(base, 'releases', tag);
  const tmp = path.join(base, `download-${tag}.tar.gz`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(`https://codeload.github.com/${config.UPDATE_REPO}/tar.gz/refs/tags/${encodeURIComponent(tag)}`, { headers: ghHeaders() });
  if (!r.ok) throw new HttpError(502, `Download della release non riuscito (${r.status})`);
  fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  try {
    await tar(['-xzf', tmp, '-C', dest, '--strip-components=2', '--wildcards', '*/app/*']);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  const versionFile = path.join(dest, 'VERSION');
  if (!fs.existsSync(path.join(dest, 'server.js')) || !fs.existsSync(versionFile)) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw new HttpError(500, 'Il pacchetto scaricato non contiene l\'applicazione');
  }
  const version = fs.readFileSync(versionFile, 'utf8').trim();
  fs.writeFileSync(path.join(base, 'current.json'), JSON.stringify({ dir: dest, version, tag, installedAt: new Date().toISOString() }, null, 2));
  logHistory({ actor, source: 'system', action: 'app.update', details: { from: config.VERSION, to: version } });
  console.log(`[updater] installata la versione ${version}: riavvio`);
  setTimeout(() => process.exit(42), 800);
  return { ok: true, version };
}

module.exports = { check, apply, compare };
