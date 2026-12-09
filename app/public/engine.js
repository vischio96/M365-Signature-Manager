/*
 * Motore dei placeholder condiviso tra browser e server (pianificazioni).
 *   {{Nome}}             valore del placeholder personalizzato o dell'attributo
 *   {{Nome|riserva}}     valore di riserva se vuoto
 *   {{#Nome}}…{{/Nome}}  blocco mostrato solo se Nome è valorizzato
 *   {{^Nome}}…{{/Nome}}  blocco mostrato solo se Nome è vuoto
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SigEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SECTION_RE = /\{\{\s*([#^])\s*([\w.\-]+)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\2\s*\}\}/g;
  const VAR_RE = /\{\{\s*([\w.\-]+)\s*(?:\|([^}]*))?\}\}/g;
  const TRIM_SEP_RE = /^[\s,;|\-–·/]+|[\s,;|\-–·/]+$/g;

  const escapeHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function attrValue(user, name) {
    if (!user || !user.attributes) return '';
    const a = user.attributes;
    if (Object.prototype.hasOwnProperty.call(a, name)) return String(a[name] == null ? '' : a[name]);
    const l = String(name).toLowerCase();
    const k = Object.keys(a).find(x => x.toLowerCase() === l);
    return k ? String(a[k] == null ? '' : a[k]) : '';
  }

  function findPlaceholder(placeholders, name) {
    const l = String(name).toLowerCase();
    return (placeholders || []).find(p => String(p.name || '').toLowerCase() === l);
  }

  /** Valore testuale (non escapato) di un placeholder personalizzato o di un attributo. */
  function resolveValue(user, name, placeholders) {
    const ph = findPlaceholder(placeholders, name);
    if (ph) {
      const expr = String(ph.expression || '').trim();
      let v = expr.includes('{{')
        ? render(expr, user, placeholders, { escape: false, custom: false }).html
        : attrValue(user, expr);
      v = String(v).replace(TRIM_SEP_RE, '');
      return v || String(ph.fallback || '');
    }
    return attrValue(user, name).trim();
  }

  /** Rende il template per un utente. Restituisce { html, missing[] }. */
  function render(tpl, user, placeholders, opt) {
    const o = Object.assign({ escape: true, custom: true }, opt || {});
    const missing = new Set();
    const get = n => (o.custom ? resolveValue(user, n, placeholders) : attrValue(user, n).trim());
    const run = t => {
      t = t.replace(SECTION_RE, (m, kind, name, inner) => {
        const has = get(name) !== '';
        return (kind === '#') === has ? run(inner) : '';
      });
      return t.replace(VAR_RE, (m, name, fb) => {
        let v = get(name);
        if (v === '') {
          if (fb !== undefined) v = fb;
          else missing.add(name);
        }
        return o.escape ? escapeHtml(v) : v;
      });
    };
    return { html: run(String(tpl || '')), missing: Array.from(missing) };
  }

  const ENTITIES = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", copy: '©', reg: '®', trade: '™', euro: '€',
    ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', hellip: '…',
    agrave: 'à', aacute: 'á', egrave: 'è', eacute: 'é', igrave: 'ì', iacute: 'í', ograve: 'ò', oacute: 'ó',
    ugrave: 'ù', uacute: 'ú', Agrave: 'À', Egrave: 'È', Eacute: 'É', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù', ccedil: 'ç',
  };

  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return Object.prototype.hasOwnProperty.call(ENTITIES, e) ? ENTITIES[e] : m;
    });
  }

  /** Versione testuale della firma (usata per SignatureText). */
  function htmlToText(html) {
    let s = String(html || '');
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = s.replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)>/gi, '\n');
    s = s.replace(/<li\b[^>]*>/gi, '• ');
    s = s.replace(/<\/(td|th)>/gi, ' ');
    s = s.replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    return s.replace(/[ \t ]+/g, ' ')
      .split('\n').map(l => l.trim()).join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  return { render, resolveValue, attrValue, htmlToText, escapeHtml };
});
