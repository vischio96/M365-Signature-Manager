'use strict';
const crypto = require('crypto');
const config = require('./config');
const { run, get, all, now, getSetting, setSetting, logHistory } = require('./db');
const secrets = require('./secrets');
const { HttpError, parseCookies, cookie, redirect } = require('./http');

const SESSION_COOKIE = 'msm_session';
const OAUTH_COOKIE = 'msm_oauth';

/* ------------------------------------------------------------------ configurazione */

const DEFAULT_AUTH = {
  microsoft: { enabled: false, clientId: '', clientSecretEnc: null, tenantId: '' },
  google: { enabled: false, clientId: '', clientSecretEnc: null, hostedDomain: '' },
  allowedEmails: [],
  allowedDomains: [],
  localLogin: true,
};

function storedAuth() {
  const s = getSetting('auth', {}) || {};
  return {
    ...DEFAULT_AUTH,
    ...s,
    microsoft: { ...DEFAULT_AUTH.microsoft, ...(s.microsoft || {}) },
    google: { ...DEFAULT_AUTH.google, ...(s.google || {}) },
  };
}

/** Configurazione effettiva: le variabili d'ambiente hanno la precedenza. */
function effectiveAuth() {
  const s = storedAuth();
  const ms = config.MS_CLIENT_ID
    ? { enabled: true, clientId: config.MS_CLIENT_ID, clientSecret: config.MS_CLIENT_SECRET, tenantId: config.MS_TENANT_ID, fromEnv: true }
    : { enabled: !!s.microsoft.enabled && !!s.microsoft.clientId, clientId: s.microsoft.clientId, clientSecret: secrets.decrypt(s.microsoft.clientSecretEnc), tenantId: s.microsoft.tenantId, fromEnv: false };
  const gg = config.GOOGLE_CLIENT_ID
    ? { enabled: true, clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET, hostedDomain: config.GOOGLE_HOSTED_DOMAIN, fromEnv: true }
    : { enabled: !!s.google.enabled && !!s.google.clientId, clientId: s.google.clientId, clientSecret: secrets.decrypt(s.google.clientSecretEnc), hostedDomain: s.google.hostedDomain, fromEnv: false };
  const allowedEmails = config.ALLOWED_EMAILS.length ? config.ALLOWED_EMAILS : (s.allowedEmails || []);
  const allowedDomains = config.ALLOWED_DOMAINS.length ? config.ALLOWED_DOMAINS : (s.allowedDomains || []);
  const oauthAvailable = ms.enabled || gg.enabled;
  let localLogin = config.LOCAL_LOGIN_ENV != null ? config.bool(config.LOCAL_LOGIN_ENV, true) : s.localLogin !== false;
  if (!oauthAvailable) localLogin = true; // evita di restare chiusi fuori
  return {
    microsoft: ms, google: gg, allowedEmails, allowedDomains, localLogin,
    allowFromEnv: !!(config.ALLOWED_EMAILS.length || config.ALLOWED_DOMAINS.length),
    localFromEnv: config.LOCAL_LOGIN_ENV != null,
  };
}

/** Password dell'amministratore locale: da ADMIN_PASSWORD oppure generata al primo avvio. */
function initLocalAdmin() {
  if (config.ADMIN_PASSWORD) {
    setSetting('localAdmin', { hash: secrets.hashPassword(config.ADMIN_PASSWORD), fromEnv: true });
    return;
  }
  const cur = getSetting('localAdmin');
  if (!cur || !cur.hash || cur.fromEnv) {
    const pwd = secrets.randomToken(12);
    setSetting('localAdmin', { hash: secrets.hashPassword(pwd), fromEnv: false });
    console.log('================================================================');
    console.log(' Password iniziale dell\'utente "admin": ' + pwd);
    console.log(' Cambiala da Impostazioni oppure imposta ADMIN_PASSWORD.');
    console.log('================================================================');
  }
}

function setLocalPassword(newPassword) {
  if (config.ADMIN_PASSWORD) throw new HttpError(400, 'La password è impostata dalla variabile ADMIN_PASSWORD');
  if (!newPassword || String(newPassword).length < 10) throw new HttpError(400, 'La password deve avere almeno 10 caratteri');
  setSetting('localAdmin', { hash: secrets.hashPassword(newPassword), fromEnv: false });
}

