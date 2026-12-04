'use strict';

// Datos de la operación como los pide RCEL ("Comprobantes en línea" de ARCA) y que WSFEv1 no
// trae en sus tablas: unidades de medida, condiciones de venta, qué documentos admite cada
// condición frente al IVA, alícuotas y tipos de tributo. Son catálogos fijos (no consultan a ARCA)
// para la pantalla Emitir, la API y el MCP.
//
// De todo esto, a ARCA solo viajan las actividades asociadas (<Actividades> de FECAESolicitar).
// El detalle por línea, las condiciones de venta, la referencia comercial y el email del receptor
// quedan guardados con el comprobante y salen en el PDF.

const { SoapError } = require('../soap/client');
const { CONDICION_IVA_RECEPTOR } = require('./reglas-comprobante');

// Mismo orden y textos que el desplegable "U. Medida" de RCEL.
const UNIDADES_MEDIDA = [
  'kilogramos', 'metros', 'metros cuadrados', 'metros cúbicos', 'litros', '1000 kWh', 'unidades', 'pares',
  'docenas', 'quilates', 'millares', 'gramos', 'milímetros', 'mm cúbicos', 'kilómetros', 'hectolitros',
  'centímetros', 'jgo. pqt. mazo naipes', 'cm cúbicos', 'toneladas', 'dam cúbicos', 'hm cúbicos', 'km cúbicos',
  'microgramos', 'nanogramos', 'picogramos', 'miligramos', 'mililitros', 'curie', 'milicurie', 'microcurie',
  'uiacthor', 'muiacthor', 'kg base', 'gruesa', 'kg bruto', 'uiactant', 'muiactant', 'uiactig', 'muiactig',
  'kg activo', 'gramo activo', 'gramo base', 'packs', 'otras unidades',
];

// "Condiciones de Venta" de RCEL (se pueden marcar varias).
const CONDICIONES_VENTA = [
  { codigo: 'contado', nombre: 'Contado' },
  { codigo: 'tarjeta_debito', nombre: 'Tarjeta de Débito' },
  { codigo: 'tarjeta_credito', nombre: 'Tarjeta de Crédito' },
  { codigo: 'cuenta_corriente', nombre: 'Cuenta Corriente' },
  { codigo: 'cheque', nombre: 'Cheque' },
  { codigo: 'transferencia', nombre: 'Transferencia Bancaria' },
  { codigo: 'otra', nombre: 'Otra' },
  { codigo: 'otros_medios_electronicos', nombre: 'Otros medios de pago electrónico' },
];

// Tipos de documento (códigos de ARCA, FEParamGetTiposDoc).
const DOCUMENTOS = {
  80: 'CUIT', 86: 'CUIL', 87: 'CDI', 89: 'LE', 90: 'LC', 91: 'CI Extranjera', 96: 'DNI', 94: 'Pasaporte',
  0: 'CI Policía Federal', 30: 'Certificado de Migración', 99: 'Sin identificar / Doc. (Otro)',
};
// Qué documentos ofrece RCEL según la condición frente al IVA del receptor. Consumidor final suma
// el 99 (sin identificar), que RCEL resuelve dejando el número vacío.
const DOCS_CONSUMIDOR_FINAL = [99, 80, 86, 87, 89, 90, 91, 96, 94, 0, 30];
const DOCS_EXTERIOR = [80, 91, 94, 99];
function documentosPara(condicion) {
  const c = Number(condicion);
  if (c === 5) return DOCS_CONSUMIDOR_FINAL.slice();
  if (c === 8 || c === 9) return DOCS_EXTERIOR.slice();
  return [80];
}

// Alícuotas de IVA (FEParamGetTiposIva). Ojo: el id NO es el porcentaje.
const ALICUOTAS_IVA = [
  { id: 5, porcentaje: 21 }, { id: 4, porcentaje: 10.5 }, { id: 6, porcentaje: 27 },
  { id: 8, porcentaje: 5 }, { id: 9, porcentaje: 2.5 }, { id: 3, porcentaje: 0 },
];

