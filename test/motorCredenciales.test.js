'use strict';

// Motor SOAP: cada servicio de ARCA arma las credenciales a su manera. El catálogo lo describe
// en `auth` (bloque, campos y orden) y el motor lo arma sin código propio por servicio.

const { test } = require('node:test');
const assert = require('node:assert');
const { armarPedido } = require('../src/soap/engine');

const TA = { token: 'TOK', sign: 'SIG' };
const CUIT = '20111111112';

test('estilo de siempre (FEV1): <Auth><Token><Sign><Cuit> sin cambios', () => {
  const svc = { soapNamespace: 'http://ar.gov.afip.dif.FEV1/' };
  const p = armarPedido(svc, 'FECompUltimoAutorizado', { PtoVta: 1 }, { ta: TA, cuit: CUIT });
  assert.strictEqual(p.inner, '<FECompUltimoAutorizado xmlns="http://ar.gov.afip.dif.FEV1/">'
    + '<Auth><Token>TOK</Token><Sign>SIG</Sign><Cuit>20111111112</Cuit></Auth><PtoVta>1</PtoVta></FECompUltimoAutorizado>');
  assert.strictEqual(p.soapAction, 'http://ar.gov.afip.dif.FEV1/FECompUltimoAutorizado');
  assert.strictEqual(p.soap12, false);
});

test('estilo java de siempre: <authRequest> con prefijo en la operación', () => {
  const svc = { soapNamespace: 'http://x/', authStyle: 'java', soapActionTemplate: '' };
  const p = armarPedido(svc, 'consultar', {}, { ta: TA, cuit: CUIT });
  assert.strictEqual(p.inner, '<ser:consultar xmlns:ser="http://x/"><authRequest><token>TOK</token><sign>SIG</sign>'
    + '<cuitRepresentada>20111111112</cuitRepresentada></authRequest></ser:consultar>');
  assert.strictEqual(p.soapAction, '');
});

test('auth declarativo con bloque (F931): <credencial><Token><Sign><CUITDelegado>', () => {
  const svc = {
    soapNamespace: 'http://tempuri.org/',
    auth: { bloque: 'credencial', campos: [['Token', 'token'], ['Sign', 'sign'], ['CUITDelegado', 'cuit']] },
  };
  const p = armarPedido(svc, 'getDeterminativa', { cuitEmpleador: '30500000001', periodo: '202610' }, { ta: TA, cuit: CUIT });
  assert.strictEqual(p.inner, '<getDeterminativa xmlns="http://tempuri.org/"><credencial><Token>TOK</Token><Sign>SIG</Sign>'
    + '<CUITDelegado>20111111112</CUITDelegado></credencial><cuitEmpleador>30500000001</cuitEmpleador>'
    + '<periodo>202610</periodo></getDeterminativa>');
});

test('auth declarativo sin bloque y con hijos sin prefijo (padrón A100)', () => {
  const svc = {
    soapNamespace: 'http://a100.soap.ws.server.pucParam.sr/',
    auth: { hijos: 'sin-prefijo', campos: [['token', 'token'], ['sign', 'sign'], ['cuitRepresentada', 'cuit']] },
  };
  const p = armarPedido(svc, 'getParameterCollectionByName', { collectionName: 'SUPA.E_PROVINCIA' }, { ta: TA, cuit: CUIT });
  assert.strictEqual(p.inner, '<ser:getParameterCollectionByName xmlns:ser="http://a100.soap.ws.server.pucParam.sr/">'
    + '<token>TOK</token><sign>SIG</sign><cuitRepresentada>20111111112</cuitRepresentada>'
    + '<collectionName>SUPA.E_PROVINCIA</collectionName></ser:getParameterCollectionByName>');
});

