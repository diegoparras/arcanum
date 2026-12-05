'use strict';

// Lo que faltaba de RCEL: Factura de Crédito Electrónica MiPyME (CBU, alias, transferencia SCA/ADC,
// anulación), recibos, remitos y demás comprobantes asociados según el tipo (manual WSFEv1 4.8,
// errores 10040 y 10153-10216), envío del PDF por email, detalle de otros tributos y decimales en
// el PDF, y los datos de la operación en los lotes.

const { test } = require('node:test');
const assert = require('node:assert');

const op = require('../src/services/datosOperacion');
const wsfev1 = require('../src/services/wsfev1');
const pdf = require('../src/services/pdf');
const { revisarComprobante } = require('../src/services/vistaPrevia');
const { textoPdf } = require('./fixtures/textoPdf');

const CBU = '2850590940090418135201';
const EMISOR_CUIT = '20111111112';
const XML = (inv, o = {}) => wsfev1.armarFeCAEReq(inv, { ptoVta: 4, tipoCbte: inv.tipoComprobante, concepto: inv.concepto || 1, numero: 7, cbteFecha: '20261204', ...o });
const FCE_C = {
  tipoComprobante: 211, concepto: 1, tipoDocReceptor: 80, nroDocReceptor: '30500010912', condicionIvaReceptor: 1,
  importeNeto: 5000000, importeTotal: 5000000, fechaVtoPago: '2027-01-03',
  fce: { cbu: CBU, alias: 'mi.alias.cobro', transferencia: 'SCA' },
};

// ---------- Factura de Crédito Electrónica MiPyME ----------

test('CBU: 22 dígitos con sus dos dígitos verificadores', () => {
  assert.strictEqual(op.cbuValido(CBU), true);
  assert.strictEqual(op.cbuValido('2850590940090418135202'), false);
  assert.strictEqual(op.cbuValido('285059094009041813520'), false);
  assert.strictEqual(op.cbuValido(''), false);
});

test('FCE factura: CBU (2101), alias (2102) y transferencia (27) como opcionales', () => {
  const ex = op.extrasOperacion(FCE_C, { cuit: EMISOR_CUIT });
  assert.deepStrictEqual(ex.opcionales, [{ id: '2101', valor: CBU }, { id: '2102', valor: 'mi.alias.cobro' }, { id: '27', valor: 'SCA' }]);
});

test('FCE factura: sin CBU, con CBU inválido, sin transferencia o sin vencimiento de pago es 422', () => {
  const mal = (cambio) => assert.throws(() => op.extrasOperacion({ ...FCE_C, ...cambio }, { cuit: EMISOR_CUIT }), (e) => e.httpStatus === 422, JSON.stringify(cambio));
  mal({ fce: { transferencia: 'SCA' } });
  mal({ fce: { cbu: '2850590940090418135202', transferencia: 'SCA' } });
  mal({ fce: { cbu: CBU } });
  mal({ fce: { cbu: CBU, transferencia: 'XYZ' } });
  mal({ fce: { cbu: CBU, transferencia: 'SCA', alias: 'ab' } });
  mal({ fechaVtoPago: undefined });
  mal({ fce: { cbu: CBU, transferencia: 'SCA', anulacion: true } });
});

