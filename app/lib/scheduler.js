'use strict';
const { all, run } = require('./db');
const cron = require('./cron');
const services = require('./services');

let timer = null;
let busy = false;

/** Calcola next_run per le pianificazioni attive che non ce l'hanno (es. dopo un riavvio). */
function initNextRuns() {
  for (const s of all('SELECT id, cron FROM schedules WHERE enabled = 1 AND next_run IS NULL')) {
    try { run('UPDATE schedules SET next_run = ? WHERE id = ?', cron.next(s.cron).toISOString(), s.id); } catch { /* cron non valido */ }
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const due = all('SELECT id, tenant_id FROM schedules WHERE enabled = 1 AND next_run IS NOT NULL AND next_run <= ? ORDER BY next_run', new Date().toISOString());
    for (const s of due) {
      try {
        const r = await services.runSchedule(s.tenant_id, s.id, { actor: 'scheduler', manual: false });
        console.log(`[scheduler] pianificazione ${s.id}: ${r.status} ${JSON.stringify({ ...r.summary, errors: r.summary.errors.length })}`);
      } catch (e) {
        console.error(`[scheduler] pianificazione ${s.id}:`, e.message);
      }
    }
  } finally {
    busy = false;
  }
}

function start() {
  initNextRuns();
  timer = setInterval(() => { tick().catch(e => console.error('[scheduler]', e)); }, 30000);
  timer.unref?.();
  console.log('[scheduler] avviato');
}

function stop() { clearInterval(timer); }

module.exports = { start, stop, tick };
