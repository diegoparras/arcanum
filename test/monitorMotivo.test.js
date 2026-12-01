'use strict';

// Monitor de servicios: muestra TODOS los servicios del catálogo. Los que tienen operación de
// prueba se chequean con ella; el resto, pidiendo su contrato (WSDL, sin credenciales). Cuando uno
// cae, el motivo se ve en el panel y queda una línea en el registro al cambiar de estado.

const { test } = require('node:test');
const assert = require('node:assert');

function dbFalsa(estados) {
  return async (sql) => {
    if (/DISTINCT ON \(service\)/.test(sql)) return { rows: estados };
    if (/sum\(importe_total\)/.test(sql)) return { rows: [{ hoy: 0, total: 0, monto_hoy: 0 }] };
    if (/por_vencer/.test(sql)) return { rows: [{ por_vencer: 0, vencidos: 0 }] };
    if (/FROM requests/.test(sql)) return { rows: [{ total: 0, errores: 0, lat: 0 }] };
    if (/access_tickets/.test(sql)) return { rows: [{ n: 0 }] };
    return { rows: [] };
  };
}

test('el panel lista todos los servicios: los caídos primero con su motivo, cómo se chequea cada uno y los dados de baja', async () => {
  const db = require('../src/db');
  const catalog = require('../src/catalog');
  const metrics = require('../src/services/metrics');
  const q = db.query; const list = catalog.list;
  const ahora = new Date();
  db.query = dbFalsa([
    { service: 'wsfev1', ok: true, latency_ms: 700, checked_at: ahora, detail: '' },
    { service: 'wsagr', ok: false, latency_ms: 740, checked_at: ahora, detail: 'ARCA respondió HTTP 404' },
    { service: 'wslpg', ok: true, latency_ms: 300, checked_at: ahora, detail: '' },
  ]);
  catalog.list = () => [
    { id: 'wsfev1', nombre: 'Factura Electrónica', dummyOp: 'FEDummy' },
    { id: 'wsagr', nombre: 'Reproweb', dummyOp: 'AGRDummy' },
    { id: 'wslpg', nombre: 'Granos' },
    { id: 'wscta', nombre: 'CETA' },
    { id: 'wsctg', nombre: 'CTG', baja: { reemplazo: 'wscpe' } },
    { id: 'apagado', nombre: 'Apagado', enabled: false },
  ];
  try {
    const r = await metrics.resumen();
    assert.deepStrictEqual(r.arca.map((a) => a.servicio), ['wsagr', 'wsfev1', 'wslpg', 'wscta', 'wsctg']);
    const por = Object.fromEntries(r.arca.map((a) => [a.servicio, a]));
    assert.strictEqual(por.wsagr.motivo, 'ARCA respondió HTTP 404');
    assert.strictEqual(por.wsagr.ok, false);
    assert.strictEqual(por.wsfev1.motivo, null);
    assert.strictEqual(por.wsfev1.chequeo, 'prueba');
    assert.strictEqual(por.wslpg.chequeo, 'contrato');
    assert.strictEqual(por.wscta.ok, null, 'sin chequeo todavía');
    assert.strictEqual(por.wsctg.chequeo, 'baja');
    assert.strictEqual(por.wsagr.nombre, 'Reproweb');
    assert.match(await metrics.prometheus(), /arcanum_servicio_up\{servicio="wsagr"\} 0/);
  } finally { db.query = q; catalog.list = list; }
});

test('el monitor deja una línea en el registro solo cuando un servicio cambia de estado', () => {
  const { avisarCambioDeEstado } = require('../src/daemon');
  const lineas = [];
  const log = (l) => lineas.push(l);
  const previo = new Map();
  avisarCambioDeEstado(previo, 'wsagr', false, 'ARCA respondió HTTP 404', log);
  avisarCambioDeEstado(previo, 'wsagr', false, 'ARCA respondió HTTP 404', log);
  avisarCambioDeEstado(previo, 'wsfev1', true, '', log);
  avisarCambioDeEstado(previo, 'wsagr', true, '', log);
  assert.strictEqual(lineas.length, 2);
  assert.match(lineas[0], /wsagr.*caído.*HTTP 404/);
  assert.match(lineas[1], /wsagr.*volvió/);
});

