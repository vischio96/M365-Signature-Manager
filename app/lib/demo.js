'use strict';
/*
 * Driver dimostrativo: simula un tenant con i personaggi fittizi dell'organizzazione di esempio "Contoso".
 * Usato con DEMO=true (prove, screenshot, valutazione) senza connettersi a Microsoft 365 o Google Workspace.
 */

const PEOPLE = [
  ['Adele', 'Vance', 'Responsabile Commerciale', 'Vendite', 'Milano', '+39 02 1234 5601', '+39 333 100 0001'],
  ['Alex', 'Wilber', 'Marketing Specialist', 'Marketing', 'Milano', '+39 02 1234 5602', ''],
  ['Diego', 'Siciliani', 'HR Manager', 'Risorse Umane', 'Roma', '+39 06 9876 5403', '+39 333 100 0003'],
  ['Grady', 'Archie', 'Designer', 'Ricerca e Sviluppo', 'Torino', '+39 011 555 0104', ''],
  ['Isaiah', 'Langer', 'Sales Representative', 'Vendite', 'Roma', '+39 06 9876 5405', '+39 333 100 0005'],
  ['Johanna', 'Lorenz', 'Senior Engineer', 'Ricerca e Sviluppo', 'Torino', '+39 011 555 0106', ''],
  ['Lee', 'Gu', 'Direttore', 'Direzione', 'Milano', '+39 02 1234 5607', '+39 333 100 0007'],
  ['Lidia', 'Holloway', 'Product Manager', 'Ricerca e Sviluppo', 'Milano', '+39 02 1234 5608', ''],
  ['Lynne', 'Robbins', 'Planner', 'Operations', 'Bologna', '+39 051 222 0109', '+39 333 100 0009'],
  ['Megan', 'Bowen', 'Marketing Manager', 'Marketing', 'Milano', '+39 02 1234 5610', '+39 333 100 0010'],
  ['Miriam', 'Graham', 'Direttore Commerciale', 'Vendite', 'Milano', '+39 02 1234 5611', ''],
  ['Nestor', 'Wilke', 'Direttore Operations', 'Operations', 'Bologna', '+39 051 222 0112', '+39 333 100 0012'],
  ['Patti', 'Fernandez', 'Presidente', 'Direzione', 'Milano', '+39 02 1234 5613', ''],
  ['Pradeep', 'Gupta', 'Contabile', 'Amministrazione', 'Roma', '+39 06 9876 5414', ''],
];

const OFFICES = {
  Milano: ['Via Esempio 1', '20100', 'MI'],
  Roma: ['Via Dimostrativa 10', '00100', 'RM'],
  Torino: ['Corso Prova 5', '10100', 'TO'],
  Bologna: ['Piazza Campione 3', '40100', 'BO'],
};

const DOMAIN = 'contoso.example';

function buildUsers() {
  const users = PEOPLE.map(([first, last, title, dept, city, phone, mobile]) => {
    const alias = `${first}.${last}`.toLowerCase();
    const mail = `${alias}@${DOMAIN}`;
    const [street, cap, prov] = OFFICES[city];
    const attributes = {
      DisplayName: `${first} ${last}`,
      FirstName: first,
      LastName: last,
      Title: title,
      Department: dept,
      Company: 'Contoso S.p.A.',
      Office: `Sede di ${city}`,
      Phone: phone,
      StreetAddress: street,
      City: city,
      PostalCode: cap,
      StateOrProvince: prov,
      CountryOrRegion: 'Italy',
      WebPage: 'https://www.contoso.example',
      UserPrincipalName: mail,
      WindowsEmailAddress: mail,
      PrimarySmtpAddress: mail,
      Alias: alias,
      RecipientTypeDetails: 'UserMailbox',
      CustomAttribute1: dept === 'Direzione' ? 'Board' : '',
    };
    if (mobile) attributes.MobilePhone = mobile;
    for (const k of Object.keys(attributes)) if (!attributes[k]) delete attributes[k];
    return { id: mail, displayName: `${first} ${last}`, upn: mail, type: 'UserMailbox', attributes };
  });
  users.push({
    id: `info@${DOMAIN}`, displayName: 'Contoso Info', upn: `info@${DOMAIN}`, type: 'SharedMailbox',
    attributes: { DisplayName: 'Contoso Info', Company: 'Contoso S.p.A.', PrimarySmtpAddress: `info@${DOMAIN}`, Alias: 'info', RecipientTypeDetails: 'SharedMailbox', Phone: '+39 02 1234 5600', WebPage: 'https://www.contoso.example' },
  });
  return users;
}

const state = new Map();

function tenantState(tenantId, provider = 'm365') {
  let s = state.get(tenantId);
  if (!s) {
    // Google Workspace non ha caselle condivise
    const users = buildUsers().filter(u => provider === 'm365' || u.type === 'UserMailbox');
    s = { users, signatures: new Map(), postponeRoaming: true };
    state.set(tenantId, s);
  }
  return s;
}

const delay = ms => new Promise(r => setTimeout(r, ms));
const clone = o => JSON.parse(JSON.stringify(o));

function driver(tenantId, provider = 'm365') {
  const s = tenantState(tenantId, provider);
  return {
    async getUsers() { await delay(200); return clone(s.users); },
    async getSignature(id) {
      await delay(40);
      if (!s.users.some(u => u.id.toLowerCase() === String(id).toLowerCase())) throw new Error(`Casella ${id} non trovata`);
      const sig = s.signatures.get(id.toLowerCase()) || { html: '', text: '', autoNew: false, autoReply: false };
      return { id, html: sig.html, text: sig.text, autoAddSignature: sig.autoNew, autoAddSignatureOnReply: sig.autoReply };
    },
    async setSignature(id, sig) {
      await delay(60);
      const prev = s.signatures.get(id.toLowerCase()) || { html: '', autoNew: false, autoReply: false };
      s.signatures.set(id.toLowerCase(), {
        html: sig.html || '',
        text: sig.text ?? prev.text ?? '',
        autoNew: sig.autoNew ?? prev.autoNew,
        autoReply: sig.autoReply ?? prev.autoReply,
      });
      return { previousHtml: prev.html, previousAutoNew: prev.autoNew, previousAutoReply: prev.autoReply };
    },
    async getOrgConfig() { return { name: 'Contoso (demo)', identity: DOMAIN, postponeRoaming: s.postponeRoaming }; },
    async setOrgConfig(postpone) { s.postponeRoaming = !!postpone; return { postponeRoaming: s.postponeRoaming }; },
    reset() {},
  };
}

/** Simula una modifica di attributi lato tenant (utile per provare la sincronizzazione). */
function mutate(tenantId, id, changes) {
  const s = tenantState(tenantId);
  const u = s.users.find(x => x.id === id);
  if (u) Object.assign(u.attributes, changes);
}

module.exports = { driver, mutate, buildUsers, DOMAIN };
