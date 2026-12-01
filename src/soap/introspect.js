'use strict';

// Introspeccion de WSDL: lee el contrato del servicio en vivo y devuelve sus
// operaciones, el soapAction y (best-effort) los campos de entrada. Asi el
// generador / n8n no necesita conocer la estructura de antemano.

const { XMLParser } = require('fast-xml-parser');
const catalog = require('../catalog');
const { config } = require('../config');
const { fetchArca, causaDeFallo } = require('./tlsArca');

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true });
const cache = new Map(); // url -> { doc, hasta }: solo contratos leidos bien
const CACHE_MS = 60 * 60 * 1000;

const arr = (x) => (Array.isArray(x) ? x : x === undefined || x === null ? [] : [x]);
const strip = (n) => String(n || '').replace(/^[^:]*:/, '');
const AUTH_FIELDS = /^(auth|authrequest|credencial|token|sign|cuit|cuitrepresentada)$/i;
const EXTRAS_ADUANA = ['tipoAgente', 'rol', 'aduana', 'lugarOperativo'];

/**
 * Es credencial (la arma el motor, no es parametro)? Con formato declarativo (svc.auth) manda el del
 * servicio: si hay bloque, solo el nombre del bloque (los campos van adentro y un parametro de primer
 * nivel con el mismo nombre, como el Cuit a consultar de wsagr, es de negocio); sin bloque, los campos.
 * Los estilos viejos usan la lista fija.
 */
function filtroDeCredencial(svc) {
  const a = svc.auth;
  if (!a) return (nombre) => AUTH_FIELDS.test(nombre);
  const bloques = [a.bloque, ...Object.values(a.bloquePorOperacion || {})].filter(Boolean);
  const nombres = new Set((bloques.length ? bloques : (a.campos || []).map(([tag]) => tag)).map((x) => String(x).toLowerCase()));
  return (nombre) => nombres.has(String(nombre).toLowerCase());
}

/**
 * Datos de Aduana que el pedido generico tiene que traer junto a cuit y params (tipoAgente, rol,
 * aduana, lugarOperativo), con el valor por defecto del catalogo si lo hay.
 */
function extrasDelPedido(svc) {
  const a = svc && svc.auth;
  if (!a) return [];
  const usados = new Set((a.campos || []).map(([, valor]) => valor));
  return EXTRAS_ADUANA.filter((c) => usados.has(c)).map((c) => ({ campo: c, porDefecto: a[c] || null }));
}

/** Datos de Aduana por servicio ({ id: extras }), solo de los que piden alguno. No toca las definiciones. */
function extrasPorServicio(lista) {
  const out = {};
  for (const s of lista || []) {
    const x = extrasDelPedido(s);
    if (x.length) out[s.id] = x;
  }
  return out;
}

const errorContrato = (msg, httpStatus) => Object.assign(new Error(msg), { httpStatus });

const RELEER_MIN_MS = 30 * 1000; // releer a pedido no vuelve a ARCA mas seguido que esto

/**
 * Lee el contrato. Se guarda una hora solo si llego un WSDL: una pagina de error o de mantenimiento
 * de ARCA da un error y no se guarda. Si al releer uno vencido ARCA falla, se usa la copia anterior.
 * `fresco` lo relee igual (como mucho cada 30 s por contrato) y ahi un fallo si se informa.
 */
async function fetchWsdl(url, opciones = {}) {
  const guardado = cache.get(url);
  const ahora = Date.now();
  if (guardado && (opciones.fresco ? ahora - guardado.leido < RELEER_MIN_MS : guardado.hasta > ahora)) return guardado.doc;
  try {
    const doc = await leerWsdl(url, opciones);
    cache.set(url, { doc, leido: Date.now(), hasta: Date.now() + CACHE_MS });
    return doc;
  } catch (e) {
    if (!opciones.fresco && guardado && e.httpStatus !== 400) return guardado.doc;
    throw e;
  }
}

