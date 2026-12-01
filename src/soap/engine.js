'use strict';

// Motor SOAP generico guiado por el catalogo. Permite invocar CUALQUIER
// operacion de CUALQUIER servicio declarado, resolviendo la autenticacion WSAA
// automaticamente. Los modulos "ricos" (wsfev1, etc.) construyen el XML a mano
// para validar fino; este motor cubre todo el resto (passthrough).
//
// Cada web service de ARCA arma las credenciales a su manera (<Auth>, <authRequest>,
// <credencial>, <argAutentica> con tipo de agente y rol en Aduana, token/sign sueltos...).
// Los estilos historicos estan en authStyle; los demas se describen en el catalogo con
// `auth` (bloque, campos y orden) y el motor los arma sin codigo propio por servicio.

const catalog = require('../catalog');
const { config } = require('../config');
const { getAccessTicket } = require('../auth/wsaa');
const { withTokenRetry } = require('../auth/recovery');
const { post, escapeXml, SoapError } = require('./client');
const { normalizeCuit } = require('../auth/tenants');

// Serializa un objeto JS a XML (hijos sin prefijo, heredan el namespace por
// defecto del elemento operacion). Arrays => elementos repetidos con la misma key.
const KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/; // NCName simplificado para las claves (nombres de elemento)

function toXml(obj) {
  if (obj === null || obj === undefined) return '';
  if (typeof obj !== 'object') return escapeXml(obj);
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    // Las CLAVES se interpolan como nombres de elemento: validarlas evita inyeccion XML
    // por parte del cliente (ej. params en el passthrough generico /api/ws).
    if (!KEY_RE.test(k)) throw Object.assign(new Error(`Clave inválida en params: "${k}" (use letras, números, _ . -)`), { httpStatus: 400 });
    if (Array.isArray(v)) {
      for (const item of v) out += `<${k}>${toXml(item)}</${k}>`;
    } else if (v !== null && typeof v === 'object') {
      out += `<${k}>${toXml(v)}</${k}>`;
    } else {
      out += `<${k}>${escapeXml(v)}</${k}>`;
    }
  }
  return out;
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/; // nombres SOAP validos (NCName simplificado)

function authStyleOf(svc) {
  if (svc.authStyle) return svc.authStyle;
  if (String(svc.soapNamespace || '').includes('puc.sr')) return 'params'; // padron
  return 'body-auth'; // FEV1 y familia .asmx
}

const VALOR_AUTH = new Set(['token', 'sign', 'cuit', 'tipoAgente', 'rol', 'aduana', 'lugarOperativo']);
// Datos de Aduana que manda el que llama (o trae el catalogo por defecto): tipo de agente y rol
// (OTEN, EXTE, DESP, PSAD, TILI...), codigo de aduana (073) y lugar operativo.
const FORMATO_ADUANA = {
  tipoAgente: [/^[A-Za-z]{2,8}$/, 'solo letras, de 2 a 8 (ej. OTEN, DESP)'],
  rol: [/^[A-Za-z]{2,8}$/, 'solo letras, de 2 a 8 (ej. EXTE)'],
  aduana: [/^[0-9A-Za-z]{1,5}$/, 'letras o números, hasta 5 (ej. 073)'],
  lugarOperativo: [/^[0-9A-Za-z]{1,8}$/, 'letras o números, hasta 8'],
};

function errorPedido(msg) {
  return new SoapError(msg, 400);
}

/** Plantilla del elemento de operacion valida: una sola {op} o {Op}, con letras, numeros o _ alrededor. */
const PLANTILLA_RE = /^[A-Za-z0-9_]*{(op|Op)}[A-Za-z0-9_]*$/;

/** Nombre del elemento de la operacion segun la plantilla del catalogo: '{op}', '{op}Request', '{Op}Req'. */
function elementoDe(plantilla, operation) {
  const p = String(plantilla || '{op}');
  if (!PLANTILLA_RE.test(p)) throw errorPedido(`Catálogo: plantilla de operación inválida "${p}" (ej. {op}, {op}Request, {Op}Req)`);
  const Op = operation.charAt(0).toUpperCase() + operation.slice(1);
  const elem = p.replace('{op}', operation).replace('{Op}', Op);
  if (!NAME_RE.test(elem)) throw errorPedido(`Nombre de operación inválido: "${elem}"`);
  return elem;
}

