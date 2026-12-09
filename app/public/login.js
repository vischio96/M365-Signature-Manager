'use strict';
(async function () {
  const $ = s => document.querySelector(s);
  const err = new URLSearchParams(location.search).get('error');
  const showError = msg => { $('#loginError').textContent = msg; $('#loginError').classList.remove('hidden'); };
  if (err) showError(err);

  let p = { microsoft: false, google: false, local: true, demo: false };
  try { p = await (await fetch('/auth/providers')).json(); } catch { /* usa i valori predefiniti */ }

  const buttons = [];
  if (p.microsoft) buttons.push('<a class="btn oauth-btn" href="/auth/login/microsoft"><span class="ms-logo"><i></i><i></i><i></i><i></i></span>Accedi con Microsoft 365</a>');
  if (p.google) buttons.push('<a class="btn oauth-btn" href="/auth/login/google"><span class="g-logo">G</span>Accedi con Google Workspace</a>');
  $('#oauthButtons').innerHTML = buttons.join('');
  $('#localForm').classList.toggle('hidden', !p.local);
  $('#divider').classList.toggle('hidden', !(p.local && buttons.length));
  $('#demoHint').classList.toggle('hidden', !p.demo);

  $('#localForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const r = await fetch('/auth/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('#lgUser').value, password: $('#lgPwd').value }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Accesso non riuscito');
      location.href = '/';
    } catch (ex) {
      showError(ex.message);
    }
  });
})();
