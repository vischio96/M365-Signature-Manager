'use strict';
const { run, get, all, tx, now, logHistory } = require('./db');
const { HttpError } = require('./http');
const { PROVIDERS, providerOf, capsOf, driverFor, resetConnection } = require('./drivers');
const google = require('./google');
const Engine = require('../public/engine');
const cron = require('./cron');
const secrets = require('./secrets');

/* ------------------------------------------------------------------ valori predefiniti per nuovi tenant */

const DEFAULT_PLACEHOLDERS = [
  ['Nome', 'FirstName'], ['Cognome', 'LastName'], ['NomeCompleto', 'DisplayName'], ['Ruolo', 'Title'],
  ['Reparto', 'Department'], ['Azienda', 'Company'], ['Email', 'PrimarySmtpAddress'], ['Telefono', 'Phone'],
  ['Cellulare', 'MobilePhone'], ['Ufficio', 'Office'],
  ['Indirizzo', '{{StreetAddress}}, {{PostalCode}} {{City}} {{StateOrProvince}}'], ['SitoWeb', 'WebPage'],
].map(([name, expression]) => ({ name, expression, fallback: '' }));

const DEFAULT_TEMPLATE = `<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#333333;">
  <tr>
    <td style="padding-right:14px;border-right:2px solid #0f62c9;vertical-align:top;">
      <strong style="font-size:12pt;color:#0f62c9;">{{NomeCompleto}}</strong><br>
      {{#Ruolo}}<span>{{Ruolo}}</span><br>{{/Ruolo}}
      {{#Reparto}}<span style="color:#777777;">{{Reparto}}</span>{{/Reparto}}
    </td>
    <td style="padding-left:14px;vertical-align:top;">
      <strong>{{Azienda|Nome Azienda}}</strong><br>
      {{#Telefono}}T. <a href="tel:{{Telefono}}" style="color:#333333;text-decoration:none;">{{Telefono}}</a><br>{{/Telefono}}
      {{#Cellulare}}M. <a href="tel:{{Cellulare}}" style="color:#333333;text-decoration:none;">{{Cellulare}}</a><br>{{/Cellulare}}
      E. <a href="mailto:{{Email}}" style="color:#0f62c9;text-decoration:none;">{{Email}}</a><br>
      {{#Indirizzo}}<span style="color:#777777;">{{Indirizzo}}</span>{{/Indirizzo}}
    </td>
  </tr>
</table>`;

/* ------------------------------------------------------------------ tenant */

function getTenant(id) {
  const t = get('SELECT * FROM tenants WHERE id = ?', Number(id));
  if (!t) throw new HttpError(404, 'Tenant non trovato');
  return t;
}

/** true se il tenant ha tutto il necessario per collegarsi alla piattaforma. */
function isConfigured(t) {
  if (t.demo) return true;
  const p = providerOf(t);
  if (p === 'local') return true;
  if (p === 'google') return !!(t.gw_sa_enc && t.gw_admin_email);
  return !!(t.cert_pfx_enc && t.app_id && t.organization);
}

