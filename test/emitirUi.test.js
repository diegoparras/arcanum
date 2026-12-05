'use strict';

// Pantalla Emitir con los mismos datos que "Comprobantes en línea" (RCEL) de ARCA: detalle por
// líneas (código, producto, cantidad, unidad, precio, bonificación, alícuota), otros tributos,
// período de servicios, moneda extranjera, actividades, condiciones de venta, comprobantes
// asociados y documentos según la condición frente al IVA. Los importes que van a ARCA salen de
// las líneas: A suma el IVA a precios netos, B lo separa de precios finales y C no lo discrimina.

const { test } = require('node:test');
const assert = require('node:assert');
const { cargarUi } = require('./fixtures/uiHarness');

async function pantalla({ tipo = 11, condicion = 5, smtp = false, responder = () => undefined } = {}) {
  const { ui, $, pedidos, envios } = cargarUi((url) => (url === '/api/tenants'
    ? { ok: true, tenants: [{ cuit: '20111111112', nombre: 'Demo', tieneCertificado: true }] } : responder(url)), { estricto: true });
  ui.SMTP = smtp;
  await ui.vEmitir();
  $('#e_cuit').value = '20111111112';
  $('#e_pv').value = '4';
  $('#e_concepto').value = '1';
  $('#e_fecha').value = '2026-12-04';
  $('#e_contingencia').checked = true;
  $('#e_mext').checked = false;
  $('#e_pdfmodelo').value = 'arca';
  $('#e_condiva').value = String(condicion);
  ui.emCambioCondIva();
  // Receptor válido: consumidor final sin identificar, o el CUIT de ejemplo de la documentación.
  if (condicion === 5) { $('#e_doctipo').value = '99'; ui.emCambioDoc(); } else $('#e_docnro').value = '30500010912';
  $('#e_tipo').value = String(tipo);
  ui.emCambioTipo();
  const linea = (i, campos) => { for (const [k, v] of Object.entries(campos)) ui.emSet('items', i, k, v); };
  const cuerpo = () => JSON.parse(JSON.stringify(ui.cuerpoEmision()));
  const mando = (p) => pedidos.some((u) => u.startsWith(p));
  const enviado = (p) => { const e = envios.find((x) => x.url === p); return e && JSON.parse(e.body); };
  return { ui, $, linea, cuerpo, mando, enviado };
}
const tick = () => new Promise((ok) => { setTimeout(ok, 0); });
const EMITIR = '/api/wsfev1/comprobantes';
const PREVIA = '/api/wsfev1/comprobantes/vista-previa';

test('Factura C: el total sale de las líneas y no lleva IVA', async () => {
  const { linea, cuerpo, $ } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: '  Honorarios noviembre ', cantidad: '2', precioUnitario: '150' });
  const b = cuerpo();
  assert.strictEqual(b.tipoComprobante, 11);
  assert.strictEqual(b.importeNeto, 300);
  assert.strictEqual(b.importeIva, 0);
  assert.strictEqual(b.importeTotal, 300);
  assert.deepStrictEqual(b.alicuotasIva, []);
  assert.deepStrictEqual(b.items, [{ descripcion: 'Honorarios noviembre', cantidad: 2, unidadMedida: 'unidades', precioUnitario: 150, bonifPct: 0, importeBonificacion: 0, subtotal: 300 }]);
  assert.match($('#e_totales').innerHTML, /Importe total/);
  assert.doesNotMatch($('#e_totales').innerHTML, /IVA/);
});

test('la bonificación descuenta de la línea; código y unidad viajan al PDF', async () => {
  const { linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { codigo: 'SRV-1', descripcion: 'Soporte', cantidad: '1', precioUnitario: '1000', bonifPct: '10', unidadMedida: 'otras unidades' });
  const b = cuerpo();
  assert.strictEqual(b.importeTotal, 900);
  assert.deepStrictEqual(b.items, [{ codigo: 'SRV-1', descripcion: 'Soporte', cantidad: 1, unidadMedida: 'otras unidades', precioUnitario: 1000, bonifPct: 10, importeBonificacion: 100, subtotal: 900 }]);
});

