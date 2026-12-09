'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

let KEY = null;

/** Chiave di cifratura dei segreti: APP_SECRET oppure generata e salvata nel volume dati. */
function init() {
  let secret = process.env.APP_SECRET;
  if (!secret) {
    const file = path.join(config.DATA_DIR, '.app_secret');
    if (fs.existsSync(file)) {
      secret = fs.readFileSync(file, 'utf8').trim();
    } else {
      secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(file, secret, { mode: 0o600 });
      console.log('[secrets] APP_SECRET non impostato: generata una chiave in', file);
    }
  }
  KEY = crypto.createHash('sha256').update(secret).digest();
}

function encrypt(text) {
  if (text == null || text === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

function decrypt(value) {
  if (!value) return null;
  if (!value.startsWith('v1:')) throw new Error('Formato segreto non valido');
  const b = Buffer.from(value.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  try {
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    throw new Error('Impossibile decifrare un segreto salvato: APP_SECRET è cambiato?');
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt:')) return false;
  const [, s, h] = stored.split(':');
  const expected = Buffer.from(h, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(s, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

module.exports = { init, encrypt, decrypt, hashPassword, verifyPassword, randomToken };
