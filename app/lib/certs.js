'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

function exec(cmd, args, env = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: { ...process.env, ...env }, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message || '').toString().trim()));
      else resolve(stdout);
    });
  });
}

function certInfo(pem) {
  const x = new crypto.X509Certificate(pem);
  return {
    thumbprint: x.fingerprint.replace(/:/g, '').toUpperCase(),
    subject: x.subject.replace(/\n/g, ', '),
    expires: new Date(x.validTo).toISOString(),
    cer: pem.trim() + '\n',
  };
}

async function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-cert-'));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Genera un certificato autofirmato (RSA 2048, validità in giorni) e restituisce PFX + certificato pubblico. */
function generate(commonName, days = 730) {
  return withTemp(async dir => {
    const key = path.join(dir, 'key.pem');
    const crt = path.join(dir, 'cert.pem');
    const pfx = path.join(dir, 'cert.pfx');
    const password = crypto.randomBytes(24).toString('base64url');
    const cn = String(commonName || 'Email Signature Manager').replace(/[/=,+<>#;\\"]/g, ' ').slice(0, 60);
    await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', String(days), '-nodes',
      '-keyout', key, '-out', crt, '-subj', `/CN=${cn}`]);
    await exec('openssl', ['pkcs12', '-export', '-out', pfx, '-inkey', key, '-in', crt, '-passout', 'env:MSM_PFX_PASS'], { MSM_PFX_PASS: password });
    return { pfx: fs.readFileSync(pfx).toString('base64'), password, ...certInfo(fs.readFileSync(crt, 'utf8')) };
  });
}

/** Legge un PFX caricato dall'utente ed estrae il certificato pubblico. */
function inspectPfx(pfxBase64, password) {
  return withTemp(async dir => {
    const pfx = path.join(dir, 'in.pfx');
    fs.writeFileSync(pfx, Buffer.from(pfxBase64, 'base64'));
    const args = ['pkcs12', '-in', pfx, '-clcerts', '-nokeys', '-passin', 'env:MSM_PFX_PASS'];
    let out;
    try {
      out = await exec('openssl', args, { MSM_PFX_PASS: password || '' });
    } catch {
      // PFX esportati da Windows con algoritmi legacy (RC2/3DES)
      out = await exec('openssl', [...args, '-legacy'], { MSM_PFX_PASS: password || '' })
        .catch(e => { throw new Error('PFX non leggibile o password errata: ' + e.message); });
    }
    const m = out.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
    if (!m) throw new Error('Il PFX non contiene un certificato');
    return certInfo(m[0]);
  });
}

module.exports = { generate, inspectPfx };