function tenantView(t) {
  const c = get('SELECT COUNT(*) AS n FROM mailboxes WHERE tenant_id = ? AND removed = 0', t.id);
  const provider = providerOf(t);
  return {
    id: t.id,
    name: t.name,
    provider,
    providerLabel: PROVIDERS[provider].label,
    caps: PROVIDERS[provider],
    configured: isConfigured(t),
    organization: t.organization || '',
    appId: t.app_id || '',
    gwAdminEmail: t.gw_admin_email || '',
    hasServiceAccount: !!t.gw_sa_enc,
    gwServiceAccount: t.gw_sa_email || '',
    gwClientId: t.gw_client_id || '',
    gwScopes: provider === 'google' ? google.SCOPES : undefined,
    demo: !!t.demo,
    hasCert: !!t.cert_pfx_enc,
    certThumbprint: t.cert_thumbprint || '',
    certSubject: t.cert_subject || '',
    certExpires: t.cert_expires || '',
    roamingPostponed: t.roaming_postponed == null ? null : !!t.roaming_postponed,
    usersSyncedAt: t.users_synced_at,
    lastError: t.last_error,
    mailboxCount: c ? c.n : 0,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

function listTenants() {
  return all('SELECT * FROM tenants ORDER BY name COLLATE NOCASE').map(tenantView);
}

const cleanOrg = s => String(s || '').trim().toLowerCase();
const cleanGuid = s => String(s || '').trim();
const cleanEmail = s => {
  const v = String(s || '').trim().toLowerCase();
  if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, `Indirizzo email non valido: ${v}`);
  return v;
};

function createTenant(body, actor) {
  const name = String(body.name || '').trim();
  if (!name) throw new HttpError(400, 'Il nome del tenant è obbligatorio');
  const provider = body.provider === undefined ? 'm365' : String(body.provider);
  if (!PROVIDERS[provider]) throw new HttpError(400, `Piattaforma non valida: ${provider}`);
  const ts = now();
  const id = tx(() => {
    const r = run('INSERT INTO tenants (name, provider, organization, app_id, gw_admin_email, demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      name, provider, cleanOrg(body.organization), provider === 'm365' ? cleanGuid(body.appId) : '',
      provider === 'google' ? cleanEmail(body.gwAdminEmail) : '', body.demo ? 1 : 0, ts, ts);
    const tid = Number(r.lastInsertRowid);
    DEFAULT_PLACEHOLDERS.forEach((p, i) => run('INSERT INTO placeholders (tenant_id, position, name, expression, fallback) VALUES (?, ?, ?, ?, ?)', tid, i, p.name, p.expression, p.fallback));
    run('INSERT INTO templates (tenant_id, name, html, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)', tid, 'Standard aziendale', DEFAULT_TEMPLATE, ts, ts, actor);
    return tid;
  });
  logHistory({ tenantId: id, actor, source: 'manual', action: 'tenant.created', details: { name, provider, organization: cleanOrg(body.organization) } });
  return tenantView(getTenant(id));
}

function updateTenant(id, body, actor) {
  const t = getTenant(id);
  const name = String(body.name ?? t.name).trim();
  if (!name) throw new HttpError(400, 'Il nome del tenant è obbligatorio');
  const org = body.organization !== undefined ? cleanOrg(body.organization) : t.organization;
  const appId = body.appId !== undefined ? cleanGuid(body.appId) : t.app_id;
  const admin = body.gwAdminEmail !== undefined ? cleanEmail(body.gwAdminEmail) : t.gw_admin_email;
  run('UPDATE tenants SET name = ?, organization = ?, app_id = ?, gw_admin_email = ?, updated_at = ? WHERE id = ?', name, org, appId, admin, now(), t.id);
  if (org !== t.organization || appId !== t.app_id || admin !== t.gw_admin_email) resetConnection(t);
  const details = { name, organization: org };
  if (providerOf(t) === 'm365') details.appId = appId;
  if (providerOf(t) === 'google') details.gwAdminEmail = admin;
  logHistory({ tenantId: t.id, actor, source: 'manual', action: 'tenant.updated', details });
  return tenantView(getTenant(t.id));
}

function deleteTenant(id, actor) {
  const t = getTenant(id);
  resetConnection(t);
  run('DELETE FROM tenants WHERE id = ?', t.id);
  logHistory({ actor, source: 'manual', action: 'tenant.deleted', details: { id: t.id, name: t.name, organization: t.organization } });
}

function requireProvider(t, provider, what) {
  if (providerOf(t) !== provider) throw new HttpError(400, `${what} è disponibile solo per i tenant ${PROVIDERS[provider].label}`);
}

function setCertificate(id, cert, actor) {
  const t = getTenant(id);
  requireProvider(t, 'm365', 'Il certificato');
  run(`UPDATE tenants SET cert_pfx_enc = ?, cert_password_enc = ?, cert_thumbprint = ?, cert_subject = ?, cert_expires = ?, cert_cer = ?, updated_at = ? WHERE id = ?`,
    secrets.encrypt(cert.pfx), secrets.encrypt(cert.password || ''), cert.thumbprint, cert.subject, cert.expires, cert.cer, now(), t.id);
  resetConnection(t);
  logHistory({ tenantId: t.id, actor, source: 'manual', action: 'tenant.certificate', details: { thumbprint: cert.thumbprint, expires: cert.expires, generated: !!cert.generated } });
  return tenantView(getTenant(t.id));
}

/** Salva la chiave JSON dell'account di servizio Google (cifrata). */
function setServiceAccount(id, json, actor) {
  const t = getTenant(id);
  requireProvider(t, 'google', 'L\'account di servizio');
  let sa;
  try { sa = google.parseServiceAccount(json); } catch (e) { throw new HttpError(400, e.message); }
  resetConnection(t);
  run('UPDATE tenants SET gw_sa_enc = ?, gw_sa_email = ?, gw_client_id = ?, updated_at = ? WHERE id = ?',
    secrets.encrypt(JSON.stringify(sa)), sa.client_email, sa.client_id, now(), t.id);
  logHistory({ tenantId: t.id, actor, source: 'manual', action: 'tenant.credentials', details: { serviceAccount: sa.client_email, clientId: sa.client_id, project: sa.project_id } });
  return tenantView(getTenant(t.id));
}

/** Verifica la connessione alla piattaforma del tenant. */
async function testTenant(t) {
  resetConnection(t);
  const started = Date.now();
  try {
    const r = await driverFor(t).test();
    if (r.postponeRoaming !== undefined) run('UPDATE tenants SET roaming_postponed = ? WHERE id = ?', !!r.postponeRoaming, t.id);
    run('UPDATE tenants SET last_error = NULL WHERE id = ?', t.id);
    return { ok: true, organization: r.name, postponeRoaming: r.postponeRoaming, gmail: r.gmail, warning: r.gmailError || undefined, ms: Date.now() - started };
  } catch (e) {
    run('UPDATE tenants SET last_error = ? WHERE id = ?', e.message, t.id);
    return { ok: false, error: e.message, ms: Date.now() - started };
  }
}

/* ------------------------------------------------------------------ caselle e firme */

function mailboxView(r) {
  let state = 'unknown';
  if (r.sig_error) state = 'error';
  else if (r.sig_checked_at) state = String(r.sig_html || '').trim() ? 'yes' : 'no';
  return {
    id: r.id,
    displayName: r.display_name || r.id,
    upn: r.upn || '',
    type: r.type || '',
    disabled: !!r.disabled,
    attributes: JSON.parse(r.attributes || '{}'),
    sig: {
      state,
      html: r.sig_html || '',
      autoAddSignature: !!r.sig_auto_new,
      autoAddSignatureOnReply: !!r.sig_auto_reply,
      checkedAt: r.sig_checked_at,
      error: r.sig_error,
    },
  };
}

function listMailboxes(tenantId) {
  return all('SELECT * FROM mailboxes WHERE tenant_id = ? AND removed = 0 ORDER BY display_name COLLATE NOCASE', tenantId).map(mailboxView);
}

function getMailbox(tenantId, id) {
  const r = get('SELECT * FROM mailboxes WHERE tenant_id = ? AND id = ?', tenantId, id);
  if (!r) throw new HttpError(404, `Casella ${id} non trovata (ricarica gli utenti)`);
  return r;
}

const VOLATILE_ATTR = /^(When|LastExchangeChangedTime|ObjectState|IsValid)/i;

function diffAttributes(oldA, newA) {
  const changes = {};
  for (const k of new Set([...Object.keys(oldA), ...Object.keys(newA)])) {
    if (VOLATILE_ATTR.test(k)) continue;
    const a = oldA[k] ?? '';
    const b = newA[k] ?? '';
    if (a !== b) changes[k] = [a, b];
  }
  return changes;
}

async function syncUsers(tenant, ctx) {
  if (!capsOf(tenant).remoteUsers) {
    // tenant locale: gli utenti si gestiscono a mano, non c'è nulla da sincronizzare
    run('UPDATE tenants SET users_synced_at = ?, last_error = NULL WHERE id = ?', now(), tenant.id);
    const n = get('SELECT COUNT(*) AS n FROM mailboxes WHERE tenant_id = ? AND removed = 0', tenant.id).n;
    return { total: n, added: 0, removed: 0, changed: 0 };
  }
  let list;
  try {
    list = await driverFor(tenant).getUsers();
  } catch (e) {
    run('UPDATE tenants SET last_error = ? WHERE id = ?', e.message, tenant.id);
    throw new HttpError(502, 'Lettura utenti non riuscita: ' + e.message);
  }
  const ts = now();
  const firstSync = !tenant.users_synced_at;
  const stats = { total: list.length, added: 0, removed: 0, changed: 0 };
  tx(() => {
    const existing = new Map(all('SELECT id, attributes, removed FROM mailboxes WHERE tenant_id = ?', tenant.id).map(r => [r.id.toLowerCase(), r]));
    const seen = new Set();
    for (const u of list) {
      const key = String(u.id).toLowerCase();
      if (!key) continue;
      seen.add(key);
      const attrs = u.attributes || {};
      const prev = existing.get(key);
      if (prev) {
        const changes = diffAttributes(JSON.parse(prev.attributes || '{}'), attrs);
        run('UPDATE mailboxes SET display_name = ?, upn = ?, type = ?, attributes = ?, removed = 0, updated_at = ? WHERE tenant_id = ? AND id = ?',
          u.displayName, u.upn, u.type, JSON.stringify(attrs), ts, tenant.id, prev.id);
        if (Object.keys(changes).length && !firstSync) {
          stats.changed++;
          logHistory({
            tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'sync', action: 'user.attributes', mailbox: prev.id,
            oldValue: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[0]])),
            newValue: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[1]])),
            details: { fields: Object.keys(changes) },
          });
        }
        if (prev.removed && !firstSync) {
          stats.added++;
          logHistory({ tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'sync', action: 'user.added', mailbox: prev.id, details: { displayName: u.displayName, type: u.type } });
        }
      } else {
        run('INSERT INTO mailboxes (tenant_id, id, display_name, upn, type, attributes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          tenant.id, u.id, u.displayName, u.upn, u.type, JSON.stringify(attrs), ts);
        if (!firstSync) {
          stats.added++;
          logHistory({ tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'sync', action: 'user.added', mailbox: u.id, details: { displayName: u.displayName, type: u.type } });
        }
      }
    }
    for (const [key, r] of existing) {
      if (seen.has(key) || r.removed) continue;
      run('UPDATE mailboxes SET removed = 1, updated_at = ? WHERE tenant_id = ? AND id = ?', ts, tenant.id, r.id);
      stats.removed++;
      logHistory({ tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'sync', action: 'user.removed', mailbox: r.id });
    }
    run('UPDATE tenants SET users_synced_at = ?, last_error = NULL WHERE id = ?', ts, tenant.id);
  });
  if (firstSync) {
    logHistory({ tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'sync', action: 'users.sync', details: { ...stats, first: true } });
  } else if (stats.added || stats.removed || stats.changed) {
    logHistory({ tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'sync', action: 'users.sync', details: stats });
  }
  return stats;
}

