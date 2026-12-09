'use strict';
const http = require('http');
const config = require('./lib/config');
const db = require('./lib/db');
const secrets = require('./lib/secrets');

secrets.init();
db.migrate();

const auth = require('./lib/auth');
const services = require('./lib/services');
const scheduler = require('./lib/scheduler');
const updater = require('./lib/updater');
const certs = require('./lib/certs');
const exo = require('./lib/exo');
const demo = require('./lib/demo');
const Engine = require('./public/engine');
const { HttpError, sendJson, sendRaw, redirect, readJson, createRouter, serveStatic } = require('./lib/http');

auth.initLocalAdmin();

const api = createRouter();
const T = { tenant: true };

/* ------------------------------------------------------------------ sistema */

api.get('/api/me', ctx => ({ email: ctx.user.email, name: ctx.user.name, provider: ctx.user.provider, version: config.VERSION, demo: config.DEMO }));
api.get('/api/version', () => ({ version: config.VERSION }));
api.get('/api/update/check', async ctx => updater.check(ctx.query.get('force') === '1'));
api.post('/api/update/apply', async ctx => updater.apply(String(ctx.body.tag || ''), ctx.user.email));
api.get('/api/system/pwsh', async () => {
  if (config.DEMO) return { demo: true };
  return exo.pwshInfo();
});

/* ------------------------------------------------------------------ impostazioni */

api.get('/api/settings', ctx => auth.settingsView(ctx.req));
api.put('/api/settings/auth', ctx => { auth.saveSettings(ctx.body, ctx.user.email); return auth.settingsView(ctx.req); });
api.post('/api/settings/password', ctx => {
  auth.setLocalPassword(ctx.body.password);
  db.logHistory({ actor: ctx.user.email, source: 'settings', action: 'settings.password' });
  return { ok: true };
});
api.get('/api/app-users', () => auth.listAppUsers());
api.put('/api/app-users/:id', ctx => { auth.setAppUserDisabled(Number(ctx.params.id), !!ctx.body.disabled, ctx.user.email); return auth.listAppUsers(); });
api.get('/api/system-log', () => services.systemLog(150));

/* ------------------------------------------------------------------ tenant */

api.get('/api/tenants', () => services.listTenants());
api.post('/api/tenants', ctx => services.createTenant({ ...ctx.body, demo: false }, ctx.user.email));
api.put('/api/tenants/:tid', ctx => services.updateTenant(ctx.params.tid, ctx.body, ctx.user.email));
api.del('/api/tenants/:tid', ctx => { services.deleteTenant(ctx.params.tid, ctx.user.email); return { ok: true }; });
api.post('/api/tenants/:tid/certificate/generate', async ctx => {
  const t = services.getTenant(ctx.params.tid);
  const cert = await certs.generate(`M365 Signature Manager - ${t.name}`, Number(ctx.body.days) || 730);
  return services.setCertificate(t.id, { ...cert, generated: true }, ctx.user.email);
});
api.post('/api/tenants/:tid/certificate/upload', async ctx => {
  const t = services.getTenant(ctx.params.tid);
  const pfx = String(ctx.body.pfx || '').replace(/^data:[^,]*,/, '');
  if (!pfx) throw new HttpError(400, 'File PFX mancante');
  const info = await certs.inspectPfx(pfx, ctx.body.password || '');
  return services.setCertificate(t.id, { ...info, pfx, password: ctx.body.password || '' }, ctx.user.email);
});
api.get('/api/tenants/:tid/certificate.cer', ctx => {
  const t = services.getTenant(ctx.params.tid);
  if (!t.cert_cer) throw new HttpError(404, 'Nessun certificato per questo tenant');
  const name = `m365-signature-manager-${t.name.replace(/[^\w.-]+/g, '_')}.cer`;
  sendRaw(ctx.res, 200, t.cert_cer, 'application/x-x509-ca-cert', { 'Content-Disposition': `attachment; filename="${name}"` });
});
api.post('/api/tenants/:tid/test', async ctx => {
  const t = services.getTenant(ctx.params.tid);
  exo.resetWorker(t.id);
  const started = Date.now();
  try {
    const org = await services.getOrgConfig(t);
    return { ok: true, organization: org.name, postponeRoaming: org.postponeRoaming, ms: Date.now() - started };
  } catch (e) {
    db.run('UPDATE tenants SET last_error = ? WHERE id = ?', e.message, t.id);
    return { ok: false, error: e.message, ms: Date.now() - started };
  }
});

/* ------------------------------------------------------------------ dati del tenant */

