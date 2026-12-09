'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Engine = require('../../app/public/engine.js');

const user = { attributes: { DisplayName: 'Alex <Demo>', Title: 'Manager', City: 'Milano', PostalCode: '20100', MobilePhone: '' } };
const ph = [
  { name: 'Ruolo', expression: 'Title', fallback: '' },
  { name: 'Indirizzo', expression: '{{StreetAddress}}, {{PostalCode}} {{City}}', fallback: '' },
  { name: 'Cell', expression: 'MobilePhone', fallback: 'n/d' },
];

test('sostituisce attributi con escape HTML', () => {
  assert.strictEqual(Engine.render('{{DisplayName}}', user, ph).html, 'Alex &lt;Demo&gt;');
});

test('attributi case-insensitive e placeholder personalizzati', () => {
  assert.strictEqual(Engine.render('{{title}} / {{Ruolo}}', user, ph).html, 'Manager / Manager');
});

test('espressioni composte rimuovono i separatori in eccesso', () => {
  assert.strictEqual(Engine.render('{{Indirizzo}}', user, ph).html, '20100 Milano');
});

test('valore di riserva del placeholder e inline', () => {
  assert.strictEqual(Engine.render('{{Cell}}', user, ph).html, 'n/d');
  assert.strictEqual(Engine.render('{{Fax|nessuno}}', user, ph).html, 'nessuno');
});

test('blocchi condizionali e segnalazione dei mancanti', () => {
  const r = Engine.render('{{#Title}}T:{{Title}}{{/Title}}{{#Fax}}F{{/Fax}}{{^Fax}}noFax{{/Fax}} {{Department}}', user, ph);
  assert.strictEqual(r.html, 'T:ManagernoFax ');
  assert.deepStrictEqual(r.missing, ['Department']);
});

test('htmlToText', () => {
  const t = Engine.htmlToText('<table><tr><td><b>Alex</b><br>Manager &amp; Co.</td><td>T. 123</td></tr></table><p>Via&nbsp;Roma</p>');
  assert.strictEqual(t, 'Alex\nManager & Co. T. 123\n\nVia Roma');
});
