'use strict';
/*
 * Driver per piattaforma. Ogni driver espone:
 *   getUsers() · getSignature(id) · setSignature(id, sig) · test() · reset()
 * e, solo per Microsoft 365, getOrgConfig() / setOrgConfig() (roaming signatures).
 */
const { get, all } = require('./db');
const exo = require('./exo');
const google = require('./google');
const demo = require('./demo');

/** Piattaforme supportate e funzioni disponibili per ciascuna. */
const PROVIDERS = {
  m365: {
    label: 'Microsoft 365',
    roaming: true, // roaming signatures (Set-OrganizationConfig)
    autoFlags: true, // "aggiungi a nuovi messaggi / risposte"
    textVersion: true, // firma in solo testo
    remoteUsers: true, // utenti letti dal tenant
    sharedMailboxes: true,
  },
  google: {
    label: 'Google Workspace',
    roaming: false, autoFlags: false, textVersion: false, remoteUsers: true, sharedMailboxes: false,
  },
  local: {
    label: 'Locale',
    roaming: false, autoFlags: false, textVersion: false, remoteUsers: false, sharedMailboxes: true,
  },
};

const providerOf = tenant => (PROVIDERS[tenant && tenant.provider] ? tenant.provider : 'm365');
const capsOf = tenant => PROVIDERS[providerOf(tenant)];

/** Tenant locale: utenti e firme vivono solo nel database dell'app (la firma si scarica in HTML). */
function localDriver(tenantId) {
  const row = id => get('SELECT * FROM mailboxes WHERE tenant_id = ? AND id = ?', tenantId, id);
  return {
    async getUsers() {
      return all('SELECT id, display_name, upn, type, attributes FROM mailboxes WHERE tenant_id = ? AND removed = 0', tenantId)
        .map(r => ({ id: r.id, displayName: r.display_name, upn: r.upn, type: r.type, attributes: JSON.parse(r.attributes || '{}') }));
    },
    async getSignature(id) {
      const r = row(id);
      if (!r) throw new Error(`Utente ${id} non trovato`);
      return { id, html: r.sig_html || '', text: r.sig_text || '', autoAddSignature: null, autoAddSignatureOnReply: null };
    },
    async setSignature(id) {
      const r = row(id);
      if (!r) throw new Error(`Utente ${id} non trovato`);
      return { previousHtml: r.sig_html || '', previousAutoNew: null, previousAutoReply: null };
    },
    async test() { return { name: 'Locale' }; },
    reset() {},
  };
}

function m365Driver(tenantId) {
  const d = exo.realDriver(tenantId);
  return {
    ...d,
    async test() {
      const org = await d.getOrgConfig();
      return { name: org.name, postponeRoaming: org.postponeRoaming };
    },
  };
}

function demoDriver(tenant) {
  const d = demo.driver(tenant.id, providerOf(tenant));
  return {
    ...d,
    async test() {
      if (providerOf(tenant) !== 'm365') return { name: tenant.name };
      const org = await d.getOrgConfig();
      return { name: org.name, postponeRoaming: org.postponeRoaming };
    },
  };
}

/** Driver del tenant: dati dimostrativi, Microsoft 365 (PowerShell), Google Workspace (API REST) o locale. */
function driverFor(tenant) {
  const p = providerOf(tenant);
  if (p === 'local') return localDriver(tenant.id);
  if (tenant.demo) return demoDriver(tenant);
  if (p === 'google') return google.driver(tenant);
  return m365Driver(tenant.id);
}

/** Chiude connessioni e cache di autenticazione del tenant. */
function resetConnection(tenant) {
  exo.resetWorker(tenant.id);
  google.clearTokens(tenant);
}

module.exports = { PROVIDERS, providerOf, capsOf, driverFor, resetConnection };
