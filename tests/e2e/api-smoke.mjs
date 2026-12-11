// Test di fumo delle API contro un container avviato con DEMO=true.
// Uso: BASE=http://localhost:8080 PASSWORD=... node tests/e2e/api-smoke.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8080';
const PASSWORD = process.env.PASSWORD;
let cookie = '';

async function call(method, path, body, { raw = false, expect = 200 } = {}) {
  const res = await fetch(BASE + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  assert.equal(res.status, expect, `${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return raw ? text : (text ? JSON.parse(text) : null);
}

const step = async (name, fn) => {
  process.stdout.write(`• ${name} … `);
  await fn();
  console.log('ok');
};

await step('healthz', async () => { const h = await call('GET', '/healthz'); assert.ok(h.version); });
await step('API protetta senza login', async () => { await call('GET', '/api/me', undefined, { expect: 401 }); });
await step('pagina principale reindirizza al login', async () => { await call('GET', '/', undefined, { raw: true, expect: 302 }); });
await step('login errato', async () => { await call('POST', '/auth/local', { username: 'admin', password: 'sbagliata' }, { expect: 401 }); });
await step('login locale', async () => { await call('POST', '/auth/local', { username: 'admin', password: PASSWORD }); });
await step('POST senza header anti-CSRF rifiutato', async () => {
  const r = await fetch(BASE + '/api/tenants', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});

let tid;
let users;
await step('tenant demo presente', async () => {
  const t = await call('GET', '/api/tenants');
  const demo = t.find(x => x.demo && x.provider === 'm365');
  assert.ok(demo, 'tenant demo Microsoft 365 mancante');
  assert.ok(t.find(x => x.demo && x.provider === 'google'), 'tenant demo Google Workspace mancante');
  assert.ok(t.find(x => x.demo && x.provider === 'local'), 'tenant demo locale mancante');
  assert.ok(t.every(x => x.configured), 'i tenant demo devono risultare configurati');
  tid = demo.id;
});
await step('utenti e attributi', async () => {
  const r = await call('GET', `/api/t/${tid}/users`);
  users = r.users;
  assert.ok(users.length >= 10);
  assert.ok(users[0].attributes.PrimarySmtpAddress);
});
await step('utenti disabilitati', async () => {
  assert.ok(users.some(x => x.disabled), 'il seed demo dovrebbe avere un utente disabilitato');
  const u = users.find(x => x.type === 'UserMailbox' && !x.disabled);
  await call('PUT', `/api/t/${tid}/mailboxes/disabled`, { ids: [u.id], disabled: true });
  let r = await call('GET', `/api/t/${tid}/users`);
  assert.equal(r.users.find(x => x.id === u.id).disabled, true);
  const h = await call('GET', `/api/t/${tid}/history?mailbox=${encodeURIComponent(u.id)}&action=user.disabled`);
  assert.equal(h.length, 1);
  await call('PUT', `/api/t/${tid}/mailboxes/disabled`, { ids: [u.id], disabled: false });
  r = await call('GET', `/api/t/${tid}/users`);
  assert.equal(r.users.find(x => x.id === u.id).disabled, false);
  await call('PUT', `/api/t/${tid}/mailboxes/disabled`, { ids: [] , disabled: true }, { expect: 400 });
});
await step('lettura e scrittura firma con storico', async () => {
  const u = users.find(x => x.type === 'UserMailbox');
  const sig = await call('GET', `/api/t/${tid}/signature?id=${encodeURIComponent(u.id)}`);
  assert.ok('html' in sig);
  const html = `<p>Test ${Date.now()}</p>`;
  const r = await call('POST', `/api/t/${tid}/signature`, { id: u.id, html, autoAddSignature: true });
  assert.equal(r.sig.html, html);
  const h = await call('GET', `/api/t/${tid}/history?mailbox=${encodeURIComponent(u.id)}&action=signature`);
  assert.ok(h.length >= 1);
  const entry = await call('GET', `/api/t/${tid}/history/${h[0].id}`);
  assert.equal(entry.new_value, html);
});
let tplId;
await step('template CRUD', async () => {
  const t = await call('POST', `/api/t/${tid}/templates`, { name: 'Smoke', html: '<b>{{NomeCompleto}}</b>' });
  tplId = t.id;
  const u = await call('PUT', `/api/t/${tid}/templates/${tplId}`, { name: 'Smoke 2', html: '<b>{{NomeCompleto}}</b> {{Ruolo}}' });
  assert.equal(u.name, 'Smoke 2');
});
await step('placeholder', async () => {
  const p = await call('GET', `/api/t/${tid}/placeholders`);
  assert.ok(p.find(x => x.name === 'NomeCompleto'));
  await call('PUT', `/api/t/${tid}/placeholders`, { placeholders: [...p, { name: 'Bad name!', expression: 'x' }] }, { expect: 400 });
});
await step('pianificazione: anteprima cron, creazione ed esecuzione', async () => {
  const prev = await call('GET', '/api/cron/preview?expr=' + encodeURIComponent('0 2 * * *'));
  assert.equal(prev.ok, true);
  assert.equal(prev.next.length, 5);
  const s = await call('POST', `/api/t/${tid}/schedules`, { templateId: tplId, name: 'Smoke', cron: '0 3 * * *', target: { mode: 'all' }, options: { refreshUsers: true, onlyChanged: true } });
  await call('POST', `/api/t/${tid}/schedules/${s.id}/run`, {});
  let done = null;
  for (let i = 0; i < 40 && !done; i++) {
    await new Promise(r => setTimeout(r, 500));
    const list = await call('GET', `/api/t/${tid}/schedules?templateId=${tplId}`);
    const cur = list.find(x => x.id === s.id);
    if (cur.lastRun && !cur.running) done = cur;
  }
  assert.ok(done, 'la pianificazione non è terminata');
  assert.equal(done.lastStatus, 'ok');
  assert.ok(done.lastSummary.applied > 0);
  const disabledCount = users.filter(x => x.disabled).length;
  assert.equal(done.lastSummary.targets, users.length - disabledCount, 'le caselle disabilitate devono essere escluse');
  const again = await call('POST', `/api/t/${tid}/schedules/${s.id}/run`, {});
  assert.equal(again.started, true);
});
await step('creazione tenant reale (non configurato)', async () => {
  const t = await call('POST', '/api/tenants', { name: 'Tenant di prova', organization: 'example.onmicrosoft.com', appId: '11111111-1111-1111-1111-111111111111' });
  assert.equal(t.hasCert, false);
  const c = await call('POST', `/api/tenants/${t.id}/certificate/generate`, {});
  assert.equal(c.hasCert, true);
  assert.match(c.certThumbprint, /^[0-9A-F]{40}$/);
  const cer = await call('GET', `/api/tenants/${t.id}/certificate.cer`, undefined, { raw: true });
  assert.match(cer, /BEGIN CERTIFICATE/);
  await call('DELETE', `/api/tenants/${t.id}`);
});
await step('tenant Google Workspace (demo): utenti, firme, niente roaming', async () => {
  const g = (await call('GET', '/api/tenants')).find(x => x.demo && x.provider === 'google');
  assert.equal(g.caps.roaming, false);
  const r = await call('GET', `/api/t/${g.id}/users`);
  assert.ok(r.users.length >= 10);
  assert.ok(r.users.every(u => u.type === 'UserMailbox'), 'Google Workspace non ha caselle condivise');
  const u = r.users[0];
  const html = `<p>Gmail ${Date.now()}</p>`;
  const w = await call('POST', `/api/t/${g.id}/signature`, { id: u.id, html, autoAddSignature: true });
  assert.equal(w.sig.html, html);
  const oc = await call('GET', `/api/t/${g.id}/orgconfig`);
  assert.equal(oc.notApplicable, true);
  await call('POST', `/api/t/${g.id}/orgconfig`, { postponeRoaming: true }, { expect: 400 });
  await call('POST', `/api/tenants/${g.id}/certificate/generate`, {}, { expect: 400 });
  const test = await call('POST', `/api/tenants/${g.id}/test`, {});
  assert.equal(test.ok, true);
});
await step('tenant Google Workspace reale: chiave dell\'account di servizio', async () => {
  const t = await call('POST', '/api/tenants', { name: 'Workspace di prova', provider: 'google', organization: 'contoso.example', gwAdminEmail: 'admin@contoso.example' });
  assert.equal(t.provider, 'google');
  assert.equal(t.configured, false);
  await call('POST', `/api/tenants/${t.id}/google/service-account`, { json: '{"type":"authorized_user"}' }, { expect: 400 });
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const json = JSON.stringify({
    type: 'service_account', project_id: 'prova', client_email: 'sm@prova.iam.gserviceaccount.com', client_id: '123456789012345678901',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  });
  const c = await call('POST', `/api/tenants/${t.id}/google/service-account`, { json });
  assert.equal(c.configured, true);
  assert.equal(c.gwClientId, '123456789012345678901');
  assert.equal(c.gwServiceAccount, 'sm@prova.iam.gserviceaccount.com');
  assert.ok(!JSON.stringify(c).includes('PRIVATE KEY'), 'la chiave privata non deve uscire dal server');
  await call('POST', '/api/tenants', { name: 'x', provider: 'sconosciuto' }, { expect: 400 });
  await call('DELETE', `/api/tenants/${t.id}`);
});
await step('tenant locale: utenti manuali, importazione, firme e storico', async () => {
  const t = await call('POST', '/api/tenants', { name: 'Locale di prova', provider: 'local' });
  assert.equal(t.provider, 'local');
  assert.equal(t.configured, true);
  let r = await call('GET', `/api/t/${t.id}/users`);
  assert.equal(r.users.length, 0);
  const u = await call('POST', `/api/t/${t.id}/local-users`, { id: 'Alex.Wilber@Contoso.example', attributes: { FirstName: 'Alex', LastName: 'Wilber', Title: 'Marketing' } });
  assert.equal(u.id, 'alex.wilber@contoso.example');
  assert.equal(u.displayName, 'Alex Wilber');
  assert.equal(u.sig.state, 'no');
  await call('POST', `/api/t/${t.id}/local-users`, { id: 'non-valida' }, { expect: 400 });
  await call('PUT', `/api/t/${t.id}/local-users/${encodeURIComponent(u.id)}`, { displayName: 'Alex Wilber', attributes: { FirstName: 'Alex', LastName: 'Wilber', Title: 'Marketing Manager' } });
  const h = await call('GET', `/api/t/${t.id}/history?mailbox=${encodeURIComponent(u.id)}&action=user.attributes`);
  assert.equal(h.length, 1);
  const imp = await call('POST', `/api/t/${t.id}/local-users/import`, { users: [
    { id: 'megan.bowen@contoso.example', attributes: { FirstName: 'Megan', LastName: 'Bowen' } },
    { id: 'alex.wilber@contoso.example', displayName: 'Alex Wilber', attributes: { FirstName: 'Alex', LastName: 'Wilber', Title: 'Marketing Manager' } },
  ] });
  assert.deepEqual(imp, { added: 1, changed: 0, unchanged: 1 });
  const html = '<p>Firma locale</p>';
  const w = await call('POST', `/api/t/${t.id}/signature`, { id: u.id, html, text: 'Firma locale' });
  assert.equal(w.sig.html, html);
  const read = await call('GET', `/api/t/${t.id}/signature?id=${encodeURIComponent(u.id)}`);
  assert.equal(read.html, html);
  r = await call('GET', `/api/t/${t.id}/users?refresh=1`);
  assert.equal(r.users.length, 2);
  await call('DELETE', `/api/t/${t.id}/local-users/${encodeURIComponent(u.id)}`);
  r = await call('GET', `/api/t/${t.id}/users`);
  assert.equal(r.users.length, 1);
  await call('POST', `/api/t/${tid}/local-users`, { id: 'x@contoso.example' }, { expect: 400 });
  await call('DELETE', `/api/tenants/${t.id}`);
});
await step('impostazioni e registro', async () => {
  const s = await call('GET', '/api/settings');
  assert.ok(s.microsoft.redirectUri.endsWith('/auth/callback/microsoft'));
  const log = await call('GET', '/api/system-log');
  assert.ok(Array.isArray(log));
});
await step('logout', async () => {
  await call('POST', '/auth/logout', {});
  await call('GET', '/api/me', undefined, { expect: 401 });
});
console.log('\nTutti i test API sono passati.');
