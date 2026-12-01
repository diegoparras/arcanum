'use strict';

// Pantalla Emitir: la descripción de lo que se factura viaja como items[] (sale en el PDF; ARCA no
// la recibe en WSFEv1) y la Factura C no lleva IVA (el importe que se escribe es el total).

const { test } = require('node:test');
const assert = require('node:assert');
const { cargarUi } = require('./fixtures/uiHarness');

function formulario({ tipo, neto = '100', alic = '5', desc = '' }) {
  const { ui, $ } = cargarUi();
  $('#e_cuit').value = '20111111112';
  $('#e_pv').value = '1';
  $('#e_tipo').value = String(tipo);
  $('#e_concepto').value = '1';
  $('#e_doctipo').value = '99';
  $('#e_docnro').value = '0';
  $('#e_condiva').value = '5';
  $('#e_neto').value = neto;
  $('#e_alic').value = alic;
  $('#e_desc').value = desc;
  $('#e_recnom').value = '';
  $('#e_recdom').value = '';
  $('#e_pdfmodelo').value = 'arca';
  $('#e_pdfnombre').value = '';
  $('#e_contingencia').checked = true;
  ui.recalc();
  return { ui, $, cuerpo: () => JSON.parse(JSON.stringify(ui.cuerpoEmision())) };
}

test('Factura C: no suma IVA; el importe escrito es el total y la alícuota no se puede elegir', () => {
  const { $, cuerpo } = formulario({ tipo: 11 });
  assert.strictEqual($('#e_iva').value, '0.00');
  assert.strictEqual($('#e_total').value, '100.00');
  assert.strictEqual($('#e_alic').disabled, true);
  const b = cuerpo();
  assert.strictEqual(b.importeTotal, 100);
  assert.strictEqual(b.importeNeto, 100);
  assert.strictEqual(b.importeIva, 0);
  assert.deepStrictEqual(b.alicuotasIva, []);
});

test('Nota de Crédito C tampoco lleva IVA', () => {
  const { cuerpo } = formulario({ tipo: 13, neto: '250.5' });
  const b = cuerpo();
  assert.strictEqual(b.importeTotal, 250.5);
  assert.strictEqual(b.importeIva, 0);
});

test('Factura A sigue sumando el IVA de la alícuota elegida', () => {
  const { $, cuerpo } = formulario({ tipo: 1 });
  assert.strictEqual($('#e_alic').disabled, false);
  assert.strictEqual($('#e_total').value, '121.00');
  const b = cuerpo();
  assert.strictEqual(b.importeNeto, 100);
  assert.strictEqual(b.importeIva, 21);
  assert.strictEqual(b.importeTotal, 121);
  assert.deepStrictEqual(b.alicuotasIva, [{ id: 5, baseImponible: 100, importe: 21 }]);
});

test('con descripción, Factura C manda una línea de detalle por el total', () => {
  const { cuerpo } = formulario({ tipo: 11, desc: '  Honorarios por asesoramiento contable  ' });
  assert.deepStrictEqual(cuerpo().items, [
    { descripcion: 'Honorarios por asesoramiento contable', cantidad: 1, unidadMedida: 'unidades', precioUnitario: 100, subtotal: 100 },
  ]);
});

test('con descripción, Factura A manda la línea por el neto (el PDF discrimina el IVA)', () => {
  const { cuerpo } = formulario({ tipo: 1, desc: 'Reparación de equipo' });
  assert.deepStrictEqual(cuerpo().items, [
    { descripcion: 'Reparación de equipo', cantidad: 1, unidadMedida: 'unidades', precioUnitario: 100, subtotal: 100 },
  ]);
});

test('con descripción, Factura B manda la línea por el total con IVA incluido', () => {
  const { cuerpo } = formulario({ tipo: 6, desc: 'Venta de mercadería' });
  assert.deepStrictEqual(cuerpo().items, [
    { descripcion: 'Venta de mercadería', cantidad: 1, unidadMedida: 'unidades', precioUnitario: 121, subtotal: 121 },
  ]);
});

test('sin descripción (o solo espacios) no manda items: el PDF pone el concepto genérico', () => {
  assert.strictEqual(formulario({ tipo: 11 }).cuerpo().items, undefined);
  assert.strictEqual(formulario({ tipo: 11, desc: '   \n ' }).cuerpo().items, undefined);
});

test('la pantalla tiene el campo Descripción y el tipo recalcula al cambiar', async () => {
  const { ui, $ } = cargarUi((url) => (url === '/api/tenants' ? { ok: true, tenants: [] } : undefined));
  await ui.vEmitir();
  const html = $('#view').innerHTML;
  assert.match(html, /<textarea id="e_desc"/);
  assert.match(html, /id="e_tipo"[^>]*onchange="recalc\(\)"/);
});
