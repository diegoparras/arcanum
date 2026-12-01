'use strict';

// TLS de ARCA: certificados intermedios que ARCA no manda.
//
// sud-ws.cloud.afip.gob.ar (deuda de un contribuyente) entrega solo su certificado, sin el
// intermedio de Sectigo que lo une a una raíz conocida. Un navegador lo completa solo; Node no, y
// la conexión falla con UNABLE_TO_VERIFY_LEAF_SIGNATURE. Arcanum lleva ese intermedio y lo usa
// SOLO para hosts de ARCA. Las pruebas reproducen el servidor en local: nunca se conecta a ARCA.

const test = require('node:test');
const assert = require('node:assert');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const forge = require('node-forge');

const tlsArca = require('../src/soap/tlsArca');
const { INTERMEDIOS_ARCA } = require('../src/soap/intermediosArca');

/** Raíz -> intermedio -> hoja (localhost), todo local. */
function cadenaLocal() {
  const certificado = (cn, emisor, clavesEmisor, esCa, serie) => {
    const claves = forge.pki.rsa.generateKeyPair(2048);
    const c = forge.pki.createCertificate();
    c.publicKey = claves.publicKey;
    c.serialNumber = serie;
    c.validity.notBefore = new Date(Date.now() - 60_000);
    c.validity.notAfter = new Date(Date.now() + 3_600_000);
    c.setSubject([{ name: 'commonName', value: cn }]);
    c.setIssuer([{ name: 'commonName', value: emisor || cn }]);
    c.setExtensions(esCa
      ? [{ name: 'basicConstraints', cA: true, critical: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true }]
      : [{ name: 'basicConstraints', cA: false }, { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }]);
    c.sign((clavesEmisor || claves).privateKey, forge.md.sha256.create());
    return { claves, pem: forge.pki.certificateToPem(c) };
  };
  const raiz = certificado('Raiz de prueba', null, null, true, '01');
  const intermedio = certificado('Intermedio de prueba', 'Raiz de prueba', raiz.claves, true, '02');
  const hoja = certificado('localhost', 'Intermedio de prueba', intermedio.claves, false, '03');
  return { raiz: raiz.pem, intermedio: intermedio.pem, hoja: hoja.pem, claveHoja: forge.pki.privateKeyToPem(hoja.claves.privateKey) };
}

let servidor; let puerto; let cadena;

test.before(async () => {
  cadena = cadenaLocal();
  // Como ARCA: manda SOLO la hoja, sin el intermedio.
  servidor = tls.createServer({ key: cadena.claveHoja, cert: cadena.hoja }, (s) => { s.on('error', () => {}); s.end(); });
  servidor.on('tlsClientError', () => {});
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  puerto = servidor.address().port;
});

test.after(() => new Promise((r) => servidor.close(r)));

function conectar(ca) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port: puerto, servername: 'localhost', ca });
    s.once('secureConnect', () => { s.destroy(); resolve('ok'); });
    s.once('error', reject);
  });
}

test('un servidor que no manda el intermedio falla igual que sud_restricciones en producción', async () => {
  await assert.rejects(conectar([cadena.raiz]), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
});

test('agregando el intermedio a las raíces, la conexión se verifica y conecta', async () => {
  assert.strictEqual(await conectar([cadena.raiz, cadena.intermedio]), 'ok');
});

test('Arcanum lleva el intermedio de Sectigo que falta en sud-ws.cloud.afip.gob.ar', () => {
  const certs = INTERMEDIOS_ARCA.map((p) => new X509Certificate(p));
  const ov = certs.find((c) => /CN=Sectigo Public Server Authentication CA OV R36/.test(c.subject));
  assert.ok(ov, 'falta Sectigo OV R36');
  assert.strictEqual(ov.fingerprint256, '65:42:D1:76:BE:D5:0F:19:3C:0C:E2:97:AE:44:EC:D8:A0:A8:6B:EC:2E:DE:68:27:69:34:40:59:B4:E7:85:30');
  assert.ok(ov.ca, 'es un certificado de autoridad');
});

test('cada intermedio está firmado por una raíz que Node ya trae (no se agrega confianza nueva)', () => {
  const raices = tls.rootCertificates.map((p) => new X509Certificate(p));
  for (const pem of INTERMEDIOS_ARCA) {
    const c = new X509Certificate(pem);
    const raiz = raices.find((r) => r.subject === c.issuer);
    assert.ok(raiz, `sin raíz conocida para ${c.subject}`);
    assert.ok(c.verify(raiz.publicKey), `${c.subject} no está firmado por ${raiz.subject}`);
  }
});

test('las opciones TLS de ARCA usan las raíces de Node más los intermedios', () => {
  const { ca } = tlsArca.OPCIONES_TLS_ARCA;
  assert.ok(Array.isArray(ca) && Object.isFrozen(ca));
  for (const pem of INTERMEDIOS_ARCA) assert.ok(ca.includes(pem));
  for (const pem of tls.rootCertificates.slice(0, 5)) assert.ok(ca.includes(pem), 'mantiene las raíces de Node');
});