test('montos escritos en castellano: "1.234,50" es mil doscientos treinta y cuatro con cincuenta', async () => {
  const { linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Producto', cantidad: '2', precioUnitario: '1.234,50' });
  assert.strictEqual(cuerpo().importeTotal, 2469);
});

test('Factura A: precios sin IVA; IVA por alícuota (con los ids reales de ARCA) y líneas exentas', async () => {
  const { ui, linea, cuerpo } = await pantalla({ tipo: 1, condicion: 1 });
  linea(0, { descripcion: 'Equipo', cantidad: '1', precioUnitario: '1000', alicuotaIva: '5' });
  ui.emAgregar('items');
  linea(1, { descripcion: 'Libro', cantidad: '2', precioUnitario: '100', alicuotaIva: '4' });
  ui.emAgregar('items');
  linea(2, { descripcion: 'Servicio exento', cantidad: '1', precioUnitario: '50', alicuotaIva: 'E' });
  ui.emAgregar('items');
  linea(3, { descripcion: 'Bebida', cantidad: '1', precioUnitario: '100', alicuotaIva: '6' });
  const b = cuerpo();
  assert.deepStrictEqual(b.alicuotasIva, [
    { id: 5, baseImponible: 1000, importe: 210 }, { id: 4, baseImponible: 200, importe: 21 }, { id: 6, baseImponible: 100, importe: 27 },
  ]);
  assert.strictEqual(b.importeNeto, 1300);
  assert.strictEqual(b.importeIva, 258);
  assert.strictEqual(b.importeExento, 50);
  assert.strictEqual(b.importeTotal, 1608);
  assert.deepStrictEqual(b.items.map((x) => [x.alicuotaIva, x.subtotal, x.subtotalConIva]), [[5, 1000, 1210], [4, 200, 221], ['E', 50, 50], [6, 100, 127]]);
});

test('Factura B: precios finales; el neto y el IVA se separan y cierran con el total', async () => {
  const { ui, linea, cuerpo } = await pantalla({ tipo: 6 });
  linea(0, { descripcion: 'Venta', cantidad: '1', precioUnitario: '1210', alicuotaIva: '5' });
  ui.emAgregar('items');
  linea(1, { descripcion: 'Otra', cantidad: '3', precioUnitario: '33,33', alicuotaIva: '5' });
  const b = cuerpo();
  assert.strictEqual(b.importeTotal, 1309.99);
  assert.deepStrictEqual(b.alicuotasIva, [{ id: 5, baseImponible: 1082.64, importe: 227.35 }]);
  assert.strictEqual(+(b.importeNeto + b.importeIva).toFixed(2), b.importeTotal);
  assert.deepStrictEqual(b.items.map((x) => x.subtotal), [1210, 99.99]);
  assert.ok(b.items.every((x) => x.subtotalConIva === undefined), 'B no lleva subtotal con IVA');
});

test('otros tributos: el importe sale de base por alícuota y se suma al total', async () => {
  const { ui, $, linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Producto', cantidad: '1', precioUnitario: '1000' });
  ui.emAgregar('tributos');
  ui.emSet('tributos', 0, 'id', '7');
  ui.emSet('tributos', 0, 'descripcion', 'Percepción IIBB CABA');
  ui.emSet('tributos', 0, 'baseImponible', '1000');
  ui.emSet('tributos', 0, 'alicuota', '3');
  assert.strictEqual($('#emt_imp_0').value, '30');
  const b = cuerpo();
  assert.deepStrictEqual(b.tributos, [{ id: 7, descripcion: 'Percepción IIBB CABA', baseImponible: 1000, alicuota: 3, importe: 30 }]);
  assert.strictEqual(b.importeTributos, 30);
  assert.strictEqual(b.importeTotal, 1030);
});

test('las líneas vacías no se mandan; si no hay ninguna con datos, no van items', async () => {
  const { ui, linea, cuerpo } = await pantalla({ tipo: 11 });
  assert.strictEqual(cuerpo().items, undefined);
  linea(0, { descripcion: 'Algo', precioUnitario: '10' });
  ui.emAgregar('items');
  assert.strictEqual(cuerpo().items.length, 1);
  ui.emQuitar('items', 0);
  assert.strictEqual(cuerpo().items, undefined);
});

test('documentos según la condición frente al IVA, como RCEL', async () => {
  const { ui, $ } = await pantalla({ tipo: 11, condicion: 1 });
  assert.strictEqual($('#e_doctipo').value, '80');
  assert.doesNotMatch($('#e_doctipo').innerHTML, /DNI/);
  $('#e_condiva').value = '5';
  ui.emCambioCondIva();
  assert.match($('#e_doctipo').innerHTML, /DNI/);
  assert.match($('#e_doctipo').innerHTML, /Certificado de Migración/);
  $('#e_doctipo').value = '99';
  ui.emCambioDoc();
  assert.strictEqual($('#e_docnro').disabled, true);
  assert.strictEqual($('#e_docnro').value, '0');
  $('#e_condiva').value = '9';
  ui.emCambioCondIva();
  assert.match($('#e_doctipo').innerHTML, /Doc\. \(Otro\)/);
  assert.match($('#e_doctipo').innerHTML, /Pasaporte/);
  $('#e_doctipo').value = '94';
  ui.emCambioDoc();
  assert.strictEqual($('#e_docnro').disabled, false);
});

test('separador de miles: "1.500" es mil quinientos y "1,234.56" también se entiende', async () => {
  const { linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Producto', cantidad: '1', precioUnitario: '1.500' });
  assert.strictEqual(cuerpo().importeTotal, 1500);
  linea(0, { precioUnitario: '12.345.678' });
  assert.strictEqual(cuerpo().importeTotal, 12345678);
  linea(0, { precioUnitario: '1,234.56' });
  assert.strictEqual(cuerpo().importeTotal, 1234.56);
  linea(0, { cantidad: '0.125', precioUnitario: '8' });
  assert.strictEqual(cuerpo().importeTotal, 1);
  linea(0, { cantidad: '2', precioUnitario: '1.5' });
  assert.strictEqual(cuerpo().importeTotal, 3);
});

test('IVA justo en medio centavo redondea para arriba (367 al 10,5% = 38,54)', async () => {
  const { linea, cuerpo } = await pantalla({ tipo: 1, condicion: 1 });
  linea(0, { descripcion: 'X', cantidad: '1', precioUnitario: '367', alicuotaIva: '4' });
  let b = cuerpo();
  assert.deepStrictEqual(b.alicuotasIva, [{ id: 4, baseImponible: 367, importe: 38.54 }]);
  assert.strictEqual(b.importeTotal, 405.54);
  linea(0, { precioUnitario: '1497,3', alicuotaIva: '8' });
  b = cuerpo();
  assert.deepStrictEqual(b.alicuotasIva, [{ id: 8, baseImponible: 1497.3, importe: 74.87 }]);
});

test('un comprobante correcto sí se manda a emitir', async () => {
  const { ui, linea, mando } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Honorarios', precioUnitario: '100' });
  ui.emitir(); await tick();
  assert.ok(mando(EMITIR));
});

test('negativos, bonificación fuera de rango o un número mal escrito: no se emite y se muestran los problemas', async () => {
  const { ui, $, linea, mando } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'A', cantidad: '-1', precioUnitario: '50' });
  ui.emAgregar('items');
  linea(1, { descripcion: 'B', cantidad: '1', precioUnitario: '100', bonifPct: '150' });
  ui.emAgregar('items');
  linea(2, { descripcion: 'C', cantidad: '1', precioUnitario: '12a' });
  ui.emitir(); await tick();
  ui.previsualizar(); await tick();
  assert.ok(!mando(EMITIR) && !mando(PREVIA), 'no llama a la API');
  const h = $('#e_result').innerHTML;
  assert.match(h, /Línea 1/); assert.match(h, /negativ/);
  assert.match(h, /Línea 2/); assert.match(h, /bonificación/i);
  assert.match(h, /Línea 3/); assert.match(h, /12a/);
});

test('documento: con otro tipo que 99 hace falta el número; con 99 va 0 en cualquier condición', async () => {
  const { ui, $, linea, mando, cuerpo } = await pantalla({ tipo: 11, condicion: 5 });
  linea(0, { descripcion: 'Producto', precioUnitario: '100' });
  $('#e_doctipo').value = '96';
  ui.emCambioDoc();
  assert.strictEqual($('#e_docnro').value, '');
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /número de documento/);
  $('#e_condiva').value = '9';
  ui.emCambioCondIva();
  $('#e_doctipo').value = '99';
  ui.emCambioDoc();
  assert.strictEqual($('#e_docnro').disabled, true);
  assert.strictEqual($('#e_docnro').value, '0');
  assert.strictEqual(cuerpo().nroDocReceptor, '0');
});