/* ------------------------------------------------------------------ sessioni */

function isSecure(req) {
  if (config.BASE_URL) return config.BASE_URL.startsWith('https://');
  return config.TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').startsWith('https');
}

function baseUrl(req) {
  if (config.BASE_URL) return config.BASE_URL;
  const proto = config.TRUST_PROXY && req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0] : 'http';
  const host = (config.TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || `localhost:${config.PORT}`;
  return `${proto}://${host}`;
}

function createSession(res, req, { email, name, provider }) {
  const id = secrets.randomToken(32);
  const expires = new Date(Date.now() + config.SESSION_HOURS * 3600 * 1000);
  run('INSERT INTO sessions (id, email, name, provider, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, email, name || email, provider, now(), expires.toISOString());
  run('DELETE FROM sessions WHERE expires_at < ?', now());
  res.setHeader('Set-Cookie', cookie(SESSION_COOKIE, id, { maxAge: config.SESSION_HOURS * 3600, secure: isSecure(req) }));
}

function getSession(req) {
  const id = parseCookies(req)[SESSION_COOKIE];
  if (!id) return null;
  const s = get('SELECT * FROM sessions WHERE id = ?', id);
  if (!s || s.expires_at < now()) return null;
  if (s.provider !== 'local') {
    const u = get('SELECT disabled FROM app_users WHERE email = ?', s.email);
    if (!u || u.disabled) return null;
  }
  return { id: s.id, email: s.email, name: s.name, provider: s.provider };
}

function destroySession(req, res) {
  const id = parseCookies(req)[SESSION_COOKIE];
  if (id) run('DELETE FROM sessions WHERE id = ?', id);
  res.setHeader('Set-Cookie', cookie(SESSION_COOKIE, '', { maxAge: 0, secure: isSecure(req) }));
}

/* ------------------------------------------------------------------ login locale */

const attempts = new Map();
function checkRate(ip) {
  const t = Date.now();
  const a = (attempts.get(ip) || []).filter(x => t - x < 15 * 60 * 1000);
  attempts.set(ip, a);
  if (a.length >= 10) throw new HttpError(429, 'Troppi tentativi: riprova tra qualche minuto');
  a.push(t);
}

function localLogin(req, res, { username, password }) {
  const cfg = effectiveAuth();
  if (!cfg.localLogin) throw new HttpError(403, 'Accesso locale disabilitato');
  checkRate(req.socket.remoteAddress || 'x');
  const stored = getSetting('localAdmin');
  if (String(username || '').toLowerCase() !== 'admin' || !stored || !secrets.verifyPassword(password || '', stored.hash)) {
    throw new HttpError(401, 'Credenziali non valide');
  }
  createSession(res, req, { email: 'admin', name: 'Amministratore locale', provider: 'local' });
  logHistory({ actor: 'admin', source: 'auth', action: 'auth.login', details: { provider: 'local' } });
}

/* ------------------------------------------------------------------ OAuth / OpenID Connect */

function providerConfig(name) {
  const cfg = effectiveAuth();
  const p = cfg[name];
  if (!p || !p.enabled) throw new HttpError(404, 'Provider non configurato');
  if (name === 'microsoft') {
    const tenant = p.tenantId || 'organizations';
    return {
      ...p,
      authorize: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
      token: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
      extra: { response_mode: 'query', prompt: 'select_account' },
    };
  }
  return {
    ...p,
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    extra: { prompt: 'select_account', ...(p.hostedDomain ? { hd: p.hostedDomain } : {}) },
  };
}

function startOAuth(req, res, name) {
  const p = providerConfig(name);
  const state = secrets.randomToken(24);
  const nonce = secrets.randomToken(24);
  const verifier = secrets.randomToken(48);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const redirectUri = `${baseUrl(req)}/auth/callback/${name}`;
  const payload = secrets.encrypt(JSON.stringify({ state, nonce, verifier, name, redirectUri, ts: Date.now() }));
  const params = new URLSearchParams({
    client_id: p.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...p.extra,
  });
  redirect(res, `${p.authorize}?${params}`, {
    'Set-Cookie': cookie(OAUTH_COOKIE, payload, { maxAge: 600, secure: isSecure(req), path: '/auth' }),
  });
}

function decodeJwt(token) {
  const part = String(token || '').split('.')[1];
  if (!part) throw new Error('id_token mancante');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function isAllowed(cfg, provider, claims, email) {
  const domain = email.split('@')[1] || '';
  if (cfg.allowedEmails.includes(email)) return true;
  if (cfg.allowedDomains.includes(domain)) return true;
  if (cfg.allowedEmails.length || cfg.allowedDomains.length) return false;
  // Nessuna lista: è ammesso solo chi appartiene al tenant/dominio configurato nel provider
  if (provider === 'microsoft') {
    const t = (cfg.microsoft.tenantId || '').toLowerCase();
    return !!t && !['common', 'organizations', 'consumers'].includes(t) && String(claims.tid || '').toLowerCase() === t;
  }
  if (provider === 'google') {
    const hd = (cfg.google.hostedDomain || '').toLowerCase();
    return !!hd && String(claims.hd || '').toLowerCase() === hd;
  }
  return false;
}

async function finishOAuth(req, res, name, query) {
  const fail = msg => redirect(res, '/login?error=' + encodeURIComponent(msg), {
    'Set-Cookie': cookie(OAUTH_COOKIE, '', { maxAge: 0, path: '/auth' }),
  });
  try {
    if (query.get('error')) return fail(query.get('error_description') || query.get('error'));
    const raw = parseCookies(req)[OAUTH_COOKIE];
    if (!raw) return fail('Sessione di accesso scaduta, riprova');
    const st = JSON.parse(secrets.decrypt(raw));
    if (st.name !== name || st.state !== query.get('state') || Date.now() - st.ts > 600000) return fail('Stato OAuth non valido, riprova');
    const p = providerConfig(name);
    const body = new URLSearchParams({
      client_id: p.clientId,
      client_secret: p.clientSecret || '',
      grant_type: 'authorization_code',
      code: query.get('code') || '',
      redirect_uri: st.redirectUri,
      code_verifier: st.verifier,
    });
    const r = await fetch(p.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const tok = await r.json().catch(() => ({}));
    if (!r.ok) return fail(tok.error_description || tok.error || `Errore token (${r.status})`);
    // id_token ricevuto direttamente dal token endpoint via TLS (OIDC Core 3.1.3.7): verifichiamo i claim
    const claims = decodeJwt(tok.id_token);
    if (claims.aud !== p.clientId) return fail('Audience del token non valida');
    if (claims.nonce !== st.nonce) return fail('Nonce non valido');
    if (claims.exp && claims.exp * 1000 < Date.now() - 60000) return fail('Token scaduto');
    let email = String(claims.email || claims.preferred_username || claims.upn || '').toLowerCase();
    if (name === 'google' && claims.email_verified === false) return fail('Email Google non verificata');
    if (!email.includes('@')) return fail('Il token non contiene un indirizzo email');
    const cfg = effectiveAuth();
    if (!isAllowed(cfg, name, claims, email)) {
      logHistory({ actor: email, source: 'auth', action: 'auth.denied', details: { provider: name }, success: false, error: 'Non autorizzato' });
      return fail(`L'account ${email} non è autorizzato ad accedere`);
    }
    const existing = get('SELECT * FROM app_users WHERE email = ?', email);
    if (existing && existing.disabled) return fail(`L'account ${email} è disabilitato`);
    if (existing) run('UPDATE app_users SET name = ?, provider = ?, last_login = ? WHERE id = ?', claims.name || email, name, now(), existing.id);
    else run('INSERT INTO app_users (email, name, provider, created_at, last_login) VALUES (?, ?, ?, ?, ?)', email, claims.name || email, name, now(), now());
    res.setHeader('Set-Cookie', cookie(OAUTH_COOKIE, '', { maxAge: 0, path: '/auth' }));
    createSession(res, req, { email, name: claims.name || email, provider: name });
    // createSession sovrascrive Set-Cookie: reimpostiamo entrambi
    const sessionCookie = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', [cookie(OAUTH_COOKIE, '', { maxAge: 0, path: '/auth' }), sessionCookie].flat());
    logHistory({ actor: email, source: 'auth', action: 'auth.login', details: { provider: name } });
    redirect(res, '/');
  } catch (e) {
    console.error('[auth]', e);
    fail(e.message || 'Errore di autenticazione');
  }
}

function publicProviders() {
  const cfg = effectiveAuth();
  return { microsoft: cfg.microsoft.enabled, google: cfg.google.enabled, local: cfg.localLogin, demo: config.DEMO };
}

/** Impostazioni per la UI (senza segreti). */
function settingsView(req) {
  const cfg = effectiveAuth();
  const s = storedAuth();
  const base = baseUrl(req);
  return {
    microsoft: { enabled: cfg.microsoft.enabled, clientId: cfg.microsoft.clientId || '', tenantId: cfg.microsoft.tenantId || '', hasSecret: !!cfg.microsoft.clientSecret, fromEnv: cfg.microsoft.fromEnv, redirectUri: `${base}/auth/callback/microsoft` },
    google: { enabled: cfg.google.enabled, clientId: cfg.google.clientId || '', hostedDomain: cfg.google.hostedDomain || '', hasSecret: !!cfg.google.clientSecret, fromEnv: cfg.google.fromEnv, redirectUri: `${base}/auth/callback/google` },
    allowedEmails: cfg.allowedEmails,
    allowedDomains: cfg.allowedDomains,
    allowFromEnv: cfg.allowFromEnv,
    localLogin: s.localLogin !== false,
    localFromEnv: cfg.localFromEnv,
    adminPasswordFromEnv: !!config.ADMIN_PASSWORD,
  };
}

function saveSettings(body, actor) {
  const s = storedAuth();
  const next = {
    ...s,
    microsoft: {
      enabled: !!body.microsoft?.enabled,
      clientId: String(body.microsoft?.clientId || '').trim(),
      tenantId: String(body.microsoft?.tenantId || '').trim(),
      clientSecretEnc: body.microsoft?.clientSecret ? secrets.encrypt(body.microsoft.clientSecret) : s.microsoft.clientSecretEnc,
    },
    google: {
      enabled: !!body.google?.enabled,
      clientId: String(body.google?.clientId || '').trim(),
      hostedDomain: String(body.google?.hostedDomain || '').trim().toLowerCase(),
      clientSecretEnc: body.google?.clientSecret ? secrets.encrypt(body.google.clientSecret) : s.google.clientSecretEnc,
    },
    allowedEmails: config.list((body.allowedEmails || []).join(',')),
    allowedDomains: config.list((body.allowedDomains || []).join(',')),
    localLogin: body.localLogin !== false,
  };
  const oauthOk = (next.microsoft.enabled && next.microsoft.clientId) || (next.google.enabled && next.google.clientId) || config.MS_CLIENT_ID || config.GOOGLE_CLIENT_ID;
  if (!next.localLogin && !oauthOk) throw new HttpError(400, 'Configura almeno un provider OAuth prima di disattivare l\'accesso locale');
  setSetting('auth', next);
  logHistory({ actor, source: 'settings', action: 'settings.auth', details: { microsoft: next.microsoft.enabled, google: next.google.enabled, allowedEmails: next.allowedEmails.length, allowedDomains: next.allowedDomains.length, localLogin: next.localLogin } });
}

function listAppUsers() {
  return all('SELECT id, email, name, provider, disabled, created_at, last_login FROM app_users ORDER BY email');
}

function setAppUserDisabled(id, disabled, actor) {
  run('UPDATE app_users SET disabled = ? WHERE id = ?', disabled ? 1 : 0, id);
  const u = get('SELECT email FROM app_users WHERE id = ?', id);
  if (u && disabled) run('DELETE FROM sessions WHERE email = ?', u.email);
  logHistory({ actor, source: 'settings', action: disabled ? 'appuser.disabled' : 'appuser.enabled', details: { email: u?.email } });
}

module.exports = {
  initLocalAdmin, setLocalPassword, getSession, destroySession, localLogin, startOAuth, finishOAuth,
  publicProviders, settingsView, saveSettings, listAppUsers, setAppUserDisabled,
};