// Tipos de tributo (FEParamGetTiposTributos), para "Otros tributos".
const TIPOS_TRIBUTO = [
  { id: 1, nombre: 'Impuestos nacionales' }, { id: 2, nombre: 'Impuestos provinciales' },
  { id: 3, nombre: 'Impuestos municipales' }, { id: 4, nombre: 'Impuestos internos' },
  { id: 5, nombre: 'Ingresos Brutos' }, { id: 6, nombre: 'Percepción de IVA' },
  { id: 7, nombre: 'Percepción de Ingresos Brutos' }, { id: 8, nombre: 'Percepciones por impuestos municipales' },
  { id: 9, nombre: 'Otras percepciones' }, { id: 13, nombre: 'Percepción de IVA a no categorizado' },
  { id: 99, nombre: 'Otros' },
];

const error = (msg) => new SoapError(msg, 422);

/** Códigos de condición de venta -> texto para el PDF ("Contado, Transferencia Bancaria"), o null. */
function condicionVentaTexto(codigos) {
  if (codigos == null) return null;
  const lista = Array.isArray(codigos) ? codigos : [codigos];
  const pedidos = new Set();
  for (const c of lista) {
    const cod = String(c || '').trim().toLowerCase();
    if (!cod) continue;
    if (!CONDICIONES_VENTA.some((x) => x.codigo === cod)) {
      throw error(`Condición de venta "${cod}" desconocida. Valores: ${CONDICIONES_VENTA.map((x) => x.codigo).join(', ')}.`);
    }
    pedidos.add(cod);
  }
  const nombres = CONDICIONES_VENTA.filter((x) => pedidos.has(x.codigo)).map((x) => x.nombre);
  return nombres.length ? nombres.join(', ') : null;
}

/** Actividades asociadas -> ids numéricos sin repetir (acepta números, textos o { id }). */
function normalizarActividades(lista) {
  if (lista == null || lista === '') return [];
  const out = [];
  for (const a of Array.isArray(lista) ? lista : [lista]) {
    const v = String(a && typeof a === 'object' ? a.id : a).trim();
    if (!/^\d{1,12}$/.test(v)) throw error(`Actividad "${v}" inválida: va el código numérico de ARCA (ej. 960990). Consultalos en /api/wsfev1/parametros/actividades.`);
    const n = Number(v);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** Referencia comercial (RCEL admite varias): texto o lista -> lista de textos de hasta 50. */
function normalizarReferencias(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v])
    .map((x) => String(x ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 50))
    .filter(Boolean)
    .slice(0, 10);
}

/** Email del receptor (para el PDF y, más adelante, para mandárselo). Vacío -> null. */
function normalizarEmail(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (s.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw error(`El email del receptor "${s.slice(0, 60)}" no es válido.`);
  return s;
}

/**
 * Lo que sale de esta capa para guardar con el comprobante. Valida (422) y normaliza; lo que no vino
 * queda vacío. `condicionVenta` (texto libre) se respeta; si no vino, sale de `condicionesVenta`.
 */
function extrasOperacion(inv = {}) {
  return {
    actividades: normalizarActividades(inv.actividades),
    referenciaComercial: normalizarReferencias(inv.referenciaComercial),
    receptorEmail: normalizarEmail(inv.receptorEmail),
    condicionVenta: (inv.condicionVenta && String(inv.condicionVenta).trim()) || condicionVentaTexto(inv.condicionesVenta),
  };
}

function catalogos() {
  return {
    unidadesMedida: UNIDADES_MEDIDA.slice(),
    condicionesVenta: CONDICIONES_VENTA.map((x) => ({ ...x })),
    condicionesIvaReceptor: Object.entries(CONDICION_IVA_RECEPTOR).map(([id, nombre]) => ({ id: Number(id), nombre })),
    documentos: Object.entries(DOCUMENTOS).map(([id, nombre]) => ({ id: Number(id), nombre })),
    documentosPorCondicion: Object.fromEntries(Object.keys(CONDICION_IVA_RECEPTOR).map((id) => [id, documentosPara(id)])),
    alicuotasIva: ALICUOTAS_IVA.map((x) => ({ ...x })),
    tiposTributo: TIPOS_TRIBUTO.map((x) => ({ ...x })),
    nota: 'Catálogos fijos de Arcanum (los de RCEL). Las actividades del emisor son propias de cada CUIT: GET /api/wsfev1/parametros/actividades?cuit=.',
  };
}

module.exports = {
  UNIDADES_MEDIDA, CONDICIONES_VENTA, DOCUMENTOS, ALICUOTAS_IVA, TIPOS_TRIBUTO,
  documentosPara, condicionVentaTexto, normalizarActividades, normalizarReferencias, normalizarEmail,
  extrasOperacion, catalogos,
};