/** Valor de un campo de credencial: del ticket, del CUIT o (Aduana) del tipo de agente y rol. */
function valorAuth(valor, auth, cred) {
  if (!VALOR_AUTH.has(valor)) throw errorPedido(`Catálogo: el campo de credencial "${valor}" no existe (use ${[...VALOR_AUTH].join(', ')})`);
  if (valor === 'token') return cred.ta.token;
  if (valor === 'sign') return cred.ta.sign;
  if (valor === 'cuit') return cred.cuit;
  const v = cred[valor] != null && cred[valor] !== '' ? String(cred[valor]) : auth[valor];
  if (!v) throw errorPedido(`Falta ${valor}: indicalo en el pedido (dato con que operás en Aduana)`);
  const [re, ayuda] = FORMATO_ADUANA[valor];
  if (!re.test(String(v))) throw errorPedido(`${valor} inválido: ${ayuda}`);
  return String(v).toUpperCase();
}

/**
 * Arma el cuerpo SOAP de una operacion, sin enviarlo. Puro: lo usan call() y los tests.
 * @param {object} svc        definicion del catalogo
 * @param {string} operation  operacion (ej. 'FECAESolicitar')
 * @param {object} params     parametros del cuerpo
 * @param {object} cred       { ta:{token,sign}, cuit, tipoAgente?, rol?, aduana?, lugarOperativo? } (sin ta para el dummy)
 * @returns {{inner:string, soapAction:string, soap12:boolean, respuestas:string[]}}
 */
function armarPedido(svc, operation, params = {}, cred = {}) {
  const ns = svc.soapNamespace;
  const isDummy = !!(svc.dummyOp && operation === svc.dummyOp);
  const style = authStyleOf(svc);
  const auth = svc.auth || null;
  const elem = auth ? elementoDe(auth.operacion, operation) : operation;
  // soapActionTemplate puede ser '' (vacio, tipico en JAX-WS). null/undefined => ns+op.
  const soapAction =
    svc.soapActionTemplate != null ? svc.soapActionTemplate.replace('{op}', operation) : `${ns}${operation}`;
  const soap12 = style === 'apoc' || String(svc.soapVersion || '') === '1.2';
  // Donde viene el resultado: <xResponse>, <xRequest> -> <xResponse>, <XReq> -> <XResp>.
  let principal = `${elem}Response`;
  if (elem.endsWith('Request')) principal = `${elem.slice(0, -7)}Response`;
  else if (elem.endsWith('Req')) principal = `${elem.slice(0, -3)}Resp`;
  const respuestas = [...new Set([principal, `${operation}Response`])];
  const salida = (inner) => ({ inner, soapAction, soap12, respuestas });
  // Dummy sin cuerpo (WSCPE): el servicio lo reconoce solo por el SOAPAction.
  if (isDummy && svc.dummySinCuerpo === true) return salida('');

  if (auth) {
    // Hijos calificados (namespace por defecto: .asmx y familia) o sin prefijo (JAX-WS: el
    // prefijo va solo en el elemento de la operacion).
    const sinPrefijo = auth.hijos === 'sin-prefijo';
    const abrir = sinPrefijo ? `<ser:${elem} xmlns:ser="${ns}">` : `<${elem} xmlns="${ns}">`;
    const cerrar = sinPrefijo ? `</ser:${elem}>` : `</${elem}>`;
    if (isDummy) return salida(abrir + toXml(params) + cerrar);
    const porOp = auth.bloquePorOperacion;
    const bloque = (porOp && Object.prototype.hasOwnProperty.call(porOp, operation) && porOp[operation]) || auth.bloque;
    if (bloque && !KEY_RE.test(String(bloque))) throw errorPedido(`Catálogo: bloque de credencial inválido "${bloque}"`);
    const campos = (auth.campos || []).map(([tag, valor]) => {
      if (!KEY_RE.test(String(tag))) throw errorPedido(`Catálogo: nombre de campo de credencial inválido "${tag}"`);
      return `<${tag}>${escapeXml(valorAuth(valor, auth, cred))}</${tag}>`;
    }).join('');
    const credXml = bloque ? `<${bloque}>${campos}</${bloque}>` : campos;
    const cuerpo = auth.credencialesAl === 'final' ? toXml(params) + credXml : credXml + toXml(params);
    return salida(abrir + cuerpo + cerrar);
  }

  if (isDummy) return salida(`<${operation} xmlns="${ns}">${toXml(params)}</${operation}>`);
  const { ta, cuit } = cred;
  if (style === 'params') {
    // Estilo padron: operacion con prefijo, token/sign/cuitRepresentada sueltos.
    return salida(`<a:${operation} xmlns:a="${ns}">`
      + `<token>${ta.token}</token><sign>${ta.sign}</sign>`
      + `<cuitRepresentada>${cuit}</cuitRepresentada>`
      + `${toXml(params)}</a:${operation}>`);
  }
  if (style === 'java') {
    // Estilo JAX-WS (wsmtxca, wslpg, etc.): authRequest como primer elemento.
    return salida(`<ser:${operation} xmlns:ser="${ns}">`
      + `<authRequest><token>${ta.token}</token><sign>${ta.sign}</sign><cuitRepresentada>${cuit}</cuitRepresentada></authRequest>`
      + `${toXml(params)}</ser:${operation}>`);
  }
  if (style === 'apoc') {
    // Estilo WSAPOC (.NET tempuri, SOAP 1.2): <Credencial> (C mayuscula) con
    // namespace default = tempuri, para que ARCA lea Token/Sign (si no, error 201).
    return salida(`<${operation} xmlns="${ns}">`
      + `<Credencial><Token>${ta.token}</Token><Sign>${ta.sign}</Sign><CUITDelegado>${cuit}</CUITDelegado></Credencial>`
      + `${toXml(params)}</${operation}>`);
  }
  // Estilo body-auth (FEV1 y familia): <Auth><Token><Sign><Cuit> + params.
  return salida(`<${operation} xmlns="${ns}">`
    + `<Auth><Token>${ta.token}</Token><Sign>${ta.sign}</Sign><Cuit>${cuit}</Cuit></Auth>`
    + `${toXml(params)}</${operation}>`);
}