test('FCE nota: anulación (22) obligatoria, sin CBU; el asociado lleva el CUIT del emisor y su fecha', () => {
  const nota = {
    tipoComprobante: 213, concepto: 1, importeNeto: 1000, importeTotal: 1000, fce: { anulacion: false },
    comprobantesAsociados: [{ tipo: 211, puntoVenta: 4, numero: 7, fecha: '2026-12-01' }],
  };
  const ex = op.extrasOperacion(nota, { cuit: EMISOR_CUIT });
  assert.deepStrictEqual(ex.opcionales, [{ id: '22', valor: 'N' }]);
  assert.deepStrictEqual(ex.comprobantesAsociados, [{ tipo: 211, puntoVenta: 4, numero: 7, fecha: '2026-12-01', cuit: EMISOR_CUIT }]);
  assert.throws(() => op.extrasOperacion({ ...nota, fce: {} }, { cuit: EMISOR_CUIT }), (e) => e.httpStatus === 422 && /anulaci/i.test(e.message));
  assert.throws(() => op.extrasOperacion({ ...nota, fce: { anulacion: false, cbu: CBU } }, { cuit: EMISOR_CUIT }), (e) => e.httpStatus === 422);
  assert.throws(() => op.extrasOperacion({ ...nota, comprobantesAsociados: [{ tipo: 211, puntoVenta: 4, numero: 7 }] }, { cuit: EMISOR_CUIT }),
    (e) => e.httpStatus === 422 && /fecha/i.test(e.message));
});

test('datos de FCE en un comprobante que no es FCE: 422 (ARCA, error 10169)', () => {
  assert.throws(() => op.extrasOperacion({ tipoComprobante: 11, fce: { cbu: CBU, transferencia: 'SCA' } }), (e) => e.httpStatus === 422);
  assert.throws(() => op.extrasOperacion({ tipoComprobante: 11, opcionales: [{ id: '2101', valor: CBU }] }), (e) => e.httpStatus === 422);
});

test('opcionales sueltos de otros regímenes pasan tal cual', () => {
  assert.deepStrictEqual(op.extrasOperacion({ tipoComprobante: 6, opcionales: [{ id: 17, valor: '1' }] }).opcionales, [{ id: '17', valor: '1' }]);
});

test('XML de FCE factura: FchVtoPago aun en productos y Opcionales entre Iva y Actividades', () => {
  const inv = { ...FCE_C, ...op.extrasOperacion(FCE_C, { cuit: EMISOR_CUIT }), actividades: [960990] };
  const xml = XML(inv);
  assert.match(xml, /<ar:FchVtoPago>20270103<\/ar:FchVtoPago>/);
  assert.doesNotMatch(xml, /FchServDesde/);
  assert.match(xml, /<ar:Opcionales><ar:Opcional><ar:Id>2101<\/ar:Id><ar:Valor>2850590940090418135201<\/ar:Valor><\/ar:Opcional>.*<ar:Id>27<\/ar:Id><ar:Valor>SCA<\/ar:Valor><\/ar:Opcional><\/ar:Opcionales><ar:Actividades>/);
});

test('XML de FCE nota sin anulación: sin FchVtoPago aunque sea de servicios (error 10175)', () => {
  const nota = { tipoComprobante: 213, concepto: 2, importeNeto: 1000, importeTotal: 1000, fce: { anulacion: false }, fechaVtoPago: '2027-01-03',
    comprobantesAsociados: [{ tipo: 211, puntoVenta: 4, numero: 7, fecha: '2026-12-01' }] };
  const xml = XML({ ...nota, ...op.extrasOperacion(nota, { cuit: EMISOR_CUIT }) });
  assert.match(xml, /<ar:FchServDesde>/);
  assert.doesNotMatch(xml, /FchVtoPago/);
  assert.match(xml, /<ar:Cuit>20111111112<\/ar:Cuit><ar:CbteFch>20261201<\/ar:CbteFch>/);
  assert.match(xml, /<ar:Opcional><ar:Id>22<\/ar:Id><ar:Valor>N<\/ar:Valor><\/ar:Opcional>/);
});

test('FCE: los datos inválidos se rechazan antes de pedir el CAE', async () => {
  await assert.rejects(wsfev1.authorizeInvoice(EMISOR_CUIT, { ...FCE_C, puntoVenta: 4, fce: { transferencia: 'SCA' } }), (e) => e.httpStatus === 422 && /CBU/.test(e.message));
});

// ---------- Recibos y comprobantes asociados ----------

