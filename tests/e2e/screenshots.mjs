// Genera gli screenshot della documentazione contro un container avviato con DEMO=true.
// Uso: BASE=http://localhost:8080 PASSWORD=... node screenshots.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:8080';
const PASSWORD = process.env.PASSWORD;
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'it-IT', timezoneId: 'Europe/Rome' });
page.on('dialog', d => d.accept());
page.on('pageerror', e => { console.error('Errore JS nella pagina:', e.message); process.exitCode = 1; });

const shot = async (name, wait = 700) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `${OUT}${name}.png` });
  console.log('screenshot', name);
};
const closeUpdateDialog = async () => {
  if (await page.locator('#dlgUpdate[open]').count()) await page.click('#upClose');
};
const tab = async name => { await page.click(`.tabs button[data-tab=${name}]`); await page.waitForTimeout(400); };

// ---- login
await page.goto(`${BASE}/login`);
await page.waitForSelector('#localForm:not(.hidden)');
await shot('01-login');
await page.fill('#lgPwd', PASSWORD);
await page.click('#localForm button[type=submit]');
await page.waitForSelector('#userList li[data-id]');
await closeUpdateDialog();

// menu dei tenant: stato roaming e voce "Aggiungi tenant"
await page.waitForFunction(() => [...document.querySelectorAll('#tenantSelect option')].some(o => o.textContent.includes('roaming posticipate')));
const opts = await page.locator('#tenantSelect option').allTextContents();
if (!opts.some(o => o.includes('Aggiungi tenant'))) throw new Error('Voce "Aggiungi tenant" mancante nel menu dei tenant');
// gli utenti disabilitati non compaiono nella lista predefinita
if (await page.locator('#userList li.disabled').count()) throw new Error('Utenti disabilitati visibili con il filtro "Abilitati"');

// ---- utenti: editor HTML + anteprima + attributi
await page.click('#userList li[data-id] >> nth=0');
await page.waitForSelector('#userDetail:not(.hidden)');
await page.click('#userList li[data-id] >> nth=2 >> input[type=checkbox]');
await page.click('#userList li[data-id] >> nth=3 >> input[type=checkbox]');
await shot('02-utenti', 1200);

// ---- editor visuale con barra di formattazione e pannello link
await page.click('#udVisual');
await page.waitForTimeout(900);
await page.frameLocator('#udPreview').locator('a').first().click();
await page.waitForSelector('#tab-users .props:not(.hidden)');
await shot('03-editor-visuale');
await page.click('#tab-users .props [data-x]');
await page.click('#tab-users [data-t=grid]');
await page.frameLocator('#udPreview').locator('td').first().click();
await page.click('#tab-users .rt-bar [data-t=table]');
await shot('04-editor-tabelle');
await page.click('#tab-users .props [data-x]');
await page.click('#udVisual');

// ---- panoramica (formato esteso, solo utenti abilitati)
await tab('overview');
await page.waitForSelector('#ovGrid .sigrow');
if (await page.locator('#ovGrid .sigrow[data-id^="pradeep."]').count()) throw new Error('Utente disabilitato presente in panoramica');
await shot('05-panoramica', 1500);

// ---- utenti disabilitati
await tab('users');
await page.selectOption('#statusFilter', 'disabled');
await page.click('#userList li[data-id] >> nth=0');
await page.waitForSelector('#udDisabledNote:not(.hidden)');
await shot('15-utente-disabilitato', 1000);
await page.selectOption('#statusFilter', 'enabled');

// ---- template con anteprima su utente reale e invio massivo
await tab('templates');
await page.click('#tplList li[data-id] >> nth=0');
await page.waitForSelector('#tplDetail:not(.hidden)');
await page.click('#tplNextU');
await shot('06-template', 1200);
await page.locator('#schedBody').scrollIntoViewIfNeeded();
await shot('07-pianificazioni');
await page.click('#schedBody [data-act=edit] >> nth=0');
await page.waitForSelector('#dlgSchedule[open]');
await shot('08-pianificazione-modifica');
await page.click('#scCancel');

// ---- contenuti remoti del template (immagini, link, domini)
await page.click('#tplList li[data-id] >> nth=1');
await page.waitForSelector('#tplRemote table');
await page.locator('#tplRemoteCard').scrollIntoViewIfNeeded();
await shot('17-contenuti-remoti', 1500);
if (!(await page.locator('#tplRemoteSummary').textContent()).includes('3 immagini')) throw new Error('Contenuti remoti: attese 3 immagini');

// ---- placeholder
await tab('placeholders');
await shot('09-placeholder');

// ---- storico
await tab('history');
await page.waitForSelector('#hsBody tr[data-id]');
await shot('10-storico');
await page.locator('#hsBody tr[data-id]', { hasText: 'Firma impostata' }).first().click();
await page.waitForSelector('#dlgHistory[open]');
await shot('11-storico-dettaglio', 1200);
await page.click('#hdClose');
await page.locator('#hsBody tr[data-id]', { hasText: 'Attributi utente modificati' }).first().click();
await page.waitForSelector('#dlgHistory[open]');
await shot('12-storico-attributi');
await page.click('#hdClose');

// ---- tenant: scelta della piattaforma e loghi
await tab('tenants');
if ((await page.locator('#tnList li .prov-logo').count()) < 3) throw new Error('Loghi delle piattaforme mancanti nella lista dei tenant');
await page.click('#tnNew');
await shot('13-tenant');
await page.locator('#tnDetail .tn-m365 .step').nth(3).scrollIntoViewIfNeeded();
await shot('16-tenant-guida-ruolo');
await page.click('label.prov-opt:has(input[value=google])');
await page.waitForSelector('#tnDetail[data-prov=google]');
await page.locator('#tnDetail .tn-google.guide').scrollIntoViewIfNeeded();
await shot('18-tenant-google');

// ---- tenant locale: utenti creati a mano
await page.selectOption('#tenantSelect', await page.locator('#tenantSelect option', { hasText: /·\s+Locale$/ }).first().getAttribute('value'));
await page.waitForFunction(() => document.body.dataset.provider === 'local');
await tab('users');
await page.waitForSelector('#userList li[data-id]');
if (await page.locator('#btnReloadUsers').isVisible()) throw new Error('Tenant locale: il pulsante di sincronizzazione non deve comparire');
await page.click('#userList li[data-id] >> nth=0');
await page.waitForSelector('#userDetail:not(.hidden)');
await shot('19-tenant-locale', 1000);
await page.click('#udEditUser');
await page.waitForSelector('#dlgLocalUser[open]');
await shot('20-utente-locale');
await page.click('#luCancel');
await tab('tenants');

// ---- impostazioni
await tab('settings');
await shot('14-impostazioni', 1000);

await browser.close();
