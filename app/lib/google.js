'use strict';
/*
 * Driver Google Workspace.
 * Account di servizio con delega a livello di dominio (domain-wide delegation):
 *   - Admin SDK Directory API (impersonando un amministratore)  → utenti e attributi
 *   - Gmail API users.settings.sendAs (impersonando ogni utente) → firma dell'indirizzo principale
 * Nessuna dipendenza esterna: il JWT è firmato con il modulo crypto di Node.
 */
const crypto = require('crypto');
const secrets = require('./secrets');

const SCOPE_DIRECTORY = 'https://www.googleapis.com/auth/admin.directory.user.readonly';
const SCOPE_GMAIL = 'https://www.googleapis.com/auth/gmail.settings.basic';
const SCOPES = [SCOPE_DIRECTORY, SCOPE_GMAIL];
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const b64url = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

/** Valida il file JSON della chiave dell'account di servizio. */
function parseServiceAccount(input) {
  let sa = input;
  if (typeof input === 'string') {
    try { sa = JSON.parse(input); } catch { throw new Error('Il file non è un JSON valido'); }
  }
  if (!sa || typeof sa !== 'object') throw new Error('Chiave dell\'account di servizio non valida');
  if (sa.type !== 'service_account') throw new Error('Il JSON non è la chiave di un account di servizio (type deve essere "service_account")');
  if (!sa.client_email || !sa.private_key) throw new Error('Nella chiave mancano client_email o private_key');
  try { crypto.createPrivateKey(sa.private_key); } catch { throw new Error('La chiave privata dell\'account di servizio non è leggibile'); }
  return {
    type: sa.type,
    project_id: sa.project_id || '',
    private_key_id: sa.private_key_id || '',
    private_key: sa.private_key,
    client_email: sa.client_email,
    client_id: String(sa.client_id || ''),
    token_uri: sa.token_uri || TOKEN_URL,
  };
}

const tokenCache = new Map();

function explainTokenError(status, body, sa, sub) {
  const code = body && body.error;
  const desc = (body && (body.error_description || body.error)) || `HTTP ${status}`;
  if (code === 'unauthorized_client') {
    return `Delega a livello di dominio non autorizzata per il client ID ${sa.client_id}: nella Console di amministrazione Google ` +
      'aggiungi il client ID con gli ambiti richiesti (Sicurezza › Controlli API › Delega a livello di dominio). La propagazione può richiedere alcuni minuti.';
  }
  if (code === 'invalid_grant' && /invalid email|not found|user/i.test(desc)) return `Utente da impersonare non valido (${sub}): ${desc}`;
  if (code === 'invalid_grant') return `Autorizzazione rifiutata da Google (${desc}). Controlla che la chiave non sia stata revocata e che l'orologio del server sia corretto.`;
  return `Autenticazione Google non riuscita: ${desc}`;
}

/** Token di accesso per l'account di servizio che impersona `sub`. Cache fino a 5 minuti dalla scadenza. */
async function accessToken(sa, sub, scope) {
  const key = `${sa.client_email}|${sub}|${scope}`;
  const hit = tokenCache.get(key);
  if (hit && hit.exp - 300000 > Date.now()) return hit.token;
  const iat = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT', kid: sa.private_key_id || undefined })}.${b64url({
    iss: sa.client_email, scope, aud: TOKEN_URL, iat, exp: iat + 3600, sub,
  })}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  let body = null;
  try { body = await res.json(); } catch { /* risposta non JSON */ }
  if (!res.ok || !body || !body.access_token) throw new Error(explainTokenError(res.status, body, sa, sub));
  tokenCache.set(key, { token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 });
  return body.access_token;
}

