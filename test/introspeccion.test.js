'use strict';

// Explorador de operaciones (Generador): lee el contrato (WSDL) del servicio y lista sus operaciones
// con los parámetros que hay que completar. Las credenciales las pone Arcanum, así que no se listan;
// un error de ARCA no queda guardado como si fuera el contrato.

const { test } = require('node:test');
const assert = require('node:assert');
const catalog = require('../src/catalog');
const introspect = require('../src/soap/introspect');

const WSDL_ADUANA = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:s="http://www.w3.org/2001/XMLSchema" xmlns:tns="Ar.Gob.Afip.Dga.wGesTiendasLibres" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" targetNamespace="Ar.Gob.Afip.Dga.wGesTiendasLibres">
  <wsdl:types><s:schema elementFormDefault="qualified" targetNamespace="Ar.Gob.Afip.Dga.wGesTiendasLibres">
    <s:element name="IngresarMercaderia"><s:complexType><s:sequence>
      <s:element minOccurs="0" maxOccurs="1" name="argWSAutenticacionEmpresa" type="tns:WSAutenticacionEmpresa"/>
      <s:element minOccurs="0" maxOccurs="1" name="argIngresarMercaderiaParams" type="tns:IngresarMercaderiaParams"/>
    </s:sequence></s:complexType></s:element>
    <s:element name="Dummy"><s:complexType/></s:element>
    <s:element name="Subir"><s:complexType><s:sequence><s:element name="archivo" type="s:string"/></s:sequence></s:complexType></s:element>
  </s:schema></wsdl:types>
  <wsdl:message name="IngresarMercaderiaSoapIn"><wsdl:part name="parameters" element="tns:IngresarMercaderia"/></wsdl:message>
  <wsdl:message name="DummySoapIn"><wsdl:part name="parameters" element="tns:Dummy"/></wsdl:message>
  <wsdl:message name="SubirSoapIn"><wsdl:part name="parameters" element="tns:Subir"/></wsdl:message>
  <wsdl:portType name="P">
    <wsdl:operation name="IngresarMercaderia"><wsdl:input message="tns:IngresarMercaderiaSoapIn"/></wsdl:operation>
    <wsdl:operation name="Dummy"><wsdl:input message="tns:DummySoapIn"/></wsdl:operation>
    <wsdl:operation name="Subir"><wsdl:input message="tns:SubirSoapIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="B" type="tns:P">
    <wsdl:operation name="IngresarMercaderia"><soap:operation soapAction="Ar.Gob.Afip.Dga.wGesTiendasLibres/IngresarMercaderia"/></wsdl:operation>
    <wsdl:operation name="Dummy"><soap:operation soapAction="Ar.Gob.Afip.Dga.wGesTiendasLibres/Dummy"/></wsdl:operation>
    <wsdl:operation name="Subir"><soap:operation soapAction="Ar.Gob.Afip.Dga.wGesTiendasLibres/Subir"/></wsdl:operation>
  </wsdl:binding>
</wsdl:definitions>`;

let n = 0;
/** Servicio de prueba con un endpoint propio (la caché del WSDL es por URL). */
function svcAduana(extra = {}) {
  n += 1;
  return {
    id: 'tiendas' + n,
    wsaaService: 'x',
    soapNamespace: 'Ar.Gob.Afip.Dga.wGesTiendasLibres',
    auth: { bloque: 'argWSAutenticacionEmpresa', campos: [['Token', 'token'], ['Sign', 'sign'], ['CuitEmpresaConectada', 'cuit'], ['TipoAgente', 'tipoAgente'], ['Rol', 'rol']], rol: 'TILI' },
    endpoints: { homo: `https://wsaduhomoext.afip.gob.ar/t${n}/t.asmx`, prod: `https://webservicesadu.afip.gob.ar/t${n}/t.asmx` },
    dummyOp: 'Dummy',
    noSoportadas: { Subir: 'va como adjunto MTOM' },
    ...extra,
  };
}

function conServicio(svc, fn) {
  const get = catalog.get;
  catalog.get = (id) => (id === svc.id ? svc : get(id));
  return Promise.resolve().then(fn).finally(() => { catalog.get = get; });
}

const respuesta = (status, texto) => async () => ({ ok: status >= 200 && status < 300, status, text: async () => texto });

test('no lista como parámetro el bloque de credenciales del servicio: lo arma Arcanum', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    const ops = await introspect.operaciones(svc.id, { fetchFn: respuesta(200, WSDL_ADUANA) });
    const ing = ops.find((o) => o.nombre === 'IngresarMercaderia');
    assert.deepStrictEqual(ing.parametros.map((p) => p.nombre), ['argIngresarMercaderiaParams']);
  });
});

test('marca la operación de prueba y las que el pasaje genérico no soporta, con el motivo', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    const ops = await introspect.operaciones(svc.id, { fetchFn: respuesta(200, WSDL_ADUANA) });
    const por = Object.fromEntries(ops.map((o) => [o.nombre, o]));
    assert.strictEqual(por.Dummy.prueba, true);
    assert.strictEqual(por.Subir.noSoportada, 'va como adjunto MTOM');
    assert.strictEqual(por.IngresarMercaderia.prueba, undefined);
    assert.strictEqual(por.IngresarMercaderia.noSoportada, undefined);
  });
});

