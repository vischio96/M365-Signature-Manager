'use strict';
/*
 * Launcher: avvia server.js dalla versione più recente disponibile
 * (codice incluso nell'immagine oppure release scaricata dall'aggiornamento in-app in DATA_DIR/app).
 * Codice di uscita 42 = riavvio richiesto dopo un aggiornamento.
 * Se una release scaricata va in crash ripetutamente all'avvio, torna alla versione dell'immagine.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const BUILTIN = __dirname;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(BUILTIN, '..', 'data'));
const CURRENT = path.join(DATA_DIR, 'app', 'current.json');

const ver = dir => { try { return fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim(); } catch { return '0.0.0'; } };
const num = v => v.replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = num(a); const y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

const bad = new Set();
let crashes = 0;
let child = null;
let stopping = false;

function pickDir() {
  try {
    const cur = JSON.parse(fs.readFileSync(CURRENT, 'utf8'));
    if (cur.dir && !bad.has(cur.dir) && fs.existsSync(path.join(cur.dir, 'server.js')) && newer(ver(cur.dir), ver(BUILTIN))) return cur.dir;
  } catch { /* nessun aggiornamento installato */ }
  return BUILTIN;
}

function start() {
  const dir = pickDir();
  const startedAt = Date.now();
  console.log(`[launcher] avvio versione ${ver(dir)} da ${dir}`);
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(dir, 'server.js')], {
    cwd: dir,
    stdio: 'inherit',
    env: { ...process.env, MSM_LAUNCHER: '1', DATA_DIR },
  });
  child.on('exit', code => {
    child = null;
    if (stopping) process.exit(code ?? 0);
    if (code === 42) { crashes = 0; start(); return; }
    if (Date.now() - startedAt < 60000) crashes++; else crashes = 0;
    if (dir !== BUILTIN && crashes >= 3) {
      console.error(`[launcher] la versione in ${dir} non si avvia: ritorno alla versione dell'immagine`);
      bad.add(dir);
      crashes = 0;
    }
    console.error(`[launcher] il server è terminato (codice ${code}), riavvio tra 3 secondi`);
    setTimeout(start, 3000);
  });
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    stopping = true;
    if (child) child.kill(sig); else process.exit(0);
  });
}

start();