test('recibos y FCE tienen nombre y letra en la vista previa y en el PDF', async () => {
  const r = revisarComprobante({ puntoVenta: 4, tipoComprobante: 15, concepto: 2, tipoDocReceptor: 99, nroDocReceptor: '0', condicionIvaReceptor: 5, importeNeto: 100, importeTotal: 100 });
  assert.strictEqual(r.datos.tipoNombre, 'Recibo C');
  assert.strictEqual(r.datos.letra, 'C');
  assert.ok(!r.problemas.some((p) => /tipo/i.test(p)), r.problemas.join(' | '));
  const cmp = { cuit: EMISOR_CUIT, punto_venta: 4, tipo_cbte: 211, numero: 7, fecha: '2026-12-04', cae: '1', cae_vto: '2026-12-14', importe_total: 5000000, doc_tipo: 80, doc_nro: '30500010912',
    raw: { concepto: 1, fechaVtoPago: '2027-01-03', opcionales: [{ id: '2101', valor: CBU }, { id: '27', valor: 'SCA' }] } };
  const t = textoPdf(await pdf.generar(cmp, { razonSocial: 'EMISOR' }, { modelo: 'arca', copias: 1 }));
  assert.match(t, /FACTURA DE CR.DITO ELECTR.NICA/);
  assert.match(t, /CBU del Emisor/);
  assert.ok(t.includes(CBU));
  assert.match(t, /SCA/);
  assert.match(t, /03\/01\/2027/);
  const rec = textoPdf(await pdf.generar({ ...cmp, tipo_cbte: 15, raw: { concepto: 2 } }, { razonSocial: 'EMISOR' }, { modelo: 'arca', copias: 1 }));
  assert.match(rec, /RECIBO/);
});

test('comprobantes asociables según el tipo (manual WSFEv1, error 10040)', () => {
  assert.deepStrictEqual(op.asociables(11), []);
  assert.deepStrictEqual(op.asociables(15), []);
  assert.ok(op.asociables(13).includes(11) && op.asociables(13).includes(15));
  assert.ok(op.asociables(1).includes(991) && op.asociables(1).includes(88));
  assert.ok(op.asociables(211).includes(995) && op.asociables(211).includes(91));
  assert.deepStrictEqual(op.asociables(213).filter((t) => t < 900 && t !== 91 && t !== 88), [211, 212, 213]);
  const c = op.catalogos();
  assert.ok(c.tiposComprobante.some((t) => t.id === 15 && /Recibo C/.test(t.nombre)));
  assert.ok(c.tiposComprobante.some((t) => t.id === 211));
  assert.ok(c.remitos.some((r) => r.id === 995 && /C.rnico/i.test(r.nombre)));
  assert.deepStrictEqual(c.asociablesPorTipo['11'], []);
});

test('vista previa: un asociado que ARCA no admite para ese tipo es advertencia', () => {
  const r = revisarComprobante({ puntoVenta: 4, tipoComprobante: 11, concepto: 1, tipoDocReceptor: 99, nroDocReceptor: '0', condicionIvaReceptor: 5, importeNeto: 100, importeTotal: 100,
    comprobantesAsociados: [{ tipo: 91, puntoVenta: 1, numero: 3 }] });
  assert.ok(r.advertencias.some((a) => /asociad/i.test(a) && /11|Factura C/.test(a)), r.advertencias.join(' | '));
});

test('vista previa: FCE sin CBU es problema', () => {
  const r = revisarComprobante({ ...FCE_C, puntoVenta: 4, fce: { transferencia: 'SCA' } });
  assert.ok(r.problemas.some((p) => /CBU/.test(p)), r.problemas.join(' | '));
});

// ---------- PDF: otros tributos y decimales ----------