test('una página de error de ARCA da un error claro y no queda guardada como contrato', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    await assert.rejects(introspect.operaciones(svc.id, { fetchFn: respuesta(200, '<html><head><title></title>123</head></html>') }), (e) => e.httpStatus === 502 && /contrato/.test(e.message));
    await assert.rejects(introspect.operaciones(svc.id, { fetchFn: respuesta(503, 'Service Unavailable') }), (e) => e.httpStatus === 502 && /HTTP 503/.test(e.message));
    const ops = await introspect.operaciones(svc.id, { fetchFn: respuesta(200, WSDL_ADUANA) });
    assert.strictEqual(ops.length, 3, 'después de un error, el siguiente pedido vuelve a leer el contrato');
  });
});

test('el contrato leído se reusa, salvo que se pida releerlo', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    let pedidos = 0;
    const contar = async () => { pedidos += 1; return { ok: true, status: 200, text: async () => WSDL_ADUANA }; };
    const real = Date.now;
    try {
      await introspect.operaciones(svc.id, { fetchFn: contar });
      await introspect.operaciones(svc.id, { fetchFn: contar });
      assert.strictEqual(pedidos, 1);
      Date.now = () => real() + 31 * 1000; // pasado el mínimo entre relecturas
      await introspect.operaciones(svc.id, { fetchFn: contar, fresco: true });
      assert.strictEqual(pedidos, 2);
    } finally { Date.now = real; }
  });
});

test('un servicio dado de baja responde 410 con el motivo, sin pedir nada a ARCA', async () => {
  const svc = svcAduana({ baja: { desde: '2021-11-01', reemplazo: 'wscpe', motivo: 'Lo reemplazó WSCPE.' } });
  await conServicio(svc, async () => {
    let pedidos = 0;
    await assert.rejects(introspect.operaciones(svc.id, { fetchFn: async () => { pedidos += 1; } }), (e) => e.httpStatus === 410 && /WSCPE/.test(e.message));
    assert.strictEqual(pedidos, 0);
  });
});

test('datos de Aduana que el pedido tiene que traer: los que el servicio usa, con su valor por defecto', () => {
  assert.deepStrictEqual(introspect.extrasDelPedido(svcAduana()), [
    { campo: 'tipoAgente', porDefecto: null },
    { campo: 'rol', porDefecto: 'TILI' },
  ]);
  assert.deepStrictEqual(introspect.extrasDelPedido({ id: 'x' }), []);
});

test('el listado de servicios trae aparte los datos de Aduana de cada uno, sin tocar las definiciones', () => {
  const { extrasPorServicio } = require('../src/soap/introspect');
  const svc = svcAduana();
  const mapa = extrasPorServicio([svc, { id: 'wsfev1' }]);
  assert.deepStrictEqual(mapa[svc.id].map((x) => x.campo), ['tipoAgente', 'rol']);
  assert.ok(!('wsfev1' in mapa), 'solo los servicios que piden datos');
  assert.ok(!('extras' in svc), 'la definición queda igual: la pantalla Servicios la reenvía al guardar');
});

test('un contrato cortado a mitad de camino da 502 con mensaje claro, no un error interno', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    await assert.rejects(introspect.operaciones(svc.id, { fetchFn: respuesta(200, '<wsdl:definitions><!-- cortado') }), (e) => e.httpStatus === 502 && /contrato/.test(e.message));
  });
});

test('si ARCA no responde al releer un contrato vencido, se usa la copia anterior', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    const real = Date.now;
    try {
      await introspect.operaciones(svc.id, { fetchFn: respuesta(200, WSDL_ADUANA) });
      Date.now = () => real() + 2 * 60 * 60 * 1000; // pasaron dos horas
      const ops = await introspect.operaciones(svc.id, { fetchFn: respuesta(503, 'caido') });
      assert.strictEqual(ops.length, 3);
      await assert.rejects(introspect.operaciones(svc.id, { fetchFn: respuesta(503, 'caido'), fresco: true }), /HTTP 503/);
    } finally { Date.now = real; }
  });
});

test('releer a pedido no vuelve a ARCA si el contrato se leyó hace menos de 30 segundos', async () => {
  const svc = svcAduana();
  await conServicio(svc, async () => {
    let pedidos = 0;
    const contar = async () => { pedidos += 1; return { ok: true, status: 200, text: async () => WSDL_ADUANA }; };
    await introspect.operaciones(svc.id, { fetchFn: contar });
    await introspect.operaciones(svc.id, { fetchFn: contar, fresco: true });
    assert.strictEqual(pedidos, 1);
  });
});

test('con bloque de credenciales, un parámetro de primer nivel que se llama como un campo de la credencial se lista', async () => {
  const wsdl = WSDL_ADUANA.replace('<s:element minOccurs="0" maxOccurs="1" name="argIngresarMercaderiaParams"', '<s:element name="Rol" type="s:string"/><s:element name="Cuit" type="s:long"/><s:element minOccurs="0" maxOccurs="1" name="argIngresarMercaderiaParams"');
  const svc = svcAduana();
  await conServicio(svc, async () => {
    const ops = await introspect.operaciones(svc.id, { fetchFn: respuesta(200, wsdl) });
    assert.deepStrictEqual(ops.find((o) => o.nombre === 'IngresarMercaderia').parametros.map((p) => p.nombre), ['Rol', 'Cuit', 'argIngresarMercaderiaParams']);
  });
});

test('el 410 de un servicio dado de baja dice cuál lo reemplaza', async () => {
  const svc = svcAduana({ baja: { desde: '2021-11-01', reemplazo: 'wscpe', motivo: 'Ya no existe.' } });
  await conServicio(svc, async () => {
    await assert.rejects(introspect.operaciones(svc.id, { fetchFn: async () => {} }), /Usá wscpe/);
  });
});
