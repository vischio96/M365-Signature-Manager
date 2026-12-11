'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Engine = require('../../app/public/engine.js');

const html = `<table background="https://cdn.contoso.example/bg.png"><tr>
  <td style="background-image:url('https://cdn.contoso.example/cell.png')">
    <a href="https://www.contoso.example/?a=1&amp;b=2"><img src="https://cdn.contoso.example/logo.png" alt="Logo" width="120"></a>
    <a href="mailto:{{Email}}">{{Email}}</a>
    <a href="tel:+390212345">+39 02 12345</a>
    <a href="http://old.contoso.example">Sito</a>
    <img src="https://cdn.contoso.example/logo.png" alt="Logo">
    <img src="{{FotoUrl}}">
    <!-- <img src="https://nascosta.example/x.png"> -->
  </td></tr></table>
<style>@import "https://fonts.contoso.example/f.css"; .x{background:url(https://cdn.contoso.example/s.png)}</style>`;

test('estrae immagini, link e altri contenuti remoti', () => {
  const r = Engine.remoteContent(html);
  assert.deepStrictEqual(r.images.map(i => [i.src, i.count]), [
    ['https://cdn.contoso.example/logo.png', 2],
    ['{{FotoUrl}}', 1],
  ]);
  assert.strictEqual(r.images[0].width, '120');
  assert.strictEqual(r.images[1].kind, 'placeholder');
  const links = Object.fromEntries(r.links.map(l => [l.href, l]));
  assert.strictEqual(links['https://www.contoso.example/?a=1&b=2'].text, '[immagine: Logo]');
  assert.strictEqual(links['mailto:{{Email}}'].kind, 'mailto');
  assert.strictEqual(links['tel:+390212345'].kind, 'tel');
  assert.strictEqual(links['http://old.contoso.example'].kind, 'http');
  const other = r.other.map(o => o.url).sort();
  assert.deepStrictEqual(other, [
    'https://cdn.contoso.example/bg.png',
    'https://cdn.contoso.example/cell.png',
    'https://cdn.contoso.example/s.png',
    'https://fonts.contoso.example/f.css',
  ]);
  assert.ok(!JSON.stringify(r).includes('nascosta.example'), 'i commenti vanno ignorati');
  assert.deepStrictEqual(r.hosts, ['cdn.contoso.example', 'fonts.contoso.example', 'old.contoso.example', 'www.contoso.example']);
});

test('html vuoto', () => {
  assert.deepStrictEqual(Engine.remoteContent(''), { images: [], links: [], other: [], hosts: [] });
});