test('nota de crédito: sin comprobante asociado o sin su punto de venta no se emite', async () => {
  const { ui, $, linea, mando } = await pantalla({ tipo: 13 });
  linea(0, { descripcion: 'Devolución', precioUnitario: '100' });
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /comprobante asociado/i);
  ui.emSet('asoc', 0, 'numero', '125');
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /punto de venta/);
});

test('moneda extranjera sin cotización (o mal escrita) no se emite', async () => {
  const { ui, $, linea, mando } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Producto', precioUnitario: '100' });
  $('#e_mext').checked = true;
  $('#e_cotiz').value = '';
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /cotización/i);
  $('#e_cotiz').value = '1.050,25';
  ui.emitir(); await tick();
  assert.ok(mando(EMITIR));
});

test('nota de crédito: abre un comprobante asociado y lo manda cuando tiene número', async () => {
  const { ui, linea, cuerpo } = await pantalla({ tipo: 13 });
  linea(0, { descripcion: 'Devolución', precioUnitario: '100' });
  assert.strictEqual(cuerpo().comprobantesAsociados, undefined, 'sin número todavía no se manda');
  ui.emSet('asoc', 0, 'tipo', '11');
  ui.emSet('asoc', 0, 'puntoVenta', '4');
  ui.emSet('asoc', 0, 'numero', '125');
  ui.emSet('asoc', 0, 'fecha', '2026-11-30');
  assert.deepStrictEqual(cuerpo().comprobantesAsociados, [{ tipo: 11, puntoVenta: 4, numero: 125, fecha: '2026-11-30' }]);
});