test('PDF: detalle de otros tributos en los dos modelos', async () => {
  const cmp = { cuit: EMISOR_CUIT, punto_venta: 4, tipo_cbte: 11, numero: 8, fecha: '2026-12-04', cae: '1', cae_vto: '2026-12-14', importe_total: 1030, doc_tipo: 99, doc_nro: '0',
    raw: { concepto: 1, importeNeto: 1000, importeTributos: 30, tributos: [{ id: 2, descripcion: 'Percepción IIBB CABA', baseImponible: 1000, alicuota: 3, importe: 30 }] } };
  for (const modelo of ['arca', 'arcanum']) {
    const t = textoPdf(await pdf.generar(cmp, { razonSocial: 'EMISOR' }, { modelo, copias: 1 }));
    assert.match(t, /Otros tributos/i, modelo);
    assert.ok(t.includes('Percepción IIBB CABA'), modelo);
    assert.ok(t.includes('30,00'), modelo);
  }
});

test('PDF: precio unitario y cantidad con los decimales elegidos', async () => {
  const cmp = { cuit: EMISOR_CUIT, punto_venta: 4, tipo_cbte: 11, numero: 9, fecha: '2026-12-04', cae: '1', cae_vto: '2026-12-14', importe_total: 12.35, doc_tipo: 99, doc_nro: '0',
    raw: { concepto: 1, decimales: 4, items: [{ descripcion: 'Tornillo', cantidad: 1.5, precioUnitario: 8.2333, subtotal: 12.35 }] } };
  const t = textoPdf(await pdf.generar(cmp, { razonSocial: 'EMISOR' }, { modelo: 'arca', copias: 1 }));
  assert.ok(t.includes('8,2333'), t);
  assert.ok(t.includes('1,5000'));
  assert.ok(t.includes('12,35'));
});

test('decimales: de 2 a 6; otro valor es 422', () => {
  assert.strictEqual(op.extrasOperacion({ decimales: 4 }).decimales, 4);
  assert.strictEqual(op.extrasOperacion({}).decimales, 2);
  assert.throws(() => op.extrasOperacion({ decimales: 9 }), (e) => e.httpStatus === 422);
});

// ---------- Envío por email ----------

function fakes({ raw = {}, origen = 'emitido', smtp = true } = {}) {
  const enviados = []; const registrados = [];
  const cmp = { id: 33, cuit: EMISOR_CUIT, punto_venta: 4, tipo_cbte: 11, numero: 125, fecha: '2026-12-04', cae: '76543210987654', cae_vto: '2026-12-14',
    importe_total: 1500, doc_tipo: 80, doc_nro: '30500010912', origen, raw: { receptorNombre: 'Cliente SA', receptorEmail: 'pagos@cliente.com.ar', ...raw } };
  const envio = require('../src/services/envioComprobante').crear({
    comprobantes: { get: async () => cmp, registrarEnvio: async (id, e) => registrados.push([id, e]) },
    mailer: { puedeEnviar: () => smtp, enviarConAdjunto: async (m) => { enviados.push(m); } },
    armarPdf: async () => ({ buf: Buffer.from('%PDF-falso'), nombre: '20111111112_011_00004_00000125.pdf' }),
    emisorDe: async () => ({ razonSocial: 'Estudio Demo' }),
  });
  return { envio, enviados, registrados };
}

test('email: manda el PDF al email del receptor y deja registro', async () => {
  const { envio, enviados, registrados } = fakes();
  const r = await envio.enviar(EMISOR_CUIT, 4, 11, 125);
  assert.deepStrictEqual(r, { enviado: true, to: 'pagos@cliente.com.ar', archivo: '20111111112_011_00004_00000125.pdf' });
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(enviados[0].to, 'pagos@cliente.com.ar');
  assert.match(enviados[0].subject, /Factura C 00004-00000125/);
  assert.match(enviados[0].subject, /Estudio Demo/);
  assert.match(enviados[0].text, /76543210987654/);
  assert.match(enviados[0].text, /1\.500,00/);
  assert.strictEqual(enviados[0].attachments[0].filename, '20111111112_011_00004_00000125.pdf');
  assert.strictEqual(enviados[0].attachments[0].contentType, 'application/pdf');
  assert.strictEqual(registrados[0][0], 33);
  assert.strictEqual(registrados[0][1].to, 'pagos@cliente.com.ar');
});

