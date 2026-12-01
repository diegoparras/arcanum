'use strict';

// Catálogo de fábrica contra el catálogo oficial de ARCA (/ws/documentacion/catalogo.asp, revisado
// 2026-11-30): todo servicio vigente con manual público está, cada uno cita su manual y con sus
// datos se puede armar un pedido.

const { test } = require('node:test');
const assert = require('node:assert');
const { DEFAULTS } = require('../src/catalog.defaults');
const { armarPedido } = require('../src/soap/engine');

const porId = Object.fromEntries(DEFAULTS.map((d) => [d.id, d]));

const NUEVOS = [
  // consultas
  'padron_a100', 'wsagr', 'wscec', 'wsicdb', 'wsrgiva', 'sud_restricciones',
  // facturación
  'wsseg',
  // declaraciones y retenciones
  'wsddjj', 'sire_c2005',
  // trabajo
  'trabajo_f931', 'miargentina',
  // agro y sectoriales
  'wslca', 'wstabaco', 'wscta', 'wsjaza',
  // aduana
  'wdiautides', 'wgestabref', 'wconsdepfiel', 'wgestiendaslibres', 'wgesprecintosdepfis',
  'wutigopdeclaraciones', 'wenysa', 'wssv',
];

test('están los 48 servicios: los 25 de antes y los 23 que faltaban del catálogo oficial', () => {
  assert.strictEqual(DEFAULTS.length, 48);
  for (const id of NUEVOS) assert.ok(porId[id], `falta ${id}`);
  assert.strictEqual(new Set(DEFAULTS.map((d) => d.id)).size, DEFAULTS.length, 'ids repetidos');
});

test('cada servicio nuevo cita su documentación oficial (https de afip.gob.ar o arca.gob.ar)', () => {
  for (const id of NUEVOS) {
    const docs = porId[id].activacion && porId[id].activacion.docs;
    assert.match(String(docs), /^https:\/\/www\.(afip|arca)\.gob\.ar\//, `${id}: ${docs}`);
  }
});

test('con los datos del catálogo se arma el pedido de cada servicio (credenciales completas)', () => {
  const cred = { ta: { token: 'T', sign: 'S' }, cuit: '20111111112', tipoAgente: 'OTEN', rol: 'EXTE', aduana: '073', lugarOperativo: 'X1' };
  for (const d of DEFAULTS) {
    const p = armarPedido(d, 'operacionDePrueba', {}, cred);
    assert.ok(p.inner.includes(d.soapNamespace), `${d.id}: el pedido no lleva el namespace`);
    if (d.dummyOp) assert.doesNotThrow(() => armarPedido(d, d.dummyOp, {}, {}), d.id);
  }
});

test('los de Aduana piden tipo de agente y rol, con valores por defecto del manual cuando hay uno solo', () => {
  const aduana = DEFAULTS.filter((d) => d.categoria === 'aduana');
  assert.strictEqual(aduana.length, 11);
  for (const d of aduana) {
    if (d.id === 'wssv') continue; // seguimiento vehicular: AuthObj con Token, Sign y CUIT
    const valores = (d.auth && d.auth.campos || []).map(([, v]) => v);
    assert.ok(valores.includes('tipoAgente') && valores.includes('rol'), `${d.id}: sin tipo de agente o rol`);
  }
  assert.strictEqual(porId.wdiautides.auth.tipoAgente, 'OTEN');
  assert.strictEqual(porId.wgestiendaslibres.auth.tipoAgente, 'TILI');
  assert.strictEqual(porId.wgesprecintosdepfis.auth.tipoAgente, 'ISTA');
  assert.strictEqual(porId.wutigopdeclaraciones.auth.tipoAgente, 'DEPO');
});

test('WSCTG figura dado de baja, con el reemplazo (Carta de Porte) y la norma', () => {
  const b = porId.wsctg.baja;
  assert.ok(b, 'wsctg sin baja');
  assert.strictEqual(b.reemplazo, 'wscpe');
  assert.match(b.motivo, /5017/);
});

test('Tabaco: se llama Tabaco Verde y manda <auth> con <cuit>, como dice su manual', () => {
  assert.match(porId.wsltv.nombre, /Tabaco Verde/);
  const p = armarPedido(porId.wsltv, 'consultarProvincias', {}, { ta: { token: 'T', sign: 'S' }, cuit: '20111111112' });
  assert.match(p.inner, /<ser:ConsultarProvinciasReq [^>]*><auth><token>T<\/token><sign>S<\/sign><cuit>20111111112<\/cuit><\/auth>/);
});

test('los de uso restringido lo avisan', () => {
  for (const id of ['sud_restricciones', 'wsrgiva', 'wscta', 'wsjaza', 'miargentina', 'trabajo_f931', 'wscec', 'padron_a100',
    'wdiautides', 'wgestiendaslibres', 'wgesprecintosdepfis', 'wenysa', 'wssv']) {
    assert.ok(porId[id].restriccion && porId[id].restriccion.length > 10, `${id}: sin restriccion`);
  }
});

test('Presentación de DDJJ: la operación que adjunta el archivo queda marcada como no soportada', () => {
  assert.match(porId.wsddjj.noSoportadas.upload, /MTOM/);
});

test('la guía de activación pide asociar el mismo servicio que usa WSAA (si no, "Verificar" no coincide)', () => {
  for (const d of DEFAULTS) {
    const rel = d.activacion && d.activacion.relacionNombre;
    if (!rel || d.rich || ['wsfev1', 'wsfexv1', 'wsseg', 'wstabaco', 'sire_c2005', 'wsapoc', 'eventanilla'].includes(d.id)) continue;
    assert.strictEqual(rel, d.wsaaService, d.id);
  }
});