api.get('/api/t/:tid/orgconfig', async ctx => services.getOrgConfig(ctx.tenant), T);
api.post('/api/t/:tid/orgconfig', async ctx => services.setOrgConfig(ctx.tenant, !!ctx.body.postponeRoaming, { actor: ctx.user.email }), T);

api.get('/api/t/:tid/users', async ctx => {
  if (ctx.query.get('refresh') === '1' || !ctx.tenant.users_synced_at) {
    await services.syncUsers(ctx.tenant, { actor: ctx.user.email, source: 'sync' });
  }
  return { syncedAt: services.getTenant(ctx.tenant.id).users_synced_at, users: services.listMailboxes(ctx.tenant.id) };
}, T);

api.put('/api/t/:tid/mailboxes/disabled', ctx => services.setMailboxesDisabled(ctx.tenant.id, ctx.body.ids, !!ctx.body.disabled, ctx.user.email), T);

api.get('/api/t/:tid/signature', async ctx => services.readSignature(ctx.tenant, String(ctx.query.get('id') || ''), { actor: ctx.user.email }), T);
api.post('/api/t/:tid/signature', async ctx => {
  const b = ctx.body;
  if (!b.id) throw new HttpError(400, 'Parametro id mancante');
  return services.applySignature(ctx.tenant, String(b.id), {
    html: b.html, text: b.text, autoNew: b.autoAddSignature, autoReply: b.autoAddSignatureOnReply,
  }, {
    actor: ctx.user.email, source: b.source === 'bulk' ? 'bulk' : 'manual', templateId: b.templateId || null,
  });
}, T);

api.get('/api/t/:tid/templates', ctx => services.listTemplates(ctx.tenant.id), T);
api.post('/api/t/:tid/templates', ctx => services.saveTemplate(ctx.tenant.id, null, ctx.body, ctx.user.email), T);
api.post('/api/t/:tid/templates/import', ctx => {
  const list = Array.isArray(ctx.body.templates) ? ctx.body.templates : [];
  if (!list.length) throw new HttpError(400, 'Nessun template da importare');
  return list.map(t => services.saveTemplate(ctx.tenant.id, null, { name: t.name, html: t.html }, ctx.user.email));
}, T);
api.put('/api/t/:tid/templates/:id', ctx => services.saveTemplate(ctx.tenant.id, ctx.params.id, ctx.body, ctx.user.email), T);
api.del('/api/t/:tid/templates/:id', ctx => { services.deleteTemplate(ctx.tenant.id, ctx.params.id, ctx.user.email); return { ok: true }; }, T);

api.get('/api/t/:tid/placeholders', ctx => services.getPlaceholders(ctx.tenant.id), T);
api.put('/api/t/:tid/placeholders', ctx => services.savePlaceholders(ctx.tenant.id, ctx.body.placeholders, ctx.user.email), T);

api.get('/api/t/:tid/schedules', ctx => services.listSchedules(ctx.tenant.id, ctx.query.get('templateId')), T);
api.post('/api/t/:tid/schedules', ctx => services.saveSchedule(ctx.tenant.id, null, ctx.body, ctx.user.email), T);
api.put('/api/t/:tid/schedules/:sid', ctx => services.saveSchedule(ctx.tenant.id, ctx.params.sid, ctx.body, ctx.user.email), T);
api.del('/api/t/:tid/schedules/:sid', ctx => { services.deleteSchedule(ctx.tenant.id, ctx.params.sid, ctx.user.email); return { ok: true }; }, T);
api.post('/api/t/:tid/schedules/:sid/run', ctx => {
  services.runSchedule(ctx.tenant.id, ctx.params.sid, { actor: ctx.user.email, manual: true })
    .catch(e => console.error('[schedule]', e.message));
  return { started: true };
}, T);
api.get('/api/cron/preview', ctx => {
  try { return { ok: true, next: require('./lib/cron').upcoming(String(ctx.query.get('expr') || ''), 5) }; }
  catch (e) { return { ok: false, error: e.message }; }
});

api.get('/api/t/:tid/history', ctx => services.listHistory(ctx.tenant.id, Object.fromEntries(ctx.query)), T);
api.get('/api/t/:tid/history/:hid', ctx => services.getHistoryEntry(ctx.tenant.id, ctx.params.hid), T);