/**
 * Invoca una operacion SOAP de un servicio del catalogo.
 * @param {string} serviceId  id del servicio (ej. 'wsfev1')
 * @param {string} operation  nombre de la operacion (ej. 'FECAESolicitar')
 * @param {object} params     parametros del cuerpo (se serializan a XML)
 * @param {object} opts       { cuit, entorno, tipoAgente?, rol?, aduana?, lugarOperativo? } (los 4 ultimos: Aduana)
 */
async function call(serviceId, operation, params = {}, opts = {}) {
  // Validacion estricta: evita inyeccion XML por el nombre de operacion/servicio.
  if (!NAME_RE.test(String(serviceId))) throw new SoapError('serviceId inválido', 400);
  if (!NAME_RE.test(String(operation))) throw new SoapError('Operación inválida (use letras, números y guion bajo)', 400);
  const svc = catalog.get(serviceId);
  if (!svc) throw new SoapError(`Servicio desconocido: ${serviceId}`, 404);
  if (svc.enabled === false) throw new SoapError(`Servicio ${serviceId} deshabilitado`, 409);
  if (svc.noSoportadas && Object.prototype.hasOwnProperty.call(svc.noSoportadas, operation)) {
    throw new SoapError(`Arcanum no arma ${serviceId}/${operation} por el pasaje genérico: ${svc.noSoportadas[operation]}`, 501);
  }
  if (svc.baja) {
    const b = svc.baja;
    throw new SoapError(`ARCA dio de baja ${serviceId}${b.desde ? ` (desde ${b.desde})` : ''}. ${b.motivo || ''}`.trim()
      + (b.reemplazo ? ` Usá ${b.reemplazo}.` : ''), 410);
  }

  const entorno = opts.entorno || config.env;
  const url = catalog.endpoint(svc, entorno);
  // Antes de armar el sobre (lleva Token y Sign): un endpoint fuera de ARCA guardado en la base
  // (de antes de la validacion, o cargado a mano) no se usa. Auditoria 2026-11-26, A-08.
  try { catalog.validarEndpoint(url); } catch (e) {
    throw new SoapError(`El servicio ${serviceId} tiene un endpoint que no es de ARCA: no se usa. ${e.message}`, 400);
  }
  const cuit = normalizeCuit(opts.cuit || '');
  const extra = { tipoAgente: opts.tipoAgente, rol: opts.rol, aduana: opts.aduana, lugarOperativo: opts.lugarOperativo };

  async function doPost(pedido) {
    const soapNs = pedido.soap12 ? 'http://www.w3.org/2003/05/soap-envelope' : 'http://schemas.xmlsoap.org/soap/envelope/';
    const envelope =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      `<soapenv:Envelope xmlns:soapenv="${soapNs}">` +
      `<soapenv:Header/><soapenv:Body>${pedido.inner}</soapenv:Body></soapenv:Envelope>`;
    const body = await post(url, pedido.soapAction, envelope, { soap12: pedido.soap12 });
    for (const k of pedido.respuestas) if (body && body[k] !== undefined) return body[k];
    return body;
  }

  if (svc.dummyOp && operation === svc.dummyOp) return doPost(armarPedido(svc, operation, params, {}));

  // Antes de pedir el ticket: un error del pedido (ej. falta el tipo de agente) no gasta un login.
  armarPedido(svc, operation, params, { ta: { token: '', sign: '' }, cuit, ...extra });

  // Con auth: reintenta una vez si ARCA rechaza por token vencido.
  return withTokenRetry(cuit, svc.wsaaService, entorno, async () => {
    const ta = await getAccessTicket(cuit, svc.wsaaService, entorno);
    return doPost(armarPedido(svc, operation, params, { ta, cuit, ...extra }));
  });
}