async function gapi(sa, sub, scope, method, url, payload) {
  const token = await accessToken(sa, sub, scope);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = (body && body.error && (body.error.message || body.error.status)) || text.slice(0, 200) || `HTTP ${res.status}`;
    if (res.status === 403 && /not been used|disabled/i.test(msg)) throw new Error(`API non abilitata nel progetto Google Cloud: ${msg}`);
    if (/Mail service not enabled/i.test(msg)) throw new Error('Gmail non è abilitato per questo utente (licenza o servizio disattivato)');
    throw new Error(`Google API ${res.status}: ${msg}`);
  }
  return body;
}

/* ------------------------------------------------------------------ attributi */

const first = (list, pred) => (Array.isArray(list) ? list.find(pred) || null : null);
const pickTyped = (list, type) => first(list, x => x && x.type === type && x.primary) || first(list, x => x && x.type === type);

/**
 * Converte un utente della Directory API in attributi piatti.
 * I nomi seguono quelli di Exchange (Title, Department, Phone…) così i placeholder predefiniti funzionano su ogni piattaforma.
 */
function mapUser(u) {
  const a = {};
  const set = (k, v) => {
    if (v == null) return;
    const s = Array.isArray(v) ? v.filter(x => x != null && x !== '').join('; ') : String(v);
    if (s.trim()) a[k] = s.trim();
  };
  const name = u.name || {};
  set('DisplayName', name.fullName || [name.givenName, name.familyName].filter(Boolean).join(' '));
  set('FirstName', name.givenName);
  set('LastName', name.familyName);
  set('PrimarySmtpAddress', u.primaryEmail);
  set('UserPrincipalName', u.primaryEmail);
  set('Alias', String(u.primaryEmail || '').split('@')[0]);
  set('Aliases', u.aliases);

  const org = first(u.organizations, o => o && o.primary) || (Array.isArray(u.organizations) ? u.organizations[0] : null);
  if (org) {
    set('Title', org.title);
    set('Department', org.department);
    set('Company', org.name);
    set('Office', org.location);
    set('CostCenter', org.costCenter);
    set('OrganizationDescription', org.description);
    set('Symbol', org.symbol);
  }

  const phone = pickTyped(u.phones, 'work') || first(u.phones, p => p && p.primary);
  set('Phone', phone && phone.value);
  set('MobilePhone', (pickTyped(u.phones, 'mobile') || pickTyped(u.phones, 'work_mobile') || {}).value);
  set('Fax', (pickTyped(u.phones, 'work_fax') || pickTyped(u.phones, 'fax') || {}).value);
  set('HomePhone', (pickTyped(u.phones, 'home') || {}).value);
  set('OtherPhone', (pickTyped(u.phones, 'other') || {}).value);

  const addr = pickTyped(u.addresses, 'work') || first(u.addresses, x => x && x.primary) || (Array.isArray(u.addresses) ? u.addresses[0] : null);
  if (addr) {
    set('StreetAddress', addr.streetAddress);
    set('City', addr.locality);
    set('PostalCode', addr.postalCode);
    set('StateOrProvince', addr.region);
    set('CountryOrRegion', addr.country);
    set('PostOfficeBox', addr.poBox);
    set('FormattedAddress', addr.formatted);
  }

  const site = first(u.websites, w => w && w.primary) || pickTyped(u.websites, 'work') || (Array.isArray(u.websites) ? u.websites[0] : null);
  set('WebPage', site && site.value);

  set('EmployeeId', (pickTyped(u.externalIds, 'organization') || {}).value);
  set('Manager', (pickTyped(u.relations, 'manager') || {}).value);
  set('AssistantOf', (pickTyped(u.relations, 'assistant') || {}).value);
  const loc = Array.isArray(u.locations) ? u.locations[0] : null;
  if (loc) {
    set('Building', loc.buildingId);
    set('Floor', loc.floorName);
    set('Desk', loc.deskCode);
  }
  set('OrgUnitPath', u.orgUnitPath);
  set('RecoveryEmail', u.recoveryEmail);
  if (u.isAdmin) set('IsAdmin', 'True');

  // campi degli schemi personalizzati: NomeSchema.NomeCampo
  for (const [schema, fields] of Object.entries(u.customSchemas || {})) {
    for (const [field, value] of Object.entries(fields || {})) {
      const v = Array.isArray(value) ? value.map(x => (x && typeof x === 'object' ? x.value : x)) : value;
      set(`${schema}.${field}`.replace(/[^\w.\-]/g, '_'), v);
    }
  }
  return a;
}

