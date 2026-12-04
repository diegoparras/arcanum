'use strict';

// API de emisión con los datos de RCEL: catálogos fijos por HTTP, cotización con la moneda
// validada antes de llamar a ARCA, y datos de la operación inválidos rechazados (422) antes de
// pedir el CAE.

const { test, before, after } = require('node:test');
const assert = require('node:assert');

process.env.ARCANUM_API_KEY = 'clave-de-prueba-rcel-1234567890abcdef';

const wsfev1 = require('../src/services/wsfev1');

const INV = {
  puntoVenta: 4, tipoComprobante: 11, concepto: 1, tipoDocReceptor: 99, nroDocReceptor: '0',
  condicionIvaReceptor: 5, importeNeto: 100, importeTotal: 100,
};

test('una condición de venta desconocida se rechaza antes de pedir el CAE', async () => {
  await assert.rejects(wsfev1.authorizeInvoice('20111111112', { ...INV, condicionesVenta: ['trueque'] }),
    (e) => e.httpStatus === 422 && /trueque/.test(e.message));
});

test('una actividad o un email inválidos se rechazan antes de pedir el CAE', async () => {
  await assert.rejects(wsfev1.authorizeInvoice('20111111112', { ...INV, actividades: ['servicios'] }), (e) => e.httpStatus === 422);
  await assert.rejects(wsfev1.authorizeInvoice('20111111112', { ...INV, receptorEmail: 'sin-arroba' }), (e) => e.httpStatus === 422);
});

test('importes negativos se rechazan antes de pedir el CAE', async () => {
  await assert.rejects(wsfev1.authorizeInvoice('20111111112', { ...INV, importeNeto: -50, importeTotal: -50 }),
    (e) => e.httpStatus === 422 && /negativ/.test(e.message));
  // Una alícuota con base negativa aunque el total cierre.
  await assert.rejects(wsfev1.authorizeInvoice('20111111112', {
    ...INV, tipoComprobante: 6, importeNeto: 50, importeIva: 15.75, importeTotal: 65.75,
    alicuotasIva: [{ id: 5, baseImponible: 100, importe: 21 }, { id: 4, baseImponible: -50, importe: -5.25 }],
  }), (e) => e.httpStatus === 422 && /negativ/.test(e.message));
});

test('la cotización valida la moneda sin llamar a ARCA', async () => {
  await assert.rejects(wsfev1.cotizacion('20111111112', 'PES'), (e) => e.httpStatus === 400);
  await assert.rejects(wsfev1.cotizacion('20111111112', 'dolares'), (e) => e.httpStatus === 400);
});

let server; let base;
before(async () => {
  ({ server } = require('../src/server'));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); });

test('GET /api/wsfev1/catalogos: con clave devuelve los catálogos de RCEL', async () => {
  assert.strictEqual((await fetch(base + '/api/wsfev1/catalogos')).status, 401);
  const r = await fetch(base + '/api/wsfev1/catalogos', { headers: { 'X-API-Key': process.env.ARCANUM_API_KEY } });
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.ok(j.ok);
  assert.ok(j.unidadesMedida.includes('kilogramos'));
  assert.deepStrictEqual(j.documentosPorCondicion['9'], [80, 91, 94, 99]);
  assert.ok(j.condicionesVenta.some((x) => x.codigo === 'transferencia'));
});

test('GET /api/wsfev1/cotizacion: moneda inválida es 400', async () => {
  const r = await fetch(base + '/api/wsfev1/cotizacion?cuit=20111111112&moneda=PES', { headers: { 'X-API-Key': process.env.ARCANUM_API_KEY } });
  assert.strictEqual(r.status, 400);
});
