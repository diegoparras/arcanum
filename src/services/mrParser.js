'use strict';

// Parser de lo que entrega Mis Retenciones de ARCA. La receta por defecto pide los datos a la API
// de la version nueva del servicio (api/retenciones-page): un JSON { page, retenciones: [...] }
// con el importe en numero (negativo en las anulaciones) y el impuesto y el regimen solo como
// codigo. Tambien acepta un CSV (separador ';' o ',', coma decimal, encabezados en castellano con
// o sin tildes) o ese CSV dentro de un ZIP, por si una receta editada exporta en vez de pedir.
//
// Como en Mis Comprobantes, los encabezados se reconocen por palabra clave y no por posicion.

const { parsearCsv, leerZip } = require('./mcParser');

function sinTildes(s) {
  // fechaRetencion -> fecha retencion (los JSON vienen en camelCase).
  return String(s ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Campo -> palabras que tiene que tener el encabezado (todas) y las que no (ninguna).
const CAMPOS = [
  ['importe', [['importe'], ['monto']], ['base', 'calculo', 'comprobante']],
  ['fechaComprobante', [['fecha', 'comprobante'], ['fecha', 'emision']], []],
  ['fecha', [['fecha', 'retencion'], ['fecha', 'percepcion'], ['fecha', 'ret'], ['fecha']], ['comprobante', 'emision', 'presentacion']],
  ['impuestoDesc', [['descripcion', 'impuesto'], ['desc', 'impuesto']], []],
  ['impuesto', [['impuesto']], ['descripcion', 'desc']],
  ['regimenDesc', [['descripcion', 'regimen'], ['desc', 'regimen']], []],
  ['regimen', [['regimen']], ['descripcion', 'desc']],
  ['operacion', [['descripcion', 'operacion'], ['tipo', 'operacion'], ['operacion']], []],
  ['agenteCuit', [['cuit', 'agente'], ['cuit', 'retenedor'], ['cuit']], []],
  ['agente', [['denominacion'], ['razon', 'social'], ['agente'], ['retenedor']], ['cuit']],
  ['certificado', [['certificado']], []],
  ['comprobante', [['numero', 'comprobante'], ['nro', 'comprobante'], ['comprobante']], ['fecha', 'tipo']],
  ['tipoComprobante', [['tipo', 'comprobante'], ['descripcion', 'comprobante']], []],
];

// La API trae el impuesto solo como codigo: el nombre sale de esta tabla (la lista del desplegable
// "Impuesto" del servicio, relevada el 2026-11-30, mas el 30, que la API devuelve para IVA).
const IMPUESTOS = {
  30: 'IVA',
  172: 'Impuesto a la transferencia de inmuebles',
  216: 'SIRE - IVA',
  217: 'Ganancias',
  218: 'Ganancias - Beneficiarios del exterior',
  219: 'Bienes Personales',
  222: 'Donaciones y otras liberalidades',
  353: 'Contribuciones de la seguridad social',
  466: 'Premios de juegos y concursos deportivos',
  767: 'SICORE - Retenciones y percepciones',
  787: 'Ganancias - Art. 79 inc. a, b y c',
  939: 'Percepción Impuesto PAIS',
  2421: 'Impuesto a los combustibles líquidos',
  2475: 'Impuesto al dióxido de carbono',
};

/** Encabezados -> { campo: encabezado } (cada encabezado se usa una sola vez). */
function mapear(encabezados) {
  const usados = new Set();
  const out = {};
  for (const [campo, variantes, no] of CAMPOS) {
    for (const v of variantes) {
      const h = encabezados.find((e) => {
        if (usados.has(e)) return false;
        const p = sinTildes(e).split(' ');
        return v.every((w) => p.includes(w)) && !no.some((w) => p.includes(w));
      });
      if (h) { out[campo] = h; usados.add(h); break; }
    }
  }
  return out;
}

function importe(v) {
  if (typeof v === 'number') return Math.round(v * 100) / 100;
  let s = String(v ?? '').replace(/[$\s]/g, '');
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s);
  s = s.replace(/[()\-]/g, '');
  // 1.234,56 | 1234,56 | 1,234.56 | 1234.56
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round((neg ? -n : n) * 100) / 100 : null;
}

function fecha(v) {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s);
  if (m) {
    const a = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** "767 - SICORE - IVA" -> { codigo: 767, desc: 'SICORE - IVA' }. */
function codigoYDesc(v) {
  const s = String(v ?? '').trim();
  const m = /^(\d{1,4})\s*[-–:]?\s*(.*)$/.exec(s);
  return m ? { codigo: Number(m[1]), desc: m[2] || null } : { codigo: null, desc: s || null };
}

/** Objetos (claves = encabezados) -> retenciones normalizadas. */
function desdeObjetos(objs) {
  if (!objs.length) return [];
  const m = mapear(Object.keys(objs[0]));
  if (!m.fecha || !m.importe) {
    throw Object.assign(new Error('No reconozco el archivo de Mis Retenciones: faltan la fecha o el importe'), { httpStatus: 422 });
  }
  const out = [];
  for (const o of objs) {
    const f = fecha(o[m.fecha]);
    const imp = importe(o[m.importe]);
    if (!f || imp == null) continue; // totales, filas en blanco
    const imp1 = codigoYDesc(o[m.impuesto]);
    const reg1 = codigoYDesc(o[m.regimen]);
    const operacion = String(o[m.operacion] ?? '');
    const textoTipo = sinTildes(`${operacion} ${o[m.regimenDesc] ?? ''} ${reg1.desc ?? ''}`);
    out.push({
      fecha: f,
      impuesto: imp1.codigo,
      impuestoDesc: (m.impuestoDesc ? String(o[m.impuestoDesc] || '') : imp1.desc || IMPUESTOS[imp1.codigo] || '').slice(0, 120) || null,
      regimen: reg1.codigo,
      regimenDesc: (m.regimenDesc ? String(o[m.regimenDesc] || '') : reg1.desc || '').slice(0, 160) || null,
      tipo: /percep/.test(textoTipo) ? 'percepcion' : /reten/.test(textoTipo) ? 'retencion' : null,
      agenteCuit: String(o[m.agenteCuit] ?? '').replace(/\D/g, '').slice(0, 11) || null,
      agente: String(o[m.agente] ?? '').slice(0, 160) || null,
      certificado: String(o[m.certificado] ?? '').trim().slice(0, 40) || null,
      comprobante: [o[m.tipoComprobante], o[m.comprobante]].filter((x) => x != null && String(x).trim()).join(' ').slice(0, 60) || null,
      fechaComprobante: m.fechaComprobante ? fecha(o[m.fechaComprobante]) : null,
      importe: imp,
    });
  }
  return out;
}

/** Lo bajado por la receta -> retenciones. Acepta CSV, ZIP con CSV o JSON. */
function desdeArchivo(buf, nombre = '') {
  const b = Buffer.from(buf || []);
  if (!b.length) return [];
  if (b[0] === 0x50 && b[1] === 0x4b) {
    const csvs = leerZip(b).filter((a) => /\.(csv|txt)$/i.test(a.nombre));
    return csvs.flatMap((a) => desdeArchivo(a.datos, a.nombre));
  }
  // ARCA exporta en Windows-1252 o en UTF-8: si no es UTF-8 valido, es Latin-1.
  const utf8 = b.toString('utf8');
  const texto = utf8.includes('\uFFFD') ? b.toString('latin1') : utf8;
  const t = texto.trim();
  if (/\.json$/i.test(nombre) || t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    const lista = Array.isArray(j) ? j : j.retenciones || j.datos || j.data || j.resultado || [];
    // La API pagina (tope 2000 por pedido): si dice que hay mas de las que vinieron, guardar esto
    // dejaria el periodo a medias y pareceria completo.
    const total = Number(j && j.page && j.page.totalElements);
    if (Array.isArray(lista) && Number.isFinite(total) && total > lista.length) {
      throw Object.assign(new Error(`ARCA tiene ${total} retenciones en el período y devolvió ${lista.length}: achicá el tramo (ARCANUM_MC_TRAMO_DIAS)`), { httpStatus: 422 });
    }
    return desdeObjetos(Array.isArray(lista) ? lista : []);
  }
  return desdeObjetos(parsearCsv(texto));
}

/** Clave estable de una retencion (para guardar sin duplicados). */
function claveDe(r) {
  return [r.agenteCuit || '', r.certificado || '', r.fecha, r.impuesto ?? '', r.regimen ?? '', r.importe, r.comprobante || ''].join('|');
}

module.exports = { desdeArchivo, desdeObjetos, mapear, importe, fecha, claveDe, IMPUESTOS };