test('servicios, moneda extranjera, condiciones de venta, referencia, actividades y email', async () => {
  const { ui, $, linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Consultoría', precioUnitario: '100' });
  $('#e_concepto').value = '2';
  ui.emCambioConcepto();
  assert.strictEqual($('#e_periodo').hidden, false);
  $('#e_fdesde').value = '2026-11-01';
  $('#e_fhasta').value = '2026-11-30';
  $('#e_fvto').value = '2026-12-10';
  $('#e_mext').checked = true;
  $('#e_moneda').value = 'DOL';
  $('#e_cotiz').value = '1.050,25';
  $('#e_mismamon').checked = true;
  ui.emMedio('transferencia', true);
  ui.emMedio('contado', true);
  ui.emMedio('cheque', true);
  ui.emMedio('cheque', false);
  $('#e_ref').value = ' OC 1234 ';
  ui.emActividad(960990, true);
  $('#e_email').value = ' cliente@ejemplo.com ';
  const b = cuerpo();
  assert.strictEqual(b.concepto, 2);
  assert.deepStrictEqual([b.fechaServicioDesde, b.fechaServicioHasta, b.fechaVtoPago], ['2026-11-01', '2026-11-30', '2026-12-10']);
  assert.deepStrictEqual([b.moneda, b.cotizacion, b.pagaEnMonedaExtranjera], ['DOL', 1050.25, true]);
  assert.deepStrictEqual(b.condicionesVenta, ['contado', 'transferencia']);
  assert.deepStrictEqual(b.referenciaComercial, ['OC 1234']);
  assert.deepStrictEqual(b.actividades, [960990]);
  assert.strictEqual(b.receptorEmail, 'cliente@ejemplo.com');
  assert.strictEqual(b.fecha, '2026-12-04');
});

test('sin moneda extranjera ni servicios, no se mandan esos datos', async () => {
  const { linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'X', precioUnitario: '1' });
  const b = cuerpo();
  for (const k of ['moneda', 'cotizacion', 'fechaServicioDesde', 'condicionesVenta', 'referenciaComercial', 'actividades', 'receptorEmail', 'tributos']) {
    assert.strictEqual(b[k], undefined, k);
  }
});

