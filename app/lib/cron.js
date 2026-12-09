'use strict';
/* Espressioni cron a 5 campi: minuto ora giorno-mese mese giorno-settimana (ora locale del container, variabile TZ). */

const PRESETS = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
};

function parseField(field, min, max, name) {
  const set = new Set();
  for (const part of field.split(',')) {
    const [range, stepStr] = part.split('/');
    const step = stepStr === undefined ? 1 : Number(stepStr);
    let lo;
    let hi;
    if (range === '*') { lo = min; hi = max; }
    else if (range.includes('-')) { [lo, hi] = range.split('-').map(Number); }
    else { lo = Number(range); hi = stepStr !== undefined ? max : lo; }
    if (![lo, hi, step].every(Number.isInteger) || lo < min || hi > max || lo > hi || step < 1) {
      throw new Error(`Campo cron "${name}" non valido: ${field}`);
    }
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}

function parse(expr) {
  const e = PRESETS[String(expr || '').trim()] || String(expr || '').trim();
  const p = e.split(/\s+/);
  if (p.length !== 5) throw new Error('L\'espressione cron deve avere 5 campi: minuto ora giorno mese giorno-settimana');
  return {
    minute: parseField(p[0], 0, 59, 'minuto'),
    hour: parseField(p[1], 0, 23, 'ora'),
    dom: parseField(p[2], 1, 31, 'giorno del mese'),
    month: parseField(p[3], 1, 12, 'mese'),
    dow: new Set([...parseField(p[4], 0, 7, 'giorno della settimana')].map(v => (v === 7 ? 0 : v))),
    domAny: p[2] === '*',
    dowAny: p[4] === '*',
  };
}

function dayMatches(c, d) {
  const dom = c.dom.has(d.getDate());
  const dow = c.dow.has(d.getDay());
  if (c.domAny || c.dowAny) return dom && dow;
  return dom || dow; // semantica cron standard: basta uno dei due se entrambi sono vincolati
}

/** Prossima esecuzione successiva a "from". */
function next(expr, from = new Date()) {
  const c = parse(expr);
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = from.getTime() + 366 * 24 * 3600 * 1000 * 2;
  while (d.getTime() <= limit) {
    if (!c.month.has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    if (!dayMatches(c, d)) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!c.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!c.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d;
  }
  throw new Error('Nessuna esecuzione prevista nei prossimi due anni');
}

function upcoming(expr, count = 5, from = new Date()) {
  const out = [];
  let d = from;
  for (let i = 0; i < count; i++) { d = next(expr, d); out.push(d.toISOString()); }
  return out;
}

module.exports = { parse, next, upcoming };
