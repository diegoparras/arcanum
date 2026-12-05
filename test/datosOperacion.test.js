'use strict';

// Datos de la operación como los pide RCEL ("Comprobantes en línea"): actividades asociadas,
// condiciones de venta, referencia comercial, email del receptor, documentos válidos según la
// condición frente al IVA y el detalle por línea. Lo que ARCA recibe (Actividades) va en el XML;
// lo demás es para la representación impresa.

const { test } = require('node:test');
const assert = require('node:assert');

const op = require('../src/services/datosOperacion');
const wsfev1 = require('../src/services/wsfev1');
const { revisarComprobante } = require('../src/services/vistaPrevia');

test('condiciones de venta: códigos a texto, en el orden de RCEL', () => {
  assert.strictEqual(op.condicionVentaTexto(['transferencia', 'contado']), 'Contado, Transferencia Bancaria');
  assert.strictEqual(op.condicionVentaTexto([]), null);
  assert.strictEqual(op.condicionVentaTexto(undefined), null);
  assert.throws(() => op.condicionVentaTexto(['trueque']), (e) => e.httpStatus === 422 && /trueque/.test(e.message));
});

test('documentos válidos según la condición frente al IVA (como RCEL)', () => {
  assert.deepStrictEqual(op.documentosPara(1), [80]);
  assert.deepStrictEqual(op.documentosPara(6), [80]);
  assert.deepStrictEqual(op.documentosPara(9), [80, 91, 94, 99]);
  const cf = op.documentosPara(5);
  for (const d of [99, 80, 86, 87, 89, 90, 91, 96, 94, 0, 30]) assert.ok(cf.includes(d), `CF admite ${d}`);
});

test('actividades: ids numéricos, sin repetir; un id raro es 422', () => {
  assert.deepStrictEqual(op.normalizarActividades(['620100', 960990, { id: '620100' }]), [620100, 960990]);
  assert.deepStrictEqual(op.normalizarActividades(undefined), []);
  assert.throws(() => op.normalizarActividades(['abc']), (e) => e.httpStatus === 422);
});

test('referencia comercial: texto o lista, recortada', () => {
  assert.deepStrictEqual(op.normalizarReferencias(' OC 1234 '), ['OC 1234']);
  assert.deepStrictEqual(op.normalizarReferencias(['OC 1', '', '  ', 'Remito 9']), ['OC 1', 'Remito 9']);
  assert.deepStrictEqual(op.normalizarReferencias(undefined), []);
});

test('email del receptor: se valida la forma', () => {
  assert.strictEqual(op.normalizarEmail('  cliente@ejemplo.com '), 'cliente@ejemplo.com');
  assert.strictEqual(op.normalizarEmail(''), null);
  assert.throws(() => op.normalizarEmail('sin-arroba'), (e) => e.httpStatus === 422);
});

test('FECAESolicitar lleva las actividades después de Iva, como dice el WSDL', () => {
  const inv = {
    tipoDocReceptor: 99, nroDocReceptor: 0, importeTotal: 100, importeNeto: 100, condicionIvaReceptor: 5,
    actividades: [960990],
  };
  const xml = wsfev1.armarFeCAEReq(inv, { ptoVta: 4, tipoCbte: 11, concepto: 2, numero: 1, cbteFecha: '20261204' });
  assert.match(xml, /<ar:CondicionIVAReceptorId>5<\/ar:CondicionIVAReceptorId><ar:Actividades><ar:Actividad><ar:Id>960990<\/ar:Id><\/ar:Actividad><\/ar:Actividades><\/ar:FECAEDetRequest>/);
  const sin = wsfev1.armarFeCAEReq({ ...inv, actividades: [] }, { ptoVta: 4, tipoCbte: 11, concepto: 2, numero: 1, cbteFecha: '20261204' });
  assert.doesNotMatch(sin, /Actividades/);
});

test('el catálogo de ARCA de actividades se pide con FEParamGetActividades', () => {
  assert.deepStrictEqual(wsfev1.PARAMS.actividades, { method: 'FEParamGetActividades', item: 'ActividadesTipo' });
});

test('catálogos para la pantalla y el MCP: sin llamar a ARCA', () => {
  const c = op.catalogos();
  assert.ok(c.unidadesMedida.includes('unidades') && c.unidadesMedida.includes('kilogramos') && c.unidadesMedida.includes('otras unidades'));
  assert.strictEqual(c.alicuotasIva.find((a) => a.id === 6).porcentaje, 27);
  assert.strictEqual(c.alicuotasIva.find((a) => a.id === 3).porcentaje, 0);
  assert.strictEqual(c.alicuotasIva.find((a) => a.id === 8).porcentaje, 5);
  assert.strictEqual(c.alicuotasIva.find((a) => a.id === 9).porcentaje, 2.5);
  assert.ok(c.condicionesVenta.some((x) => x.codigo === 'tarjeta_credito'));
  assert.ok(c.condicionesIvaReceptor.some((x) => x.id === 16));
  assert.deepStrictEqual(c.documentosPorCondicion['1'], [80]);
  assert.ok(c.tiposTributo.some((t) => t.id === 99));
});