/* ------------------------------------------------------------------ driver */

function loadCreds(tenant) {
  if (!tenant.gw_sa_enc || !tenant.gw_admin_email) {
    throw new Error('Tenant Google Workspace non configurato: servono la chiave JSON dell\'account di servizio e l\'email dell\'amministratore (scheda Tenant)');
  }
  return { sa: parseServiceAccount(secrets.decrypt(tenant.gw_sa_enc)), admin: tenant.gw_admin_email };
}

const sendAsUrl = email => `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(email)}/settings/sendAs/${encodeURIComponent(email)}`;

function driver(tenant) {
  return {
    async getUsers() {
      const { sa, admin } = loadCreds(tenant);
      const out = [];
      let pageToken = '';
      do {
        const q = new URLSearchParams({ customer: 'my_customer', maxResults: '500', projection: 'full', viewType: 'admin_view', orderBy: 'email' });
        if (pageToken) q.set('pageToken', pageToken);
        const r = await gapi(sa, admin, SCOPE_DIRECTORY, 'GET', `https://admin.googleapis.com/admin/directory/v1/users?${q}`);
        for (const u of (r && r.users) || []) {
          if (!u.primaryEmail || u.suspended || u.archived) continue;
          const attributes = mapUser(u);
          out.push({ id: u.primaryEmail, displayName: attributes.DisplayName || u.primaryEmail, upn: u.primaryEmail, type: 'UserMailbox', attributes });
        }
        pageToken = (r && r.nextPageToken) || '';
      } while (pageToken);
      return out;
    },
    async getSignature(id) {
      const { sa } = loadCreds(tenant);
      const r = await gapi(sa, id, SCOPE_GMAIL, 'GET', sendAsUrl(id));
      return { id, html: (r && r.signature) || '', text: '', autoAddSignature: null, autoAddSignatureOnReply: null };
    },
    async setSignature(id, s) {
      const { sa } = loadCreds(tenant);
      const prev = await gapi(sa, id, SCOPE_GMAIL, 'GET', sendAsUrl(id));
      await gapi(sa, id, SCOPE_GMAIL, 'PATCH', sendAsUrl(id), { signature: String(s.html || '') });
      return { previousHtml: (prev && prev.signature) || '', previousAutoNew: null, previousAutoReply: null };
    },
    /** Verifica: lettura di un utente dalla directory e accesso alle impostazioni Gmail dell'amministratore. */
    async test() {
      const { sa, admin } = loadCreds(tenant);
      const q = new URLSearchParams({ customer: 'my_customer', maxResults: '1', viewType: 'admin_view' });
      await gapi(sa, admin, SCOPE_DIRECTORY, 'GET', `https://admin.googleapis.com/admin/directory/v1/users?${q}`);
      let gmail = true;
      let gmailError = '';
      try { await gapi(sa, admin, SCOPE_GMAIL, 'GET', sendAsUrl(admin)); } catch (e) { gmail = false; gmailError = e.message; }
      if (!gmail && /Delega|Autenticazione|API non abilitata/.test(gmailError)) throw new Error(gmailError);
      return { name: tenant.organization || admin.split('@')[1], gmail, gmailError };
    },
    reset() { clearTokens(tenant); },
  };
}

function clearTokens(tenant) {
  for (const k of tokenCache.keys()) if (tenant.gw_sa_email && k.startsWith(tenant.gw_sa_email + '|')) tokenCache.delete(k);
}

module.exports = { SCOPES, parseServiceAccount, mapUser, driver, clearTokens };
