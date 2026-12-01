'use strict';

// Catálogo contra los contratos (WSDL) que publica ARCA en producción, revisados el 2026-12-01.
// Donde el manual y el WSDL no coinciden, manda el WSDL: es lo que valida el servidor de ARCA
// (un namespace con otra mayúscula ya es otro namespace y el servicio rechaza el pedido).

const { test } = require('node:test');
const assert = require('node:assert');
const { DEFAULTS } = require('../src/catalog.defaults');
const { armarPedido } = require('../src/soap/engine');

const porId = Object.fromEntries(DEFAULTS.map((d) => [d.id, d]));
const CRED = { ta: { token: 'TOK', sign: 'SIG' }, cuit: '20111111112', tipoAgente: 'TILI', rol: 'TILI' };

const NAMESPACE_DEL_WSDL = {
  wdigdepfiel: 'ar.gov.afip.dia.serviciosWeb.wDigDepFiel',
  wgestabref: 'ar.gov.afip.dia.serviciosweb.wgesTabRef',
  wconsdepfiel: 'ar.gov.afip.dia.ServiciosWeb.wConsDepFiel',
  wgestiendaslibres: 'Ar.Gob.Afip.Dga.wGesTiendasLibres',
  wgesprecintosdepfis: 'ar.gov.afip.dia.serviciosweb.wgesprecintosdepfis',
  wutigopdeclaraciones: 'ar.gov.afip.dia.serviciosweb.WutiGOPDeclaraciones',
  wenysa: 'Ar.Gov.Afip.Dia.ServiciosWeb.ServiciosEnysa',
  wsicdb: 'http://serviciosjava.afip.gob.ar/wsicdb/',
  wsrgiva: 'http://impl.service.wsrgiva.afip.gov.ar/RegimenPercepcionIVAService/',
  sud_restricciones: 'http://afip.gob.ar/ws/sud_restricciones',
  wsddjj: 'http://domain.presentacion.seti.osiris.afip.gov/',
  wslca: 'https://serviciosjava.afip.gob.ar/wslca/',
  wsseg: 'http://ar.gov.afip.dif.seg/',
  wscpe: 'https://serviciosjava.afip.gob.ar/wscpe/',
};

test('cada servicio usa el namespace exacto de su WSDL, también en el SOAPAction', () => {
  for (const [id, ns] of Object.entries(NAMESPACE_DEL_WSDL)) {
    const s = porId[id];
    assert.strictEqual(s.soapNamespace, ns, id);
    if (s.soapActionTemplate) assert.ok(s.soapActionTemplate.startsWith(ns), `${id}: SOAPAction ${s.soapActionTemplate}`);
  }
});

test('tiendas libres: el SOAPAction del dummy es el que espera ARCA', () => {
  const p = armarPedido(porId.wgestiendaslibres, 'Dummy', {}, {});
  assert.strictEqual(p.soapAction, 'Ar.Gob.Afip.Dga.wGesTiendasLibres/Dummy');
  assert.strictEqual(p.inner, '<Dummy xmlns="Ar.Gob.Afip.Dga.wGesTiendasLibres"></Dummy>');
});

test('wgestabref: la operación de prueba es "Dummy", con mayúscula como en su WSDL', () => {
  assert.strictEqual(porId.wgestabref.dummyOp, 'Dummy');
});

test('wsddjj: el dummy va con el namespace afip.gov que pide el servicio', () => {
  const p = armarPedido(porId.wsddjj, 'dummy', {}, {});
  assert.strictEqual(p.inner, '<ser:dummy xmlns:ser="http://domain.presentacion.seti.osiris.afip.gov/"></ser:dummy>');
});

test('wsagr: ruta de producción y operación de prueba de su WSDL', () => {
  const s = porId.wsagr;
  assert.strictEqual(s.endpoints.prod, 'https://servicios1.afip.gov.ar/wsagr/wsagr.asmx');
  assert.strictEqual(s.dummyOp, 'dummy');
  assert.strictEqual(armarPedido(s, 'dummy', {}, {}).soapAction, 'http://servicios1.afip.gob.ar/wsagr/dummy');
});

test('sud_restricciones: tiene operación de prueba (dummyRequest) en su namespace', () => {
  const s = porId.sud_restricciones;
  assert.strictEqual(s.dummyOp, 'dummy');
  const p = armarPedido(s, 'dummy', {}, {});
  assert.strictEqual(p.inner, '<dummyRequest xmlns="http://afip.gob.ar/ws/sud_restricciones"></dummyRequest>');
  assert.ok(p.respuestas.includes('dummyResponse'));
});