async function readSignature(tenant, id, ctx) {
  const row = getMailbox(tenant.id, id);
  let s;
  try {
    s = await driverFor(tenant).getSignature(row.id);
  } catch (e) {
    run('UPDATE mailboxes SET sig_error = ?, sig_checked_at = ? WHERE tenant_id = ? AND id = ?', e.message, now(), tenant.id, row.id);
    throw new HttpError(502, e.message);
  }
  const html = s.html || '';
  if (row.sig_checked_at && !row.sig_error && (row.sig_html || '') !== html) {
    logHistory({
      tenantId: tenant.id, actor: ctx.actor, source: 'scan', action: 'signature.detected', mailbox: row.id,
      oldValue: row.sig_html || '', newValue: html, details: { note: 'Firma modificata al di fuori di questo strumento' },
    });
  }
  run(`UPDATE mailboxes SET sig_html = ?, sig_text = ?, sig_auto_new = ?, sig_auto_reply = ?, sig_checked_at = ?, sig_error = NULL
       WHERE tenant_id = ? AND id = ?`, html, s.text || '', !!s.autoAddSignature, !!s.autoAddSignatureOnReply, now(), tenant.id, row.id);
  return mailboxView(getMailbox(tenant.id, row.id)).sig;
}

/** Imposta la firma e registra lo storico (prima/dopo). */
async function applySignature(tenant, id, sig, ctx) {
  const row = getMailbox(tenant.id, id);
  const html = String(sig.html || '');
  const action = html.trim() ? 'signature.set' : 'signature.clear';
  const caps = capsOf(tenant);
  if (!caps.autoFlags) sig = { ...sig, autoNew: undefined, autoReply: undefined };
  if (!caps.textVersion && providerOf(tenant) !== 'local') sig = { ...sig, text: undefined };
  let res;
  try {
    res = await driverFor(tenant).setSignature(row.id, { html, text: sig.text, autoNew: sig.autoNew, autoReply: sig.autoReply });
  } catch (e) {
    logHistory({
      tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'manual', action, mailbox: row.id,
      templateId: ctx.templateId, scheduleId: ctx.scheduleId, oldValue: row.sig_html, newValue: html, success: false, error: e.message,
    });
    throw new HttpError(502, e.message);
  }
  const autoNew = sig.autoNew ?? res.previousAutoNew;
  const autoReply = sig.autoReply ?? res.previousAutoReply;
  run(`UPDATE mailboxes SET sig_html = ?, sig_text = ?, sig_auto_new = ?, sig_auto_reply = ?, sig_checked_at = ?, sig_error = NULL
       WHERE tenant_id = ? AND id = ?`, html, sig.text ?? row.sig_text, !!autoNew, !!autoReply, now(), tenant.id, row.id);
  const historyId = logHistory({
    tenantId: tenant.id, actor: ctx.actor, source: ctx.source || 'manual', action, mailbox: row.id,
    templateId: ctx.templateId, scheduleId: ctx.scheduleId,
    oldValue: res.previousHtml ?? row.sig_html ?? '', newValue: html,
    details: { autoNew, autoReply, previousAutoNew: res.previousAutoNew, previousAutoReply: res.previousAutoReply },
  });
  return { ok: true, historyId, sig: mailboxView(getMailbox(tenant.id, row.id)).sig };
}