async function leerWsdl(url, { fetchFn = fetchArca } = {}) {
  catalog.validarEndpoint(url); // solo ARCA: este GET lo puede disparar el rol lectura (A-08)
  const wsdlUrl = url.includes('?') ? url : url.toLowerCase().includes('.asmx') ? url + '?WSDL' : url + '?wsdl';
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  let txt;
  try {
    const r = await fetchFn(wsdlUrl, { signal: ctrl.signal });
    if (!r.ok) throw errorContrato(`ARCA respondió HTTP ${r.status} al pedir el contrato (WSDL) del servicio`, 502);
    txt = await r.text();
  } catch (e) {
    if (e.httpStatus) throw e;
    if (e.name === 'AbortError') throw errorContrato('ARCA no entregó el contrato (WSDL) a tiempo', 504);
    throw errorContrato(`No se pudo leer el contrato (WSDL) de ARCA: ${causaDeFallo(e)}`, 502);
  } finally {
    clearTimeout(t);
  }
  let doc;
  try {
    doc = parser.parse(String(txt || ''));
  } catch {
    doc = null; // contrato cortado o mal formado
  }
  if (!doc || !doc.definitions) throw errorContrato('ARCA no devolvió el contrato (WSDL) del servicio completo: puede estar en mantenimiento', 502);
  return doc;
}

/**
 * Lista las operaciones del servicio con su soapAction y parametros de entrada. Marca la operacion
 * de prueba (prueba: true) y las que el pasaje generico no arma (noSoportada: motivo).
 * @param {string} serviceId
 * @param {{fetchFn?: Function, fresco?: boolean}} [opciones]  fresco: relee el contrato
 */
async function operaciones(serviceId, opciones = {}) {
  const svc = catalog.get(serviceId);
  if (!svc) throw Object.assign(new Error('Servicio desconocido'), { httpStatus: 404 });
  if (svc.baja) {
    const b = svc.baja;
    throw errorContrato(`ARCA dio de baja ${serviceId}${b.desde ? ` (desde ${b.desde})` : ''}. ${b.motivo || ''}${b.reemplazo ? ` Usá ${b.reemplazo}.` : ''}`.replace(/\s+/g, ' ').trim(), 410);
  }
  const esCredencial = filtroDeCredencial(svc);
  const doc = await fetchWsdl(catalog.endpoint(svc, config.env), opciones);
  const def = doc.definitions || {};

  const soapActions = {};
  for (const b of arr(def.binding)) {
    for (const op of arr(b.operation)) {
      const name = op['@_name'];
      if (name) soapActions[name] = op.operation ? op.operation['@_soapAction'] ?? null : null;
    }
  }

  const opInput = {};
  for (const pt of arr(def.portType)) {
    for (const op of arr(pt.operation)) {
      if (op['@_name'] && op.input && op.input['@_message']) opInput[op['@_name']] = strip(op.input['@_message']);
    }
  }

  const msgElement = {};
  for (const m of arr(def.message)) {
    const part = arr(m.part)[0];
    if (m['@_name']) msgElement[strip(m['@_name'])] = part ? strip(part['@_element'] || part['@_type']) : null;
  }

  const elements = {};
  const complexTypes = {};
  for (const sch of arr(def.types && def.types.schema)) {
    for (const e of arr(sch.element)) if (e['@_name']) elements[e['@_name']] = e;
    for (const ct of arr(sch.complexType)) if (ct['@_name']) complexTypes[ct['@_name']] = ct;
  }

  function paramsOf(elementName) {
    const e = elements[elementName];
    if (!e) return [];
    let ct = e.complexType;
    if (!ct && e['@_type']) ct = complexTypes[strip(e['@_type'])];
    if (!ct) return [];
    const seq =
      ct.sequence ||
      ct.all ||
      (ct.complexContent && ct.complexContent.extension && ct.complexContent.extension.sequence);
    return arr(seq && seq.element)
      .map((k) => ({ nombre: k['@_name'], tipo: strip(k['@_type'] || ''), opcional: k['@_minOccurs'] === '0' }))
      .filter((p) => p.nombre && !esCredencial(p.nombre));
  }

  const names = Object.keys(soapActions).length ? Object.keys(soapActions) : Object.keys(opInput);
  return names
    .map((n) => {
      const elName = msgElement[opInput[n]];
      const op = { nombre: n, soapAction: soapActions[n] ?? null, parametros: elName ? paramsOf(elName) : [] };
      if (svc.dummyOp && n === svc.dummyOp) op.prueba = true;
      const ns = svc.noSoportadas;
      if (ns && Object.prototype.hasOwnProperty.call(ns, n)) op.noSoportada = String(ns[n]);
      return op;
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre));
}

module.exports = { operaciones, extrasDelPedido, extrasPorServicio };