test('la pantalla tiene las secciones de RCEL y las alícuotas con el id correcto de ARCA', async () => {
  const { $ } = await pantalla();
  const html = $('#view').innerHTML;
  for (const id of ['e_fecha', 'e_concepto', 'e_periodo', 'e_mext', 'e_actbox', 'e_condiva', 'e_doctipo', 'e_email', 'e_asoc', 'e_lineas', 'e_tributos', 'e_totales', 'e_ref']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /Transferencia Bancaria/);
  assert.match(html, /Monotributista Trabajador Independiente Promovido/);
  assert.match(html, /Nota de Débito C/);
  const lineasA = await pantalla({ tipo: 1 });
  const filas = lineasA.$('#e_lineas').innerHTML;
  assert.match(filas, /<option value="6"[^>]*>27%<\/option>/);
  assert.match(filas, /<option value="8"[^>]*>5%<\/option>/);
  assert.match(filas, /<option value="3"[^>]*>0%<\/option>/);
  assert.match(filas, /kilogramos/);
  assert.match(filas, /Subtotal c\/IVA/);
});

// 2.8.11: FCE MiPyME, recibos, asociados según el tipo, decimales y envío por email.
const CBU_PRUEBA = '2850590940090418135201';

test('FCE A: pide CBU válido y vencimiento aunque sea de productos; manda CBU, alias y transferencia', async () => {
  const { ui, $, linea, cuerpo, mando } = await pantalla({ tipo: 201, condicion: 1 });
  assert.strictEqual($('#e_fcebox').hidden, false);
  assert.strictEqual($('#e_fcefac').hidden, false);
  assert.strictEqual($('#e_fcenota').hidden, true);
  assert.strictEqual($('#e_fcevtobox').hidden, false, 'con productos el vencimiento está en el bloque FCE');
  linea(0, { descripcion: 'Equipo', precioUnitario: '1000', alicuotaIva: '5' });
  $('#e_cbu').value = '';
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /Falta el CBU/);
  $('#e_cbu').value = '2850590940090418135200';
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /CBU no es válido/);
  $('#e_cbu').value = CBU_PRUEBA;
  $('#e_fcevto').value = '2026-12-01';
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /anterior a la fecha/);
  $('#e_fcevto').value = '2027-01-03';
  $('#e_alias').value = 'mi.alias.cbu';
  $('#e_transf').value = 'ADC';
  const b = cuerpo();
  assert.deepStrictEqual(b.fce, { cbu: CBU_PRUEBA, transferencia: 'ADC', alias: 'mi.alias.cbu' });
  assert.strictEqual(b.fechaVtoPago, '2027-01-03');
  assert.strictEqual(b.importeIva, 210, 'la FCE A discrimina IVA como la Factura A');
  ui.emitir(); await tick();
  assert.ok(mando(EMITIR));
});