/** Esclude (o riammette) caselle dalla gestione delle firme: panoramica, invii massivi e pianificazioni. */
function setMailboxesDisabled(tenantId, ids, disabled, actor) {
  const list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
  if (!list.length) throw new HttpError(400, 'Nessuna casella indicata');
  let changed = 0;
  tx(() => {
    for (const id of list) {
      const row = get('SELECT id, disabled FROM mailboxes WHERE tenant_id = ? AND id = ?', tenantId, id);
      if (!row || !!row.disabled === !!disabled) continue;
      run('UPDATE mailboxes SET disabled = ? WHERE tenant_id = ? AND id = ?', !!disabled, tenantId, row.id);
      logHistory({ tenantId, actor, source: 'manual', action: disabled ? 'user.disabled' : 'user.enabled', mailbox: row.id });
      changed++;
    }
  });
  return { changed };
}

async function getOrgConfig(tenant) {
  if (!capsOf(tenant).roaming) return { notApplicable: true, name: tenant.name, postponeRoaming: null };
  const c = await driverFor(tenant).getOrgConfig();
  run('UPDATE tenants SET roaming_postponed = ?, last_error = NULL WHERE id = ?', !!c.postponeRoaming, tenant.id);
  return c;
}

async function setOrgConfig(tenant, postpone, ctx) {
  if (!capsOf(tenant).roaming) throw new HttpError(400, 'Le roaming signatures riguardano solo i tenant Microsoft 365');
  const r = await driverFor(tenant).setOrgConfig(!!postpone);
  run('UPDATE tenants SET roaming_postponed = ? WHERE id = ?', !!postpone, tenant.id);
  logHistory({ tenantId: tenant.id, actor: ctx.actor, source: 'manual', action: 'tenant.roaming', newValue: postpone ? 'posticipate' : 'attive', details: { postponeRoaming: !!postpone } });
  return r;
}

