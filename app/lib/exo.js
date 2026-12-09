'use strict';
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const { get } = require('./db');
const secrets = require('./secrets');
const demo = require('./demo');

const WORKER_SCRIPT = path.join(config.APP_DIR, 'ps', 'worker.ps1');

/** Processo PowerShell dedicato a un tenant: connessione app-only persistente e coda dei comandi. */
class PwshWorker {
  constructor(tenantId) {
    this.tenantId = tenantId;
    this.proc = null;
    this.pending = new Map();
    this.seq = 0;
    this.buf = '';
    this.queue = Promise.resolve();
    this.connectedKey = null;
    this.idleTimer = null;
  }

  start() {
    if (this.proc) return;
    const proc = spawn(config.PWSH, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', WORKER_SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', d => this.onData(d));
    proc.stderr.on('data', d => console.error(`[pwsh:${this.tenantId}] ${d.trim()}`));
    proc.on('error', err => this.onExit(err.message));
    proc.on('exit', code => this.onExit(`codice ${code}`));
  }

  onExit(reason) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(`Processo PowerShell terminato (${reason})`)); }
    this.pending.clear();
    this.proc = null;
    this.connectedKey = null;
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      if (!line.startsWith('@@')) { if (line.trim()) console.log(`[pwsh:${this.tenantId}] ${line}`); continue; }
      let msg;
      try { msg = JSON.parse(line.slice(2)); } catch { continue; }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result); else p.reject(new Error(msg.error || 'Errore PowerShell'));
      this.touch();
    }
  }

  raw(cmd, args = {}, timeoutMs = 120000) {
    this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout del comando ${cmd}`));
        this.kill();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
    });
  }

  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) this.kill(); else this.touch();
    }, config.WORKER_IDLE_MINUTES * 60000);
    this.idleTimer.unref?.();
  }

  kill() {
    clearTimeout(this.idleTimer);
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch { /* ignore */ }
    try { this.proc.kill(); } catch { /* ignore */ }
    this.proc = null;
    this.connectedKey = null;
  }

  async ensureConnected() {
    const t = get('SELECT * FROM tenants WHERE id = ?', this.tenantId);
    if (!t) throw new Error('Tenant inesistente');
    const key = `${t.organization}|${t.app_id}|${t.cert_thumbprint}`;
    if (this.proc && this.connectedKey === key) return;
    if (!t.organization || !t.app_id || !t.cert_pfx_enc) {
      throw new Error('Tenant non configurato: servono dominio del tenant, Application ID e certificato (scheda Tenant)');
    }
    await this.raw('connect', {
      organization: t.organization,
      appId: t.app_id,
      pfx: secrets.decrypt(t.cert_pfx_enc),
      password: secrets.decrypt(t.cert_password_enc) || '',
    }, 180000);
    this.connectedKey = key;
  }

  /** Esegue un comando in coda (uno alla volta per tenant), connettendosi se necessario. */
  call(cmd, args, timeoutMs) {
    const exec = async () => {
      this.touch();
      await this.ensureConnected();
      return this.raw(cmd, args, timeoutMs);
    };
    const p = this.queue.then(exec, exec);
    this.queue = p.catch(() => {});
    return p;
  }
}

const workers = new Map();

function realDriver(tenantId) {
  let w = workers.get(tenantId);
  if (!w) { w = new PwshWorker(tenantId); workers.set(tenantId, w); }
  return {
    getUsers: () => w.call('getUsers', {}, 30 * 60000),
    getSignature: id => w.call('getSignature', { id }),
    setSignature: (id, s) => w.call('setSignature', { id, html: s.html, text: s.text, autoNew: s.autoNew, autoReply: s.autoReply }),
    getOrgConfig: () => w.call('getOrgConfig', {}),
    setOrgConfig: postpone => w.call('setOrgConfig', { postponeRoaming: !!postpone }),
    reset: () => w.kill(),
  };
}

/** Driver per il tenant: PowerShell reale oppure dati dimostrativi. */
function driverFor(tenant) {
  return tenant.demo ? demo.driver(tenant.id) : realDriver(tenant.id);
}

function resetWorker(tenantId) {
  const w = workers.get(tenantId);
  if (w) w.kill();
  workers.delete(tenantId);
}

function killAll() {
  for (const w of workers.values()) w.kill();
}

/** Verifica che PowerShell e il modulo Exchange siano disponibili. */
async function pwshInfo() {
  const w = new PwshWorker(0);
  try { return await w.raw('ping', {}, 60000); } finally { w.kill(); }
}

module.exports = { driverFor, resetWorker, killAll, pwshInfo };
