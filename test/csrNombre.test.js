'use strict';

// El CSR que se sube a ARCA lleva la razón social en el subject. Hasta la 2.8.15, un nombre con
// comillas curvas o guion largo (como los que pega Word) daba un CSR ilegible: node-forge 1.4.3 no
// codificaba los caracteres de más de un byte. Sin red ni base: db.query se reemplaza.

const { test } = require('node:test');
const assert = require('node:assert');
const forge = require('node-forge');

process.env.ARCANUM_MASTER_KEY ||= 'ab'.repeat(32);
const db = require('../src/db');
const { crearCliente } = require('../src/services/onboarding');

const NOMBRES = ['Estudio Pérez SRL', 'Peña & Asociados', 'Guion – largo SA', 'Comillas “curvas” SRL'];

test('el CSR es legible y conserva la razón social, también con comillas curvas y guion largo', async (t) => {
  t.mock.method(db, 'query', async () => ({ rows: [], rowCount: 1 }));
  for (const nombre of NOMBRES) {
    const { csr: pem } = await crearCliente('20111111112', nombre);
    const cuerpo = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    assert.match(cuerpo, /^[A-Za-z0-9+/]+={0,2}$/, `${nombre}: el CSR no es base64 válido`);
    const der = Buffer.from(cuerpo, 'base64');
    assert.ok(der.includes(Buffer.from(nombre, 'latin1')) || der.includes(Buffer.from(nombre, 'utf8')), `${nombre}: cambió en el CSR`);
    assert.ok(forge.pki.certificationRequestFromPem(pem).verify(), `${nombre}: la firma del CSR no verifica`);
  }
});