test('wscpe: hosts afip.gob.ar del manual, pedidos {Op}Req con <auth> y SOAPAction por operación', () => {
  const s = porId.wscpe;
  assert.strictEqual(s.endpoints.homo, 'https://cpea-ws-qaext.afip.gob.ar/wscpe/services/soap');
  assert.strictEqual(s.endpoints.prod, 'https://cpea-ws.afip.gob.ar/wscpe/services/soap');
  const p = armarPedido(s, 'consultarUltNroOrden', { solicitud: { sucursal: 1, tipoCPE: 74 } }, CRED);
  assert.strictEqual(p.inner,
    '<ser:ConsultarUltNroOrdenReq xmlns:ser="https://serviciosjava.afip.gob.ar/wscpe/">'
    + '<auth><token>TOK</token><sign>SIG</sign><cuitRepresentada>20111111112</cuitRepresentada></auth>'
    + '<solicitud><sucursal>1</sucursal><tipoCPE>74</tipoCPE></solicitud></ser:ConsultarUltNroOrdenReq>');
  assert.strictEqual(p.soapAction, 'https://serviciosjava.afip.gob.ar/wscpe/consultarUltNroOrden');
  assert.strictEqual(p.respuestas[0], 'ConsultarUltNroOrdenResp');
});

test('wscpe: el dummy va con el cuerpo vacío, como dice su WSDL, y la respuesta es DummyResp', () => {
  const s = porId.wscpe;
  assert.strictEqual(s.dummyOp, 'dummy');
  const p = armarPedido(s, 'dummy', {}, {});
  assert.strictEqual(p.inner, '');
  assert.strictEqual(p.soapAction, 'https://serviciosjava.afip.gob.ar/wscpe/dummy');
  assert.ok(p.respuestas.includes('DummyResp'));
});

test('wssv: producción no acepta conexiones de afuera, así que ahí el monitor no lo marca como caído; homologación sí se chequea', () => {
  const s = porId.wssv;
  assert.match(s.sinMonitor.prod, /producción/);
  assert.strictEqual(s.sinMonitor.homo, undefined);
});

test('el catálogo valida sinMonitor y dummySinCuerpo', () => {
  const { validateDef } = require('../src/catalog');
  const base = { id: 'x', wsaaService: 'x', soapNamespace: 'urn:x', endpoints: { homo: 'https://wswhomo.afip.gov.ar/x', prod: 'https://servicios1.afip.gov.ar/x' } };
  assert.doesNotThrow(() => validateDef({ ...base, sinMonitor: { prod: 'motivo' }, dummySinCuerpo: true }));
  assert.throws(() => validateDef({ ...base, sinMonitor: 'motivo' }), /sinMonitor/);
  assert.throws(() => validateDef({ ...base, sinMonitor: { prod: 5 } }), /sinMonitor/);
  assert.throws(() => validateDef({ ...base, sinMonitor: { otro: 'x' } }), /sinMonitor/);
  assert.throws(() => validateDef({ ...base, dummySinCuerpo: 'si' }), /dummySinCuerpo/);
});

test('Aduana: credenciales de wgestabref y wutigopdeclaraciones con el bloque y el orden de su WSDL', () => {
  const tab = armarPedido(porId.wgestabref, 'ListaDescripcion', {}, CRED).inner;
  assert.match(tab, /^<ListaDescripcion xmlns="ar\.gov\.afip\.dia\.serviciosweb\.wgesTabRef"><Autentica><Cuit>[^<]*<\/Cuit><TipoAgente>[^<]*<\/TipoAgente><Rol>[^<]*<\/Rol><Token>TOK<\/Token><Sign>SIG<\/Sign><\/Autentica>/);
  const gop = armarPedido(porId.wutigopdeclaraciones, 'PndListaGOPDetallada', {}, CRED).inner;
  assert.match(gop, /<argAutentica><Token>TOK<\/Token><Sign>SIG<\/Sign><Cuit>[^<]*<\/Cuit><TipoAgente>[^<]*<\/TipoAgente><Rol>[^<]*<\/Rol><\/argAutentica>/);
});

test('wsagr: las credenciales van en <Auth>, con mayúscula como en su WSDL', () => {
  const p = armarPedido(porId.wsagr, 'Consulta', { Periodo: '202611' }, CRED);
  assert.strictEqual(p.inner, '<Consulta xmlns="http://servicios1.afip.gob.ar/wsagr/"><Auth><Token>TOK</Token><Sign>SIG</Sign><Cuit>20111111112</Cuit></Auth><Periodo>202611</Periodo></Consulta>');
});
