'use strict';
/* =========================================================================
   Utility comuni
   ========================================================================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 8000 : 3500);
}

/* =========================================================================
   Editor del codice (CodeMirror se disponibile, altrimenti textarea)
   ========================================================================= */
function makeEditor(textarea, onChange) {
  const focusHandlers = [];
  const fireFocus = () => focusHandlers.forEach(f => f());
  if (window.CodeMirror) {
    const cm = CodeMirror.fromTextArea(textarea, { mode: 'htmlmixed', lineNumbers: true, lineWrapping: true, tabSize: 2, indentUnit: 2 });
    cm.on('change', () => onChange());
    cm.on('focus', fireFocus);
    return {
      get: () => cm.getValue(),
      set: v => { cm.setValue(v || ''); cm.clearHistory(); },
      replace: v => {
        if (cm.getValue() === v) return;
        const sc = cm.getScrollInfo();
        cm.setValue(v);
        cm.scrollTo(sc.left, sc.top);
      },
      insert: t => { cm.replaceSelection(t); cm.focus(); },
      refresh: () => setTimeout(() => cm.refresh(), 0),
      onFocus: f => focusHandlers.push(f),
    };
  }
  textarea.addEventListener('input', onChange);
  textarea.addEventListener('focus', fireFocus);
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); textarea.setRangeText('  ', textarea.selectionStart, textarea.selectionEnd, 'end'); onChange(); }
  });
  return {
    get: () => textarea.value,
    set: v => { textarea.value = v || ''; },
    replace: v => { textarea.value = v; },
    insert: t => { textarea.setRangeText(t, textarea.selectionStart, textarea.selectionEnd, 'end'); textarea.focus(); onChange(); },
    refresh: () => {},
    onFocus: f => focusHandlers.push(f),
  };
}

/* =========================================================================
   HTML incollato, immagini, URL di proxy
   ========================================================================= */
// no-referrer: molti server bloccano le immagini richieste da pagine esterne (hotlink protection)
// base target _blank (senza allow-popups): i clic sui link non fanno navigare il riquadro
const PREVIEW_HEAD = '<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank">' +
  '<style>body{font-family:Calibri,Arial,Helvetica,sans-serif;font-size:11pt;color:#000;background:#fff;margin:14px;}a,img{cursor:pointer;}</style></head><body>';
const EDIT_HEAD = '<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank">' +
  '<style>body{font-family:Calibri,Arial,Helvetica,sans-serif;font-size:11pt;color:#000;background:#fff;margin:14px;min-height:calc(100vh - 28px);outline:none;}' +
  'img,a{cursor:pointer;}[data-pv-sel]{outline:2px solid #0f62c9 !important;outline-offset:1px;}</style></head><body>';
const GRID_CSS = 'table{outline:2px dashed rgba(123,63,196,.85) !important;outline-offset:-2px;}' +
  'td,th{outline:1px dashed rgba(217,138,0,.95) !important;outline-offset:-1px;}';

function setPreview(iframe, html) {
  iframe.srcdoc = PREVIEW_HEAD + (html || '') + '</body></html>';
}

