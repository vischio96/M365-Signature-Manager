'use strict';
/* global SigEngine, makeEditor, makePreview, setPreview, imageIssues, $, $$, esc, debounce, toast */

/* =========================================================================
   Stato e utility
   ========================================================================= */
const S = {
  me: null,
  tenants: [],
  tenantId: null,
  users: [],
  byId: new Map(),
  visible: [],
  attrNames: [],
  selected: new Set(),
  currentUser: null,
  udOriginal: '',
  templates: [],
  currentTpl: null,
  tplOriginal: '',
  tplUserId: null,
  placeholders: [],
  schedules: [],
  roaming: false,
  scanning: false,
  stopScan: false,
  bulkRunning: false,
  stopBulk: false,
  historyRows: [],
  update: null,
};

const SIG_LABEL = { yes: 'Firma impostata', no: 'Nessuna firma', unknown: 'Non verificata', error: 'Errore di lettura' };
const ACTION_LABELS = {
  'signature.set': 'Firma impostata', 'signature.clear': 'Firma rimossa', 'signature.detected': 'Modifica esterna rilevata',
  'user.attributes': 'Attributi utente modificati', 'user.added': 'Casella aggiunta', 'user.removed': 'Casella rimossa',
  'user.disabled': 'Utente disabilitato', 'user.enabled': 'Utente riabilitato',
  'users.sync': 'Sincronizzazione utenti', 'template.created': 'Template creato', 'template.saved': 'Template modificato',
  'template.deleted': 'Template eliminato', 'placeholders.saved': 'Placeholder modificati', 'schedule.created': 'Pianificazione creata',
  'schedule.updated': 'Pianificazione modificata', 'schedule.deleted': 'Pianificazione eliminata', 'schedule.run': 'Pianificazione eseguita',
  'tenant.created': 'Tenant creato', 'tenant.updated': 'Tenant modificato', 'tenant.deleted': 'Tenant eliminato',
  'tenant.certificate': 'Certificato impostato', 'tenant.credentials': 'Account di servizio Google impostato', 'tenant.roaming': 'Roaming signatures', 'auth.login': 'Accesso',
  'auth.denied': 'Accesso negato', 'settings.auth': 'Impostazioni di accesso', 'settings.password': 'Password admin cambiata',
  'appuser.disabled': 'Utente app disabilitato', 'appuser.enabled': 'Utente app riabilitato', 'app.update': 'Aggiornamento applicazione',
};
const SOURCE_LABELS = { manual: 'Manuale', bulk: 'Massivo', schedule: 'Pianificato', sync: 'Sincronizzazione', scan: 'Scansione', system: 'Sistema', settings: 'Impostazioni', auth: 'Accesso' };
const DAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];

const PROVIDER_INFO = {
  m365: { label: 'Microsoft 365', short: 'M365', logo: 'provider-m365.svg' },
  google: { label: 'Google Workspace', short: 'Google', logo: 'provider-google.svg' },
  local: { label: 'Locale', short: 'Locale', logo: 'provider-local.svg' },
};
const GW_SCOPES = ['https://www.googleapis.com/auth/admin.directory.user.readonly', 'https://www.googleapis.com/auth/gmail.settings.basic'];
const provInfo = p => PROVIDER_INFO[p] || PROVIDER_INFO.m365;
const providerLogo = (p, size = 22) => `<img class="prov-logo" src="${provInfo(p).logo}" alt="${esc(provInfo(p).label)}" title="${esc(provInfo(p).label)}" width="${size}" height="${size}">`;

const fmtDate = iso => (iso ? new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const userLabel = u => `${u.displayName} — ${u.id}`;

function busy(on, text = 'Attendere…') {
  $('#busyText').textContent = text;
  $('#busy').classList.toggle('hidden', !on);
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) { location.href = '/login'; throw new Error('Sessione scaduta'); }
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = { error: txt }; }
  if (!res.ok) throw new Error((data && data.error) || res.statusText);
  return data;
}

function tapi(method, path, body) {
  if (!S.tenantId) return Promise.reject(new Error('Nessun tenant selezionato'));
  return api(method, `/api/t/${S.tenantId}${path}`, body);
}

function progress(sel) {
  const el = $(sel);
  el.classList.remove('hidden');
  const set = (i, n) => {
    el.querySelector('.bar').style.width = (n ? (i / n) * 100 : 0) + '%';
    el.querySelector('span').textContent = `${i} / ${n}`;
  };
  set(0, 0);
  return set;
}