/* ------------------------------------------------------------------ utenti dei tenant locali */

function cleanAttributes(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
    const key = String(k).trim();
    const val = v == null ? '' : String(v).trim();
    if (!key || !val) continue;
    if (!/^[\w.\-]+$/.test(key)) throw new HttpError(400, `Nome attributo non valido: ${key} (solo lettere, numeri, _ . -)`);
    out[key] = val;
  }
  return out;
}

function normalizeLocalUser(body, prevId) {
  const id = prevId || cleanEmail(body.id || body.email || (body.attributes && body.attributes.PrimarySmtpAddress));
  if (!id) throw new HttpError(400, 'L\'indirizzo email dell\'utente è obbligatorio');
  const attributes = cleanAttributes(body.attributes);
  attributes.PrimarySmtpAddress = id;
  const displayName = String(body.displayName || attributes.DisplayName ||
    [attributes.FirstName, attributes.LastName].filter(Boolean).join(' ') || id).trim();
  attributes.DisplayName = displayName;
  const type = body.type === 'SharedMailbox' ? 'SharedMailbox' : 'UserMailbox';
  return { id, displayName, type, attributes };
}

/** Crea o aggiorna un utente di un tenant locale, registrando lo storico. Restituisce 'added' | 'changed' | 'unchanged'. */
function upsertLocalUser(tenant, body, actor, prevId) {
  requireProvider(tenant, 'local', 'La gestione manuale degli utenti');
  const u = normalizeLocalUser(body, prevId);
  const ts = now();
  const existing = get('SELECT * FROM mailboxes WHERE tenant_id = ? AND id = ?', tenant.id, u.id);
  if (prevId && !existing) throw new HttpError(404, `Utente ${prevId} non trovato`);
  if (!existing) {
    run(`INSERT INTO mailboxes (tenant_id, id, display_name, upn, type, attributes, sig_html, sig_text, sig_checked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '', ?, ?)`, tenant.id, u.id, u.displayName, u.id, u.type, JSON.stringify(u.attributes), ts, ts);
    logHistory({ tenantId: tenant.id, actor, source: 'manual', action: 'user.added', mailbox: u.id, details: { displayName: u.displayName, type: u.type } });
    return 'added';
  }
  const changes = diffAttributes(JSON.parse(existing.attributes || '{}'), u.attributes);
  if (existing.type !== u.type) changes.Type = [existing.type || '', u.type];
  const revived = !!existing.removed;
  run('UPDATE mailboxes SET display_name = ?, upn = ?, type = ?, attributes = ?, removed = 0, updated_at = ? WHERE tenant_id = ? AND id = ?',
    u.displayName, u.id, u.type, JSON.stringify(u.attributes), ts, tenant.id, existing.id);
  if (revived) logHistory({ tenantId: tenant.id, actor, source: 'manual', action: 'user.added', mailbox: existing.id, details: { displayName: u.displayName, type: u.type } });
  if (!Object.keys(changes).length) return revived ? 'added' : 'unchanged';
  logHistory({
    tenantId: tenant.id, actor, source: 'manual', action: 'user.attributes', mailbox: existing.id,
    oldValue: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[0]])),
    newValue: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[1]])),
    details: { fields: Object.keys(changes) },
  });
  return revived ? 'added' : 'changed';
}

function saveLocalUser(tenant, prevId, body, actor) {
  const id = tx(() => {
    upsertLocalUser(tenant, body, actor, prevId);
    return prevId || normalizeLocalUser(body).id;
  });
  return mailboxView(getMailbox(tenant.id, id));
}

