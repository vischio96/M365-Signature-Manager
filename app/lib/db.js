'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(config.DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(config.DATA_DIR, 'signature-manager.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const MIGRATIONS = [
  `
  CREATE TABLE app_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT,
    provider TEXT,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_login TEXT
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    name TEXT,
    provider TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE tenants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    organization TEXT,
    app_id TEXT,
    cert_pfx_enc TEXT,
    cert_password_enc TEXT,
    cert_thumbprint TEXT,
    cert_subject TEXT,
    cert_expires TEXT,
    cert_cer TEXT,
    demo INTEGER NOT NULL DEFAULT 0,
    roaming_postponed INTEGER,
    users_synced_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE mailboxes (
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    id TEXT NOT NULL COLLATE NOCASE,
    display_name TEXT,
    upn TEXT,
    type TEXT,
    attributes TEXT NOT NULL DEFAULT '{}',
    sig_html TEXT,
    sig_text TEXT,
    sig_auto_new INTEGER,
    sig_auto_reply INTEGER,
    sig_checked_at TEXT,
    sig_error TEXT,
    removed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT,
    PRIMARY KEY (tenant_id, id)
  );
  CREATE TABLE templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    html TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );
  CREATE TABLE placeholders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    expression TEXT NOT NULL DEFAULT '',
    fallback TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    cron TEXT NOT NULL,
    target TEXT NOT NULL,
    options TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run TEXT,
    last_run TEXT,
    last_status TEXT,
    last_summary TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
    ts TEXT NOT NULL,
    actor TEXT,
    source TEXT NOT NULL,
    action TEXT NOT NULL,
    mailbox TEXT,
    template_id INTEGER,
    schedule_id INTEGER,
    old_value TEXT,
    new_value TEXT,
    details TEXT,
    success INTEGER NOT NULL DEFAULT 1,
    error TEXT
  );
  CREATE INDEX ix_history_tenant_ts ON history (tenant_id, id DESC);
  CREATE INDEX ix_history_mailbox ON history (tenant_id, mailbox, id DESC);
  CREATE INDEX ix_schedules_next ON schedules (enabled, next_run);
  `,
  // v2: caselle escluse dalla gestione delle firme
  `
  ALTER TABLE mailboxes ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
  `,
  // v3: piattaforma del tenant (Microsoft 365, Google Workspace, locale) e credenziali Google
  `
  ALTER TABLE tenants ADD COLUMN provider TEXT NOT NULL DEFAULT 'm365';
  ALTER TABLE tenants ADD COLUMN gw_admin_email TEXT;
  ALTER TABLE tenants ADD COLUMN gw_sa_enc TEXT;
  ALTER TABLE tenants ADD COLUMN gw_sa_email TEXT;
  ALTER TABLE tenants ADD COLUMN gw_client_id TEXT;
  `,
];

// node:sqlite non accetta undefined né boolean
const norm = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}
const run = (sql, ...p) => stmt(sql).run(...p.map(norm));
const get = (sql, ...p) => stmt(sql).get(...p.map(norm));
const all = (sql, ...p) => stmt(sql).all(...p.map(norm));

let txDepth = 0;
function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN');
  txDepth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
  const row = get('SELECT value FROM meta WHERE key = ?', 'schema_version');
  const current = row ? Number(row.value) : 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    tx(() => {
      db.exec(MIGRATIONS[i]);
      run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', 'schema_version', String(i + 1));
    });
    console.log(`[db] migrazione schema v${i + 1} applicata`);
  }
}

const now = () => new Date().toISOString();

function getSetting(key, def = null) {
  const r = get('SELECT value FROM settings WHERE key = ?', key);
  if (!r) return def;
  try { return JSON.parse(r.value); } catch { return def; }
}
function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

/** Registra un evento nello storico. */
function logHistory(e) {
  const json = v => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));
  const r = run(
    `INSERT INTO history (tenant_id, ts, actor, source, action, mailbox, template_id, schedule_id, old_value, new_value, details, success, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    e.tenantId ?? null, now(), e.actor || 'system', e.source || 'manual', e.action, e.mailbox ?? null,
    e.templateId ?? null, e.scheduleId ?? null, json(e.oldValue), json(e.newValue), json(e.details),
    e.success === false ? 0 : 1, e.error ?? null,
  );
  return Number(r.lastInsertRowid);
}

module.exports = { db, run, get, all, tx, migrate, now, getSetting, setSetting, logHistory };