// Placeholder tra righe/celle di tabella: il parser HTML li sposterebbe fuori dalla tabella
const TABLE_PH_RE = /(<(table|tbody|thead|tfoot|tr)\b[^>]*>|<\/(td|th|tr|tbody|thead|tfoot)>)\s*\{\{/i;
const ORIGINAL_URL_ATTRS = ['originalsrc', 'blockedimagesrc', 'data-src', 'data-original-src', 'data-orig-src', 'data-safelink-original'];

/** Ricava l'URL originale da URL di proxy (SafeLinks, proxy immagini Outlook/Gmail). */
function unwrapProxyUrl(u) {
  if (!u) return u;
  let m = u.match(/safelinks\.protection\.outlook\.com\/.*?[?&]url=([^&]+)/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return u; } }
  m = u.match(/googleusercontent\.com\/.*#(https?:\/\/.+)$/i);
  if (m) return m[1];
  m = u.match(/^https:\/\/[^/]*(outlook|office|office365|office\.net|microsoft)[^/]*\/.*[?&](?:u|url)=(https?%3A[^&]+)/i);
  if (m) { try { return decodeURIComponent(m[2]); } catch { return u; } }
  return u;
}

function originalUrl(el, attr) {
  const orig = ORIGINAL_URL_ATTRS.map(a => el.getAttribute(a)).find(v => v && /^https?:/i.test(v.trim()));
  return orig ? orig.trim() : unwrapProxyUrl((el.getAttribute(attr) || '').trim());
}

/** Pulisce l'HTML incollato (da una mail, da Outlook, da Word, da una pagina web). */
function sanitizePasted(raw) {
  let s = raw;
  const a = s.indexOf('<!--StartFragment-->');
  const b = s.indexOf('<!--EndFragment-->');
  if (a >= 0 && b > a) s = s.slice(a + '<!--StartFragment-->'.length, b);
  const doc = new DOMParser().parseFromString(s, 'text/html');
  doc.querySelectorAll('script,style,meta,link,title,xml,iframe,frame,object,embed,form,input,button,textarea,select,base,noscript').forEach(n => n.remove());
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach(n => n.remove());
  let fixed = 0;
  doc.body.querySelectorAll('*').forEach(el => {
    if (el.tagName.includes(':')) { el.replaceWith(...el.childNodes); return; } // <o:p>, <v:shape>, <w:...>
    if (el.tagName === 'IMG') {
      const u = originalUrl(el, 'src');
      if (u && u !== el.getAttribute('src')) { el.setAttribute('src', u); fixed++; }
    } else if (el.tagName === 'A' && el.hasAttribute('href')) {
      const u = originalUrl(el, 'href');
      if (u && u !== el.getAttribute('href')) { el.setAttribute('href', u); fixed++; }
    }
    for (const at of [...el.attributes]) {
      const n = at.name.toLowerCase();
      if (n.startsWith('on') || n === 'class' || n === 'contenteditable' || n.startsWith('data-') || n.includes(':') ||
          ORIGINAL_URL_ATTRS.includes(n) || n === 'loading' || n === 'crossorigin') {
        el.removeAttribute(at.name);
      } else if ((n === 'href' || n === 'src') && /^\s*(javascript|vbscript):/i.test(at.value)) {
        el.removeAttribute(at.name);
      }
    }
  });
  return { html: doc.body.innerHTML.trim(), fixed };
}

/** Immagini che i destinatari probabilmente non vedranno. */
function imageIssues(html) {
  if (!/<img/i.test(html || '')) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  doc.querySelectorAll('img').forEach(img => {
    const src = (img.getAttribute('src') || '').trim();
    let reason = '';
    if (!src) reason = 'immagine senza sorgente';
    else if (src.includes('{{')) reason = '';
    else if (/^data:/i.test(src)) reason = `incorporata in base64 (${Math.round(src.length * 0.75 / 1024)} KB): appesantisce la firma e alcuni client la bloccano`;
    else if (/^cid:/i.test(src)) reason = 'allegato della mail originale (cid:): non funziona fuori da quella mail';
    else if (/^(blob|file):/i.test(src) || /^[a-z]:\\/i.test(src)) reason = 'file locale: non visibile ai destinatari';
    else if (unwrapProxyUrl(src) !== src) reason = 'URL di un proxy (Outlook/Gmail): usa l\'URL originale';
    else if (/(attachment\.outlook|\/owa\/|service\.svc|GetFileAttachment|outlook\.office(365)?\.com\/mail|sharepoint\.com|onedrive|1drv\.ms)/i.test(src)) reason = 'URL che richiede autenticazione (Outlook/SharePoint/OneDrive)';
    else if (/^http:/i.test(src)) reason = 'URL http non sicuro: preferisci https';
    else if (!/^https:/i.test(src)) reason = 'percorso relativo: non raggiungibile';
    if (reason) out.push({ src, reason });
  });
  return out;
}

/* =========================================================================
   Anteprima + editor visuale completo
   ========================================================================= */
const FONTS = ['Arial', 'Calibri', 'Cambria', 'Candara', 'Century Gothic', 'Courier New', 'Garamond', 'Georgia', 'Helvetica',
  'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
const BLOCK_TAGS = /^(P|DIV|LI|TD|TH|H[1-6]|BLOCKQUOTE)$/;

const TOOLBAR_HTML = `
  <button data-c="undo" title="Annulla (Ctrl+Z)">↶</button>
  <button data-c="redo" title="Ripeti (Ctrl+Y)">↷</button>
  <span class="sep"></span>
  <select data-s="fontName" title="Carattere"><option value="">Carattere</option>${FONTS.map(f => `<option value="${f}" style="font-family:'${f}'">${f}</option>`).join('')}</select>
  <select data-s="fontSize" title="Dimensione (pt)"><option value="">Dim.</option>${SIZES.map(s => `<option value="${s}">${s} pt</option>`).join('')}</select>
  <span class="sep"></span>
  <button data-c="bold" title="Grassetto (Ctrl+B)"><b>G</b></button>
  <button data-c="italic" title="Corsivo (Ctrl+I)"><i>C</i></button>
  <button data-c="underline" title="Sottolineato (Ctrl+U)"><u>S</u></button>
  <button data-c="strikeThrough" title="Barrato"><s>ab</s></button>
  <label class="rt-color" title="Colore del testo"><span>A</span><input type="color" data-s="foreColor" value="#0f62c9"></label>
  <label class="rt-color hl" title="Colore di evidenziazione"><span>ab</span><input type="color" data-s="hiliteColor" value="#fff59d"></label>
  <span class="sep"></span>
  <button data-c="justifyLeft" title="Allinea a sinistra">⫷</button>
  <button data-c="justifyCenter" title="Centra">☰</button>
  <button data-c="justifyRight" title="Allinea a destra">⫸</button>
  <button data-c="justifyFull" title="Giustifica">▤</button>
  <select data-s="lineHeight" title="Interlinea"><option value="">Interlinea</option><option value="1">1</option><option value="1.15">1,15</option><option value="1.5">1,5</option><option value="2">2</option></select>
  <span class="sep"></span>
  <button data-c="insertUnorderedList" title="Elenco puntato">• ≡</button>
  <button data-c="insertOrderedList" title="Elenco numerato">1. ≡</button>
  <button data-c="outdent" title="Riduci rientro">⇤</button>
  <button data-c="indent" title="Aumenta rientro">⇥</button>
  <span class="sep"></span>
  <button data-t="link" title="Link (sul testo selezionato o sotto il cursore)">🔗 Link</button>
  <button data-t="img" title="Inserisci immagine">🖼 Immagine</button>
  <button data-t="table" title="Inserisci tabella o modifica la tabella sotto il cursore">▦ Tabella</button>
  <button data-c="insertHorizontalRule" title="Linea orizzontale">―</button>
  <select data-s="placeholder" title="Inserisci un placeholder nel punto del cursore"><option value="">{{…}} Placeholder</option></select>
  <button data-c="removeFormat" title="Rimuovi formattazione dal testo selezionato">⌫ Formato</button>`;

/**
 * @param o.iframe, o.editor, o.toggleBtn, o.labelEl, o.infoEl
 * @param o.renderFn   src -> { html, missing, user }
 * @param o.placeholderNames () -> { custom: [], attrs: [] }
 * @param o.enabled   () -> bool
 */
function makePreview(o) {
  const { iframe, editor, toggleBtn, labelEl, infoEl } = o;
  const enabled = o.enabled || (() => true);
  const P = { visual: false, lastSynced: null, doc: null, grid: false, base: [], imgs: [], broken: [], target: null, mode: null, range: null, pending: null, lastFocus: 'code' };
  const pane = iframe.closest('.pane');

  editor.onFocus(() => { P.lastFocus = 'code'; });

  // ---- pulsanti nel titolo del riquadro
  const tools = document.createElement('span');
  tools.className = 'pv-tools';
  tools.innerHTML = '<button class="btn small" data-t="grid" title="Mostra i bordi di tabelle (viola) e celle (arancio)">▦ Struttura</button>';
  toggleBtn.before(tools);

  // ---- barra di formattazione (solo in modifica visuale)
  const bar = document.createElement('div');
  bar.className = 'rt-bar hidden';
  bar.innerHTML = TOOLBAR_HTML;
  pane.insertBefore(bar, iframe);

  // ---- pannello proprietà
  const panel = document.createElement('div');
  panel.className = 'props hidden';
  pane.appendChild(panel);

  /* ---------------- info e diagnostica immagini */
  function paintInfo() {
    const parts = [...P.base];
    if (P.imgs.length) parts.push(`⚠ ${P.imgs.length} immagini a rischio`);
    if (P.broken.length) parts.push(`✖ ${P.broken.length} immagini non caricate`);
    infoEl.textContent = parts.join(' · ');
    const tips = P.imgs.map(i => `${i.reason}\n  ${i.src.slice(0, 140)}`);
    if (P.broken.length) {
      tips.push('Immagini che non si caricano (URL errato, server che richiede login come SharePoint/OneDrive/allegati Outlook, protezione hotlink, server non raggiungibile):\n' +
        P.broken.map(s => '  ' + s.slice(0, 140)).join('\n'));
    }
    infoEl.title = tips.join('\n');
  }
  function setInfo(base, html) { P.base = base; P.imgs = imageIssues(html); paintInfo(); }

  function watchImages(doc) {
    P.broken = [];
    const check = () => {
      if (doc !== iframe.contentDocument) return;
      P.broken = [...doc.images]
        .filter(i => i.complete && i.naturalWidth === 0 && i.getAttribute('src') && !i.getAttribute('src').includes('{{'))
        .map(i => i.getAttribute('src'));
      paintInfo();
    };
    [...doc.images].forEach(img => { img.addEventListener('error', check); img.addEventListener('load', check); });
    check();
  }

  function applyGrid(doc = iframe.contentDocument) {
    if (!doc || !doc.head) return;
    let st = doc.getElementById('__pv_grid');
    if (P.grid && !st) {
      st = doc.createElement('style');
      st.id = '__pv_grid';
      st.textContent = GRID_CSS;
      doc.head.appendChild(st);
    } else if (!P.grid && st) {
      st.remove();
    }
  }

  /* ---------------- caricamento documento */
  function load(html, editable) {
    closeProps();
    P.doc = null;
    iframe.onload = () => {
      const doc = iframe.contentDocument;
      if (!doc || !doc.body) return;
      applyGrid(doc);
      doc.addEventListener('click', onClick, true);
      watchImages(doc);
      if (editable) {
        doc.body.contentEditable = 'true';
        doc.body.spellcheck = false;
        doc.addEventListener('input', syncLater);
        doc.addEventListener('paste', onPaste);
        doc.addEventListener('selectionchange', () => {
          const s = doc.getSelection();
          if (s && s.rangeCount && doc.body.contains(s.anchorNode)) P.range = s.getRangeAt(0).cloneRange();
        });
        const mark = () => { P.lastFocus = 'visual'; };
        doc.addEventListener('mousedown', mark);
        doc.addEventListener('keydown', mark);
        doc.addEventListener('focusin', mark);
        P.doc = doc;
        if (P.pending) { const f = P.pending; P.pending = null; f(doc); }
      }
    };
    iframe.srcdoc = (editable ? EDIT_HEAD : PREVIEW_HEAD) + (html || '') + '</body></html>';
  }

  function render(force = false) {
    if (!enabled()) return;
    const src = editor.get();
    if (P.visual) {
      if (!force && src === P.lastSynced) return; // la modifica arriva dall'editor visuale stesso
      P.lastSynced = src;
      P.range = null;
      load(src, true);
      setInfo([], src);
      return;
    }
    const { html, missing, user } = o.renderFn(src);
    labelEl.textContent = 'Anteprima' + (o.userInLabel && user ? ` · ${user.displayName}` : '');
    load(html, false);
    setInfo(missing.length ? [`⚠ vuoti${user ? ' per ' + user.displayName : ''}: ${missing.join(', ')}`] : [], html);
  }

  function serialize(doc) {
    const clone = doc.body.cloneNode(true);
    clone.querySelectorAll('[data-pv-sel]').forEach(e => e.removeAttribute('data-pv-sel'));
    return clone.innerHTML;
  }

  function syncNow() {
    const doc = P.doc;
    if (!P.visual || !doc || iframe.contentDocument !== doc || !doc.body) return;
    const html = serialize(doc);
    P.lastSynced = html;
    editor.replace(html);
    setInfo([], html);
  }
  const syncLater = debounce(syncNow, 250);

  /* ---------------- comandi di formattazione */
  function focusDoc() {
    const doc = P.doc;
    if (!doc) return null;
    iframe.contentWindow.focus();
    if (P.range && doc.body.contains(P.range.startContainer)) {
      const s = doc.getSelection();
      s.removeAllRanges();
      s.addRange(P.range);
    }
    P.lastFocus = 'visual';
    return doc;
  }

  function afterEdit() {
    const s = P.doc && P.doc.getSelection();
    if (s && s.rangeCount) P.range = s.getRangeAt(0).cloneRange();
    syncNow();
  }

  function exec(cmd, val = null) {
    const doc = focusDoc();
    if (!doc) return;
    doc.execCommand('styleWithCSS', false, true);
    doc.execCommand(cmd, false, val);
    afterEdit();
  }

  function setFontSize(pt) {
    const doc = focusDoc();
    if (!doc) return;
    doc.execCommand('styleWithCSS', false, true);
    doc.execCommand('fontSize', false, '7');
    doc.querySelectorAll('span[style*="xxx-large"], font[size="7"]').forEach(el => {
      if (el.tagName === 'FONT') {
        const sp = doc.createElement('span');
        sp.style.fontSize = pt + 'pt';
        while (el.firstChild) sp.appendChild(el.firstChild);
        el.replaceWith(sp);
      } else {
        el.style.fontSize = pt + 'pt';
      }
    });
    afterEdit();
  }

  function blockOf(doc, node) {
    let e = node && (node.nodeType === 1 ? node : node.parentElement);
    while (e && e !== doc.body && !BLOCK_TAGS.test(e.tagName)) e = e.parentElement;
    return e && e !== doc.body ? e : null;
  }

  function setLineHeight(v) {
    const doc = focusDoc();
    if (!doc || !P.range) return;
    const collect = () => {
      const r = P.range;
      const set = new Set();
      [r.startContainer, r.endContainer].forEach(n => { const b = blockOf(doc, n); if (b) set.add(b); });
      doc.body.querySelectorAll('p,div,li,td,th,h1,h2,h3,h4,h5,h6,blockquote').forEach(el => {
        if (r.intersectsNode(el) && !el.querySelector('p,div,li,td,th,table')) set.add(el);
      });
      return set;
    };
    let blocks = collect();
    if (!blocks.size) {
      doc.execCommand('formatBlock', false, 'div');
      afterEdit();
      blocks = collect();
    }
    blocks.forEach(b => { b.style.lineHeight = v; });
    afterEdit();
  }

  function insertText(text) {
    const doc = focusDoc();
    if (!doc) return false;
    doc.execCommand('insertText', false, text);
    afterEdit();
    return true;
  }

  function insertHtml(html) {
    const doc = focusDoc();
    if (!doc) return;
    doc.execCommand('insertHTML', false, html);
    afterEdit();
  }

  function fillPlaceholderSelect(sel) {
    const n = o.placeholderNames ? o.placeholderNames() : { custom: [], attrs: [] };
    sel.innerHTML = '<option value="">{{…}} Placeholder</option>' +
      (n.custom.length ? `<optgroup label="Personalizzati">${n.custom.map(x => `<option value="${esc(x)}">{{${esc(x)}}}</option>`).join('')}</optgroup>` : '') +
      (n.attrs.length ? `<optgroup label="Attributi">${n.attrs.map(x => `<option value="${esc(x)}">{{${esc(x)}}}</option>`).join('')}</optgroup>` : '');
  }

  bar.addEventListener('mousedown', e => {
    // i pulsanti non devono togliere la selezione al documento
    if (e.target.closest('button')) e.preventDefault();
    const sel = e.target.closest('select[data-s=placeholder]');
    if (sel) fillPlaceholderSelect(sel);
  });
  bar.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.c) exec(b.dataset.c);
    else if (b.dataset.t) toolAction(b.dataset.t);
  });
  bar.addEventListener('change', e => {
    const t = e.target;
    const v = t.value;
    switch (t.dataset.s) {
      case 'fontName': if (v) exec('fontName', v); t.value = ''; break;
      case 'fontSize': if (v) setFontSize(v); t.value = ''; break;
      case 'lineHeight': if (v) setLineHeight(v); t.value = ''; break;
      case 'foreColor': exec('foreColor', v); break;
      case 'hiliteColor': exec('hiliteColor', v); break;
      case 'placeholder': if (v) insertText(`{{${v}}}`); t.value = ''; break;
      default: break;
    }
  });

  /* ---------------- clic su link/immagini */
  function onClick(e) {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('a')) e.preventDefault(); // mai navigare dentro l'anteprima
    const el = t.closest('img, a');
    if (!el) { if (P.visual && !panel.classList.contains('hidden') && P.mode !== 'table' && P.mode !== 'newtable') closeProps(); return; }
    if (P.visual) { openProps(el); return; }
    const tag = el.tagName.toLowerCase();
    const list = [...t.ownerDocument.querySelectorAll(tag)];
    const idx = list.indexOf(el);
    const count = list.length;
    P.pending = doc => {
      const l = doc.querySelectorAll(tag);
      if (l.length === count && l[idx]) openProps(l[idx]);
      else toast('Clicca di nuovo sull\'elemento: in modifica visuale i placeholder cambiano la struttura');
    };
    setVisual(true);
    if (!P.visual) P.pending = null;
  }

  function showPanel() {
    const top = bar.classList.contains('hidden') ? iframe.offsetTop : bar.offsetTop + bar.offsetHeight;
    panel.style.top = `${top + 6}px`;
    panel.style.maxHeight = `calc(100% - ${top + 16}px)`;
    panel.classList.remove('hidden');
  }

  function mark(el) { unmark(); if (el) el.setAttribute('data-pv-sel', ''); }
  function unmark() {
    const d = iframe.contentDocument;
    if (d) d.querySelectorAll('[data-pv-sel]').forEach(e => e.removeAttribute('data-pv-sel'));
  }
  function closeProps() {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    unmark();
    P.target = null;
    P.mode = null;
  }

  const field = (label, key, attrs = '') => `<label>${label}<input data-f="${key}" ${attrs}></label>`;
  const check = (label, key) => `<label class="chk"><input type="checkbox" data-f="${key}"> ${label}</label>`;
  const f = k => panel.querySelector(`[data-f="${k}"]`);
  const head = title => `<div class="props-head"><b>${title}</b><button class="link" data-x title="Chiudi">✕</button></div>`;

  /** Testo "visibile" del link: il nodo più interno che contiene solo testo, per non perdere la formattazione. */
  function linkTextHost(a) {
    let n = a;
    while (n.children.length === 1 && n.childNodes.length === 1) n = n.children[0];
    return n;
  }
  function setLinkText(a, text) {
    if (a.querySelector('img')) return;
    linkTextHost(a).textContent = text;
  }
  function setTarget(a, blank) {
    if (blank) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
    else { a.removeAttribute('target'); if (a.getAttribute('rel') === 'noopener') a.removeAttribute('rel'); }
  }

  function openProps(el, mode) {
    mode = mode || (el.tagName === 'IMG' ? 'img' : 'a');
    P.mode = mode;
    P.target = el;
    mark(el);
    const isImg = mode === 'img' || mode === 'newimg';
    let html = head({ img: 'Immagine', newimg: 'Nuova immagine', a: 'Link', newlink: 'Nuovo link' }[mode]);
    if (isImg) {
      html += field('URL immagine (https://…)', 'src', 'placeholder="https://www.azienda.it/logo.png"') +
        '<div class="props-thumb"><img alt="" referrerpolicy="no-referrer"></div>' +
        field('Testo alternativo', 'alt') +
        `<div class="props-row">${field('Larghezza (px)', 'width', 'type="number" min="1"')}${field('Altezza (px)', 'height', 'type="number" min="1" placeholder="auto"')}</div>` +
        field('Link al clic (facoltativo)', 'href', 'placeholder="https://… / mailto:… / tel:…"') +
        check('Apri il link in una nuova finestra', 'blank');
    } else {
      html += field('Testo del link', 'text') +
        field('Indirizzo (https://, mailto:, tel:, {{Placeholder}})', 'href') +
        check('Apri in una nuova finestra', 'blank');
    }
    html += '<div class="props-warn warn-text"></div>' +
      `<div class="props-actions">${el ? `<button class="btn small danger-outline" data-del>${isImg ? 'Rimuovi immagine' : 'Rimuovi link'}</button>` : ''}` +
      '<span class="spacer"></span><button class="btn small primary" data-ok>Applica</button></div>';
    panel.innerHTML = html;
    const warn = panel.querySelector('.props-warn');

    if (isImg) {
      const link = el && el.closest('a');
      f('src').value = el ? el.getAttribute('src') || '' : '';
      f('alt').value = el ? el.getAttribute('alt') || '' : '';
      f('width').value = el ? (el.getAttribute('width') || parseInt(el.style.width, 10) || '') : '';
      f('height').value = el ? (el.getAttribute('height') || parseInt(el.style.height, 10) || '') : '';
      f('href').value = link ? link.getAttribute('href') || '' : '';
      f('blank').checked = !!(link && link.getAttribute('target') === '_blank');
      const thumb = panel.querySelector('.props-thumb img');
      const upd = () => {
        const s = f('src').value.trim();
        warn.innerHTML = '';
        if (!s || s.includes('{{')) { thumb.removeAttribute('src'); if (s) warn.textContent = 'URL con placeholder: verrà risolto per ogni utente'; return; }
        thumb.src = s;
        const orig = unwrapProxyUrl(s);
        if (orig !== s) {
          warn.innerHTML = '⚠ URL di proxy. <button class="link" data-orig>Usa l\'URL originale</button>';
          warn.querySelector('[data-orig]').onclick = () => { f('src').value = orig; upd(); };
          return;
        }
        const iss = imageIssues(`<img src="${esc(s)}">`);
        if (iss.length) warn.textContent = '⚠ ' + iss[0].reason;
      };
      thumb.onerror = () => { if (f('src').value.trim() && !warn.textContent) warn.textContent = '✖ L\'immagine non si carica da questo URL'; };
      thumb.onload = () => { if (!f('width').value && thumb.naturalWidth) f('width').placeholder = thumb.naturalWidth + ' (originale)'; };
      f('src').addEventListener('input', debounce(upd, 300));
      upd();
      f('src').focus();
    } else {
      if (el) {
        f('text').value = el.querySelector('img') ? '' : linkTextHost(el).textContent;
        if (el.querySelector('img')) { f('text').disabled = true; f('text').placeholder = '(il link contiene un\'immagine)'; }
        f('href').value = el.getAttribute('href') || '';
        f('blank').checked = el.getAttribute('target') === '_blank';
      } else {
        f('text').value = P.range ? P.range.toString() : '';
        f('href').value = 'https://';
      }
      const href = f('href').value;
      if (unwrapProxyUrl(href) !== href) {
        warn.innerHTML = '⚠ Link SafeLinks/proxy. <button class="link" data-orig>Usa l\'URL originale</button>';
        warn.querySelector('[data-orig]').onclick = () => { f('href').value = unwrapProxyUrl(href); warn.textContent = ''; };
      }
      (el ? f('href') : f('text')).focus();
    }
    showPanel();
  }

  function setDim(el, prop, val) {
    if (val) { el.setAttribute(prop, val); el.style[prop] = val + 'px'; }
    else { el.removeAttribute(prop); el.style[prop] = ''; }
    if (!el.getAttribute('style')) el.removeAttribute('style');
  }

  function insertAtCursor(doc, node) {
    let r = P.range;
    if (!r || !doc.body.contains(r.startContainer)) {
      r = doc.createRange();
      r.selectNodeContents(doc.body);
      r.collapse(false);
    }
    r.deleteContents();
    r.insertNode(node);
    r.setStartAfter(node);
    r.collapse(true);
    const s = doc.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  function applyProps() {
    const doc = P.doc;
    if (!doc) { closeProps(); return; }
    const v = k => (f(k) ? f(k).value.trim() : '');
    let el = P.target;
    if (P.mode === 'img' || P.mode === 'newimg') {
      if (!v('src')) { toast('Inserisci l\'URL dell\'immagine', 'error'); return; }
      if (P.mode === 'newimg') { el = doc.createElement('img'); insertAtCursor(doc, el); }
      el.setAttribute('src', v('src'));
      el.setAttribute('alt', v('alt'));
      setDim(el, 'width', v('width'));
      setDim(el, 'height', v('height'));
      if (!el.hasAttribute('border')) el.setAttribute('border', '0');
      let a = el.closest('a');
      const href = v('href');
      if (href) {
        if (!a) { a = doc.createElement('a'); el.replaceWith(a); a.appendChild(el); }
        a.setAttribute('href', href);
        setTarget(a, f('blank').checked);
      } else if (a && !a.textContent.trim() && a.querySelectorAll('img').length === 1) {
        a.replaceWith(el);
      }
    } else {
      const href = v('href');
      const text = f('text') ? f('text').value : '';
      if (!href || href === 'https://') { toast('Inserisci l\'indirizzo del link', 'error'); return; }
      if (P.mode === 'newlink') {
        const r = P.range;
        if (r && !r.collapsed && doc.body.contains(r.startContainer)) {
          const s = doc.getSelection();
          s.removeAllRanges();
          s.addRange(r);
          doc.execCommand('createLink', false, '#__pv_new__');
          const created = [...doc.querySelectorAll('a[href="#__pv_new__"]')];
          created.forEach(a => { a.setAttribute('href', href); setTarget(a, f('blank').checked); });
          if (created.length === 1 && text && text !== r.toString()) setLinkText(created[0], text);
        } else {
          if (!text.trim()) { toast('Inserisci il testo del link', 'error'); return; }
          const a = doc.createElement('a');
          a.setAttribute('href', href);
          a.textContent = text;
          setTarget(a, f('blank').checked);
          insertAtCursor(doc, a);
        }
      } else {
        el.setAttribute('href', href);
        setTarget(el, f('blank').checked);
        if (!f('text').disabled && text !== linkTextHost(el).textContent) {
          if (!text.trim()) { toast('Il testo del link non può essere vuoto', 'error'); return; }
          setLinkText(el, text);
        }
      }
    }
    closeProps();
    syncNow();
  }

  function removeTarget() {
    const el = P.target;
    if (!el) return;
    if (P.mode === 'img') {
      const a = el.closest('a');
      el.remove();
      if (a && !a.textContent.trim() && !a.querySelector('img')) a.remove();
    } else {
      el.replaceWith(...el.childNodes);
    }
    closeProps();
    syncNow();
  }

  /* ---------------- tabelle */
  function cellCtx() {
    const r = P.range;
    if (!r || !P.doc) return null;
    const n = r.startContainer;
    const el = n.nodeType === 1 ? n : n.parentElement;
    const td = el && el.closest('td,th');
    if (!td || !P.doc.body.contains(td)) return null;
    const tr = td.parentElement;
    return { td, tr, table: td.closest('table'), col: [...tr.cells].indexOf(td) };
  }

  function openTablePanel() {
    const c = cellCtx();
    if (!c) {
      P.mode = 'newtable';
      panel.innerHTML = head('Inserisci tabella') +
        `<div class="props-row">${field('Righe', 'rows', 'type="number" min="1" max="50" value="2"')}${field('Colonne', 'cols', 'type="number" min="1" max="20" value="2"')}</div>` +
        `<div class="props-row">${field('Larghezza', 'width', 'placeholder="auto, 500 o 100%"')}${field('Spaziatura celle (px)', 'padding', 'type="number" min="0" value="4"')}</div>` +
        `<div class="props-row">${check('Bordi visibili', 'border')}<label>Colore bordo<input type="color" data-f="bcolor" value="#cccccc"></label></div>` +
        '<div class="props-actions"><span class="spacer"></span><button class="btn small primary" data-ok>Inserisci</button></div>';
      f('border').checked = true;
      showPanel();
      return;
    }
    P.mode = 'table';
    mark(c.td);
    const st = c.td.style;
    panel.innerHTML = head('Tabella') +
      `<div class="props-grid">
        <button class="btn small" data-op="rowAbove">+ Riga sopra</button><button class="btn small" data-op="rowBelow">+ Riga sotto</button>
        <button class="btn small" data-op="colLeft">+ Colonna a sinistra</button><button class="btn small" data-op="colRight">+ Colonna a destra</button>
        <button class="btn small danger-outline" data-op="delRow">− Elimina riga</button><button class="btn small danger-outline" data-op="delCol">− Elimina colonna</button>
      </div>
      <div class="props-sub">Proprietà</div>
      <label>Applica a<select data-f="scope"><option value="cell">Questa cella</option><option value="row">Tutta la riga</option><option value="col">Tutta la colonna</option><option value="table">Tutte le celle</option></select></label>
      <div class="props-row"><label>Sfondo<input type="color" data-f="bg" value="${rgbToHex(st.backgroundColor) || '#ffffff'}"></label>${check('Nessuno sfondo', 'nobg')}</div>
      <div class="props-row">${field('Spaziatura (px)', 'padding', `type="number" min="0" value="${parseInt(st.padding, 10) || ''}"`)}${field('Larghezza', 'width', `placeholder="auto, 120 o 30%" value="${esc(c.td.getAttribute('width') || st.width || '')}"`)}</div>
      <div class="props-row"><label>Bordo<select data-f="border"><option value="">invariato</option><option value="none">nessuno</option><option value="1px solid">1 px</option><option value="2px solid">2 px</option><option value="1px dashed">tratteggiato</option></select></label><label>Colore bordo<input type="color" data-f="bcolor" value="#cccccc"></label></div>
      <div class="props-row"><label>Allineamento verticale<select data-f="valign"><option value="">invariato</option><option value="top">in alto</option><option value="middle">al centro</option><option value="bottom">in basso</option></select></label>
      <label>Allineamento testo<select data-f="halign"><option value="">invariato</option><option value="left">sinistra</option><option value="center">centro</option><option value="right">destra</option></select></label></div>
      ${field('Larghezza tabella', 'twidth', `placeholder="auto, 600 o 100%" value="${esc(c.table.getAttribute('width') || c.table.style.width || '')}"`)}
      <div class="props-actions"><button class="btn small danger-outline" data-op="delTable">Elimina tabella</button><span class="spacer"></span><button class="btn small primary" data-ok>Applica</button></div>`;
    showPanel();
  }

  function rgbToHex(rgb) {
    const m = String(rgb || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? '#' + [m[1], m[2], m[3]].map(x => Number(x).toString(16).padStart(2, '0')).join('') : '';
  }
  const cssSize = v => (!v ? '' : /^\d+$/.test(v) ? v + 'px' : v);

  function tableOp(op) {
    const c = cellCtx();
    if (!c) { closeProps(); return; }
    const { tr, table, col } = c;
    const blankCell = cell => { const n = cell.cloneNode(false); n.removeAttribute('colspan'); n.removeAttribute('rowspan'); n.removeAttribute('data-pv-sel'); n.innerHTML = '&nbsp;'; return n; };
    if (op === 'rowAbove' || op === 'rowBelow') {
      const nr = tr.cloneNode(false);
      [...tr.cells].forEach(cell => nr.appendChild(blankCell(cell)));
      if (op === 'rowAbove') tr.before(nr); else tr.after(nr);
    } else if (op === 'colLeft' || op === 'colRight') {
      [...table.rows].forEach(row => {
        const cell = row.cells[Math.min(col, row.cells.length - 1)];
        if (!cell) return;
        const n = blankCell(cell);
        if (op === 'colLeft') cell.before(n); else cell.after(n);
      });
    } else if (op === 'delRow') {
      tr.remove();
      if (!table.rows.length) table.remove();
    } else if (op === 'delCol') {
      [...table.rows].forEach(row => { if (row.cells[col]) row.cells[col].remove(); });
      if (![...table.rows].some(r => r.cells.length)) table.remove();
    } else if (op === 'delTable') {
      if (!confirm('Eliminare l\'intera tabella?')) return;
      table.remove();
    }
    closeProps();
    syncNow();
  }

  function applyTable() {
    const doc = P.doc;
    if (P.mode === 'newtable') {
      const rows = Math.max(1, Math.min(50, Number(f('rows').value) || 1));
      const cols = Math.max(1, Math.min(20, Number(f('cols').value) || 1));
      const pad = Number(f('padding').value) || 0;
      const border = f('border').checked ? `border:1px solid ${f('bcolor').value};` : '';
      const w = f('width').value.trim();
      const wAttr = w ? ` width="${esc(w.replace(/px$/, ''))}"` : '';
      const cell = `<td style="padding:${pad}px;${border}vertical-align:top;">&nbsp;</td>`;
      const html = `<table cellpadding="0" cellspacing="0" border="0"${wAttr} style="border-collapse:collapse;${w ? `width:${cssSize(w)};` : ''}">` +
        Array.from({ length: rows }, () => `<tr>${cell.repeat(cols)}</tr>`).join('') + '</table><br>';
      closeProps();
      insertHtml(html);
      return;
    }
    const c = cellCtx();
    if (!c) { closeProps(); return; }
    const scope = f('scope').value;
    let cells = [c.td];
    if (scope === 'row') cells = [...c.tr.cells];
    else if (scope === 'col') cells = [...c.table.rows].map(r => r.cells[c.col]).filter(Boolean);
    else if (scope === 'table') cells = [...c.table.rows].flatMap(r => [...r.cells]);
    const pad = f('padding').value;
    const width = f('width').value.trim();
    const border = f('border').value;
    cells.forEach(td => {
      td.style.backgroundColor = f('nobg').checked ? '' : f('bg').value;
      if (f('nobg').checked) td.removeAttribute('bgcolor');
      if (pad !== '') td.style.padding = `${Number(pad)}px`;
      if (width) { td.style.width = cssSize(width); td.setAttribute('width', width.replace(/px$/, '')); }
      if (border === 'none') td.style.border = 'none';
      else if (border) td.style.border = `${border} ${f('bcolor').value}`;
      if (f('valign').value) { td.style.verticalAlign = f('valign').value; td.setAttribute('valign', f('valign').value); }
      if (f('halign').value) td.style.textAlign = f('halign').value;
    });
    const tw = f('twidth').value.trim();
    if (tw) { c.table.setAttribute('width', tw.replace(/px$/, '')); c.table.style.width = cssSize(tw); }
    else { c.table.removeAttribute('width'); c.table.style.width = ''; }
    closeProps();
    syncNow();
  }

  panel.addEventListener('click', e => {
    if (e.target.closest('[data-x]')) closeProps();
    else if (e.target.closest('[data-op]')) tableOp(e.target.closest('[data-op]').dataset.op);
    else if (e.target.closest('[data-ok]')) (P.mode === 'table' || P.mode === 'newtable' ? applyTable : applyProps)();
    else if (e.target.closest('[data-del]')) removeTarget();
  });
  panel.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
      e.preventDefault();
      (P.mode === 'table' || P.mode === 'newtable' ? applyTable : applyProps)();
    }
    if (e.key === 'Escape') closeProps();
  });

  function toolAction(t) {
    if (!P.visual || !P.doc) return;
    if (t === 'img') { openProps(null, 'newimg'); return; }
    if (t === 'table') { openTablePanel(); return; }
    // link: link esistente sotto il cursore, altrimenti nuovo link (sul testo selezionato o nel punto del cursore)
    const r = P.range;
    const node = r && r.startContainer;
    const host = node && (node.nodeType === 1 ? node : node.parentElement);
    const a = host && host.closest('a');
    if (a && P.doc.body.contains(a)) { openProps(a, 'a'); return; }
    openProps(null, 'newlink');
  }

  tools.addEventListener('click', e => {
    const b = e.target.closest('[data-t=grid]');
    if (!b) return;
    P.grid = !P.grid;
    b.classList.toggle('toggled', P.grid);
    applyGrid();
  });

  /* ---------------- incolla */
  async function onPaste(e) {
    const cd = e.clipboardData;
    const doc = P.doc;
    if (!cd || !doc) return;
    const html = cd.getData('text/html');
    if (html) {
      e.preventDefault();
      const clean = sanitizePasted(html);
      doc.execCommand('insertHTML', false, clean.html);
      const imgs = imageIssues(clean.html);
      const fixedMsg = clean.fixed ? ` Recuperati ${clean.fixed} URL originali (proxy/SafeLinks).` : '';
      if (imgs.length) toast(`Incollato.${fixedMsg} Attenzione a ${imgs.length} immagini: ${[...new Set(imgs.map(i => i.reason))].join('; ')}`, 'error');
      else toast('Firma incollata: il codice HTML è stato aggiornato.' + fixedMsg);
      afterEdit();
      return;
    }
    const file = Array.from(cd.files || []).find(x => x.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      const dataUrl = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      doc.execCommand('insertHTML', false, `<img src="${dataUrl}" alt="">`);
      toast('Immagine incollata in base64: per affidabilità pubblicala online e sostituisci l\'URL (clic sull\'immagine)', 'error');
      afterEdit();
    }
  }

  function setVisual(on) {
    if (on && TABLE_PH_RE.test(editor.get()) &&
        !confirm('Il codice contiene placeholder/blocchi condizionali posizionati tra righe o celle di tabella.\nLa modifica visuale li sposterebbe fuori dalla tabella. Continuare comunque?')) return;
    if (!on) syncNow();
    P.visual = on;
    P.lastSynced = null;
    P.lastFocus = on ? 'visual' : 'code';
    toggleBtn.classList.toggle('toggled', on);
    toggleBtn.textContent = on ? '✓ Fine modifica' : '✎ Modifica visuale';
    labelEl.textContent = on ? 'Modifica visuale' : 'Anteprima';
    bar.classList.toggle('hidden', !on);
    pane.classList.toggle('visual', on);
    render(true);
  }
  toggleBtn.addEventListener('click', () => setVisual(!P.visual));

  /** Inserisce un placeholder dove si trovava il cursore (editor visuale o codice). */
  function insertPlaceholder(text) {
    if (P.visual && P.lastFocus === 'visual' && P.doc) { insertText(text); return; }
    editor.insert(text);
  }

  return {
    render, setVisual, syncNow, insertPlaceholder,
    get visual() { return P.visual; },
  };
}