function importLocalUsers(tenant, list, actor) {
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Nessun utente da importare');
  const stats = { added: 0, changed: 0, unchanged: 0 };
  tx(() => {
    for (const u of list) stats[upsertLocalUser(tenant, u, actor)]++;
  });
  return stats;
}

function deleteLocalUser(tenant, id, actor) {
  requireProvider(tenant, 'local', 'La gestione manuale degli utenti');
  const row = getMailbox(tenant.id, id);
  run('DELETE FROM mailboxes WHERE tenant_id = ? AND id = ?', tenant.id, row.id);
  logHistory({ tenantId: tenant.id, actor, source: 'manual', action: 'user.removed', mailbox: row.id, oldValue: row.sig_html || null, details: { displayName: row.display_name } });
}

/* ------------------------------------------------------------------ template e placeholder */

const templateView = t => ({ id: t.id, name: t.name, html: t.html, createdAt: t.created_at, updatedAt: t.updated_at, updatedBy: t.updated_by });

function listTemplates(tenantId) {
  return all('SELECT * FROM templates WHERE tenant_id = ? ORDER BY name COLLATE NOCASE', tenantId).map(templateView);
}

function getTemplate(tenantId, id) {
  const t = get('SELECT * FROM templates WHERE tenant_id = ? AND id = ?', tenantId, Number(id));
  if (!t) throw new HttpError(404, 'Template non trovato');
  return t;
}

function saveTemplate(tenantId, id, body, actor) {
  const name = String(body.name || '').trim();
  if (!name) throw new HttpError(400, 'Il nome del template è obbligatorio');
  const html = String(body.html || '');
  const ts = now();
  if (id) {
    const old = getTemplate(tenantId, id);
    run('UPDATE templates SET name = ?, html = ?, updated_at = ?, updated_by = ? WHERE id = ?', name, html, ts, actor, old.id);
    if (old.html !== html || old.name !== name) {
      logHistory({ tenantId, actor, source: 'manual', action: 'template.saved', templateId: old.id, oldValue: old.html, newValue: html, details: { name, previousName: old.name } });
    }
    return templateView(getTemplate(tenantId, old.id));
  }
  const r = run('INSERT INTO templates (tenant_id, name, html, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)', tenantId, name, html, ts, ts, actor);
  const newId = Number(r.lastInsertRowid);
  logHistory({ tenantId, actor, source: 'manual', action: 'template.created', templateId: newId, newValue: html, details: { name } });
  return templateView(getTemplate(tenantId, newId));
}

function deleteTemplate(tenantId, id, actor) {
  const t = getTemplate(tenantId, id);
  run('DELETE FROM templates WHERE id = ?', t.id);
  logHistory({ tenantId, actor, source: 'manual', action: 'template.deleted', templateId: t.id, oldValue: t.html, details: { name: t.name } });
}

function getPlaceholders(tenantId) {
  return all('SELECT name, expression, fallback FROM placeholders WHERE tenant_id = ? ORDER BY position', tenantId);
}

function savePlaceholders(tenantId, list, actor) {
  const clean = [];
  for (const p of Array.isArray(list) ? list : []) {
    const name = String(p?.name || '').trim();
    if (!name) continue;
    if (!/^[\w.\-]+$/.test(name)) throw new HttpError(400, `Nome placeholder non valido: ${name} (solo lettere, numeri, _ . -)`);
    clean.push({ name, expression: String(p.expression || '').trim(), fallback: String(p.fallback || '') });
  }
  const old = getPlaceholders(tenantId);
  tx(() => {
    run('DELETE FROM placeholders WHERE tenant_id = ?', tenantId);
    clean.forEach((p, i) => run('INSERT INTO placeholders (tenant_id, position, name, expression, fallback) VALUES (?, ?, ?, ?, ?)', tenantId, i, p.name, p.expression, p.fallback));
  });
  if (JSON.stringify(old) !== JSON.stringify(clean)) {
    logHistory({ tenantId, actor, source: 'manual', action: 'placeholders.saved', oldValue: old, newValue: clean });
  }
  return clean;
}

/* ------------------------------------------------------------------ pianificazioni */

const DEFAULT_OPTIONS = { autoNew: true, autoReply: false, setText: true, skipMissing: false, refreshUsers: true, onlyChanged: true };
const running = new Set();

function scheduleView(s) {
  return {
    id: s.id, templateId: s.template_id, name: s.name, cron: s.cron,
    target: JSON.parse(s.target), options: { ...DEFAULT_OPTIONS, ...JSON.parse(s.options) },
    enabled: !!s.enabled, nextRun: s.next_run, lastRun: s.last_run, lastStatus: s.last_status,
    lastSummary: s.last_summary ? JSON.parse(s.last_summary) : null, running: running.has(s.id),
    createdBy: s.created_by, updatedAt: s.updated_at,
  };
}