/* ------------------------------------------------------------------ server HTTP */

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/healthz') return sendJson(res, 200, { ok: true, version: config.VERSION });

  // ---- autenticazione (pubblica)
  if (p === '/auth/providers' && req.method === 'GET') return sendJson(res, 200, auth.publicProviders());
  if (p === '/auth/local' && req.method === 'POST') {
    auth.localLogin(req, res, await readJson(req));
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/auth/logout' && req.method === 'POST') { auth.destroySession(req, res); return sendJson(res, 200, { ok: true }); }
  let m = p.match(/^\/auth\/login\/(microsoft|google)$/);
  if (m) return auth.startOAuth(req, res, m[1]);
  m = p.match(/^\/auth\/callback\/(microsoft|google)$/);
  if (m) return auth.finishOAuth(req, res, m[1], url.searchParams);

  const user = auth.getSession(req);

  // ---- API (autenticate)
  if (p.startsWith('/api/')) {
    if (!user) return sendJson(res, 401, { error: 'Sessione scaduta: accedi di nuovo' });
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') return sendJson(res, 403, { error: 'Richiesta non valida' });
    const hit = api.match(req.method, p);
    if (!hit) return sendJson(res, 404, { error: `Endpoint sconosciuto: ${req.method} ${p}` });
    const ctx = { req, res, user, params: hit.params, query: url.searchParams, body: {} };
    if (req.method !== 'GET' && req.method !== 'DELETE') ctx.body = await readJson(req);
    if (hit.route.opts.tenant) ctx.tenant = services.getTenant(hit.params.tid);
    const out = await hit.route.handler(ctx);
    if (!res.writableEnded) sendJson(res, 200, out === undefined ? { ok: true } : out);
    return;
  }

  // ---- pagine
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Metodo non consentito' });
  if (p === '/login') {
    if (user) return redirect(res, '/');
    return serveStatic(res, config.PUBLIC_DIR, 'login.html') || sendJson(res, 404, { error: 'login.html mancante' });
  }
  if (p === '/' || p === '/index.html') {
    if (!user) return redirect(res, '/login');
    return serveStatic(res, config.PUBLIC_DIR, 'index.html');
  }
  if (p.includes('..') || !serveStatic(res, config.PUBLIC_DIR, p.slice(1))) {
    sendRaw(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error(`[http] ${req.method} ${req.url}:`, e.message);
    if (!res.writableEnded) sendJson(res, status, { error: e.message || 'Errore interno' });
  });
});

/* ------------------------------------------------------------------ demo */

async function seedDemo() {
  if (!config.DEMO) return;
  if (db.get('SELECT id FROM tenants WHERE demo = 1')) return;
  console.log('[demo] creazione del tenant dimostrativo');
  const t = services.createTenant({ name: 'Contoso (demo)', organization: demo.DOMAIN, appId: '00000000-0000-0000-0000-000000000000', demo: true }, 'demo');
  const tenant = services.getTenant(t.id);
  await services.syncUsers(tenant, { actor: 'demo', source: 'sync' });
  const tpl = services.listTemplates(t.id)[0];
  const ph = services.getPlaceholders(t.id);
  const users = services.listMailboxes(t.id);
  for (const u of users.slice(0, 9)) {
    const html = Engine.render(tpl.html, u, ph).html;
    await services.applySignature(tenant, u.id, { html, text: Engine.htmlToText(html), autoNew: true, autoReply: false },
      { actor: 'demo', source: 'bulk', templateId: tpl.id });
  }
  for (const u of users) await services.readSignature(tenant, u.id, { actor: 'demo' });
  const leaver = users.find(u => u.id.startsWith('pradeep.'));
  if (leaver) services.setMailboxesDisabled(t.id, [leaver.id], true, 'demo');
  demo.mutate(t.id, users[1].id, { Title: 'Senior Marketing Specialist', MobilePhone: '+39 333 100 0002' });
  await services.syncUsers(services.getTenant(t.id), { actor: 'demo', source: 'sync' });
  services.saveSchedule(t.id, null, {
    templateId: tpl.id, name: 'Sincronizzazione notturna', cron: '0 2 * * *',
    target: { mode: 'all', type: 'UserMailbox' }, options: { refreshUsers: true, onlyChanged: true }, enabled: true,
  }, 'demo');
}

/* ------------------------------------------------------------------ avvio */

seedDemo()
  .catch(e => console.error('[demo]', e))
  .finally(() => {
    server.listen(config.PORT, () => {
      console.log(`[server] M365 Signature Manager v${config.VERSION} in ascolto sulla porta ${config.PORT}${config.DEMO ? ' (DEMO)' : ''}`);
    });
    if (config.SCHEDULER) scheduler.start();
  });

function shutdown() {
  scheduler.stop();
  exo.killAll();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('exit', () => exo.killAll());
