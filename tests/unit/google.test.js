'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const google = require('../../app/lib/google.js');

test('mappa un utente della Directory API sugli attributi standard', () => {
  const a = google.mapUser({
    primaryEmail: 'megan.bowen@contoso.example',
    name: { givenName: 'Megan', familyName: 'Bowen', fullName: 'Megan Bowen' },
    organizations: [{ title: 'Marketing Manager', department: 'Marketing', name: 'Contoso S.p.A.', primary: true }],
    phones: [{ type: 'mobile', value: '+39 333 100 0010' }, { type: 'work', value: '+39 02 1234 5610' }],
    addresses: [{ type: 'work', streetAddress: 'Via Esempio 1', locality: 'Milano', postalCode: '20100', region: 'MI', country: 'Italia' }],
    websites: [{ type: 'work', value: 'https://www.contoso.example', primary: true }],
    externalIds: [{ type: 'organization', value: 'E042' }],
    relations: [{ type: 'manager', value: 'patti.fernandez@contoso.example' }],
    orgUnitPath: '/Marketing',
    customSchemas: { Firma: { Certificazioni: [{ value: 'PMP' }, { value: 'ITIL' }], Linkedin: 'megan' } },
  });
  assert.strictEqual(a.DisplayName, 'Megan Bowen');
  assert.strictEqual(a.FirstName, 'Megan');
  assert.strictEqual(a.Title, 'Marketing Manager');
  assert.strictEqual(a.Department, 'Marketing');
  assert.strictEqual(a.Company, 'Contoso S.p.A.');
  assert.strictEqual(a.Phone, '+39 02 1234 5610');
  assert.strictEqual(a.MobilePhone, '+39 333 100 0010');
  assert.strictEqual(a.City, 'Milano');
  assert.strictEqual(a.WebPage, 'https://www.contoso.example');
  assert.strictEqual(a.PrimarySmtpAddress, 'megan.bowen@contoso.example');
  assert.strictEqual(a.EmployeeId, 'E042');
  assert.strictEqual(a.Manager, 'patti.fernandez@contoso.example');
  assert.strictEqual(a['Firma.Certificazioni'], 'PMP; ITIL');
  assert.strictEqual(a['Firma.Linkedin'], 'megan');
});

test('valida la chiave dell\'account di servizio', () => {
  assert.throws(() => google.parseServiceAccount('non json'), /JSON/);
  assert.throws(() => google.parseServiceAccount({ type: 'authorized_user' }), /service_account/);
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = google.parseServiceAccount(JSON.stringify({
    type: 'service_account', project_id: 'p', client_email: 'sm@p.iam.gserviceaccount.com', client_id: '1234567890',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }));
  assert.strictEqual(sa.client_id, '1234567890');
  assert.strictEqual(sa.client_email, 'sm@p.iam.gserviceaccount.com');
});