test('chequeo por contrato: pide el WSDL sin credenciales y da OK solo si llega un WSDL', async () => {
  const { chequearContrato } = require('../src/daemon');
  const pedidos = [];
  const fetchFalso = (respuesta) => async (url, opts) => { pedidos.push({ url, opts }); return respuesta; };
  const wsdl = { ok: true, status: 200, text: async () => '<?xml version="1.0"?><wsdl:definitions name="x"></wsdl:definitions>' };
  await chequearContrato({ endpoints: { homo: 'https://fwshomo.afip.gov.ar/wslpg/LpgService' } }, 'homo', fetchFalso(wsdl));
  assert.strictEqual(pedidos[0].url, 'https://fwshomo.afip.gov.ar/wslpg/LpgService?wsdl');
  assert.ok(!pedidos[0].opts.method || pedidos[0].opts.method === 'GET');
  assert.ok(!JSON.stringify(pedidos[0].opts.headers || {}).match(/token|sign/i));
  await chequearContrato({ endpoints: { homo: 'https://wswhomo.afip.gov.ar/wsagr/wsagr.asmx' } }, 'homo', fetchFalso(wsdl));
  assert.strictEqual(pedidos[1].url, 'https://wswhomo.afip.gov.ar/wsagr/wsagr.asmx?WSDL');
  await assert.rejects(chequearContrato({ endpoints: { homo: 'https://x.afip.gov.ar/a' } }, 'homo', fetchFalso({ ok: false, status: 404, text: async () => 'no' })), /HTTP 404/);
  await assert.rejects(chequearContrato({ endpoints: { homo: 'https://x.afip.gov.ar/a' } }, 'homo', fetchFalso({ ok: true, status: 200, text: async () => '<html>mantenimiento</html>' })), /no es un WSDL/);
  await assert.rejects(chequearContrato({ endpoints: { homo: 'https://evil.example.com/a' } }, 'homo', fetchFalso(wsdl)), /ARCA/);
});

test('chequeo por contrato: si la conexión falla, el motivo dice la causa real, no solo "fetch failed"', async () => {
  const { chequearContrato } = require('../src/daemon');
  const fallo = async () => { throw new Error('fetch failed', { cause: { code: 'ECONNRESET' } }); };
  await assert.rejects(chequearContrato({ endpoints: { homo: 'https://x.afip.gov.ar/a' } }, 'homo', fallo), /fetch failed \(ECONNRESET\)/);
});

test('el monitor no chequea los servicios con sinMonitor en su entorno, ni los apagados ni los dados de baja', () => {
  const { serviciosAMonitorear } = require('../src/daemon');
  const lista = [
    { id: 'a' }, { id: 'b', enabled: false }, { id: 'c', baja: { reemplazo: 'a' } }, { id: 'd', sinMonitor: { prod: 'no acepta conexiones de afuera' } },
  ];
  assert.deepStrictEqual(serviciosAMonitorear(lista, 'prod').map((s) => s.id), ['a']);
  assert.deepStrictEqual(serviciosAMonitorear(lista, 'homo').map((s) => s.id), ['a', 'd']);
});

test('el panel muestra los servicios sin chequeo con el motivo, sin contarlos como caídos', async () => {
  const db = require('../src/db');
  const catalog = require('../src/catalog');
  const metrics = require('../src/services/metrics');
  const { config } = require('../src/config');
  const q = db.query; const list = catalog.list; const env = config.env;
  db.query = dbFalsa([{ service: 'wssv', ok: false, latency_ms: 800, checked_at: new Date(), detail: 'viejo' }]);
  catalog.list = () => [{ id: 'wssv', nombre: 'WSSV', dummyOp: 'dummy', sinMonitor: { prod: 'Producción solo acepta prestadores habilitados.' } }];
  try {
    config.setEnv('prod');
    const [a] = (await metrics.resumen()).arca;
    assert.strictEqual(a.chequeo, 'sin-chequeo');
    assert.strictEqual(a.ok, null);
    assert.strictEqual(a.motivo, 'Producción solo acepta prestadores habilitados.');
    assert.doesNotMatch(await metrics.prometheus(), /servicio="wssv"/);
    config.setEnv('homo');
    const [h] = (await metrics.resumen()).arca;
    assert.strictEqual(h.chequeo, 'prueba');
    assert.strictEqual(h.ok, false);
  } finally { db.query = q; catalog.list = list; config.setEnv(env); }
});