test('elemento de la operación con plantilla y credenciales al final (sud_restricciones)', () => {
  const svc = {
    soapNamespace: 'http://afip.gob.ar/ws/sud',
    auth: { operacion: '{op}Request', credencialesAl: 'final', campos: [['cuitRepresentado', 'cuit'], ['token', 'token'], ['sign', 'sign']] },
  };
  const p = armarPedido(svc, 'tieneDeudaV2', { cuit: '30500000001' }, { ta: TA, cuit: CUIT });
  assert.strictEqual(p.inner, '<tieneDeudaV2Request xmlns="http://afip.gob.ar/ws/sud"><cuit>30500000001</cuit>'
    + '<cuitRepresentado>20111111112</cuitRepresentado><token>TOK</token><sign>SIG</sign></tieneDeudaV2Request>');
  assert.deepStrictEqual(p.respuestas, ['tieneDeudaV2Response']);
});

test('plantilla con mayúscula inicial y sufijo Req (WSICDB): la respuesta se busca como ...Resp', () => {
  const svc = {
    soapNamespace: 'http://serviciosjava.arca.gob.ar/wsicdb/',
    auth: { operacion: '{Op}Req', hijos: 'sin-prefijo', bloque: 'auth', campos: [['token', 'token'], ['sign', 'sign'], ['cuit', 'cuit']] },
  };
  const p = armarPedido(svc, 'consultarBeneficios', {}, { ta: TA, cuit: CUIT });
  assert.strictEqual(p.inner, '<ser:ConsultarBeneficiosReq xmlns:ser="http://serviciosjava.arca.gob.ar/wsicdb/">'
    + '<auth><token>TOK</token><sign>SIG</sign><cuit>20111111112</cuit></auth></ser:ConsultarBeneficiosReq>');
  assert.ok(p.respuestas.includes('ConsultarBeneficiosResp'));
  assert.strictEqual(p.soapAction, 'http://serviciosjava.arca.gob.ar/wsicdb/consultarBeneficios');
});

test('Aduana: tipo de agente y rol salen del catálogo y se pueden pisar por pedido', () => {
  const svc = {
    soapNamespace: 'ar.gov.afip.dia.serviciosWeb.wConsDepFiel',
    soapActionTemplate: 'ar.gov.afip.dia.serviciosWeb.wConsDepFiel/{op}',
    auth: {
      bloque: 'argAutentica',
      campos: [['Cuit', 'cuit'], ['TipoAgente', 'tipoAgente'], ['Rol', 'rol'], ['Token', 'token'], ['Sign', 'sign']],
      tipoAgente: 'DESP', rol: 'EXTE',
    },
  };
  const def = armarPedido(svc, 'ListaEstado', {}, { ta: TA, cuit: CUIT });
  assert.match(def.inner, /<argAutentica><Cuit>20111111112<\/Cuit><TipoAgente>DESP<\/TipoAgente><Rol>EXTE<\/Rol><Token>TOK<\/Token><Sign>SIG<\/Sign><\/argAutentica>/);
  assert.strictEqual(def.soapAction, 'ar.gov.afip.dia.serviciosWeb.wConsDepFiel/ListaEstado');
  const otro = armarPedido(svc, 'ListaEstado', {}, { ta: TA, cuit: CUIT, tipoAgente: 'PSAD' });
  assert.match(otro.inner, /<TipoAgente>PSAD<\/TipoAgente><Rol>EXTE<\/Rol>/);
});

test('Aduana: un tipo de agente o rol que no son letras se rechaza (no se inyecta XML)', () => {
  const svc = { soapNamespace: 'ns', auth: { bloque: 'a', campos: [['TipoAgente', 'tipoAgente'], ['Rol', 'rol']], tipoAgente: 'OTEN', rol: 'EXTE' } };
  assert.throws(() => armarPedido(svc, 'Op', {}, { ta: TA, cuit: CUIT, tipoAgente: '</a><x>' }), (e) => e.httpStatus === 400);
  assert.throws(() => armarPedido(svc, 'Op', {}, { ta: TA, cuit: CUIT, rol: 'EX TE' }), (e) => e.httpStatus === 400);
});

test('Aduana: sin tipo de agente en el catálogo ni en el pedido, avisa cuál falta', () => {
  const svc = { soapNamespace: 'ns', auth: { bloque: 'a', campos: [['TipoAgente', 'tipoAgente']] } };
  assert.throws(() => armarPedido(svc, 'Op', {}, { ta: TA, cuit: CUIT }), /tipoAgente/);
});