function downloadFile(content, filename, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename.replace(/[\\/:*?"<>|]+/g, '_');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function downloadHtml(fragment, filename, title) {
  const full = /<html[\s>]/i.test(fragment)
    ? fragment
    : `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>${esc(title)}</title>\n</head>\n<body>\n${fragment}\n</body>\n</html>\n`;
  downloadFile(full, filename, 'text/html;charset=utf-8');
}

const renderTpl = (tpl, user, opt) => SigEngine.render(tpl, user, S.placeholders, opt);
const resolveValue = (user, name) => SigEngine.resolveValue(user, name, S.placeholders);
const attrValue = (user, name) => SigEngine.attrValue(user, name);
const htmlToText = html => SigEngine.htmlToText(html);
const placeholderNames = () => ({ custom: S.placeholders.map(p => p.name).filter(Boolean), attrs: S.attrNames });

/** Markdown essenziale per i changelog delle release. */
function miniMarkdown(md) {
  const lines = esc(md || '').split(/\r?\n/);
  let html = '';
  let inList = false;
  for (const raw of lines) {
    const line = raw.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
    if (/^\s*[-*] /.test(raw)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${line.replace(/^\s*[-*] /, '')}</li>`;
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    const h = raw.match(/^(#{1,4}) /);
    if (h) html += `<h4>${line.replace(/^#{1,4} /, '')}</h4>`;
    else if (line.trim()) html += `<p>${line}</p>`;
  }
  if (inList) html += '</ul>';
  return html;
}

let edUser;
let edTpl;
let pvUser;
let pvTpl;

/* =========================================================================
   Tenant attivo
   ========================================================================= */
/** Etichetta del tenant nel menu: nome + stato delle roaming signatures. */
function tenantOptionLabel(t) {
  const name = t.name + (t.demo && !/demo/i.test(t.name) ? ' (demo)' : '');
  const prov = provInfo(t.provider).short;
  if (!t.configured) return `${name}  ·  ${prov}  ·  ○ da configurare`;
  if (t.provider !== 'm365') return `${name}  ·  ${prov}`;
  if (t.roamingPostponed === true) return `${name}  ·  ${prov}  ·  ✓ roaming posticipate`;
  if (t.roamingPostponed === false) return `${name}  ·  ${prov}  ·  ⚠ roaming attive`;
  return `${name}  ·  ${prov}  ·  roaming ?`;
}

/** Adatta l'interfaccia alla piattaforma del tenant attivo (logo, pulsanti, opzioni). */
function applyProviderUi() {
  const t = currentTenant();
  const p = t ? t.provider : '';
  document.body.dataset.provider = p;
  const logo = $('#tenantLogo');
  if (t) {
    logo.src = provInfo(p).logo;
    logo.alt = logo.title = provInfo(p).label;
    logo.classList.remove('hidden');
  } else {
    logo.classList.add('hidden');
  }
  $('#udSave').textContent = p === 'local' ? 'Salva firma' : 'Carica sull\'utente';
  if (p !== 'm365') {
    S.roaming = false;
    $('#roamingBanner').classList.add('hidden');
    $('#roamingBadge').classList.add('hidden');
  }
}

function renderTenantSelect() {
  const sel = $('#tenantSelect');
  sel.innerHTML = (S.tenants.length
    ? S.tenants.map(t => `<option value="${t.id}">${esc(tenantOptionLabel(t))}</option>`).join('')
    : '<option value="">Nessun tenant</option>') +
    '<option disabled>──────────</option><option value="__new__">＋ Aggiungi tenant…</option>';
  if (S.tenantId && S.tenants.some(t => t.id === S.tenantId)) sel.value = String(S.tenantId);
  applyProviderUi();
}

async function loadTenants() {
  S.tenants = (await api('GET', '/api/tenants')) || [];
  renderTenantSelect();
  renderTenantList();
  $('#noTenantBanner').classList.toggle('hidden', S.tenants.length > 0);
  if (S.tenantId && S.tenants.some(t => t.id === S.tenantId)) return;
  let saved = null;
  try { saved = Number(localStorage.getItem('msm-tenant')); } catch { /* storage non disponibile */ }
  const pick = S.tenants.find(t => t.id === saved) || S.tenants[0];
  if (pick) await selectTenant(pick.id);
  else resetTenantData();
}

function currentTenant() {
  return S.tenants.find(t => t.id === S.tenantId) || null;
}

function resetTenantData() {
  S.users = []; S.byId = new Map(); S.visible = []; S.selected = new Set(); S.currentUser = null; S.attrNames = [];
  S.templates = []; S.currentTpl = null; S.tplOriginal = ''; S.tplUserId = null; S.placeholders = []; S.schedules = [];
  S.historyRows = [];
  $('#userDetail').classList.add('hidden');
  $('#userEmpty').classList.remove('hidden');
  $('#tplDetail').classList.add('hidden');
  $('#tplEmpty').classList.remove('hidden');
  $('#roamingBanner').classList.add('hidden');
  $('#roamingBadge').classList.add('hidden');
  $('#tenantErrorBanner').classList.add('hidden');
  renderUserList(); renderOverview(); renderTemplateList(); renderChips(); renderPhTable(); fillUserSelects();
}

async function selectTenant(id) {
  if ((isUserDirty() || tplDirty()) && !confirm('Ci sono modifiche non salvate. Cambiare tenant e abbandonarle?')) {
    $('#tenantSelect').value = S.tenantId;
    return;
  }
  S.tenantId = Number(id);
  try { localStorage.setItem('msm-tenant', String(S.tenantId)); } catch { /* ignore */ }
  $('#tenantSelect').value = S.tenantId;
  applyProviderUi();
  S.currentUser = null;
  S.currentTpl = null;
  resetTenantData();
  await Promise.all([loadPlaceholders(), loadTemplates()]);
  await loadUsers(false);
  loadOrgConfig();
  if ($('#tab-history').classList.contains('active')) loadHistory(true);
}

async function loadOrgConfig() {
  const tid = S.tenantId;
  const t = currentTenant();
  if (!t || !t.configured || t.provider !== 'm365') return;
  try {
    const c = await tapi('GET', '/orgconfig');
    if (tid !== S.tenantId) return;
    S.roaming = !c.postponeRoaming;
    const cur = currentTenant();
    if (cur && cur.roamingPostponed !== !!c.postponeRoaming) { cur.roamingPostponed = !!c.postponeRoaming; renderTenantSelect(); }
    const b = $('#roamingBadge');
    b.classList.remove('hidden');
    b.textContent = c.postponeRoaming ? 'Roaming: posticipate' : 'Roaming: attive';
    b.className = 'badge ' + (c.postponeRoaming ? 'ok' : 'warn');
    b.title = c.postponeRoaming ? 'Roaming signatures posticipate (clic per riattivarle)' : 'Roaming signatures attive (clic per posticiparle)';
    $('#roamingBanner').classList.toggle('hidden', !S.roaming);
    $('#tenantErrorBanner').classList.add('hidden');
    renderUserList();
  } catch (e) {
    if (tid !== S.tenantId) return;
    showTenantError(e.message);
  }
}

function showTenantError(msg) {
  $('#tenantErrorText').textContent = msg;
  $('#tenantErrorBanner').classList.remove('hidden');
}

/* =========================================================================
   Utenti
   ========================================================================= */
async function loadUsers(refresh) {
  if (!S.tenantId) return;
  const tid = S.tenantId;
  const t = currentTenant();
  if (t && !t.configured) {
    showTenantError(t.provider === 'google'
      ? 'Tenant non ancora configurato: carica la chiave dell\'account di servizio e indica l\'email dell\'amministratore nella scheda Tenant.'
      : 'Tenant non ancora configurato: completa dominio, Application ID e certificato nella scheda Tenant.');
    return;
  }
  busy(true, refresh ? 'Lettura di utenti e attributi dal tenant… (può richiedere qualche minuto)' : 'Caricamento utenti…');
  try {
    const r = await tapi('GET', '/users' + (refresh ? '?refresh=1' : ''));
    if (tid !== S.tenantId) return;
    S.users = r.users || [];
    S.byId = new Map(S.users.map(u => [u.id, u]));
    const names = new Set();
    S.users.forEach(u => Object.keys(u.attributes || {}).forEach(k => names.add(k)));
    S.attrNames = [...names].sort((a, b) => a.localeCompare(b));
    for (const id of [...S.selected]) if (!S.byId.has(id)) S.selected.delete(id);
    const sel = $('#attrFilterName');
    const cur = sel.value;
    sel.innerHTML = '<option value="">Filtra per attributo…</option>' + S.attrNames.map(n => `<option>${esc(n)}</option>`).join('');
    sel.value = cur;
    $('#attrNamesList').innerHTML = S.attrNames.map(n => `<option value="${esc(n)}">`).join('');
    $('#usersSyncedAt').textContent = r.syncedAt ? `Utenti aggiornati: ${fmtDate(r.syncedAt)}` : '';
    $('#tenantErrorBanner').classList.add('hidden');
    renderUserList();
    fillUserSelects();
    renderChips();
    renderPhTable();
    renderOverview();
    if (S.currentUser && S.byId.has(S.currentUser)) renderAttrTable();
    updateTplRemote();
    if (refresh) toast(`${S.users.length} caselle sincronizzate`, 'ok');
  } catch (e) {
    if (tid === S.tenantId) {
      showTenantError(e.message);
      toast('Errore lettura utenti: ' + e.message, 'error');
    }
  } finally {
    busy(false);
  }
}

const sigState = u => (u && u.sig ? u.sig.state : 'unknown');
const sigLabel = st => (st === 'no' && S.roaming ? 'Nessuna firma classica (con le roaming signatures attive le firme create in Outlook non sono leggibili)' : SIG_LABEL[st]);

function filteredUsers() {
  const q = $('#userSearch').value.trim().toLowerCase();
  const sf = $('#sigFilter').value;
  const tf = $('#typeFilter').value;
  const stf = $('#statusFilter').value;
  const an = $('#attrFilterName').value;
  const av = $('#attrFilterValue').value.trim().toLowerCase();
  return S.users.filter(u => {
    if (stf === 'enabled' && u.disabled) return false;
    if (stf === 'disabled' && !u.disabled) return false;
    if (q && !(`${u.displayName} ${u.id} ${u.upn}`.toLowerCase().includes(q))) return false;
    if (tf !== 'all' && u.type !== tf) return false;
    if (sf !== 'all' && sigState(u) !== sf) return false;
    if (an) {
      const v = attrValue(u, an).toLowerCase();
      if (av ? !v.includes(av) : !v) return false;
    }
    return true;
  });
}

function renderUserList() {
  const list = filteredUsers();
  S.visible = list;
  $('#userList').innerHTML = list.map(u => {
    const st = sigState(u);
    return `<li data-id="${esc(u.id)}" class="${S.currentUser === u.id ? 'active' : ''}${u.disabled ? ' disabled' : ''}">
      <input type="checkbox" ${S.selected.has(u.id) ? 'checked' : ''} title="Seleziona per invio massivo e pianificazioni">
      <div class="u-main"><div class="u-name">${esc(u.displayName)}</div><div class="u-mail">${esc(u.id)}</div></div>
      ${u.disabled ? '<span class="tag off">Disabilitato</span>' : ''}
      ${u.type === 'SharedMailbox' ? '<span class="tag">Condivisa</span>' : ''}
      <span class="dot ${st}" title="${esc(sigLabel(st))}"></span>
    </li>`;
  }).join('') || `<li class="muted">${!S.tenantId ? 'Seleziona o crea un tenant' : !S.users.length && document.body.dataset.provider === 'local' ? 'Nessun utente: premi “+ Nuovo utente” o importa un CSV' : 'Nessuna casella corrisponde ai filtri'}</li>`;
  updateCounts();
}

const enabledUsers = () => S.users.filter(u => !u.disabled);

function updateCounts() {
  $('#userCount').textContent = `${S.visible.length} di ${S.users.length} · ${S.selected.size} selezionati`;
  $('#cntSel').textContent = S.users.filter(u => S.selected.has(u.id) && !u.disabled).length;
  $('#cntFil').textContent = S.visible.filter(u => !u.disabled).length;
  $('#cntAll').textContent = enabledUsers().length;
}

async function setUsersDisabled(ids, disabled) {
  if (!ids.length) { toast('Nessuna casella selezionata', 'error'); return; }
  const msg = disabled
    ? `Disabilitare ${ids.length} caselle?\n\nVerranno escluse da panoramica, invii massivi e pianificazioni. Gli account sulla piattaforma non vengono modificati.`
    : `Riabilitare ${ids.length} caselle nella gestione delle firme?`;
  if (!confirm(msg)) return;
  try {
    await tapi('PUT', '/mailboxes/disabled', { ids, disabled });
    ids.forEach(id => { const u = S.byId.get(id); if (u) u.disabled = disabled; });
    renderUserList();
    renderOverview();
    if (S.currentUser && ids.includes(S.currentUser)) showUserDisabledState();
    toast(`${ids.length} caselle ${disabled ? 'disabilitate' : 'riabilitate'}`, 'ok');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

function showUserDisabledState() {
  const u = S.byId.get(S.currentUser);
  if (!u) return;
  $('#udDisabledNote').classList.toggle('hidden', !u.disabled);
  const b = $('#udToggleDisabled');
  b.textContent = u.disabled ? 'Riabilita utente' : 'Disabilita utente';
  b.className = 'btn ' + (u.disabled ? 'primary' : 'danger-outline');
}

function updateDot(id) {
  const li = $(`#userList li[data-id="${CSS.escape(id)}"]`);
  if (!li) return;
  const st = sigState(S.byId.get(id));
  const dot = li.querySelector('.dot');
  dot.className = 'dot ' + st;
  dot.title = sigLabel(st);
}

function isUserDirty() {
  return !!S.currentUser && !!edUser && edUser.get() !== S.udOriginal;
}

async function selectUser(id) {
  if (S.currentUser && S.currentUser !== id && isUserDirty() &&
      !confirm('La firma in modifica non è stata caricata sull\'utente. Abbandonare le modifiche?')) return;
  const u = S.byId.get(id);
  if (!u) return;
  S.currentUser = id;
  $$('#userList li').forEach(li => li.classList.toggle('active', li.dataset.id === id));
  $('#userEmpty').classList.add('hidden');
  $('#userDetail').classList.remove('hidden');
  $('#udName').textContent = u.displayName;
  $('#udMail').textContent = `${u.id} · ${u.type === 'SharedMailbox' ? 'Casella condivisa' : 'Utente'}${u.upn && u.upn.toLowerCase() !== u.id.toLowerCase() ? ' · UPN ' + u.upn : ''}`;
  $('#attrSearch').value = '';
  renderAttrTable();
  showUserDisabledState();
  edUser.refresh();
  loadVersions(id);
  if (u.sig.state === 'yes' || u.sig.state === 'no') {
    applySigToEditor(u.sig);
    return;
  }
  edUser.set('');
  S.udOriginal = '';
  $('#udState').textContent = '· lettura firma…';
  pvUser.render(true);
  try {
    const sig = await loadSignature(id);
    if (S.currentUser === id) applySigToEditor(sig);
  } catch (e) {
    if (S.currentUser === id) $('#udState').textContent = '· errore di lettura';
    toast('Errore lettura firma: ' + e.message, 'error');
  }
}

function applySigToEditor(sig) {
  edUser.set(sig.html || '');
  S.udOriginal = edUser.get();
  $('#udAutoNew').checked = !!sig.autoAddSignature;
  $('#udAutoReply').checked = !!sig.autoAddSignatureOnReply;
  const local = document.body.dataset.provider === 'local';
  $('#udState').textContent = sig.state === 'yes' ? (local ? '· salvata nell\'app' : `· letta ${fmtDate(sig.checkedAt)}`) : (S.roaming ? '· nessuna firma classica (roaming attive)' : '· nessuna firma impostata');
  pvUser.render(true);
  updateUserRemote();
}

async function loadSignature(id) {
  const u = S.byId.get(id);
  try {
    const sig = await tapi('GET', '/signature?id=' + encodeURIComponent(id));
    if (u) u.sig = sig;
    updateDot(id);
    return sig;
  } catch (e) {
    if (u) u.sig = { ...u.sig, state: 'error', error: e.message };
    updateDot(id);
    throw e;
  }
}

async function loadVersions(id) {
  const sel = $('#udVersions');
  sel.innerHTML = '<option value="">Versioni precedenti…</option>';
  try {
    const rows = await tapi('GET', `/history?mailbox=${encodeURIComponent(id)}&action=signature&limit=50`);
    if (S.currentUser !== id) return;
    const ok = rows.filter(r => r.success && r.has_values);
    sel.innerHTML = `<option value="">${ok.length ? 'Versioni precedenti…' : 'Nessuna versione nello storico'}</option>` +
      ok.map(r => `<option value="${r.id}">${esc(fmtDate(r.ts))} · ${esc(ACTION_LABELS[r.action] || r.action)} · ${esc(r.actor || '')}</option>`).join('');
  } catch { /* ignore */ }
}

const updateUserPreview = debounce(() => pvUser && pvUser.render(), 200);

function renderAttrTable() {
  const u = S.byId.get(S.currentUser);
  if (!u) return;
  const q = $('#attrSearch').value.trim().toLowerCase();
  const match = (k, v) => !q || k.toLowerCase().includes(q) || String(v).toLowerCase().includes(q);
  const rows = [];
  const phRows = S.placeholders.filter(p => p.name).map(p => [p.name, resolveValue(u, p.name)]).filter(([k, v]) => match(k, v));
  if (phRows.length) {
    rows.push('<tr class="group"><td colspan="2">Placeholder personalizzati</td></tr>');
    phRows.forEach(([k, v]) => rows.push(`<tr><td class="an custom" data-ph="${esc(k)}">{{${esc(k)}}}</td><td>${v ? esc(v) : '<span class="muted">(vuoto)</span>'}</td></tr>`));
  }
  const attrRows = Object.entries(u.attributes || {}).filter(([k, v]) => match(k, v));
  rows.push(`<tr class="group"><td colspan="2">Attributi compilati (${Object.keys(u.attributes || {}).length})</td></tr>`);
  attrRows.forEach(([k, v]) => rows.push(`<tr><td class="an" data-ph="${esc(k)}">${esc(k)}</td><td>${esc(v)}</td></tr>`));
  $('#attrTable').innerHTML = rows.join('');
}

function saveWarnings(sampleHtml) {
  let w = '';
  const imgs = imageIssues(sampleHtml);
  if (imgs.length) w += `\n\n⚠ ${imgs.length} immagini potrebbero non essere visibili ai destinatari:\n` + [...new Set(imgs.map(i => '• ' + i.reason))].join('\n');
  if (S.roaming) w += '\n\n⚠ Le roaming signatures sono attive: Outlook sul web e il nuovo Outlook ignoreranno questa firma finché non le posticipi.';
  return w;
}

async function saveUserSignature(clear = false) {
  const u = S.byId.get(S.currentUser);
  if (!u) return;
  pvUser.syncNow();
  const html = clear ? '' : renderTpl(edUser.get(), u).html;
  const local = document.body.dataset.provider === 'local';
  let msg = clear ? `Rimuovere la firma di ${u.displayName}?`
    : local ? `Salvare la firma di ${u.displayName} (${u.id})?\nLa versione precedente resta nello storico. Per installarla scaricala con “⬇ Scarica HTML”.`
      : `Caricare la firma su ${u.displayName} (${u.id})?\nLa versione attuale resta nello storico.`;
  msg += saveWarnings(html);
  if (!confirm(msg)) return;
  busy(true, 'Caricamento firma…');
  try {
    const r = await tapi('POST', '/signature', {
      id: u.id,
      html,
      text: clear ? '' : ($('#udSetText').checked ? htmlToText(html) : undefined),
      autoAddSignature: $('#udAutoNew').checked,
      autoAddSignatureOnReply: $('#udAutoReply').checked,
      source: 'manual',
    });
    u.sig = r.sig;
    updateDot(u.id);
    applySigToEditor(r.sig);
    loadVersions(u.id);
    toast(local ? `Firma salvata per ${u.displayName}` : `Firma aggiornata per ${u.displayName}`, 'ok');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  } finally {
    busy(false);
  }
}

async function scanSignatures(list, progSel, btn) {
  if (S.scanning) { S.stopScan = true; return; }
  if (!list.length) { toast('Nessuna casella da scansionare'); return; }
  S.scanning = true;
  S.stopScan = false;
  const oldText = btn.textContent;
  btn.textContent = 'Interrompi';
  const set = progress(progSel);
  let i = 0;
  let errors = 0;
  const tid = S.tenantId;
  for (const u of list) {
    if (S.stopScan || tid !== S.tenantId) break;
    try { await loadSignature(u.id); } catch { errors++; }
    set(++i, list.length);
  }
  S.scanning = false;
  btn.textContent = oldText;
  setTimeout(() => $(progSel).classList.add('hidden'), 1500);
  renderUserList();
  renderOverview();
  toast(`Scansione ${S.stopScan ? 'interrotta' : 'completata'}: ${i} caselle${errors ? `, ${errors} errori` : ''}`, errors ? 'error' : 'ok');
}

/* =========================================================================
   Panoramica
   ========================================================================= */
function renderOverview() {
  const showEmpty = $('#ovShowEmpty').checked;
  const q = $('#ovSearch').value.trim().toLowerCase();
  const active = enabledUsers();
  const scanned = active.filter(u => sigState(u) !== 'unknown').length;
  const withSig = active.filter(u => sigState(u) === 'yes').length;
  const off = S.users.length - active.length;
  $('#ovInfo').textContent = `${scanned} di ${active.length} caselle abilitate verificate · ${withSig} con firma impostata${off ? ` · ${off} disabilitate escluse` : ''}`;
  if (!$('#tab-overview').classList.contains('active')) return;
  const items = active.filter(u => {
    const st = sigState(u);
    if (st === 'unknown' || st === 'error') return false;
    if (st === 'no' && !showEmpty) return false;
    return !q || `${u.displayName} ${u.id}`.toLowerCase().includes(q);
  });
  const list = $('#ovGrid');
  list.innerHTML = items.map(u => {
    const meta = [attrValue(u, 'Title'), attrValue(u, 'Department')].filter(Boolean).join(' · ');
    return `<div class="sigrow" data-id="${esc(u.id)}">
      <div class="sr-head">
        <b>${esc(u.displayName)}</b>
        <span class="muted small">${esc(u.id)}</span>
        ${meta ? `<span class="muted small">${esc(meta)}</span>` : ''}
        ${u.type === 'SharedMailbox' ? '<span class="tag">Condivisa</span>' : ''}
        <span class="small muted">${u.sig.checkedAt ? 'letta ' + esc(fmtDate(u.sig.checkedAt)) : ''}</span>
        <button class="btn small" data-edit>Modifica</button>
      </div>
      <iframe sandbox="allow-same-origin" loading="lazy" title="Firma di ${esc(u.displayName)}"></iframe>
    </div>`;
  }).join('') || `<div class="empty">${scanned ? 'Nessuna firma da mostrare.' : 'Nessuna casella verificata. Premi “Scansiona tutte le caselle”.'}</div>`;
  $$('.sigrow', list).forEach(row => {
    const u = S.byId.get(row.dataset.id);
    const frame = row.querySelector('iframe');
    // altezza adattata al contenuto della firma
    frame.onload = () => {
      try {
        // altezza reale del contenuto (body) + margini, non quella del riquadro
        const h = frame.contentDocument.body.scrollHeight + 30;
        frame.style.height = Math.min(Math.max(h, 50), 520) + 'px';
      } catch { /* ignore */ }
    };
    setPreview(frame, u.sig.state === 'yes' ? u.sig.html : '<p style="color:#999;font-family:Arial">(nessuna firma impostata)</p>');
  });
}

/* =========================================================================
   Template
   ========================================================================= */
async function loadTemplates() {
  try { S.templates = (await tapi('GET', '/templates')) || []; } catch (e) { toast('Errore lettura template: ' + e.message, 'error'); }
  renderTemplateList();
  $('#udTemplate').innerHTML = '<option value="">Carica da template…</option>' + S.templates.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
}

function renderTemplateList() {
  const cur = S.currentTpl && S.currentTpl.id;
  $('#tplList').innerHTML = S.templates.map(t => `<li data-id="${t.id}" class="${cur === t.id ? 'active' : ''}">
    <div class="u-main"><div class="u-name">${esc(t.name)}</div><div class="u-mail">Modificato ${esc(fmtDate(t.updatedAt))}${t.updatedBy ? ' · ' + esc(t.updatedBy) : ''}</div></div></li>`).join('') ||
    `<li class="muted">${S.tenantId ? 'Nessun template' : 'Seleziona un tenant'}</li>`;
}

function tplDirty() {
  return !!S.currentTpl && !!edTpl && (edTpl.get() !== S.tplOriginal || $('#tplName').value !== S.currentTpl.name);
}

function openTemplate(t) {
  if (tplDirty() && !confirm('Il template corrente ha modifiche non salvate. Abbandonarle?')) return;
  S.currentTpl = { ...t };
  $('#tplEmpty').classList.add('hidden');
  $('#tplDetail').classList.remove('hidden');
  $('#tplName').value = t.name;
  edTpl.set(t.html);
  S.tplOriginal = edTpl.get();
  edTpl.refresh();
  renderTemplateList();
  pvTpl.render(true);
  updateTplRemote();
  loadSchedules();
}

async function saveTemplate() {
  const name = $('#tplName').value.trim();
  if (!name) { toast('Inserisci un nome per il template', 'error'); return; }
  pvTpl.syncNow();
  try {
    const body = { name, html: edTpl.get() };
    const saved = S.currentTpl.id ? await tapi('PUT', `/templates/${S.currentTpl.id}`, body) : await tapi('POST', '/templates', body);
    S.currentTpl = saved;
    S.tplOriginal = edTpl.get();
    await loadTemplates();
    loadSchedules();
    toast('Template salvato', 'ok');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

async function deleteTemplate() {
  if (!S.currentTpl) return;
  const closeDetail = () => { S.currentTpl = null; $('#tplDetail').classList.add('hidden'); $('#tplEmpty').classList.remove('hidden'); };
  if (!S.currentTpl.id) { closeDetail(); return; }
  if (!confirm(`Eliminare il template "${S.currentTpl.name}"?\nVerranno eliminate anche le sue pianificazioni.`)) return;
  try {
    await tapi('DELETE', `/templates/${S.currentTpl.id}`);
    closeDetail();
    await loadTemplates();
    toast('Template eliminato');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

function fillUserSelects() {
  const opts = S.users.map(u => `<option value="${esc(u.id)}">${esc(userLabel(u))}</option>`).join('');
  const sel = $('#phUser');
  const cur = sel.value;
  sel.innerHTML = opts || '<option value="">(nessun utente)</option>';
  if (cur && S.byId.has(cur)) sel.value = cur;
  $('#userDatalist').innerHTML = S.users.map(u => `<option value="${esc(userLabel(u))}">`).join('');
  if (!S.tplUserId || !S.byId.has(S.tplUserId)) {
    const first = S.users.find(u => S.selected.has(u.id)) || S.users[0];
    S.tplUserId = first ? first.id : null;
  }
  showTplUser();
}

const tplUser = () => S.byId.get(S.tplUserId) || null;
function showTplUser() { const u = tplUser(); $('#tplUserSearch').value = u ? userLabel(u) : ''; }

function setTplUser(id) {
  if (!S.byId.has(id)) return;
  S.tplUserId = id;
  showTplUser();
  if (pvTpl.visual) pvTpl.setVisual(false);
  else pvTpl.render(true);
  updateTplRemote();
}

function stepTplUser(delta) {
  let list = bulkTargets();
  if (!list.length) list = S.users;
  if (!list.length) return;
  const i = list.findIndex(u => u.id === S.tplUserId);
  const next = list[((i < 0 ? -delta : i) + delta + list.length) % list.length];
  setTplUser(next.id);
}

const updateTplPreview = debounce(() => pvTpl && pvTpl.render(), 200);

function renderChips() {
  const q = $('#chipSearch').value.trim().toLowerCase();
  const custom = S.placeholders.filter(p => p.name && (!q || p.name.toLowerCase().includes(q)));
  const attrs = S.attrNames.filter(n => !q || n.toLowerCase().includes(q));
  $('#chips').innerHTML =
    custom.map(p => `<button class="chip custom" data-ph="${esc(p.name)}" title="${esc(p.expression)}">${esc(p.name)}</button>`).join('') +
    attrs.map(n => `<button class="chip" data-ph="${esc(n)}">${esc(n)}</button>`).join('') ||
    '<span class="muted small">Carica gli utenti del tenant per vedere gli attributi disponibili.</span>';
}

async function importTemplates(files) {
  const list = [];
  for (const file of files) {
    try {
      const data = JSON.parse(await file.text());
      for (const t of Array.isArray(data) ? data : [data]) {
        if (t && typeof t.html === 'string') list.push({ name: String(t.name || file.name.replace(/\.json$/i, '')), html: t.html });
      }
    } catch {
      toast(`File non valido: ${file.name}`, 'error');
    }
  }
  if (!list.length) return;
  try {
    await tapi('POST', '/templates/import', { templates: list });
    await loadTemplates();
    toast(`${list.length} template importati`, 'ok');
  } catch (e) {
    toast('Errore importazione: ' + e.message, 'error');
  }
}

/* =========================================================================
   Contenuti remoti (immagini, link e risorse esterne della firma)
   ========================================================================= */
const KIND_LABEL = {
  https: 'https', http: 'http', mailto: 'email', tel: 'telefono', data: 'incorporata', cid: 'allegato (cid)',
  placeholder: 'placeholder', relative: 'percorso relativo', anchor: 'ancora', empty: 'vuoto', javascript: 'script', file: 'file locale',
};
const kindPill = k => `<span class="pill ${/^(https|mailto|tel)$/.test(k) ? 'ok' : /^(http|relative|anchor|empty|javascript|cid|file)$/.test(k) ? 'warn' : ''}">${esc(KIND_LABEL[k] || k)}</span>`;

function linkIssue(kind) {
  if (kind === 'http') return 'collegamento non sicuro (http): preferisci https';
  if (kind === 'relative' || kind === 'anchor') return 'percorso relativo: non funziona in una mail';
  if (kind === 'empty') return 'link senza indirizzo';
  if (kind === 'javascript') return 'i client di posta bloccano i link javascript:';
  if (kind === 'file') return 'file locale: non raggiungibile dai destinatari';
  return '';
}

/** HTML della sezione "Contenuti remoti" per l'HTML di una firma (placeholder risolti per `user`). */
function remoteReport(html, user) {
  const r = SigEngine.remoteContent(html);
  const resolve = url => (user && String(url).includes('{{') ? renderTpl(url, user, { escape: false }).html.trim() : url);
  const hosts = new Set();
  const track = url => { const h = SigEngine.urlHost(url); if (h) hosts.add(h); };
  const short = u => (u.length > 90 ? u.slice(0, 87) + '…' : u);
  const urlCell = (raw, eff) => {
    const shown = /^https?:/i.test(eff)
      ? `<a href="${esc(eff)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(short(raw))}</a>`
      : esc(short(raw) || '(vuoto)');
    return `<div class="url">${shown}</div>${eff !== raw ? `<div class="resolved">→ ${eff ? esc(short(eff)) : '<i>(vuoto per questo utente)</i>'}</div>` : ''}`;
  };
  const parts = [];

  parts.push(`<h4>Immagini (${r.images.length})</h4>`);
  if (r.images.length) {
    parts.push('<table><thead><tr><th></th><th>Sorgente</th><th>Testo alternativo</th><th>Dimensioni</th><th>Tipo</th></tr></thead><tbody>');
    r.images.forEach(img => {
      const eff = resolve(img.src);
      track(eff);
      const kind = SigEngine.urlKind(eff);
      const issue = (imageIssues(`<img src="${esc(eff)}">`)[0] || {}).reason || '';
      const thumb = /^(https?:|data:image\/)/i.test(eff) ? `<img src="${esc(eff)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : '—';
      const declared = [img.width, img.height].filter(Boolean).join(' × ');
      parts.push(`<tr>
        <td class="thumb"><div class="thumb-box">${thumb}</div></td>
        <td>${urlCell(img.src, eff)}${issue ? `<div class="issue">⚠ ${esc(issue)}</div>` : ''}</td>
        <td>${img.alt ? esc(img.alt) : '<span class="issue">manca (consigliato)</span>'}</td>
        <td class="nowrap">${declared ? esc(declared) : '<span class="muted">non indicate</span>'}<div class="small muted dim"></div></td>
        <td>${kindPill(kind)}${img.count > 1 ? ` <span class="small muted">×${img.count}</span>` : ''}</td>
      </tr>`);
    });
    parts.push('</tbody></table>');
  } else parts.push('<div class="none">Nessuna immagine.</div>');

  parts.push(`<h4>Link (${r.links.length})</h4>`);
  if (r.links.length) {
    parts.push('<table><thead><tr><th>Testo</th><th>Destinazione</th><th>Tipo</th></tr></thead><tbody>');
    r.links.forEach(l => {
      const eff = resolve(l.href);
      track(eff);
      const kind = SigEngine.urlKind(eff);
      const issue = linkIssue(kind);
      const text = l.text.includes('{{') && user ? renderTpl(l.text, user, { escape: false }).html : l.text;
      parts.push(`<tr><td>${text ? esc(text) : '<span class="muted">(senza testo)</span>'}</td>
        <td>${urlCell(l.href, eff)}${issue ? `<div class="issue">⚠ ${esc(issue)}</div>` : ''}</td>
        <td>${kindPill(kind)}${l.count > 1 ? ` <span class="small muted">×${l.count}</span>` : ''}</td></tr>`);
    });
    parts.push('</tbody></table>');
  } else parts.push('<div class="none">Nessun link.</div>');

  if (r.other.length) {
    parts.push(`<h4>Altre risorse (${r.other.length})</h4><table><thead><tr><th>Origine</th><th>Indirizzo</th><th>Tipo</th></tr></thead><tbody>`);
    r.other.forEach(o => {
      const eff = resolve(o.url);
      track(eff);
      parts.push(`<tr><td class="nowrap"><code>${esc(o.source)}</code></td><td>${urlCell(o.url, eff)}</td><td>${kindPill(SigEngine.urlKind(eff))}</td></tr>`);
    });
    parts.push('</tbody></table>');
  }

  if (hosts.size) {
    parts.unshift(`<div class="hosts"><span class="small muted">Domini esterni (contattati all'apertura della mail o al clic):</span>${[...hosts].sort().map(h => `<span class="pill">${esc(h)}</span>`).join('')}</div>`);
  }
  const summary = `${r.images.length} immagini · ${r.links.length} link${r.other.length ? ` · ${r.other.length} altre risorse` : ''} · ${hosts.size} domini esterni`;
  return { html: parts.join(''), summary };
}

function paintRemote(boxSel, sumSel, html, user) {
  const box = $(boxSel);
  const report = remoteReport(html || '', user);
  $(sumSel).textContent = report.summary;
  box.innerHTML = report.html;
  // anteprime: dimensioni reali oppure segnalazione di immagine non raggiungibile
  $$('.thumb-box img', box).forEach(img => {
    const tr = img.closest('tr');
    img.addEventListener('load', () => { const d = tr.querySelector('.dim'); if (d) d.textContent = `reali ${img.naturalWidth} × ${img.naturalHeight}`; });
    img.addEventListener('error', () => { const b = img.parentElement; b.classList.add('broken'); b.textContent = 'non raggiungibile'; });
  });
}

const updateTplRemote = debounce(() => { if (S.currentTpl && edTpl) paintRemote('#tplRemote', '#tplRemoteSummary', edTpl.get(), tplUser()); }, 400);
const updateUserRemote = debounce(() => {
  const u = S.byId.get(S.currentUser);
  if (u && edUser) paintRemote('#udRemote', '#udRemoteSummary', edUser.get(), u);
}, 400);

/* =========================================================================
   Utenti dei tenant locali
   ========================================================================= */
const LOCAL_ATTRS = ['FirstName', 'LastName', 'Title', 'Department', 'Company', 'Phone', 'MobilePhone', 'Office',
  'StreetAddress', 'PostalCode', 'City', 'StateOrProvince', 'CountryOrRegion', 'WebPage'];
const HIDDEN_LOCAL_ATTRS = ['PrimarySmtpAddress', 'DisplayName'];
let editingLocalUser = null;

const luRow = (k = '', v = '') => `<tr><td><input data-k="key" list="luAttrNames" value="${esc(k)}" placeholder="NomeAttributo"></td>
  <td><input data-k="val" value="${esc(v)}"></td><td><button class="btn small danger-outline" data-del title="Rimuovi">✕</button></td></tr>`;

function openLocalUserDialog(u) {
  editingLocalUser = u ? u.id : null;
  $('#luTitle').textContent = u ? `Modifica utente · ${u.displayName}` : 'Nuovo utente';
  $('#luEmail').value = u ? u.id : '';
  $('#luEmail').disabled = !!u;
  $('#luName').value = u ? u.displayName : '';
  $('#luType').value = u && u.type === 'SharedMailbox' ? 'SharedMailbox' : 'UserMailbox';
  const attrs = u ? Object.entries(u.attributes || {}).filter(([k]) => !HIDDEN_LOCAL_ATTRS.includes(k)) : LOCAL_ATTRS.map(k => [k, '']);
  $('#luAttrs').innerHTML = attrs.map(([k, v]) => luRow(k, v)).join('') || luRow();
  $('#luAttrNames').innerHTML = [...new Set([...LOCAL_ATTRS, ...S.attrNames])].filter(k => !HIDDEN_LOCAL_ATTRS.includes(k)).map(n => `<option value="${esc(n)}">`).join('');
  $('#dlgLocalUser').showModal();
  (u ? $('#luName') : $('#luEmail')).focus();
}

async function saveLocalUserDialog() {
  const attributes = {};
  for (const tr of $$('#luAttrs tr')) {
    const k = tr.querySelector('[data-k=key]').value.trim();
    const v = tr.querySelector('[data-k=val]').value.trim();
    if (!k || !v) continue;
    if (!/^[\w.\-]+$/.test(k)) { toast(`Nome attributo non valido: ${k} (solo lettere, numeri, _ . -)`, 'error'); return; }
    attributes[k] = v;
  }
  const body = { id: $('#luEmail').value.trim(), displayName: $('#luName').value.trim(), type: $('#luType').value, attributes };
  if (!editingLocalUser && !body.id) { toast('Inserisci l\'indirizzo email', 'error'); return; }
  try {
    const u = editingLocalUser
      ? await tapi('PUT', `/local-users/${encodeURIComponent(editingLocalUser)}`, body)
      : await tapi('POST', '/local-users', body);
    $('#dlgLocalUser').close();
    const wasCurrent = S.currentUser === u.id;
    await loadUsers(false);
    if (wasCurrent) {
      $('#udName').textContent = u.displayName;
      renderAttrTable();
      updateUserPreview();
      updateUserRemote();
    } else {
      await selectUser(u.id);
    }
    toast(editingLocalUser ? 'Utente aggiornato' : 'Utente creato', 'ok');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

async function deleteLocalUser() {
  const u = S.byId.get(S.currentUser);
  if (!u) return;
  if (!confirm(`Eliminare l'utente ${u.displayName} (${u.id})?\nFirma e attributi restano consultabili nello storico.`)) return;
  try {
    await tapi('DELETE', `/local-users/${encodeURIComponent(u.id)}`);
    S.currentUser = null;
    S.udOriginal = '';
    S.selected.delete(u.id);
    $('#userDetail').classList.add('hidden');
    $('#userEmpty').classList.remove('hidden');
    await loadUsers(false);
    toast('Utente eliminato');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

/** CSV con separatore ; , o tabulazione (rilevato dalla prima riga) e campi tra virgolette. */
function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const head = src.split(/\r?\n/)[0];
  const delim = [';', ',', '\t'].map(d => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

async function importUsersCsv(file) {
  let rows;
  try { rows = parseCsv(await file.text()); } catch { toast('File CSV non leggibile', 'error'); return; }
  if (rows.length < 2) { toast('Il CSV deve avere una riga di intestazione e almeno un utente', 'error'); return; }
  const header = rows[0].map(h => h.trim());
  const find = re => header.findIndex(h => re.test(h));
  const iMail = find(/^(e-?mail|mail|indirizzo ?e-?mail|primarysmtpaddress|id)$/i);
  if (iMail < 0) { toast('Colonna Email mancante nel CSV', 'error'); return; }
  const iName = find(/^(displayname|nome ?visualizzato)$/i);
  const iType = find(/^(type|tipo)$/i);
  const users = rows.slice(1).map(r => {
    const attributes = {};
    header.forEach((h, i) => {
      if (i === iMail || i === iName || i === iType) return;
      const key = h.replace(/[^\w.\-]/g, '');
      if (key && (r[i] || '').trim()) attributes[key] = r[i].trim();
    });
    const type = iType >= 0 && /shared|condivisa/i.test(r[iType] || '') ? 'SharedMailbox' : 'UserMailbox';
    return { id: (r[iMail] || '').trim(), displayName: iName >= 0 ? (r[iName] || '').trim() : '', type, attributes };
  }).filter(u => u.id);
  if (!users.length) { toast('Nessun utente con email nel CSV', 'error'); return; }
  if (!confirm(`Importare ${users.length} utenti?\nGli utenti già presenti (stessa email) vengono aggiornati.`)) return;
  try {
    const r = await tapi('POST', '/local-users/import', { users });
    await loadUsers(false);
    toast(`Importazione completata: ${r.added} nuovi, ${r.changed} aggiornati, ${r.unchanged} invariati`, 'ok');
  } catch (e) {
    toast('Errore importazione: ' + e.message, 'error');
  }
}

function downloadCsvSample() {
  const csv = [
    'Email;DisplayName;FirstName;LastName;Title;Department;Company;Phone;MobilePhone;StreetAddress;PostalCode;City;WebPage',
    'megan.bowen@contoso.example;Megan Bowen;Megan;Bowen;Marketing Manager;Marketing;Contoso S.p.A.;+39 02 1234 5610;+39 333 100 0010;Via Esempio 1;20100;Milano;https://www.contoso.example',
  ].join('\r\n');
  downloadFile('﻿' + csv + '\r\n', 'utenti-esempio.csv', 'text/csv;charset=utf-8');
}

/* =========================================================================
   Invio massivo
   ========================================================================= */
/** Destinatari dell'invio massivo: sempre esclusi gli utenti disabilitati. */
function bulkTargets() {
  const v = $('input[name=bulkTarget]:checked').value;
  if (v === 'all') return enabledUsers();
  if (v === 'filtered') return filteredUsers().filter(u => !u.disabled);
  return S.users.filter(u => S.selected.has(u.id) && !u.disabled);
}

function bulkLog(html, cls = '') {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  $('#bkLog').appendChild(d);
  $('#bkLog').scrollTop = $('#bkLog').scrollHeight;
}

function bulkCheck() {
  const targets = bulkTargets();
  $('#bkLog').innerHTML = '';
  if (!targets.length) { bulkLog('Nessun destinatario selezionato.', 'warn'); return; }
  pvTpl.syncNow();
  const tpl = edTpl.get();
  let n = 0;
  for (const u of targets) {
    const { missing } = renderTpl(tpl, u);
    if (missing.length) { n++; bulkLog(`⚠ ${esc(u.displayName)} &lt;${esc(u.id)}&gt;: ${esc(missing.join(', '))}`, 'warn'); }
  }
  bulkLog(n ? `${n} di ${targets.length} utenti hanno placeholder vuoti (senza valore di riserva).` : `Tutti i ${targets.length} utenti hanno i placeholder valorizzati.`, n ? 'warn' : 'ok');
}

async function bulkRun() {
  if (S.bulkRunning) return;
  const targets = bulkTargets();
  if (!targets.length) { toast('Nessun destinatario: seleziona gli utenti nella scheda Utenti', 'error'); return; }
  pvTpl.syncNow();
  const tpl = edTpl.get();
  if (!tpl.trim()) { toast('Il template è vuoto', 'error'); return; }
  const name = $('#tplName').value || 'template';
  if (!confirm(`Applicare il template "${name}" a ${targets.length} caselle?\n\nLe firme esistenti verranno sostituite (le versioni precedenti restano nello storico).` +
    saveWarnings(renderTpl(tpl, targets[0]).html))) return;
  const opts = { autoNew: $('#bkAutoNew').checked, autoReply: $('#bkAutoReply').checked, setText: $('#bkSetText').checked, skipMissing: $('#bkSkipMissing').checked };
  S.bulkRunning = true;
  S.stopBulk = false;
  $('#bkRun').disabled = true;
  $('#bkStop').classList.remove('hidden');
  $('#bkLog').innerHTML = '';
  const set = progress('#bkProgress');
  let ok = 0;
  let ko = 0;
  let skipped = 0;
  let i = 0;
  for (const u of targets) {
    if (S.stopBulk) { bulkLog('Interrotto dall\'utente.', 'warn'); break; }
    const { html, missing } = renderTpl(tpl, u);
    if (opts.skipMissing && missing.length) {
      skipped++;
      bulkLog(`↷ ${esc(u.displayName)}: saltato (vuoti: ${esc(missing.join(', '))})`, 'warn');
    } else {
      try {
        const r = await tapi('POST', '/signature', {
          id: u.id, html, text: opts.setText ? htmlToText(html) : undefined,
          autoAddSignature: opts.autoNew, autoAddSignatureOnReply: opts.autoReply,
          source: 'bulk', templateId: S.currentTpl && S.currentTpl.id,
        });
        u.sig = r.sig;
        updateDot(u.id);
        ok++;
        bulkLog(`✓ ${esc(u.displayName)} &lt;${esc(u.id)}&gt;${missing.length ? ' · vuoti: ' + esc(missing.join(', ')) : ''}`, 'ok');
      } catch (e) {
        ko++;
        bulkLog(`✗ ${esc(u.displayName)} &lt;${esc(u.id)}&gt;: ${esc(e.message)}`, 'err');
      }
    }
    set(++i, targets.length);
  }
  bulkLog(`Completato: ${ok} aggiornati, ${ko} errori, ${skipped} saltati.`, ko ? 'err' : 'ok');
  S.bulkRunning = false;
  $('#bkRun').disabled = false;
  $('#bkStop').classList.add('hidden');
  renderUserList();
  if (S.currentUser && !isUserDirty()) { const u = S.byId.get(S.currentUser); if (u) applySigToEditor(u.sig); }
  toast(`Invio massivo: ${ok} aggiornati, ${ko} errori`, ko ? 'error' : 'ok');
}

/* =========================================================================
   Pianificazioni
   ========================================================================= */
function describeCron(expr) {
  const p = String(expr || '').trim().split(/\s+/);
  if (p.length !== 5) return expr;
  const [mi, h, dom, mon, dow] = p;
  const hm = /^\d+$/.test(mi) && /^\d+$/.test(h) ? `${h.padStart(2, '0')}:${mi.padStart(2, '0')}` : null;
  if (hm && dom === '*' && mon === '*' && dow === '*') return `Ogni giorno alle ${hm}`;
  if (hm && dom === '*' && mon === '*' && /^\d$/.test(dow)) return `Ogni ${DAYS[Number(dow) % 7]} alle ${hm}`;
  if (hm && dom === '*' && mon === '*' && dow === '1-5') return `Dal lunedì al venerdì alle ${hm}`;
  if (hm && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `Il giorno ${dom} di ogni mese alle ${hm}`;
  if (/^\d+$/.test(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Ogni ora al minuto ${mi}`;
  const step = h.match(/^\*\/(\d+)$/);
  if (/^\d+$/.test(mi) && step && dom === '*' && mon === '*' && dow === '*') return `Ogni ${step[1]} ore`;
  return expr;
}

function describeTarget(t) {
  const type = t.type === 'UserMailbox' ? ' (solo utenti)' : t.type === 'SharedMailbox' ? ' (solo condivise)' : '';
  if (t.mode === 'list') return `${t.ids.length} caselle selezionate${type}`;
  if (t.mode === 'filter') return `${t.attr} ${t.value ? `contiene “${t.value}”` : 'valorizzato'}${type}`;
  return `Tutte le caselle${type}`;
}

async function loadSchedules() {
  if (!S.currentTpl || !S.currentTpl.id) {
    S.schedules = [];
    $('#schedBody').innerHTML = '<tr><td colspan="6" class="muted">Salva il template per poterlo pianificare.</td></tr>';
    $('#schedNew').disabled = true;
    return;
  }
  $('#schedNew').disabled = false;
  try {
    S.schedules = await tapi('GET', `/schedules?templateId=${S.currentTpl.id}`);
  } catch (e) {
    toast('Errore pianificazioni: ' + e.message, 'error');
    return;
  }
  const status = s => {
    if (s.running) return '<span class="pill run">in esecuzione…</span>';
    if (!s.lastRun) return '<span class="muted">mai eseguita</span>';
    const sum = s.lastSummary || {};
    const cls = s.lastStatus === 'ok' ? 'ok' : s.lastStatus === 'partial' ? 'warn' : 'err';
    const txt = `${sum.applied || 0} applicate · ${sum.unchanged || 0} invariate${sum.failed ? ` · ${sum.failed} errori` : ''}`;
    return `<span class="pill ${cls}" title="${esc((sum.errors || []).join('\n'))}">${esc(fmtDate(s.lastRun))}</span> <span class="small muted">${esc(txt)}</span>`;
  };
  $('#schedBody').innerHTML = S.schedules.map(s => `<tr data-id="${s.id}">
      <td><b>${esc(s.name)}</b><div class="small muted">${esc(describeTarget(s.target))}</div></td>
      <td>${esc(describeCron(s.cron))}<div class="small muted"><code>${esc(s.cron)}</code></div></td>
      <td>${s.enabled ? esc(fmtDate(s.nextRun)) : '<span class="muted">disattivata</span>'}</td>
      <td>${status(s)}</td>
      <td><label class="switch"><input type="checkbox" data-act="toggle" ${s.enabled ? 'checked' : ''}><span></span></label></td>
      <td class="actions-cell"><button class="btn small" data-act="run" ${s.running ? 'disabled' : ''}>▶ Esegui ora</button>
        <button class="btn small" data-act="edit">Modifica</button>
        <button class="btn small danger-outline" data-act="del">✕</button></td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">Nessuna pianificazione per questo template.</td></tr>';
  if (S.schedules.some(s => s.running)) setTimeout(() => { if ($('#tab-templates').classList.contains('active')) loadSchedules(); }, 3000);
}

function cronFromForm() {
  const freq = $('#scFreq').value;
  const [hh, mm] = ($('#scTime').value || '02:00').split(':').map(n => String(Number(n)));
  switch (freq) {
    case 'hourly': return `${Number($('#scMinute').value) || 0} * * * *`;
    case 'daily': return `${mm} ${hh} * * *`;
    case 'weekdays': return `${mm} ${hh} * * 1-5`;
    case 'weekly': return `${mm} ${hh} * * ${$('#scDow').value}`;
    case 'monthly': return `${mm} ${hh} ${$('#scDom').value || 1} * *`;
    default: return $('#scCron').value.trim();
  }
}

function formFromCron(expr) {
  const p = expr.trim().split(/\s+/);
  const num = v => /^\d+$/.test(v);
  let freq = 'custom';
  if (p.length === 5) {
    const [mi, h, dom, mon, dow] = p;
    if (num(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') { freq = 'hourly'; $('#scMinute').value = mi; }
    else if (num(mi) && num(h) && mon === '*') {
      $('#scTime').value = `${h.padStart(2, '0')}:${mi.padStart(2, '0')}`;
      if (dom === '*' && dow === '*') freq = 'daily';
      else if (dom === '*' && dow === '1-5') freq = 'weekdays';
      else if (dom === '*' && /^\d$/.test(dow)) { freq = 'weekly'; $('#scDow').value = String(Number(dow) % 7); }
      else if (num(dom) && dow === '*') { freq = 'monthly'; $('#scDom').value = dom; }
    }
  }
  $('#scFreq').value = freq;
  $('#scCron').value = expr;
}

const updateCronPreview = debounce(async () => {
  const expr = cronFromForm();
  $('#scCron').value = expr;
  const f = $('#scFreq').value;
  $('#scTimeRow').classList.toggle('hidden', f === 'hourly' || f === 'custom');
  $('#scMinuteRow').classList.toggle('hidden', f !== 'hourly');
  $('#scDowRow').classList.toggle('hidden', f !== 'weekly');
  $('#scDomRow').classList.toggle('hidden', f !== 'monthly');
  $('#scCron').readOnly = f !== 'custom';
  try {
    const r = await api('GET', '/api/cron/preview?expr=' + encodeURIComponent(expr));
    $('#scNext').innerHTML = r.ok ? 'Prossime esecuzioni: ' + r.next.map(d => `<span class="pill">${esc(fmtDate(d))}</span>`).join(' ') : `<span class="warn-text">${esc(r.error)}</span>`;
  } catch { /* ignore */ }
}, 250);

function updateTargetForm() {
  const mode = $('input[name=scTarget]:checked').value;
  $('#scFilterRow').classList.toggle('hidden', mode !== 'filter');
  $('#scListInfo').classList.toggle('hidden', mode !== 'list');
}

let editingSchedule = null;

function openScheduleDialog(s) {
  editingSchedule = s || null;
  const dlg = $('#dlgSchedule');
  $('#scTitle').textContent = s ? 'Modifica pianificazione' : 'Nuova pianificazione';
  $('#scName').value = s ? s.name : `Sincronizza “${S.currentTpl.name}”`;
  formFromCron(s ? s.cron : '0 2 * * *');
  const t = s ? s.target : { mode: S.selected.size ? 'list' : 'all', ids: [...S.selected], type: 'all' };
  $$('input[name=scTarget]').forEach(r => { r.checked = r.value === t.mode; });
  $('#scType').value = t.type || 'all';
  $('#scAttr').value = t.attr || '';
  $('#scValue').value = t.value || '';
  dlg.dataset.ids = JSON.stringify(t.mode === 'list' ? t.ids : [...S.selected]);
  $('#scListCount').textContent = JSON.parse(dlg.dataset.ids).length;
  const o = s ? s.options : { refreshUsers: true, onlyChanged: true, autoNew: true, autoReply: false, setText: true, skipMissing: false };
  ['refreshUsers', 'onlyChanged', 'autoNew', 'autoReply', 'setText', 'skipMissing'].forEach(k => { $(`#sc_${k}`).checked = !!o[k]; });
  $('#scEnabled').checked = s ? s.enabled : true;
  updateTargetForm();
  updateCronPreview();
  dlg.showModal();
}

async function saveScheduleDialog() {
  const mode = $('input[name=scTarget]:checked').value;
  const body = {
    templateId: S.currentTpl.id,
    name: $('#scName').value.trim(),
    cron: cronFromForm(),
    target: { mode, ids: mode === 'list' ? JSON.parse($('#dlgSchedule').dataset.ids || '[]') : [], attr: $('#scAttr').value.trim(), value: $('#scValue').value.trim(), type: $('#scType').value },
    options: Object.fromEntries(['refreshUsers', 'onlyChanged', 'autoNew', 'autoReply', 'setText', 'skipMissing'].map(k => [k, $(`#sc_${k}`).checked])),
    enabled: $('#scEnabled').checked,
  };
  try {
    if (editingSchedule) await tapi('PUT', `/schedules/${editingSchedule.id}`, body);
    else await tapi('POST', '/schedules', body);
    $('#dlgSchedule').close();
    toast('Pianificazione salvata', 'ok');
    loadSchedules();
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

/* =========================================================================
   Placeholder personalizzati
   ========================================================================= */
async function loadPlaceholders() {
  try { S.placeholders = (await tapi('GET', '/placeholders')) || []; } catch (e) { toast('Errore lettura placeholder: ' + e.message, 'error'); }
  renderPhTable();
  renderChips();
}

function previewUserFor(selectId) {
  return S.byId.get($(selectId).value) || S.byId.get(S.currentUser) || S.users[0] || null;
}

function renderPhTable() {
  const u = previewUserFor('#phUser');
  $('#phBody').innerHTML = S.placeholders.map((p, i) => `<tr data-i="${i}">
      <td><input data-k="name" value="${esc(p.name)}" placeholder="Telefono"></td>
      <td><input data-k="expression" list="attrNamesList" value="${esc(p.expression)}" placeholder="Phone  oppure  {{City}} ({{StateOrProvince}})"></td>
      <td><input data-k="fallback" value="${esc(p.fallback || '')}" placeholder="(facoltativo)"></td>
      <td class="ex">${u && p.name ? esc(resolveValue(u, p.name)) || '<i>(vuoto)</i>' : ''}</td>
      <td><button class="btn small danger-outline" data-del title="Elimina">✕</button></td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted">Nessun placeholder personalizzato. Premi “+ Aggiungi”.</td></tr>';
}

async function savePlaceholders() {
  const bad = S.placeholders.filter(p => p.name && !/^[\w.\-]+$/.test(p.name));
  if (bad.length) { toast('Nomi non validi (usa solo lettere, numeri, _ . -): ' + bad.map(p => p.name).join(', '), 'error'); return; }
  try {
    S.placeholders = (await tapi('PUT', '/placeholders', { placeholders: S.placeholders.filter(p => p.name) })) || [];
    renderPhTable(); renderChips(); renderAttrTable(); updateUserPreview(); updateTplPreview();
    toast('Placeholder salvati', 'ok');
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

/* =========================================================================
   Storico
   ========================================================================= */
async function loadHistory(reset) {
  if (!S.tenantId) return;
  if (reset) S.historyRows = [];
  const q = new URLSearchParams({ limit: '100' });
  if ($('#hsSearch').value.trim()) q.set('q', $('#hsSearch').value.trim());
  if ($('#hsAction').value) q.set('action', $('#hsAction').value);
  if ($('#hsSource').value) q.set('source', $('#hsSource').value);
  if (!reset && S.historyRows.length) q.set('before', S.historyRows[S.historyRows.length - 1].id);
  try {
    const rows = await tapi('GET', '/history?' + q);
    S.historyRows = S.historyRows.concat(rows);
    $('#hsMore').classList.toggle('hidden', rows.length < 100);
    renderHistory();
  } catch (e) {
    toast('Errore storico: ' + e.message, 'error');
  }
}

function historySummary(r) {
  const d = r.details || {};
  switch (r.action) {
    case 'user.attributes': return (d.fields || []).join(', ');
    case 'users.sync': return d.first ? `${d.total} caselle (prima sincronizzazione)` : `+${d.added || 0} / −${d.removed || 0} / ${d.changed || 0} modificate`;
    case 'schedule.run': return `${d.name || ''}: ${d.applied || 0} applicate, ${d.unchanged || 0} invariate, ${d.failed || 0} errori`;
    case 'template.saved': case 'template.created': case 'template.deleted': return d.name || '';
    case 'tenant.roaming': return d.postponeRoaming ? 'posticipate' : 'attive';
    case 'signature.set': case 'signature.clear': return [d.autoNew ? 'nuovi msg' : '', d.autoReply ? 'risposte' : ''].filter(Boolean).join(', ');
    default: return '';
  }
}

function renderHistory() {
  $('#hsBody').innerHTML = S.historyRows.map(r => `<tr data-id="${r.id}" class="${r.success ? '' : 'failed'}">
      <td class="nowrap">${esc(fmtDate(r.ts))}</td>
      <td>${esc(ACTION_LABELS[r.action] || r.action)}${r.success ? '' : ' <span class="pill err">errore</span>'}</td>
      <td>${esc(r.mailbox || '')}</td>
      <td class="small">${esc(historySummary(r))}${r.error ? `<div class="warn-text">${esc(r.error)}</div>` : ''}</td>
      <td><span class="pill">${esc(SOURCE_LABELS[r.source] || r.source)}</span></td>
      <td class="small">${esc(r.actor || '')}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">Nessun evento.</td></tr>';
}

async function openHistoryEntry(id) {
  let e;
  try { e = await tapi('GET', `/history/${id}`); } catch (err) { toast(err.message, 'error'); return; }
  const dlg = $('#dlgHistory');
  $('#hdTitle').textContent = `${ACTION_LABELS[e.action] || e.action}${e.mailbox ? ' · ' + e.mailbox : ''}`;
  $('#hdMeta').textContent = `${fmtDate(e.ts)} · ${SOURCE_LABELS[e.source] || e.source} · ${e.actor || ''}${e.success ? '' : ' · ERRORE: ' + (e.error || '')}`;
  const body = $('#hdBody');
  const isHtml = /^(signature|template)\./.test(e.action);
  if (isHtml) {
    body.innerHTML = `<div class="split hd-split">
        <div class="pane"><div class="pane-title">Prima</div><iframe sandbox title="Prima"></iframe></div>
        <div class="pane"><div class="pane-title">Dopo</div><iframe sandbox title="Dopo"></iframe></div>
      </div>
      <details><summary>Codice HTML</summary><div class="split code-split"><pre>${esc(e.old_value || '')}</pre><pre>${esc(e.new_value || '')}</pre></div></details>`;
    const frames = body.querySelectorAll('iframe');
    setPreview(frames[0], e.old_value || '<p style="color:#999;font-family:Arial">(vuota)</p>');
    setPreview(frames[1], e.new_value || '<p style="color:#999;font-family:Arial">(vuota)</p>');
  } else if (e.action === 'user.attributes') {
    const keys = Object.keys({ ...(e.old_value || {}), ...(e.new_value || {}) });
    body.innerHTML = `<table class="attrs"><thead><tr><th>Attributo</th><th>Prima</th><th>Dopo</th></tr></thead><tbody>${keys.map(k =>
      `<tr><td class="an">${esc(k)}</td><td>${esc((e.old_value || {})[k] || '')}</td><td>${esc((e.new_value || {})[k] || '')}</td></tr>`).join('')}</tbody></table>`;
  } else {
    const parts = [];
    if (e.details) parts.push(`<h4>Dettagli</h4><pre>${esc(JSON.stringify(e.details, null, 2))}</pre>`);
    if (e.old_value != null) parts.push(`<h4>Prima</h4><pre>${esc(typeof e.old_value === 'string' ? e.old_value : JSON.stringify(e.old_value, null, 2))}</pre>`);
    if (e.new_value != null) parts.push(`<h4>Dopo</h4><pre>${esc(typeof e.new_value === 'string' ? e.new_value : JSON.stringify(e.new_value, null, 2))}</pre>`);
    body.innerHTML = parts.join('') || '<p class="muted">Nessun dettaglio.</p>';
  }
  const canLoad = /^signature\./.test(e.action) && e.mailbox && S.byId.has(e.mailbox);
  $('#hdLoadOld').classList.toggle('hidden', !canLoad || !e.old_value);
  $('#hdLoadNew').classList.toggle('hidden', !canLoad || !e.new_value);
  dlg.dataset.mailbox = e.mailbox || '';
  dlg._entry = e;
  dlg.showModal();
}

async function loadHistoryIntoEditor(which) {
  const dlg = $('#dlgHistory');
  const e = dlg._entry;
  dlg.close();
  showTab('users');
  await selectUser(e.mailbox);
  if (S.currentUser !== e.mailbox) return;
  edUser.set(which === 'old' ? e.old_value : e.new_value);
  pvUser.render(true);
  toast('Versione caricata nell\'editor: premi "Carica sull\'utente" per ripristinarla');
}

/* =========================================================================
   Gestione tenant
   ========================================================================= */
let editingTenantId = null;

function renderTenantList() {
  $('#tnList').innerHTML = S.tenants.map(t => {
    const state = t.demo ? '<span class="pill">demo</span>'
      : !t.configured ? '<span class="pill warn">da configurare</span>'
        : t.lastError ? '<span class="pill err">errore</span>'
          : t.provider === 'local' ? '<span class="pill">manuale</span>' : '<span class="pill ok">configurato</span>';
    return `<li data-id="${t.id}" class="${editingTenantId === t.id ? 'active' : ''}">${providerLogo(t.provider)}
      <div class="u-main"><div class="u-name">${esc(t.name)}</div><div class="u-mail">${esc(provInfo(t.provider).label)} · ${esc(t.organization || '—')} · ${t.mailboxCount} ${t.provider === 'local' ? 'utenti' : 'caselle'}</div></div>${state}</li>`;
  }).join('') || '<li class="muted">Nessun tenant: creane uno.</li>';
}

const ORG_LABEL = {
  m365: ['Dominio del tenant (organization)', 'cliente.onmicrosoft.com'],
  google: ['Dominio principale di Google Workspace', 'cliente.it'],
  local: ['Dominio (facoltativo, solo descrittivo)', 'cliente.it'],
};

function setTenantFormProvider(p) {
  $('#tnDetail').dataset.prov = p;
  $('#tnLogo').src = provInfo(p).logo;
  $('#tnLogo').alt = provInfo(p).label;
  $('#tnOrgLabel').textContent = ORG_LABEL[p][0];
  $('#tnOrg').placeholder = ORG_LABEL[p][1];
}

function renderRolePs() {
  const appId = $('#tnAppId').value.trim() || '<APPLICATION-ID>';
  $('#tnRolePs').textContent = [
    '# Richiede il modulo Microsoft.Graph (Install-Module Microsoft.Graph -Scope CurrentUser)',
    'Connect-MgGraph -Scopes "RoleManagement.ReadWrite.Directory","Application.Read.All"',
    `$sp   = Get-MgServicePrincipal -Filter "appId eq '${appId}'"`,
    '$role = Get-MgRoleManagementDirectoryRoleDefinition -Filter "displayName eq \'Exchange Administrator\'"',
    'New-MgRoleManagementDirectoryRoleAssignment -PrincipalId $sp.Id -RoleDefinitionId $role.Id -DirectoryScopeId "/"',
  ].join('\n');
}

function openTenant(t) {
  editingTenantId = t ? t.id : null;
  renderTenantList();
  $('#tnEmpty').classList.add('hidden');
  $('#tnDetail').classList.remove('hidden');
  $('#tnTitle').textContent = t ? t.name : 'Nuovo tenant';
  $('#tnName').value = t ? t.name : '';
  $('#tnOrg').value = t ? t.organization : '';
  $('#tnAppId').value = t ? t.appId : '';
  $('#tnGwAdmin').value = t ? t.gwAdminEmail : '';
  if (!t) $$('input[name=tnProvider]').forEach(r => { r.checked = r.value === 'm365'; });
  setTenantFormProvider(t ? t.provider : 'm365');
  $('#tnProvCard').classList.toggle('hidden', !!t);
  $('#tnProvLabel').textContent = t ? `${provInfo(t.provider).label}${t.demo ? ' · dimostrativo' : ''}` : 'Scegli la piattaforma';
  $('#tnDemoNote').classList.toggle('hidden', !(t && t.demo));
  $('#tnCertCard').classList.toggle('hidden', !t || t.demo);
  $('#tnGwCard').classList.toggle('hidden', !t || t.demo);
  $('#tnGwFile').value = '';
  $('#tnGwClientId').value = t ? t.gwClientId : '';
  $('#tnGwScopes').value = ((t && t.gwScopes) || GW_SCOPES).join(',');
  $('#tnGwStatus').innerHTML = t && t.hasServiceAccount
    ? `<span class="pill ok">Chiave caricata</span> Account di servizio <code>${esc(t.gwServiceAccount)}</code>`
    : '<span class="pill warn">Nessuna chiave</span> Carica il file JSON della chiave dell\'account di servizio.';
  $('#tnTestCard').classList.toggle('hidden', !t);
  $('#tnDelete').classList.toggle('hidden', !t);
  $('#tnTestResult').textContent = '';
  renderRolePs();
  $('#tnPfx').value = '';
  $('#tnPfxPwd').value = '';
  if (t) {
    $('#tnCertStatus').innerHTML = t.hasCert
      ? `<span class="pill ok">Certificato presente</span> Identificazione digitale (thumbprint) <code>${esc(t.certThumbprint)}</code> · scade il ${esc(fmtDate(t.certExpires))}`
      : '<span class="pill warn">Nessun certificato</span> Generane uno o carica un file PFX.';
    $('#tnCerDownload').classList.toggle('hidden', !t.hasCert);
    $('#tnLastError').textContent = t.lastError ? `Ultimo errore: ${t.lastError}` : '';
  }
}

async function saveTenant() {
  const prov = $('#tnDetail').dataset.prov;
  const body = { name: $('#tnName').value.trim(), organization: $('#tnOrg').value.trim() };
  if (prov === 'm365') body.appId = $('#tnAppId').value.trim();
  if (prov === 'google') body.gwAdminEmail = $('#tnGwAdmin').value.trim();
  if (!editingTenantId) body.provider = prov;
  if (!body.name) { toast('Il nome è obbligatorio', 'error'); return; }
  try {
    const t = editingTenantId ? await api('PUT', `/api/tenants/${editingTenantId}`, body) : await api('POST', '/api/tenants', body);
    toast('Tenant salvato', 'ok');
    const isNew = !editingTenantId;
    editingTenantId = t.id;
    await loadTenants();
    openTenant(S.tenants.find(x => x.id === t.id));
    if (isNew || !S.tenantId) await selectTenant(t.id);
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

async function tenantAction(fn, okMsg) {
  try {
    const t = await fn();
    if (okMsg) toast(okMsg, 'ok');
    await loadTenants();
    openTenant(S.tenants.find(x => x.id === (t && t.id ? t.id : editingTenantId)));
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

/* =========================================================================
   Impostazioni
   ========================================================================= */
async function loadSettings() {
  try {
    const s = await api('GET', '/api/settings');
    const ms = s.microsoft;
    const gg = s.google;
    $('#stMsEnabled').checked = ms.enabled;
    $('#stMsClientId').value = ms.clientId;
    $('#stMsTenant').value = ms.tenantId;
    $('#stMsSecret').value = '';
    $('#stMsSecret').placeholder = ms.hasSecret ? '•••••••• (salvato: lascia vuoto per non cambiarlo)' : 'Client secret';
    $('#stMsRedirect').value = ms.redirectUri;
    $$('#stMsBox input:not([readonly])').forEach(i => { i.disabled = ms.fromEnv; });
    $('#stMsEnv').classList.toggle('hidden', !ms.fromEnv);
    $('#stGgEnabled').checked = gg.enabled;
    $('#stGgClientId').value = gg.clientId;
    $('#stGgDomain').value = gg.hostedDomain;
    $('#stGgSecret').value = '';
    $('#stGgSecret').placeholder = gg.hasSecret ? '•••••••• (salvato: lascia vuoto per non cambiarlo)' : 'Client secret';
    $('#stGgRedirect').value = gg.redirectUri;
    $$('#stGgBox input:not([readonly])').forEach(i => { i.disabled = gg.fromEnv; });
    $('#stGgEnv').classList.toggle('hidden', !gg.fromEnv);
    $('#stEmails').value = (s.allowedEmails || []).join('\n');
    $('#stDomains').value = (s.allowedDomains || []).join('\n');
    $('#stEmails').disabled = $('#stDomains').disabled = s.allowFromEnv;
    $('#stLocal').checked = s.localLogin;
    $('#stLocal').disabled = s.localFromEnv;
    $('#stPwdCard').classList.toggle('hidden', s.adminPasswordFromEnv);
  } catch (e) {
    toast('Errore impostazioni: ' + e.message, 'error');
  }
  loadAppUsers();
  loadSystemLog();
  renderUpdateCard();
}

async function saveSettings() {
  const lines = v => v.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean);
  const body = {
    microsoft: { enabled: $('#stMsEnabled').checked, clientId: $('#stMsClientId').value.trim(), tenantId: $('#stMsTenant').value.trim(), clientSecret: $('#stMsSecret').value },
    google: { enabled: $('#stGgEnabled').checked, clientId: $('#stGgClientId').value.trim(), hostedDomain: $('#stGgDomain').value.trim(), clientSecret: $('#stGgSecret').value },
    allowedEmails: lines($('#stEmails').value),
    allowedDomains: lines($('#stDomains').value),
    localLogin: $('#stLocal').checked,
  };
  try {
    await api('PUT', '/api/settings/auth', body);
    toast('Impostazioni di accesso salvate', 'ok');
    loadSettings();
  } catch (e) {
    toast('Errore: ' + e.message, 'error');
  }
}

async function loadAppUsers() {
  try {
    const list = await api('GET', '/api/app-users');
    $('#stUsers').innerHTML = list.map(u => `<tr data-id="${u.id}"><td>${esc(u.email)}</td><td>${esc(u.name || '')}</td><td>${esc(u.provider || '')}</td>
      <td>${esc(fmtDate(u.last_login))}</td><td><label class="switch"><input type="checkbox" ${u.disabled ? '' : 'checked'}><span></span></label></td></tr>`).join('') ||
      '<tr><td colspan="5" class="muted">Nessun utente ha ancora effettuato l\'accesso tramite OAuth.</td></tr>';
  } catch { /* ignore */ }
}

async function loadSystemLog() {
  try {
    const rows = await api('GET', '/api/system-log');
    $('#stLog').innerHTML = rows.map(r => `<tr class="${r.success ? '' : 'failed'}"><td class="nowrap">${esc(fmtDate(r.ts))}</td><td>${esc(ACTION_LABELS[r.action] || r.action)}</td>
      <td class="small">${esc(r.actor || '')}</td><td class="small">${esc(r.details ? Object.entries(r.details).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') : '')}</td></tr>`).join('') ||
      '<tr><td colspan="4" class="muted">Nessun evento.</td></tr>';
  } catch { /* ignore */ }
}

/* =========================================================================
   Aggiornamenti
   ========================================================================= */
async function checkUpdates(force = false, interactive = false) {
  try {
    const u = await api('GET', '/api/update/check' + (force ? '?force=1' : ''));
    S.update = u;
    const has = u.enabled && u.updates.length > 0;
    $('#updateBadge').classList.toggle('hidden', !has);
    if (has) $('#updateBadge').textContent = `⬆ ${u.latest} disponibile`;
    renderUpdateCard();
    if (has) {
      let seen = null;
      try { seen = sessionStorage.getItem('msm-update-seen'); } catch { /* ignore */ }
      if (interactive || seen !== u.latest) {
        try { sessionStorage.setItem('msm-update-seen', u.latest); } catch { /* ignore */ }
        openUpdateDialog();
      }
    } else if (interactive) {
      toast(u.enabled ? 'Nessun aggiornamento disponibile' : 'Controllo aggiornamenti disattivato (UPDATE_CHECK=false)', 'ok');
    }
  } catch (e) {
    if (interactive) toast('Controllo aggiornamenti non riuscito: ' + e.message, 'error');
    renderUpdateCard(e.message);
  }
}

function renderUpdateCard(error) {
  const u = S.update;
  $('#stVersion').textContent = S.me ? S.me.version : '';
  if (error) { $('#stUpdateInfo').innerHTML = `<span class="warn-text">${esc(error)}</span>`; return; }
  if (!u) { $('#stUpdateInfo').textContent = ''; return; }
  if (!u.enabled) { $('#stUpdateInfo').textContent = 'Controllo degli aggiornamenti disattivato.'; return; }
  $('#stUpdateInfo').innerHTML = u.updates.length
    ? `<b>${u.updates.length} aggiornamenti disponibili</b> (ultimo: ${esc(u.latest)}) · <button class="link" id="stShowUpdate">Mostra changelog</button>`
    : `Nessun aggiornamento disponibile · ultimo controllo ${esc(fmtDate(u.checkedAt))}`;
}

function openUpdateDialog() {
  const u = S.update;
  if (!u || !u.updates.length) return;
  $('#upTitle').textContent = `Aggiornamento disponibile: ${u.latest}`;
  $('#upCurrent').textContent = `Versione installata: ${u.current}`;
  $('#upLog').innerHTML = u.updates.map(r => `<div class="release"><h3>${esc(r.name)} <span class="muted small">${esc(fmtDate(r.publishedAt))}</span></h3>${miniMarkdown(r.body)}</div>`).join('');
  $('#upApply').classList.toggle('hidden', !u.canApply);
  $('#upApply').textContent = `Aggiorna ora a ${u.latest}`;
  $('#upManual').classList.toggle('hidden', !!u.canApply);
  $('#dlgUpdate').showModal();
}

async function applyUpdate() {
  const u = S.update;
  if (!confirm(`Installare la versione ${u.latest}? L'applicazione verrà riavviata.`)) return;
  $('#dlgUpdate').close();
  busy(true, `Installazione di ${u.latest} in corso…`);
  try {
    await api('POST', '/api/update/apply', { tag: u.latest });
  } catch (e) {
    busy(false);
    toast('Aggiornamento non riuscito: ' + e.message, 'error');
    return;
  }
  busy(true, 'Riavvio dell\'applicazione…');
  const started = Date.now();
  const poll = async () => {
    try {
      const r = await fetch('/healthz', { cache: 'no-store' });
      const j = await r.json();
      if (j.version && j.version !== S.me.version) { location.reload(); return; }
    } catch { /* server in riavvio */ }
    if (Date.now() - started > 180000) { busy(false); toast('Il riavvio richiede più del previsto: ricarica la pagina tra poco', 'error'); return; }
    setTimeout(poll, 2000);
  };
  setTimeout(poll, 3000);
}

/* =========================================================================
   Navigazione ed eventi
   ========================================================================= */
function showTab(name) {
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + name));
  if (name === 'users') edUser.refresh();
  if (name === 'templates') { edTpl.refresh(); updateCounts(); if (S.currentTpl) { pvTpl.render(true); loadSchedules(); } }
  if (name === 'overview') renderOverview();
  if (name === 'placeholders') renderPhTable();
  if (name === 'history') loadHistory(true);
  if (name === 'tenants') renderTenantList();
  if (name === 'settings') loadSettings();
}

function bindEvents() {
  $$('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#tenantSelect').addEventListener('change', e => {
    const v = e.target.value;
    if (v === '__new__') {
      e.target.value = S.tenantId ? String(S.tenantId) : '';
      showTab('tenants');
      openTenant(null);
      $('#tnName').focus();
      return;
    }
    if (v) selectTenant(v);
  });
  $('#btnLogout').addEventListener('click', async () => { await fetch('/auth/logout', { method: 'POST' }); location.href = '/login'; });
  $('#goTenants').addEventListener('click', () => { showTab('tenants'); openTenant(null); });
  $('#updateBadge').addEventListener('click', openUpdateDialog);
  $('#upApply').addEventListener('click', applyUpdate);
  $('#upClose').addEventListener('click', () => $('#dlgUpdate').close());

  // Roaming
  const setRoaming = async postpone => {
    const msg = postpone
      ? 'Posticipare le roaming signatures su TUTTO il tenant (PostponeRoamingSignaturesUntilLater = $true)?\n\n• Outlook sul web e il nuovo Outlook torneranno alla firma "classica", gestibile da questo strumento.\n• Le firme create dagli utenti con le roaming signatures non verranno più proposte da quei client: se vuoi conservarle, copiale prima.\n• La modifica può richiedere un po\' di tempo per propagarsi.'
      : 'Riattivare le roaming signatures su tutto il tenant?\n\nLe firme impostate da questo strumento non saranno più usate da Outlook sul web e dal nuovo Outlook.';
    if (!confirm(msg)) return;
    try {
      await tapi('POST', '/orgconfig', { postponeRoaming: postpone });
      toast(postpone ? 'Roaming signatures posticipate' : 'Roaming signatures riattivate', 'ok');
      loadOrgConfig();
    } catch (e) { toast('Errore: ' + e.message, 'error'); }
  };
  $('#btnPostpone').addEventListener('click', () => setRoaming(true));
  $('#roamingBadge').addEventListener('click', () => setRoaming(!!S.roaming));

  // Lista utenti
  const rerender = debounce(renderUserList, 150);
  ['#userSearch', '#attrFilterValue'].forEach(s => $(s).addEventListener('input', rerender));
  ['#sigFilter', '#typeFilter', '#statusFilter', '#attrFilterName'].forEach(s => $(s).addEventListener('change', renderUserList));
  $('#btnDisableSel').addEventListener('click', () => setUsersDisabled([...S.selected].filter(id => S.byId.get(id) && !S.byId.get(id).disabled), true));
  $('#btnEnableSel').addEventListener('click', () => setUsersDisabled([...S.selected].filter(id => S.byId.get(id) && S.byId.get(id).disabled), false));
  $('#udToggleDisabled').addEventListener('click', () => {
    const u = S.byId.get(S.currentUser);
    if (u) setUsersDisabled([u.id], !u.disabled);
  });
  $('#userList').addEventListener('click', e => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    if (e.target.matches('input[type=checkbox]')) {
      if (e.target.checked) S.selected.add(li.dataset.id); else S.selected.delete(li.dataset.id);
      updateCounts();
      return;
    }
    selectUser(li.dataset.id);
  });
  $('#btnSelectVisible').addEventListener('click', () => { S.visible.forEach(u => S.selected.add(u.id)); renderUserList(); });
  $('#btnClearSel').addEventListener('click', () => { S.selected.clear(); renderUserList(); });
  $('#btnReloadUsers').addEventListener('click', () => loadUsers(true));
  $('#btnNewUser').addEventListener('click', () => openLocalUserDialog(null));
  $('#btnImportUsers').addEventListener('click', () => $('#usersCsvFile').click());
  $('#usersCsvFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importUsersCsv(f); });
  $('#btnCsvSample').addEventListener('click', downloadCsvSample);
  $('#udEditUser').addEventListener('click', () => { const u = S.byId.get(S.currentUser); if (u) openLocalUserDialog(u); });
  $('#udDeleteUser').addEventListener('click', deleteLocalUser);
  $('#luAddAttr').addEventListener('click', () => {
    $('#luAttrs').insertAdjacentHTML('beforeend', luRow());
    const keys = $$('#luAttrs [data-k=key]');
    keys[keys.length - 1].focus();
  });
  $('#luAttrs').addEventListener('click', e => { if (e.target.matches('[data-del]')) e.target.closest('tr').remove(); });
  $('#luSave').addEventListener('click', saveLocalUserDialog);
  $('#luCancel').addEventListener('click', () => $('#dlgLocalUser').close());
  $('#btnScan').addEventListener('click', e => scanSignatures(S.scanning ? [] : filteredUsers(), '#scanProgress', e.currentTarget));

  // Dettaglio utente
  $('#udSave').addEventListener('click', () => saveUserSignature(false));
  $('#udClear').addEventListener('click', () => saveUserSignature(true));
  $('#udReload').addEventListener('click', async () => {
    if (isUserDirty() && !confirm('Abbandonare le modifiche e rileggere la firma dalla casella?')) return;
    const id = S.currentUser;
    try { const s = await loadSignature(id); if (S.currentUser === id) applySigToEditor(s); } catch (e) { toast('Errore: ' + e.message, 'error'); }
  });
  $('#udDownload').addEventListener('click', () => {
    const u = S.byId.get(S.currentUser);
    if (!u) return;
    pvUser.syncNow();
    downloadHtml(renderTpl(edUser.get(), u).html, `firma-${u.id}.html`, `Firma ${u.displayName}`);
  });
  $('#udTemplate').addEventListener('change', e => {
    const t = S.templates.find(x => String(x.id) === e.target.value);
    e.target.value = '';
    if (!t) return;
    if (edUser.get().trim() && !confirm(`Sostituire il contenuto dell'editor con il template "${t.name}"?`)) return;
    edUser.set(t.html);
    pvUser.render(true);
  });
  $('#udVersions').addEventListener('change', async e => {
    const id = e.target.value;
    e.target.value = '';
    if (!id) return;
    try {
      const h = await tapi('GET', `/history/${id}`);
      edUser.set(h.new_value || '');
      pvUser.render(true);
      toast('Versione caricata nell\'editor: premi "Carica sull\'utente" per ripristinarla');
    } catch (err) { toast('Errore: ' + err.message, 'error'); }
  });
  $('#attrSearch').addEventListener('input', debounce(renderAttrTable, 150));
  $('#attrTable').addEventListener('click', e => {
    const td = e.target.closest('td[data-ph]');
    if (td) pvUser.insertPlaceholder(`{{${td.dataset.ph}}}`);
  });

  // Panoramica
  $('#ovScan').addEventListener('click', e => scanSignatures(S.scanning ? [] : enabledUsers(), '#ovProgress', e.currentTarget));
  $('#ovShowEmpty').addEventListener('change', renderOverview);
  $('#ovSearch').addEventListener('input', debounce(renderOverview, 200));
  $('#ovGrid').addEventListener('click', e => {
    if (!e.target.matches('[data-edit]')) return;
    const id = e.target.closest('.sigrow').dataset.id;
    showTab('users');
    selectUser(id);
  });

  // Template
  $('#tplNew').addEventListener('click', () => {
    if (!S.tenantId) { toast('Seleziona prima un tenant', 'error'); return; }
    openTemplate({ id: null, name: 'Nuovo template', html: '<p><b>{{NomeCompleto}}</b><br>{{Ruolo}}</p>' });
  });
  $('#tplImport').addEventListener('click', () => $('#tplImportFile').click());
  $('#tplImportFile').addEventListener('change', e => { importTemplates([...e.target.files]); e.target.value = ''; });
  $('#tplList').addEventListener('click', e => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const t = S.templates.find(x => String(x.id) === li.dataset.id);
    if (t) openTemplate(t);
  });
  $('#tplSave').addEventListener('click', saveTemplate);
  $('#tplDel').addEventListener('click', deleteTemplate);
  $('#tplDup').addEventListener('click', () => {
    pvTpl.syncNow();
    const html = edTpl.get();
    const name = $('#tplName').value + ' (copia)';
    S.tplOriginal = html;
    S.currentTpl = { ...S.currentTpl, name: $('#tplName').value };
    openTemplate({ id: null, name, html });
  });
  $('#tplUserSearch').addEventListener('change', e => {
    const val = e.target.value.trim().toLowerCase();
    if (!val) { showTplUser(); return; }
    const u = S.users.find(x => userLabel(x).toLowerCase() === val) ||
      S.users.find(x => x.id.toLowerCase() === val || x.displayName.toLowerCase() === val) ||
      S.users.find(x => userLabel(x).toLowerCase().includes(val));
    if (u) setTplUser(u.id); else { toast('Utente non trovato', 'error'); showTplUser(); }
  });
  $('#tplUserSearch').addEventListener('focus', e => e.target.select());
  $('#tplPrevU').addEventListener('click', () => stepTplUser(-1));
  $('#tplNextU').addEventListener('click', () => stepTplUser(1));
  $('#tplDownload').addEventListener('change', e => {
    const mode = e.target.value;
    e.target.value = '';
    if (!mode || !S.currentTpl) return;
    pvTpl.syncNow();
    const name = $('#tplName').value.trim() || 'template';
    if (mode === 'raw') downloadHtml(edTpl.get(), `template-${name}.html`, name);
    else if (mode === 'json') downloadFile(JSON.stringify({ name, html: edTpl.get() }, null, 2), `template-${name}.json`, 'application/json');
    else {
      const u = tplUser();
      if (!u) { toast('Seleziona un utente per l\'anteprima', 'error'); return; }
      downloadHtml(renderTpl(edTpl.get(), u).html, `firma-${u.id}.html`, `Firma ${u.displayName}`);
    }
  });
  $('#chipSearch').addEventListener('input', debounce(renderChips, 150));
  $('#chips').addEventListener('click', e => {
    const c = e.target.closest('[data-ph]');
    if (!c) return;
    const n = c.dataset.ph;
    pvTpl.insertPlaceholder(e.shiftKey ? `{{#${n}}}{{${n}}}{{/${n}}}` : `{{${n}}}`);
  });
  $('#bkCheck').addEventListener('click', bulkCheck);
  $('#bkRun').addEventListener('click', bulkRun);
  $('#bkStop').addEventListener('click', () => { S.stopBulk = true; });

  // Pianificazioni
  $('#schedNew').addEventListener('click', () => openScheduleDialog(null));
  $('#schedBody').addEventListener('click', async e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const s = S.schedules.find(x => String(x.id) === b.closest('tr').dataset.id);
    if (!s) return;
    if (b.dataset.act === 'edit') openScheduleDialog(s);
    else if (b.dataset.act === 'del') {
      if (!confirm(`Eliminare la pianificazione "${s.name}"?`)) return;
      try { await tapi('DELETE', `/schedules/${s.id}`); loadSchedules(); } catch (err) { toast(err.message, 'error'); }
    } else if (b.dataset.act === 'run') {
      if (!confirm(`Eseguire ora "${s.name}"?`)) return;
      try { await tapi('POST', `/schedules/${s.id}/run`); toast('Esecuzione avviata'); setTimeout(loadSchedules, 800); } catch (err) { toast(err.message, 'error'); }
    }
  });
  $('#schedBody').addEventListener('change', async e => {
    if (e.target.dataset.act !== 'toggle') return;
    const s = S.schedules.find(x => String(x.id) === e.target.closest('tr').dataset.id);
    try { await tapi('PUT', `/schedules/${s.id}`, { ...s, enabled: e.target.checked }); loadSchedules(); } catch (err) { toast(err.message, 'error'); loadSchedules(); }
  });
  ['#scFreq', '#scTime', '#scDow', '#scDom', '#scMinute'].forEach(s => $(s).addEventListener('change', updateCronPreview));
  $('#scCron').addEventListener('input', updateCronPreview);
  $$('input[name=scTarget]').forEach(r => r.addEventListener('change', updateTargetForm));
  $('#scUseSelection').addEventListener('click', () => {
    $('#dlgSchedule').dataset.ids = JSON.stringify([...S.selected]);
    $('#scListCount').textContent = S.selected.size;
  });
  $('#scSave').addEventListener('click', saveScheduleDialog);
  $('#scCancel').addEventListener('click', () => $('#dlgSchedule').close());

  // Placeholder
  $('#phAdd').addEventListener('click', () => {
    S.placeholders.push({ name: '', expression: '', fallback: '' });
    renderPhTable();
    const inputs = $$('#phBody input[data-k=name]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('#phSave').addEventListener('click', savePlaceholders);
  $('#phUser').addEventListener('change', renderPhTable);
  $('#phBody').addEventListener('input', e => {
    const tr = e.target.closest('tr[data-i]');
    if (!tr || !e.target.dataset.k) return;
    const p = S.placeholders[Number(tr.dataset.i)];
    p[e.target.dataset.k] = e.target.value;
    const u = previewUserFor('#phUser');
    tr.querySelector('.ex').innerHTML = u && p.name ? esc(resolveValue(u, p.name)) || '<i>(vuoto)</i>' : '';
  });
  $('#phBody').addEventListener('click', e => {
    if (!e.target.matches('[data-del]')) return;
    S.placeholders.splice(Number(e.target.closest('tr').dataset.i), 1);
    renderPhTable();
  });

  // Storico
  $('#hsSearch').addEventListener('input', debounce(() => loadHistory(true), 300));
  ['#hsAction', '#hsSource'].forEach(s => $(s).addEventListener('change', () => loadHistory(true)));
  $('#hsMore').addEventListener('click', () => loadHistory(false));
  $('#hsBody').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) openHistoryEntry(tr.dataset.id); });
  $('#hdClose').addEventListener('click', () => $('#dlgHistory').close());
  $('#hdLoadOld').addEventListener('click', () => loadHistoryIntoEditor('old'));
  $('#hdLoadNew').addEventListener('click', () => loadHistoryIntoEditor('new'));

  // Tenant
  $('#tnNew').addEventListener('click', () => openTenant(null));
  $('#tnList').addEventListener('click', e => {
    const li = e.target.closest('li[data-id]');
    if (li) openTenant(S.tenants.find(t => String(t.id) === li.dataset.id));
  });
  $('#tnSave').addEventListener('click', saveTenant);
  $$('input[name=tnProvider]').forEach(r => r.addEventListener('change', () => { if (!editingTenantId) setTenantFormProvider(r.value); }));
  $('#tnGwUpload').addEventListener('click', async () => {
    const file = $('#tnGwFile').files[0];
    if (!file) { toast('Seleziona il file JSON della chiave', 'error'); return; }
    const json = await file.text();
    tenantAction(() => api('POST', `/api/tenants/${editingTenantId}/google/service-account`, { json }),
      'Chiave caricata: autorizza il Client ID nella delega a livello di dominio e poi verifica la connessione');
  });
  $('#tnAppId').addEventListener('input', renderRolePs);
  $('#tnDelete').addEventListener('click', async () => {
    const t = S.tenants.find(x => x.id === editingTenantId);
    if (!t) return;
    const typed = prompt(`Eliminare il tenant "${t.name}" con template, placeholder, pianificazioni e storico?\nScrivi il nome del tenant per confermare:`);
    if (typed !== t.name) { if (typed !== null) toast('Nome non corrispondente', 'error'); return; }
    try {
      await api('DELETE', `/api/tenants/${t.id}`);
      editingTenantId = null;
      if (S.tenantId === t.id) S.tenantId = null;
      $('#tnDetail').classList.add('hidden');
      $('#tnEmpty').classList.remove('hidden');
      await loadTenants();
      toast('Tenant eliminato');
    } catch (e) { toast('Errore: ' + e.message, 'error'); }
  });
  $('#tnGenCert').addEventListener('click', () => {
    const t = S.tenants.find(x => x.id === editingTenantId);
    if (t.hasCert && !confirm('Sostituire il certificato attuale? Dovrai caricare il nuovo .cer nella registrazione dell\'app in Entra ID.')) return;
    tenantAction(() => api('POST', `/api/tenants/${editingTenantId}/certificate/generate`, {}), 'Certificato generato: scarica il .cer e caricalo nella registrazione dell\'app');
  });
  $('#tnCerDownload').addEventListener('click', () => { location.href = `/api/tenants/${editingTenantId}/certificate.cer`; });
  $('#tnUpload').addEventListener('click', async () => {
    const file = $('#tnPfx').files[0];
    if (!file) { toast('Seleziona un file .pfx', 'error'); return; }
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    tenantAction(() => api('POST', `/api/tenants/${editingTenantId}/certificate/upload`, { pfx: btoa(bin), password: $('#tnPfxPwd').value }), 'Certificato caricato');
  });
  $('#tnTest').addEventListener('click', async () => {
    $('#tnTestResult').innerHTML = '<span class="muted">Connessione in corso… (la prima volta può richiedere fino a un minuto)</span>';
    try {
      const r = await api('POST', `/api/tenants/${editingTenantId}/test`, {});
      const tt = S.tenants.find(x => x.id === editingTenantId);
      const extra = tt && tt.provider === 'google'
        ? (r.gmail === false ? ` · <span class="warn-text">directory raggiungibile, ma Gmail non accessibile per l'amministratore: ${esc(r.warning || '')}</span>` : ' · directory e Gmail raggiungibili')
        : ` · roaming signatures ${r.postponeRoaming ? 'posticipate' : 'attive'}`;
      $('#tnTestResult').innerHTML = r.ok
        ? `<span class="pill ok">Connessione riuscita</span> ${esc(r.organization)}${extra} · ${(r.ms / 1000).toFixed(1)} s`
        : `<span class="pill err">Connessione non riuscita</span> <span class="warn-text">${esc(r.error)}</span>`;
      await loadTenants();
      if (r.ok && editingTenantId === S.tenantId) loadOrgConfig();
    } catch (e) {
      $('#tnTestResult').innerHTML = `<span class="warn-text">${esc(e.message)}</span>`;
    }
  });

  // Impostazioni
  $('#stSave').addEventListener('click', saveSettings);
  $('#stPwdSave').addEventListener('click', async () => {
    const a = $('#stPwd1').value;
    if (a !== $('#stPwd2').value) { toast('Le password non coincidono', 'error'); return; }
    try { await api('POST', '/api/settings/password', { password: a }); toast('Password aggiornata', 'ok'); $('#stPwd1').value = ''; $('#stPwd2').value = ''; } catch (e) { toast(e.message, 'error'); }
  });
  $('#stUsers').addEventListener('change', async e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    try { await api('PUT', `/api/app-users/${tr.dataset.id}`, { disabled: !e.target.checked }); loadAppUsers(); } catch (err) { toast(err.message, 'error'); }
  });
  $('#stCheckUpdate').addEventListener('click', () => checkUpdates(true, true));
  document.addEventListener('click', e => { if (e.target.id === 'stShowUpdate') openUpdateDialog(); });
  $$('[data-copy]').forEach(b => b.addEventListener('click', () => {
    const input = $(b.dataset.copy);
    navigator.clipboard?.writeText(input.value).then(() => toast('Copiato'), () => { input.select(); });
  }));

  window.addEventListener('beforeunload', e => {
    if (isUserDirty() || tplDirty() || S.bulkRunning) { e.preventDefault(); e.returnValue = ''; }
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  edUser = makeEditor($('#udEditor'), () => { updateUserPreview(); updateUserRemote(); });
  edTpl = makeEditor($('#tplEditor'), () => { updateTplPreview(); updateTplRemote(); });
  pvUser = makePreview({
    iframe: $('#udPreview'), editor: edUser, toggleBtn: $('#udVisual'), labelEl: $('#udPvLabel'), infoEl: $('#udMissing'),
    enabled: () => !!S.currentUser, placeholderNames,
    renderFn: src => { const u = S.byId.get(S.currentUser); return { ...renderTpl(src, u), user: u }; },
  });
  pvTpl = makePreview({
    iframe: $('#tplPreview'), editor: edTpl, toggleBtn: $('#tplVisual'), labelEl: $('#tplPvLabel'), infoEl: $('#tplMissing'),
    enabled: () => !!S.currentTpl, placeholderNames, userInLabel: true,
    renderFn: src => { const u = tplUser(); return { ...renderTpl(src, u), user: u }; },
  });
  bindEvents();
  renderUserList();
  renderChips();
  try {
    S.me = await api('GET', '/api/me');
  } catch {
    return;
  }
  $('#appVersion').textContent = 'v' + S.me.version;
  $('#userBadge').textContent = S.me.name || S.me.email;
  $('#userBadge').title = `${S.me.email} (${S.me.provider})`;
  $('#demoBanner').classList.toggle('hidden', !S.me.demo);
  await loadTenants();
  if (!S.tenants.length) { showTab('tenants'); openTenant(null); }
  checkUpdates(false, false);
});