test('email: otra dirección si se pide; sin dirección, inválida, sin SMTP o importado es error claro', async () => {
  let f = fakes();
  assert.strictEqual((await f.envio.enviar(EMISOR_CUIT, 4, 11, 125, { email: 'otro@ejemplo.com' })).to, 'otro@ejemplo.com');
  await assert.rejects(f.envio.enviar(EMISOR_CUIT, 4, 11, 125, { email: 'a@b.com\nBcc: x@y.com' }), (e) => e.httpStatus === 422);
  f = fakes({ raw: { receptorEmail: null } });
  await assert.rejects(f.envio.enviar(EMISOR_CUIT, 4, 11, 125), (e) => e.httpStatus === 422 && /email/i.test(e.message));
  f = fakes({ smtp: false });
  await assert.rejects(f.envio.enviar(EMISOR_CUIT, 4, 11, 125), (e) => e.httpStatus === 422 && /SMTP/.test(e.message));
  f = fakes({ origen: 'importado' });
  await assert.rejects(f.envio.enviar(EMISOR_CUIT, 4, 11, 125), (e) => e.httpStatus === 409);
});

test('email después de emitir: nunca hace fallar la emisión', async () => {
  const { envio } = fakes({ smtp: false });
  const r = await envio.despuesDeEmitir({ aprobado: true, cuit: EMISOR_CUIT, puntoVenta: 4, tipoComprobante: 11, numero: 125 }, { enviarPorEmail: true });
  assert.strictEqual(r.enviado, false);
  assert.match(r.error, /SMTP/);
  assert.strictEqual(await envio.despuesDeEmitir({ aprobado: true }, {}), undefined);
  assert.strictEqual(await envio.despuesDeEmitir({ aprobado: false }, { enviarPorEmail: true }), undefined);
});

// ---------- Lotes ----------

test('lotes: condiciones de venta, referencia y actividades por fila; el email va al comprobante', () => {
  const lotes = require('../src/services/lotes');
  const { normItem, invDeItem } = lotes._internos;
  const it = normItem({ tipoComprobante: '11', puntoVenta: '4', concepto: '2', importeTotal: '1500', email: 'pagos@cliente.com.ar',
    condicionesVenta: 'transferencia|cuenta_corriente', referenciaComercial: 'OC 77', actividades: '620100', periodo: '2026-11' });
  assert.deepStrictEqual(it.extras, { condicionesVenta: ['transferencia', 'cuenta_corriente'], referenciaComercial: ['OC 77'], actividades: [620100] });
  assert.throws(() => normItem({ condicionesVenta: 'trueque' }), (e) => e.httpStatus === 422);
  const inv = invDeItem({ ...it, id: 7 }, 1, {});
  assert.deepStrictEqual(inv.condicionesVenta, ['transferencia', 'cuenta_corriente']);
  assert.deepStrictEqual(inv.referenciaComercial, ['OC 77']);
  assert.deepStrictEqual(inv.actividades, [620100]);
  assert.strictEqual(inv.receptorEmail, 'pagos@cliente.com.ar');
  assert.strictEqual(inv.fechaServicioDesde, '2026-11-01');
  assert.strictEqual(inv.fechaServicioHasta, '2026-11-30');
  assert.strictEqual(invDeItem({ ...it, id: 7 }, 1, { enviarPorEmail: true }).enviarPorEmail, true);
});

test('lotes: la plantilla trae las columnas nuevas al final', () => {
  const lotes = require('../src/services/lotes');
  const [cab] = lotes.plantillaCsv().replace(/^﻿/, '').split('\r\n');
  assert.deepStrictEqual(cab.split(';').slice(-3), ['condicionesVenta', 'referenciaComercial', 'actividades']);
});