test('nota de crédito FCE: anulación, asociado con fecha obligatoria y vencimiento solo si anula', async () => {
  const { ui, $, linea, cuerpo, mando } = await pantalla({ tipo: 213 });
  assert.strictEqual($('#e_fcefac').hidden, true);
  assert.strictEqual($('#e_fcenota').hidden, false);
  assert.strictEqual($('#e_fcevtobox').hidden, true);
  linea(0, { descripcion: 'Rechazo', precioUnitario: '100' });
  assert.match($('#e_asoc').innerHTML, /<option value="211" selected>/, 'arranca asociando la FCE C');
  ui.emSet('asoc', 0, 'puntoVenta', '4');
  ui.emSet('asoc', 0, 'numero', '9');
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /hace falta su fecha/);
  ui.emSet('asoc', 0, 'fecha', '2026-11-20');
  let b = cuerpo();
  assert.deepStrictEqual(b.fce, { anulacion: false });
  assert.strictEqual(b.fechaVtoPago, undefined);
  $('#e_anulacion').checked = true;
  ui.emCambioFce();
  assert.strictEqual($('#e_fcevtobox').hidden, false);
  $('#e_fcevto').value = '2026-12-20';
  b = cuerpo();
  assert.deepStrictEqual(b.fce, { anulacion: true });
  assert.strictEqual(b.fechaVtoPago, '2026-12-20');
  assert.deepStrictEqual(b.comprobantesAsociados, [{ tipo: 211, puntoVenta: 4, numero: 9, fecha: '2026-11-20' }]);
  ui.emitir(); await tick();
  assert.ok(mando(EMITIR));
});

test('fuera de FCE no se manda nada de FCE', async () => {
  const { linea, cuerpo } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'X', precioUnitario: '1' });
  const b = cuerpo();
  for (const k of ['fce', 'fechaVtoPago', 'decimales', 'enviarPorEmail', 'comprobantesAsociados']) assert.strictEqual(b[k], undefined, k);
});

test('asociados según el tipo: Factura C no lleva; Factura A ofrece remitos; nota C, comprobantes C', async () => {
  const c = await pantalla({ tipo: 11 });
  assert.strictEqual(c.$('#e_asocbox').hidden, true);
  const a = await pantalla({ tipo: 1, condicion: 1 });
  assert.strictEqual(a.$('#e_asocbox').hidden, false);
  a.ui.emAgregar('asoc');
  const opciones = [...a.$('#e_asoc').innerHTML.matchAll(/<option value="(\d+)"/g)].map((m) => +m[1]);
  assert.deepStrictEqual(opciones, [88, 991]);
  assert.match(a.$('#e_asoc').innerHTML, /tabaco/);
  const n = await pantalla({ tipo: 13 });
  const deNota = [...n.$('#e_asoc').innerHTML.matchAll(/<option value="(\d+)"/g)].map((m) => +m[1]);
  assert.deepStrictEqual(deNota, [11, 12, 13, 15]);
  // Pasar de la nota a la factura C borra el asociado (no se puede mandar).
  n.ui.emSet('asoc', 0, 'puntoVenta', '1');
  n.ui.emSet('asoc', 0, 'numero', '5');
  n.$('#e_tipo').value = '11';
  n.ui.emCambioTipo();
  n.linea(0, { descripcion: 'X', precioUnitario: '1' });
  assert.strictEqual(n.cuerpo().comprobantesAsociados, undefined);
});

