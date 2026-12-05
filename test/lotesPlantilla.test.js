'use strict';

// Facturador masivo: plantilla CSV para descargar y completar en Excel, lectura del CSV tal como lo
// guarda Excel en castellano (punto y coma, coma decimal, comillas, BOM) y las columnas nuevas
// "descripcion" (sale en el PDF) y "condicionIva" (la pide ARCA desde la RG 5616).

const { test, before, after } = require('node:test');
const assert = require('node:assert');

process.env.ARCANUM_API_KEY = 'clave-de-prueba-plantilla-1234567890';

const db = require('../src/db');
const wsfev1 = require('../src/services/wsfev1');
const lotes = require('../src/services/lotes');

const { parseCsv, normItem, n } = lotes._internos;

test('la plantilla es un CSV para Excel: BOM, punto y coma y todas las columnas', () => {
  const csv = lotes.plantillaCsv();
  assert.ok(csv.startsWith('﻿'), 'lleva BOM para que Excel lea bien los acentos');
  const [cabecera] = csv.replace(/^﻿/, '').split('\r\n');
  assert.deepStrictEqual(cabecera.split(';'), [
    'nombre', 'cuit', 'docTipo', 'docNro', 'condicionIva', 'email', 'tipoComprobante', 'puntoVenta',
    'concepto', 'descripcion', 'importeNeto', 'importeIva', 'importeTotal', 'periodo',
    'condicionesVenta', 'referenciaComercial', 'actividades',
  ]);
});

test('la plantilla, tal cual se descarga, se carga como lote válido', () => {
  const filas = parseCsv(lotes.plantillaCsv()).map(normItem);
  assert.ok(filas.length >= 2);
  for (const f of filas) {
    assert.ok(f.importe_total > 0, 'cada fila de ejemplo tiene total');
    assert.ok(f.tipo_comprobante && f.punto_venta, 'tipo y punto de venta');
    assert.ok(f.descripcion, 'cada fila de ejemplo tiene descripción');
    assert.ok([1, 4, 5, 6].includes(f.condicion_iva), 'condición de IVA válida');
  }
});

test('lee comillas, separadores dentro de comillas, comillas dobles, BOM y fin de línea de Windows', () => {
  const csv = '﻿nombre;descripcion;importeTotal\r\n"Pérez; Juan";"Honorarios ""noviembre""; consultoría";"1.234,56"\r\n\r\n';
  const [f] = parseCsv(csv);
  assert.strictEqual(f.nombre, 'Pérez; Juan');
  assert.strictEqual(f.descripcion, 'Honorarios "noviembre"; consultoría');
  assert.strictEqual(normItem(f).importe_total, 1234.56);
});

test('sigue leyendo el CSV con comas de antes', () => {
  const [f] = parseCsv('nombre,cuit,tipoComprobante,puntoVenta,importeTotal\nDr. Perez,20111111112,11,1,12100.5');
  const it = normItem(f);
  assert.strictEqual(it.nombre, 'Dr. Perez');
  assert.strictEqual(it.tipo_comprobante, 11);
  assert.strictEqual(it.importe_total, 12100.5);
});

test('importes con coma o punto decimal, con o sin separador de miles', () => {
  assert.strictEqual(n('12100'), 12100);
  assert.strictEqual(n('12100.50'), 12100.5);
  assert.strictEqual(n('12100,50'), 12100.5);
  assert.strictEqual(n('1.234.567,89'), 1234567.89);
  assert.strictEqual(n(' 8500,5 '), 8500.5);
  assert.strictEqual(n(1500), 1500);
  assert.strictEqual(n(''), null);
  assert.strictEqual(n('abc'), null);
});

test('descripción: se guarda limpia, hasta 500 caracteres; condición de IVA como número', () => {
  const it = normItem({ descripcion: '  Honorarios\tnoviembre\u0000  ', condicionIva: '6' });
  assert.strictEqual(it.descripcion, 'Honorarios noviembre');
  assert.strictEqual(it.condicion_iva, 6);
  assert.strictEqual(normItem({ descripcion: 'x'.repeat(900) }).descripcion.length, 500);
  assert.strictEqual(normItem({}).descripcion, null);
  assert.strictEqual(normItem({}).condicion_iva, null);
});

test('una condición de IVA que no es de ARCA se rechaza al cargar', () => {
  assert.throws(() => normItem({ condicionIva: '99' }), (e) => e.httpStatus === 422 && /condici[oó]n de IVA/i.test(e.message));
});

async function emitirConItem(item) {
  const original = { query: db.query, authorize: wsfev1.authorizeInvoice };
  let enviado = null;
  db.query = async (sql) => {
    if (/SELECT \* FROM lotes WHERE/i.test(sql)) return { rows: [{ id: 1, cuit: '20111111112' }] };
    if (/UPDATE lote_items SET estado='emitiendo'/i.test(sql)) return { rows: [{ id: 7, lote_id: 1, concepto: 2, doc_tipo: 99, doc_nro: '0', ...item }] };
    return { rows: [] };
  };
  wsfev1.authorizeInvoice = async (cuit, inv) => { enviado = inv; return { aprobado: true, cae: '1', numero: 1, caeVencimiento: '20261231' }; };
  try { await lotes.emitirItem(1, 7); } finally { db.query = original.query; wsfev1.authorizeInvoice = original.authorize; }
  return enviado;
}

test('al emitir, la descripción del ítem va al PDF y la condición de IVA a ARCA', async () => {
  const inv = await emitirConItem({ tipo_comprobante: 11, punto_venta: 1, importe_total: 8500, descripcion: 'Honorarios noviembre', condicion_iva: 5 });
  assert.strictEqual(inv.condicionIvaReceptor, 5);
  assert.deepStrictEqual(inv.items, [{ descripcion: 'Honorarios noviembre', cantidad: 1, unidadMedida: 'unidades', precioUnitario: 8500, subtotal: 8500 }]);
});

test('Factura A: la línea de detalle va por el neto', async () => {
  const inv = await emitirConItem({ tipo_comprobante: 1, punto_venta: 1, importe_neto: 1000, importe_iva: 210, importe_total: 1210, descripcion: 'Servicio', condicion_iva: 1 });
  assert.strictEqual(inv.items[0].subtotal, 1000);
});

test('sin descripción no manda items y sin condición usa la que vino en el pedido', async () => {
  const inv = await emitirConItem({ tipo_comprobante: 11, punto_venta: 1, importe_total: 100 });
  assert.strictEqual(inv.items, undefined);
  assert.strictEqual(inv.condicionIvaReceptor, undefined);
});

let server; let base;
before(async () => {
  ({ server } = require('../src/server'));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); });

test('GET /api/lotes/plantilla.csv descarga la plantilla (y no la toma por un número de lote)', async () => {
  const sinClave = await fetch(base + '/api/lotes/plantilla.csv');
  assert.strictEqual(sinClave.status, 401);
  const r = await fetch(base + '/api/lotes/plantilla.csv', { headers: { 'X-API-Key': process.env.ARCANUM_API_KEY } });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="plantilla-lote\.csv"/);
  assert.deepStrictEqual(Buffer.from(await r.arrayBuffer()), Buffer.from(lotes.plantillaCsv(), 'utf8'));
});
