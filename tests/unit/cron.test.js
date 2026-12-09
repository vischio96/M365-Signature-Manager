'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cron = require('../../app/lib/cron.js');

const at = s => new Date(s);
const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

test('ogni giorno alle 02:00', () => {
  assert.strictEqual(fmt(cron.next('0 2 * * *', at('2026-03-10T01:30:00'))), '2026-03-10 02:00');
  assert.strictEqual(fmt(cron.next('0 2 * * *', at('2026-03-10T02:00:00'))), '2026-03-11 02:00');
});

test('giorni feriali', () => {
  // 2026-03-13 è venerdì -> prossimo lunedì 16
  assert.strictEqual(fmt(cron.next('30 7 * * 1-5', at('2026-03-13T08:00:00'))), '2026-03-16 07:30');
});

test('intervalli e passi', () => {
  assert.strictEqual(fmt(cron.next('*/15 * * * *', at('2026-03-10T10:07:00'))), '2026-03-10 10:15');
  assert.strictEqual(fmt(cron.next('0 */6 * * *', at('2026-03-10T07:00:00'))), '2026-03-10 12:00');
});

test('giorno del mese e preset', () => {
  assert.strictEqual(fmt(cron.next('0 3 1 * *', at('2026-03-10T00:00:00'))), '2026-04-01 03:00');
  assert.strictEqual(fmt(cron.next('@daily', at('2026-03-10T00:00:00'))), '2026-03-11 00:00');
});

test('domenica come 0 o 7', () => {
  assert.strictEqual(fmt(cron.next('0 9 * * 7', at('2026-03-10T00:00:00'))), '2026-03-15 09:00');
});

test('espressioni non valide', () => {
  assert.throws(() => cron.next('61 * * * *'));
  assert.throws(() => cron.next('* * *'));
});
