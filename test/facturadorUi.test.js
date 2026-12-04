'use strict';

// Facturador masivo, "Nuevo lote": se baja la plantilla CSV y se carga el archivo completado. El
// archivo puede venir en UTF-8 ("CSV UTF-8" de Excel) o en Windows-1252 ("CSV delimitado").

const { test } = require('node:test');
const assert = require('node:assert');
const { cargarUi } = require('./fixtures/uiHarness');

const conClientes = (url) => (url === '/api/tenants' ? { ok: true, tenants: [{ cuit: '20111111112', nombre: 'Demo' }] } : undefined);

test('Nuevo lote ofrece bajar la plantilla y cargar el archivo', async () => {
  const { ui, $ } = cargarUi(conClientes);
  await ui.nuevoLote();
  const html = $('#modalBody').innerHTML;
  assert.match(html, /href="\/api\/lotes\/plantilla\.csv"/);
  assert.match(html, /type="file"[^>]*accept="[^"]*\.csv[^"]*"[^>]*onchange="leerCsvLote\(this\)"/);
  assert.match(html, /descripcion/, 'la ayuda nombra la columna descripcion');
});

test('el archivo en UTF-8 se carga tal cual, sin el BOM', async () => {
  const { ui, $ } = cargarUi();
  const bytes = Buffer.from('﻿nombre;descripcion;importeTotal\r\nPérez;Honorarios de diseño;1.500,00\r\n', 'utf8');
  await ui.leerCsvLote({ files: [{ arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }] });
  assert.strictEqual($('#lt_csv').value, 'nombre;descripcion;importeTotal\r\nPérez;Honorarios de diseño;1.500,00\r\n');
});

test('el archivo en Windows-1252 (CSV común de Excel) no rompe los acentos', async () => {
  const { ui, $ } = cargarUi();
  // "Pérez;diseño" en Windows-1252: é = 0xE9, ñ = 0xF1
  const bytes = Uint8Array.from([0x50, 0xE9, 0x72, 0x65, 0x7A, 0x3B, 0x64, 0x69, 0x73, 0x65, 0xF1, 0x6F]);
  await ui.leerCsvLote({ files: [{ arrayBuffer: async () => bytes.buffer }] });
  assert.strictEqual($('#lt_csv').value, 'Pérez;diseño');
});

test('sin archivo elegido no hace nada', async () => {
  const { ui, $ } = cargarUi();
  $('#lt_csv').value = 'lo que estaba';
  await ui.leerCsvLote({ files: [] });
  assert.strictEqual($('#lt_csv').value, 'lo que estaba');
});