const BASE = {
  puntoVenta: 4, tipoComprobante: 11, concepto: 1, tipoDocReceptor: 99, nroDocReceptor: '0',
  condicionIvaReceptor: 5, importeNeto: 300, importeTotal: 300, idempotencyKey: 'x',
};

test('vista previa: Responsable Inscripto con otro documento que CUIT es advertencia (RCEL no lo deja)', () => {
  const r = revisarComprobante({ ...BASE, condicionIvaReceptor: 1, tipoDocReceptor: 96, nroDocReceptor: '30111222' });
  assert.ok(r.advertencias.some((p) => /Responsable Inscripto/.test(p) && /CUIT/.test(p)), r.advertencias.join(' | '));
  assert.ok(!r.problemas.some((p) => /Responsable Inscripto/.test(p)), r.problemas.join(' | '));
});

test('vista previa: con un documento distinto de 99 hace falta el número', () => {
  const r = revisarComprobante({ ...BASE, tipoDocReceptor: 96, nroDocReceptor: '' });
  assert.ok(r.problemas.some((p) => /número de documento/i.test(p)), r.problemas.join(' | '));
  const ok = revisarComprobante({ ...BASE, tipoDocReceptor: 96, nroDocReceptor: '30111222' });
  assert.ok(!ok.problemas.some((p) => /número de documento/i.test(p)), ok.problemas.join(' | '));
});

test('vista previa: documento 99 con un número distinto de 0 es advertencia', () => {
  const r = revisarComprobante({ ...BASE, tipoDocReceptor: 99, nroDocReceptor: '12345' });
  assert.ok(r.advertencias.some((a) => /99/.test(a) && /0/.test(a)), r.advertencias.join(' | '));
});

test('la condición de venta escrita a mano se guarda entera', () => {
  const larga = 'Cuenta corriente a 30, 60 y 90 días con cheque diferido '.repeat(4).trim();
  assert.strictEqual(op.extrasOperacion({ condicionVenta: larga }).condicionVenta, larga);
});

test('vista previa: avisa si las líneas no suman lo que se factura', () => {
  const items = [{ descripcion: 'A', cantidad: 1, precioUnitario: 100, subtotal: 100 }, { descripcion: 'B', cantidad: 1, precioUnitario: 150, subtotal: 150 }];
  const r = revisarComprobante({ ...BASE, items });
  assert.ok(r.advertencias.some((a) => /líneas/.test(a) && /250/.test(a)), r.advertencias.join(' | '));
  const ok = revisarComprobante({ ...BASE, items: [...items, { descripcion: 'C', cantidad: 1, precioUnitario: 50, subtotal: 50 }] });
  assert.ok(!ok.advertencias.some((a) => /líneas/.test(a)));
});

test('vista previa: condición de venta, actividad o email inválidos son problemas', () => {
  const r = revisarComprobante({ ...BASE, condicionesVenta: ['trueque'], actividades: ['x'], receptorEmail: 'nada' });
  assert.ok(r.problemas.some((p) => /trueque/.test(p)));
  assert.ok(r.problemas.some((p) => /actividad/i.test(p)));
  assert.ok(r.problemas.some((p) => /email/i.test(p)));
});

test('MCP: la vista previa acepta los datos de RCEL y hay una herramienta de catálogos', async () => {
  const { HERRAMIENTAS } = require('../src/mcp/herramientas');
  const vp = HERRAMIENTAS.find((x) => x.nombre === 'vista_previa_comprobante');
  for (const campo of ['items', 'tributos', 'actividades', 'condicionesVenta', 'referenciaComercial', 'receptorEmail', 'pagaEnMonedaExtranjera', 'fce', 'opcionales', 'decimales']) {
    assert.ok(vp.esquema.properties[campo], `vista_previa_comprobante acepta "${campo}"`);
  }
  assert.match(vp.esquema.properties.alicuotasIva.description, /6 = 27%/);
  const cat = HERRAMIENTAS.find((x) => x.nombre === 'catalogos_facturacion');
  const r = await cat.ejecutar({}, { principal: {} });
  assert.ok(r.unidadesMedida.includes('unidades'));
  assert.strictEqual(r.actividades, undefined, 'sin CUIT no consulta a ARCA');
  assert.ok(r.tiposComprobante.some((t) => t.id === 211 && t.fce), 'trae la FCE');
  assert.ok(r.remitos.some((t) => t.id === 91));
  assert.deepStrictEqual(vp.esquema.properties.fce.properties.transferencia.enum, ['SCA', 'ADC']);
  // La vista previa sigue sin poder emitir: no hay campo para pedir el email al emitir.
  assert.strictEqual(vp.esquema.properties.enviarPorEmail, undefined);
});