test('recibos: Recibo C es letra C y Recibo A discrimina IVA', async () => {
  const c = await pantalla({ tipo: 15 });
  c.linea(0, { descripcion: 'Cobro', precioUnitario: '100' });
  assert.strictEqual(c.cuerpo().importeIva, 0);
  const a = await pantalla({ tipo: 4, condicion: 1 });
  a.linea(0, { descripcion: 'Cobro', precioUnitario: '100', alicuotaIva: '5' });
  assert.strictEqual(a.cuerpo().importeIva, 21);
  assert.match(a.$('#view').innerHTML, /Recibo A/);
  assert.match(a.$('#view').innerHTML, /Factura de Crédito Electrónica MiPyME B/);
});

test('decimales: más decimales que los elegidos no se emite (no se redondea a escondidas); al elegirlos, viajan', async () => {
  const { $, ui, linea, cuerpo, mando } = await pantalla({ tipo: 11 });
  linea(0, { descripcion: 'Granel', cantidad: '1,2346', precioUnitario: '10,5' });
  assert.strictEqual(cuerpo().decimales, undefined, 'con 2 (lo normal) no se manda');
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /Línea 1: la cantidad tiene más de 2 decimales/);
  $('#e_dec').value = '4';
  ui.recalc();
  const b = cuerpo();
  assert.strictEqual(b.items[0].cantidad, 1.2346);
  assert.strictEqual(b.importeTotal, 12.96);
  assert.strictEqual(b.decimales, 4);
  ui.emitir(); await tick();
  assert.ok(mando(EMITIR));
});

test('enviar por email: sin email no se emite; con email va "enviarPorEmail" y el resultado lo muestra', async () => {
  const respuesta = { ok: true, comprobante: { aprobado: true, cae: '12345678901234', caeVencimiento: '20261214', cuit: '20111111112', puntoVenta: 4, tipoComprobante: 11, numero: 7, email: { enviado: true, to: 'cliente@ejemplo.com' } } };
  const { ui, $, linea, mando, enviado } = await pantalla({ tipo: 11, smtp: true, responder: (u) => (u === EMITIR ? respuesta : undefined) });
  assert.doesNotMatch($('#view').innerHTML, /id="e_mandar" disabled/);
  linea(0, { descripcion: 'Honorarios', precioUnitario: '100' });
  $('#e_mandar').checked = true;
  $('#e_email').value = '';
  ui.emitir(); await tick();
  assert.ok(!mando(EMITIR));
  assert.match($('#e_result').innerHTML, /falta el email/);
  $('#e_email').value = 'cliente@ejemplo.com';
  ui.emitir(); await tick(); await tick();
  assert.strictEqual(enviado(EMITIR).enviarPorEmail, true);
  assert.match($('#e_result').innerHTML, /Enviado a cliente@ejemplo.com/);
  assert.match($('#e_result').innerHTML, /Volver a enviar/);
  ui.emMandarMail('20111111112', 4, 11, 7, '#e_mailto');
  await tick();
  assert.ok(mando('/api/comprobantes/20111111112/4/11/7/email'));
});

test('sin SMTP en el servidor, la casilla de email está deshabilitada y no hay botón de reenvío', async () => {
  const { $ } = await pantalla({ tipo: 11 });
  assert.match($('#view').innerHTML, /id="e_mandar" disabled/);
  assert.match($('#view').innerHTML, /no tiene correo configurado/);
});

test('lotes: emitir un item con "Mandar el PDF por email" lo pide al servidor', async () => {
  const { ui, $, envios } = cargarUi((u) => (u.includes('/emitir') ? { ok: true, item: { estado: 'emitido', email_envio: { enviado: true, to: 'x@ejemplo.com' } } } : undefined));
  $('#lt_mail').checked = true;
  ui.itemAccion(3, 8, 'emitir'); await tick();
  const e = envios.find((x) => x.url === '/api/lotes/3/items/8/emitir');
  assert.deepStrictEqual(JSON.parse(e.body), { enviarPorEmail: true });
  $('#lt_mail').checked = false;
  ui.itemAccion(3, 9, 'emitir'); await tick();
  assert.deepStrictEqual(JSON.parse(envios.find((x) => x.url === '/api/lotes/3/items/9/emitir').body), {});
});