/**
 * Valida la descripcion de credenciales de un servicio del catalogo (la edita el superadmin en
 * vivo): que el motor la pueda armar sin interpolar nada fuera de formato. Error 400 si no.
 */
function validarAuth(auth) {
  if (auth == null) return;
  if (typeof auth !== 'object' || Array.isArray(auth)) throw errorPedido('auth tiene que ser un objeto');
  if (!Array.isArray(auth.campos) || !auth.campos.length) throw errorPedido('auth.campos tiene que ser una lista de pares [elemento, valor]');
  for (const par of auth.campos) {
    if (!Array.isArray(par) || par.length !== 2) throw errorPedido('auth.campos: cada campo es un par [elemento, valor]');
    if (!KEY_RE.test(String(par[0]))) throw errorPedido(`auth.campos: nombre de elemento inválido "${par[0]}"`);
    if (!VALOR_AUTH.has(par[1])) throw errorPedido(`auth.campos: valor "${par[1]}" desconocido (use ${[...VALOR_AUTH].join(', ')})`);
  }
  if (auth.bloque != null && !KEY_RE.test(String(auth.bloque))) throw errorPedido(`auth.bloque inválido "${auth.bloque}"`);
  if (auth.operacion != null && !PLANTILLA_RE.test(String(auth.operacion))) throw errorPedido(`auth.operacion inválida "${auth.operacion}"`);
  if (auth.hijos != null && !['sin-prefijo', 'calificados'].includes(auth.hijos)) throw errorPedido('auth.hijos: "sin-prefijo" o "calificados"');
  if (auth.credencialesAl != null && !['inicio', 'final'].includes(auth.credencialesAl)) throw errorPedido('auth.credencialesAl: "inicio" o "final"');
  if (auth.bloquePorOperacion != null) {
    if (typeof auth.bloquePorOperacion !== 'object' || Array.isArray(auth.bloquePorOperacion)) throw errorPedido('auth.bloquePorOperacion tiene que ser un objeto');
    for (const [op, b] of Object.entries(auth.bloquePorOperacion)) {
      if (!NAME_RE.test(op) || !KEY_RE.test(String(b))) throw errorPedido(`auth.bloquePorOperacion inválido en "${op}"`);
    }
  }
  for (const k of Object.keys(FORMATO_ADUANA)) {
    if (auth[k] != null && !FORMATO_ADUANA[k][0].test(String(auth[k]))) throw errorPedido(`auth.${k} inválido: ${FORMATO_ADUANA[k][1]}`);
  }
}

/** Del cuerpo de POST /api/ws: solo los datos de Aduana que el motor sabe usar (el resto no pasa). */
function opcionesDelPedido(body) {
  const out = {};
  if (!body || typeof body !== 'object') return out;
  for (const k of ['tipoAgente', 'rol', 'aduana', 'lugarOperativo']) {
    if (body[k] != null && body[k] !== '') out[k] = String(body[k]);
  }
  return out;
}

module.exports = { call, toXml, armarPedido, opcionesDelPedido, validarAuth };