function listSchedules(tenantId, templateId) {
  const rows = templateId
    ? all('SELECT * FROM schedules WHERE tenant_id = ? AND template_id = ? ORDER BY id', tenantId, Number(templateId))
    : all('SELECT * FROM schedules WHERE tenant_id = ? ORDER BY id', tenantId);
  return rows.map(scheduleView);
}

function getSchedule(tenantId, id) {
  const s = get('SELECT * FROM schedules WHERE tenant_id = ? AND id = ?', tenantId, Number(id));
  if (!s) throw new HttpError(404, 'Pianificazione non trovata');
  return s;
}

function normalizeTarget(t) {
  const mode = ['all', 'list', 'filter'].includes(t?.mode) ? t.mode : 'all';
  return {
    mode,
    ids: mode === 'list' ? (Array.isArray(t.ids) ? t.ids.map(String) : []) : [],
    attr: mode === 'filter' ? String(t.attr || '') : '',
    value: mode === 'filter' ? String(t.value || '') : '',
    type: ['UserMailbox', 'SharedMailbox'].includes(t?.type) ? t.type : 'all',
  };
}

function saveSchedule(tenantId, id, body, actor) {
  const name = String(body.name || '').trim() || 'Sincronizzazione template';
  const expr = String(body.cron || '').trim();
  let nextRun;
  try { nextRun = cron.next(expr).toISOString(); } catch (e) { throw new HttpError(400, e.message); }
  const target = normalizeTarget(body.target || {});
  if (target.mode === 'list' && !target.ids.length) throw new HttpError(400, 'Seleziona almeno una casella');
  if (target.mode === 'filter' && !target.attr) throw new HttpError(400, 'Indica l\'attributo del filtro');
  const options = { ...DEFAULT_OPTIONS, ...(body.options || {}) };
  const enabled = body.enabled !== false;
  const ts = now();
  if (id) {
    const s = getSchedule(tenantId, id);
    run('UPDATE schedules SET name = ?, cron = ?, target = ?, options = ?, enabled = ?, next_run = ?, updated_at = ? WHERE id = ?',
      name, expr, JSON.stringify(target), JSON.stringify(options), enabled, enabled ? nextRun : null, ts, s.id);
    logHistory({ tenantId, actor, source: 'manual', action: 'schedule.updated', templateId: s.template_id, scheduleId: s.id, details: { name, cron: expr, enabled, target } });
    return scheduleView(getSchedule(tenantId, s.id));
  }
  const tpl = getTemplate(tenantId, body.templateId);
  const r = run(`INSERT INTO schedules (tenant_id, template_id, name, cron, target, options, enabled, next_run, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  tenantId, tpl.id, name, expr, JSON.stringify(target), JSON.stringify(options), enabled, enabled ? nextRun : null, actor, ts, ts);
  const sid = Number(r.lastInsertRowid);
  logHistory({ tenantId, actor, source: 'manual', action: 'schedule.created', templateId: tpl.id, scheduleId: sid, details: { name, cron: expr, enabled, target } });
  return scheduleView(getSchedule(tenantId, sid));
}

function deleteSchedule(tenantId, id, actor) {
  const s = getSchedule(tenantId, id);
  run('DELETE FROM schedules WHERE id = ?', s.id);
  logHistory({ tenantId, actor, source: 'manual', action: 'schedule.deleted', templateId: s.template_id, scheduleId: s.id, details: { name: s.name } });
}

function resolveTargets(tenantId, target) {
  let list = listMailboxes(tenantId).filter(m => !m.disabled);
  if (target.type && target.type !== 'all') list = list.filter(m => m.type === target.type);
  if (target.mode === 'list') {
    const ids = new Set(target.ids.map(x => x.toLowerCase()));
    list = list.filter(m => ids.has(m.id.toLowerCase()));
  } else if (target.mode === 'filter') {
    const v = target.value.toLowerCase();
    list = list.filter(m => {
      const a = Engine.attrValue(m, target.attr).toLowerCase();
      return v ? a.includes(v) : !!a;
    });
  }
  return list;
}

const normHtml = s => String(s || '').replace(/\s+/g, ' ').trim();

async function runSchedule(tenantId, id, { actor, manual }) {
  const s = getSchedule(tenantId, id);
  if (running.has(s.id)) throw new HttpError(409, 'La pianificazione è già in esecuzione');
  running.add(s.id);
  const started = now();
  const summary = { targets: 0, applied: 0, unchanged: 0, skipped: 0, failed: 0, errors: [] };
  const opts = { ...DEFAULT_OPTIONS, ...JSON.parse(s.options) };
  const who = manual ? actor : 'scheduler';
  let status = 'ok';
  try {
    const tenant = getTenant(tenantId);
    const tpl = getTemplate(tenantId, s.template_id);
    if (opts.refreshUsers) await syncUsers(tenant, { actor: who, source: 'schedule' });
    const targets = resolveTargets(tenantId, JSON.parse(s.target));
    const placeholders = getPlaceholders(tenantId);
    summary.targets = targets.length;
    for (const m of targets) {
      const { html, missing } = Engine.render(tpl.html, m, placeholders);
      if (opts.skipMissing && missing.length) { summary.skipped++; continue; }
      if (opts.onlyChanged && m.sig.state !== 'unknown' && m.sig.state !== 'error' && normHtml(m.sig.html) === normHtml(html)) { summary.unchanged++; continue; }
      try {
        await applySignature(tenant, m.id, {
          html, text: opts.setText ? Engine.htmlToText(html) : undefined, autoNew: opts.autoNew, autoReply: opts.autoReply,
        }, { actor: who, source: 'schedule', templateId: tpl.id, scheduleId: s.id });
        summary.applied++;
      } catch (e) {
        summary.failed++;
        if (summary.errors.length < 20) summary.errors.push(`${m.id}: ${e.message}`);
      }
    }
    if (summary.failed) status = summary.applied ? 'partial' : 'error';
  } catch (e) {
    status = 'error';
    summary.errors.push(e.message);
  } finally {
    running.delete(s.id);
  }
  const fresh = get('SELECT * FROM schedules WHERE id = ?', s.id);
  if (fresh) {
    let nextRun = null;
    if (fresh.enabled) { try { nextRun = cron.next(fresh.cron).toISOString(); } catch { nextRun = null; } }
    run('UPDATE schedules SET last_run = ?, last_status = ?, last_summary = ?, next_run = ? WHERE id = ?', started, status, JSON.stringify(summary), nextRun, s.id);
  }
  logHistory({
    tenantId, actor: who, source: 'schedule', action: 'schedule.run', templateId: s.template_id, scheduleId: s.id,
    details: { name: s.name, manual: !!manual, ...summary }, success: status !== 'error', error: status === 'error' ? summary.errors[0] : null,
  });
  return { status, summary };
}

/* ------------------------------------------------------------------ storico */

function listHistory(tenantId, q) {
  const where = ['tenant_id = ?'];
  const p = [tenantId];
  if (q.mailbox) { where.push('mailbox = ?'); p.push(q.mailbox); }
  if (q.action) { where.push('action LIKE ?'); p.push(q.action.replace(/[%_]/g, '') + '%'); }
  if (q.source) { where.push('source = ?'); p.push(q.source); }
  if (q.templateId) { where.push('template_id = ?'); p.push(Number(q.templateId)); }
  if (q.q) {
    where.push('(mailbox LIKE ? OR actor LIKE ? OR action LIKE ? OR details LIKE ?)');
    const like = `%${q.q.replace(/[%_]/g, '')}%`;
    p.push(like, like, like, like);
  }
  if (q.before) { where.push('id < ?'); p.push(Number(q.before)); }
  const limit = Math.min(Number(q.limit) || 100, 500);
  return all(`SELECT id, ts, actor, source, action, mailbox, template_id, schedule_id, details, success, error,
                     (old_value IS NOT NULL OR new_value IS NOT NULL) AS has_values
              FROM history WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${limit}`, ...p)
    .map(r => ({ ...r, details: r.details ? JSON.parse(r.details) : null, success: !!r.success, has_values: !!r.has_values }));
}

function getHistoryEntry(tenantId, id) {
  const r = get('SELECT * FROM history WHERE tenant_id = ? AND id = ?', tenantId, Number(id));
  if (!r) throw new HttpError(404, 'Voce di storico non trovata');
  const parse = v => { if (v == null) return null; try { return JSON.parse(v); } catch { return v; } };
  return { ...r, details: parse(r.details), old_value: parse(r.old_value), new_value: parse(r.new_value), success: !!r.success };
}

function systemLog(limit = 100) {
  return all('SELECT id, ts, actor, source, action, details, success, error FROM history WHERE tenant_id IS NULL ORDER BY id DESC LIMIT ?', limit)
    .map(r => ({ ...r, details: r.details ? JSON.parse(r.details) : null, success: !!r.success }));
}

module.exports = {
  DEFAULT_TEMPLATE, getTenant, tenantView, listTenants, createTenant, updateTenant, deleteTenant, setCertificate,
  setServiceAccount, testTenant, saveLocalUser, importLocalUsers, deleteLocalUser,
  listMailboxes, setMailboxesDisabled, syncUsers, readSignature, applySignature, getOrgConfig, setOrgConfig,
  listTemplates, getTemplate, saveTemplate, deleteTemplate, getPlaceholders, savePlaceholders,
  listSchedules, saveSchedule, deleteSchedule, runSchedule, listHistory, getHistoryEntry, systemLog,
};
