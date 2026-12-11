'use strict';
const fs = require('fs');
const path = require('path');

const bool = (v, def = false) => (v == null || v === '' ? def : /^(1|true|yes|on|si)$/i.test(String(v).trim()));
const list = v => String(v || '').split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);

const APP_DIR = path.resolve(__dirname, '..');

module.exports = {
  bool,
  list,
  APP_DIR,
  PUBLIC_DIR: path.join(APP_DIR, 'public'),
  DATA_DIR: path.resolve(process.env.DATA_DIR || path.join(APP_DIR, '..', 'data')),
  VERSION: fs.readFileSync(path.join(APP_DIR, 'VERSION'), 'utf8').trim(),

  PORT: Number(process.env.PORT || 8080),
  BASE_URL: String(process.env.BASE_URL || '').replace(/\/+$/, ''),
  TRUST_PROXY: bool(process.env.TRUST_PROXY),
  SESSION_HOURS: Number(process.env.SESSION_HOURS || 12),

  DEMO: bool(process.env.DEMO),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
  LOCAL_LOGIN_ENV: process.env.LOCAL_LOGIN, // undefined = gestito dalle impostazioni

  // OAuth da variabili d'ambiente (se presenti hanno la precedenza sulle impostazioni salvate)
  MS_CLIENT_ID: process.env.MS_CLIENT_ID || '',
  MS_CLIENT_SECRET: process.env.MS_CLIENT_SECRET || '',
  MS_TENANT_ID: process.env.MS_TENANT_ID || '',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || '',
  GOOGLE_HOSTED_DOMAIN: process.env.GOOGLE_HOSTED_DOMAIN || '',
  ALLOWED_EMAILS: list(process.env.ALLOWED_EMAILS),
  ALLOWED_DOMAINS: list(process.env.ALLOWED_DOMAINS),

  UPDATE_REPO: process.env.UPDATE_REPO || 'vischio96/Email-Signature-Manager',
  UPDATE_CHECK: bool(process.env.UPDATE_CHECK, true),
  GITHUB_TOKEN: process.env.GITHUB_TOKEN || '',

  PWSH: process.env.PWSH_PATH || 'pwsh',
  WORKER_IDLE_MINUTES: Number(process.env.WORKER_IDLE_MINUTES || 20),
  SCHEDULER: bool(process.env.SCHEDULER, true),
};