test('un campo de auth con un valor desconocido es un error del catálogo, no se manda vacío', () => {
  const svc = { soapNamespace: 'ns', auth: { campos: [['Token', 'tokn']] } };
  assert.throws(() => armarPedido(svc, 'Op', {}, { ta: TA, cuit: CUIT }), /tokn/);
});

test('soapVersion 1.2 en el catálogo manda SOAP 1.2', () => {
  const svc = { soapNamespace: 'https://serviciosnet.afip.gob.ar/miargentina-ws/', soapVersion: '1.2', auth: { bloque: 'credencial', campos: [['Token', 'token']] } };
  assert.strictEqual(armarPedido(svc, 'ObtenerInformacionLaboral', {}, { ta: TA, cuit: CUIT }).soap12, true);
});

test('la operación de prueba (dummy) va sin credenciales y respeta la plantilla', () => {
  const svc = { soapNamespace: 'http://afip.gob.ar/ws/sud_restricciones', dummyOp: 'dummy', auth: { operacion: '{op}Request', campos: [['token', 'token']] } };
  const p = armarPedido(svc, 'dummy', {}, {});
  assert.strictEqual(p.inner, '<dummyRequest xmlns="http://afip.gob.ar/ws/sud_restricciones"></dummyRequest>');
});

test('un servicio dado de baja por ARCA no se llama: 410 con el reemplazo', async () => {
  const catalog = require('../src/catalog');
  const engine = require('../src/soap/engine');
  const original = catalog.get;
  catalog.get = (id) => (id === 'viejo'
    ? { id, enabled: true, wsaaService: 'x', soapNamespace: 'http://x/', endpoints: { homo: 'https://wswhomo.afip.gov.ar/x', prod: 'https://servicios1.afip.gov.ar/x' },
      baja: { desde: '2021-11', reemplazo: 'wscpe', motivo: 'Reemplazado por la Carta de Porte Electrónica' } }
    : original(id));
  try {
    await assert.rejects(engine.call('viejo', 'consultar', {}, { cuit: CUIT }), (e) => e.httpStatus === 410 && /Carta de Porte/.test(e.message) && /wscpe/.test(e.message));
  } finally { catalog.get = original; }
});

test('wEnysa: código de aduana y lugar operativo en la credencial, y bloque con otro nombre en una operación', () => {
  const svc = {
    soapNamespace: 'ar.gov.afip.dia.serviciosWeb.ServiciosEnysa',
    auth: {
      bloque: 'autenticacion',
      bloquePorOperacion: { ConsultaDatosVehiculo: 'Autenticacion' },
      campos: [['tipoAgente', 'tipoAgente'], ['usuRol', 'rol'], ['usuAduana', 'aduana'], ['lugOper', 'lugarOperativo'], ['token', 'token'], ['firma', 'sign']],
      tipoAgente: 'OTEN', rol: 'EXTE',
    },
  };
  const p = armarPedido(svc, 'CargaDatosVehiculo', {}, { ta: TA, cuit: CUIT, aduana: '073', lugarOperativo: 'PASO1' });
  assert.match(p.inner, /<autenticacion><tipoAgente>OTEN<\/tipoAgente><usuRol>EXTE<\/usuRol><usuAduana>073<\/usuAduana><lugOper>PASO1<\/lugOper><token>TOK<\/token><firma>SIG<\/firma><\/autenticacion>/);
  const c = armarPedido(svc, 'ConsultaDatosVehiculo', {}, { ta: TA, cuit: CUIT, aduana: '073', lugarOperativo: 'PASO1' });
  assert.match(c.inner, /<Autenticacion><tipoAgente>/);
  assert.throws(() => armarPedido(svc, 'CargaDatosVehiculo', {}, { ta: TA, cuit: CUIT, lugarOperativo: 'PASO1' }), /aduana/);
  assert.throws(() => armarPedido(svc, 'CargaDatosVehiculo', {}, { ta: TA, cuit: CUIT, aduana: '07<3', lugarOperativo: 'PASO1' }), (e) => e.httpStatus === 400);
});

