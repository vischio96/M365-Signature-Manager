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

  const ATTR_RE = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;

  function parseAttrs(s) {
    const out = {};
    let m;
    ATTR_RE.lastIndex = 0;
    while ((m = ATTR_RE.exec(s || ''))) {
      const k = m[1].toLowerCase();
      if (!(k in out)) out[k] = decodeEntities(m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : '').trim();
    }
    return out;
  }

  /** Tipo di URL: https, http, mailto, tel, data, cid, placeholder, relative… */
  function urlKind(url) {
    const u = String(url || '').trim();
    if (!u) return 'empty';
    if (/^\{\{/.test(u)) return 'placeholder';
    const m = u.match(/^([a-z][a-z0-9+.\-]*):/i);
    if (m) return m[1].toLowerCase();
    if (/^\/\//.test(u)) return 'https';
    if (/^#/.test(u)) return 'anchor';
    return 'relative';
  }

  function urlHost(url) {
    const m = String(url || '').trim().match(/^(?:https?:)?\/\/([^\/?#:]+)/i);
    return m ? m[1].toLowerCase() : '';
  }

  /**
   * Contenuti esterni referenziati dall'HTML di una firma:
   *   images: { src, alt, width, height, count }
   *   links:  { href, text, kind, host, count }
   *   other:  { url, source, kind, host }   (sfondi, url() nei CSS, fogli di stile, VML…)
   * Analisi basata su espressioni regolari, così funziona sia nel browser sia in Node.
   */
  function remoteContent(html) {
    const src = String(html || '').replace(/<!--(?!\[if)[\s\S]*?-->/g, '');
    const images = [];
    const links = [];
    const other = [];
    const imgIdx = new Map();
    const linkIdx = new Map();
    const otherIdx = new Set();
    const addOther = (url, source) => {
      const u = String(url || '').trim();
      if (!u || otherIdx.has(source + '|' + u)) return;
      otherIdx.add(source + '|' + u);
      other.push({ url: u, source, kind: urlKind(u), host: urlHost(u) });
    };
    const cssUrls = (css, source) => {
      let m;
      CSS_URL_RE.lastIndex = 0;
      while ((m = CSS_URL_RE.exec(css || ''))) addOther(decodeEntities(m[1] || m[2] || m[3] || ''), source);
    };

    // link con il loro testo
    const A_RE = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
    let m;
    while ((m = A_RE.exec(src))) {
      const a = parseAttrs(m[1]);
      if (a.href === undefined) continue;
      const inner = m[2];
      let text = htmlToText(inner).replace(/\s+/g, ' ').trim();
      if (!text && /<img\b/i.test(inner)) {
        const alt = parseAttrs((inner.match(/<img\b([^>]*)>/i) || [])[1]).alt;
        text = alt ? `[immagine: ${alt}]` : '[immagine]';
      }
      const key = a.href + '\u0000' + text;
      if (linkIdx.has(key)) { linkIdx.get(key).count++; continue; }
      const item = { href: a.href, text, kind: urlKind(a.href), host: urlHost(a.href), count: 1 };
      linkIdx.set(key, item);
      links.push(item);
    }

    // tutti gli altri tag
    const TAG_RE = /<([a-z][\w:\-]*)\b([^>]*)>/gi;
    while ((m = TAG_RE.exec(src))) {
      const tag = m[1].toLowerCase();
      const a = parseAttrs(m[2]);
      if (tag === 'img') {
        const s = a.src || '';
        if (imgIdx.has(s)) { imgIdx.get(s).count++; continue; }
        const item = { src: s, alt: a.alt || '', width: a.width || '', height: a.height || '', kind: urlKind(s), host: urlHost(s), count: 1 };
        imgIdx.set(s, item);
        images.push(item);
        if (a.srcset) a.srcset.split(',').forEach(x => addOther(x.trim().split(/\s+/)[0], 'img srcset'));
      } else if (tag === 'area' && a.href) {
        addOther(a.href, 'area');
      } else if (tag === 'link' && a.href) {
        addOther(a.href, 'link ' + (a.rel || ''));
      } else if (/^(iframe|video|audio|source|embed|script|input)$/.test(tag) && a.src) {
        addOther(a.src, tag);
      } else if (/^v:(imagedata|fill|image)$/.test(tag) && a.src) {
        addOther(a.src, tag + ' (VML)');
      }
      if (a.background) addOther(a.background, `${tag} background`);
      if (a.poster) addOther(a.poster, `${tag} poster`);
      if (a.style) cssUrls(a.style, `${tag} style`);
    }
    const STYLE_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
    while ((m = STYLE_RE.exec(src))) {
      cssUrls(m[1], '<style>');
      const IMPORT_RE = /@import\s+["']([^"']+)["']/gi;
      let im;
      while ((im = IMPORT_RE.exec(m[1]))) addOther(im[1], '@import');
    }

    const hosts = new Set();
    images.forEach(x => x.host && hosts.add(x.host));
    links.forEach(x => x.host && hosts.add(x.host));
    other.forEach(x => x.host && hosts.add(x.host));
    return { images, links, other, hosts: Array.from(hosts).sort() };
  }

  return { render, resolveValue, attrValue, htmlToText, escapeHtml, remoteContent, urlKind, urlHost };
});