test('una operación que el motor no sabe armar (adjunto MTOM) se rechaza con 501 y el motivo, sin pedir ticket', async () => {
  const catalog = require('../src/catalog');
  const engine = require('../src/soap/engine');
  const original = catalog.get;
  catalog.get = (id) => (id === 'ddjj'
    ? { id, enabled: true, wsaaService: 'x', soapNamespace: 'http://x/', endpoints: { homo: 'https://awshomo.afip.gov.ar/x', prod: 'https://aws.afip.gov.ar/x' },
      noSoportadas: { upload: 'La presentación viaja como adjunto MTOM.' } }
    : original(id));
  try {
    await assert.rejects(engine.call('ddjj', 'upload', {}, { cuit: CUIT }), (e) => e.httpStatus === 501 && /MTOM/.test(e.message));
  } finally { catalog.get = original; }
});

test('del cuerpo del pedido genérico pasan al motor solo los datos de Aduana conocidos', () => {
  const { opcionesDelPedido } = require('../src/soap/engine');
  assert.deepStrictEqual(
    opcionesDelPedido({ cuit: '1', params: {}, tipoAgente: 'DESP', rol: 'EXTE', aduana: '073', lugarOperativo: 'X', token: 'NO', otro: 1 }),
    { tipoAgente: 'DESP', rol: 'EXTE', aduana: '073', lugarOperativo: 'X' },
  );
  assert.deepStrictEqual(opcionesDelPedido({ cuit: '1' }), {});
  assert.deepStrictEqual(opcionesDelPedido(null), {});
});

test('la plantilla del elemento de operación tiene que dar un nombre válido (no se inyecta desde el catálogo)', () => {
  const base = { soapNamespace: 'urn:x', auth: { campos: [['token', 'token']] } };
  for (const operacion of ['{op} xmlns:evil="x"><inj/><a', 'Fijo', '{op}{op}', '<{op}>']) {
    assert.throws(() => armarPedido({ ...base, auth: { ...base.auth, operacion } }, 'foo', {}, { ta: TA, cuit: CUIT }),
      (e) => e.httpStatus >= 400, operacion);
  }
});

test('bloquePorOperacion no toma métodos heredados (constructor, toString)', () => {
  const svc = { soapNamespace: 'urn:x', auth: { bloque: 'auth', bloquePorOperacion: { Otra: 'Auth' }, campos: [['token', 'token']] } };
  assert.match(armarPedido(svc, 'constructor', {}, { ta: TA, cuit: CUIT }).inner, /<auth><token>TOK<\/token><\/auth>/);
});

test('el catálogo rechaza con 400 un auth mal formado al guardarlo', () => {
  const catalog = require('../src/catalog');
  const base = { id: 'x_auth', wsaaService: 'x', soapNamespace: 'urn:x', endpoints: { homo: 'https://wswhomo.afip.gov.ar/a', prod: 'https://servicios1.afip.gov.ar/a' } };
  const malos = [
    { campos: { token: 'token' } },
    { campos: [['token']] },
    { campos: [['to<ken', 'token']] },
    { campos: [['token', 'clave']] },
    { campos: [['token', 'token']], bloque: 'a b' },
    { campos: [['token', 'token']], operacion: 'sinOp' },
    { campos: [['token', 'token']], bloquePorOperacion: { X: '<b>' } },
    { campos: [['token', 'token']], tipoAgente: '</x>' },
  ];
  for (const auth of malos) assert.throws(() => catalog.validateDef({ ...base, auth }), (e) => e.httpStatus === 400, JSON.stringify(auth));
  assert.throws(() => catalog.validateDef({ ...base, noSoportadas: 'upload' }), (e) => e.httpStatus === 400);
  assert.throws(() => catalog.validateDef({ ...base, baja: 'si' }), (e) => e.httpStatus === 400);
  const { DEFAULTS } = require('../src/catalog.defaults');
  for (const d of DEFAULTS) assert.doesNotThrow(() => catalog.validateDef(d), d.id);
});
