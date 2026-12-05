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

// Tipos de comprobante que se emiten por WSFEv1 (FEParamGetTiposCbte), con recibos y FCE MiPyME.
const TIPOS_COMPROBANTE = [
  [1, 'Factura A'], [2, 'Nota de Débito A'], [3, 'Nota de Crédito A'], [4, 'Recibo A'],
  [6, 'Factura B'], [7, 'Nota de Débito B'], [8, 'Nota de Crédito B'], [9, 'Recibo B'],
  [11, 'Factura C'], [12, 'Nota de Débito C'], [13, 'Nota de Crédito C'], [15, 'Recibo C'],
  [51, 'Factura M'], [52, 'Nota de Débito M'], [53, 'Nota de Crédito M'], [54, 'Recibo M'],
  [201, 'Factura de Crédito Electrónica MiPyME A'], [202, 'Nota de Débito Electrónica MiPyME A'], [203, 'Nota de Crédito Electrónica MiPyME A'],
  [206, 'Factura de Crédito Electrónica MiPyME B'], [207, 'Nota de Débito Electrónica MiPyME B'], [208, 'Nota de Crédito Electrónica MiPyME B'],
  [211, 'Factura de Crédito Electrónica MiPyME C'], [212, 'Nota de Débito Electrónica MiPyME C'], [213, 'Nota de Crédito Electrónica MiPyME C'],
];
const NOMBRE_TIPO = Object.fromEntries(TIPOS_COMPROBANTE);

// Remitos que ARCA acepta como comprobante asociado (manual WSFEv1 4.8, errores 10120-10122 y
// 10225-10232: tienen que estar registrados y confirmados, con el mismo receptor). Los sectoriales
// van con la actividad que corresponde (cárnico 995, harinero 993/994, tabaco 88).
const REMITOS = [
  [91, 'Remito R'], [88, 'Remito electrónico de tabaco acondicionado'], [988, 'Remito electrónico (código 988)'],
  [990, 'Remito electrónico (código 990)'], [991, 'Remito electrónico (código 991)'],
  [993, 'Remito electrónico harinero (automotor)'], [994, 'Remito electrónico harinero (ferroviario)'],
  [995, 'Remito electrónico cárnico'], [996, 'Remito electrónico (código 996)'], [997, 'Remito electrónico (código 997)'],
];
const REMITOS_NOTA_FCE = [91, 88, 988, 990, 991, 993, 994, 995, 996, 997];

/** Qué comprobantes se pueden asociar a cada tipo (manual WSFEv1 4.8, errores 10040 y 10157). */
function asociables(tipo) {
  switch (Number(tipo)) {
    case 1: case 6: case 51: return [88, 991];
    case 2: case 3: return [1, 2, 3, 4, 5, 34, 39, 60, 63, 88, 991];
    case 7: case 8: return [6, 7, 8, 9, 10, 35, 40, 61, 64, 88, 991];
    case 12: case 13: return [11, 12, 13, 15];
    case 52: case 53: return [51, 52, 53, 54, 88, 991];
    case 201: case 206: case 211: return [91, 990, 991, 993, 994, 995];
    case 202: case 203: return [201, 202, 203, ...REMITOS_NOTA_FCE];
    case 207: case 208: return [206, 207, 208, ...REMITOS_NOTA_FCE];
    case 212: case 213: return [211, 212, 213, ...REMITOS_NOTA_FCE];
    default: return [];
  }
}

// Factura de Crédito Electrónica MiPyME: facturas y notas, y sus datos (Opcionales de WSFEv1).
const FCE_FACTURAS = [201, 206, 211];
const FCE_NOTAS = [202, 203, 207, 208, 212, 213];
const esFce = (t) => FCE_FACTURAS.includes(Number(t)) || FCE_NOTAS.includes(Number(t));
const OPCIONALES_FCE = new Set(['2101', '2102', '22', '27']);
const TRANSFERENCIAS_FCE = [
  { codigo: 'SCA', nombre: 'Transferencia al Sistema de Circulación Abierta' },
  { codigo: 'ADC', nombre: 'Agente de Depósito Colectivo' },
];

/** CBU: 22 dígitos; el 8.º verifica los 7 primeros y el 22.º los 13 anteriores. */
function cbuValido(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{22}$/.test(s)) return false;
  const dv = (digitos, pesos) => (10 - ([...digitos].reduce((a, d, i) => a + Number(d) * pesos[i], 0) % 10)) % 10;
  return dv(s.slice(0, 7), [7, 1, 3, 9, 7, 1, 3]) === Number(s[7])
    && dv(s.slice(8, 21), [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3]) === Number(s[21]);
}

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

/** Opcionales sueltos de la API ({ id, valor }): id numérico y valor de una línea. */
function opcionalesSueltos(lista) {
  if (lista == null) return [];
  if (!Array.isArray(lista)) throw error('"opcionales" va como lista de { id, valor }.');
  return lista.map((o) => {
    const id = String(o && o.id != null ? o.id : '').trim();
    const valor = String(o && o.valor != null ? o.valor : '').trim();
    if (!/^\d{1,5}$/.test(id)) throw error(`Opcional con id "${id.slice(0, 10)}" inválido: va el código numérico de ARCA.`);
    if (valor.length > 250 || /[\u0000-\u001f\u007f]/.test(valor)) throw error(`El valor del opcional ${id} no es válido.`);
    return { id, valor };
  });
}

/**
 * Datos de Factura de Crédito Electrónica MiPyME (`fce`) -> Opcionales de WSFEv1, con las reglas del
 * manual 4.8: la factura lleva CBU (2101), alias opcional (2102), transferencia SCA/ADC (27) y fecha
 * de vencimiento del pago; las notas llevan solo "anulación" (22). Fuera de FCE no van (10169).
 */
function opcionalesOperacion(inv) {
  const tipo = Number(inv.tipoComprobante);
  const sueltos = opcionalesSueltos(inv.opcionales);
  const f = inv.fce && typeof inv.fce === 'object' ? inv.fce : {};
  const de = (id) => (sueltos.find((o) => o.id === id) || {}).valor;
  const cbu = f.cbu ?? de('2101');
  const alias = f.alias ?? de('2102');
  const transferencia = f.transferencia ?? de('27');
  const anul = f.anulacion ?? (de('22') != null ? de('22') : undefined);
  const hay = (v) => v != null && String(v).trim() !== '';
  const otros = sueltos.filter((o) => !OPCIONALES_FCE.has(o.id));
  if (!esFce(tipo)) {
    if (hay(cbu) || hay(alias) || hay(transferencia) || hay(anul)) {
      throw error('El CBU, el alias, la transferencia y la anulación son de la Factura de Crédito Electrónica MiPyME (tipos 201 a 213): este comprobante no los lleva.');
    }
    return otros;
  }
  if (FCE_FACTURAS.includes(tipo)) {
    if (hay(anul)) throw error('Una Factura de Crédito Electrónica no lleva "anulación": eso es de sus notas de crédito y débito.');
    if (!hay(cbu)) throw error('Falta el CBU del emisor ("fce.cbu"): la Factura de Crédito Electrónica lo exige, registrado en ARCA a nombre del emisor.');
    if (!cbuValido(cbu)) throw error(`El CBU "${String(cbu).slice(0, 30)}" no es válido: son 22 números con sus dígitos verificadores.`);
    if (hay(alias) && !/^[A-Za-z0-9.-]{6,20}$/.test(String(alias).trim())) throw error('El alias del CBU tiene que tener de 6 a 20 letras, números, puntos o guiones.');
    const tr = String(transferencia || '').trim().toUpperCase();
    if (!TRANSFERENCIAS_FCE.some((t) => t.codigo === tr)) throw error('Falta la transferencia de la Factura de Crédito ("fce.transferencia"): SCA (Sistema de Circulación Abierta) o ADC (Agente de Depósito Colectivo).');
    if (!hay(inv.fechaVtoPago)) throw error('Falta "fechaVtoPago": la Factura de Crédito Electrónica exige la fecha de vencimiento del pago, aunque sea de productos.');
    return [{ id: '2101', valor: String(cbu).trim() }, ...(hay(alias) ? [{ id: '2102', valor: String(alias).trim() }] : []), { id: '27', valor: tr }, ...otros];
  }
  if (hay(cbu) || hay(alias) || hay(transferencia)) throw error('Las notas de crédito y débito de FCE no llevan CBU, alias ni transferencia (van en la factura).');
  const a = anul === true || anul === 'S' || anul === 's' ? 'S' : anul === false || anul === 'N' || anul === 'n' ? 'N' : null;
  if (!a) throw error('Falta "fce.anulacion" (true o false): en las notas de FCE, true si anula una factura que el comprador rechazó.');
  return [{ id: '22', valor: a }, ...otros];
}

/** Comprobantes asociados: en FCE llevan el CUIT del emisor y, en las notas, la fecha (10155, 10158). */
function asociadosOperacion(inv, cuit) {
  if (!Array.isArray(inv.comprobantesAsociados)) return undefined;
  const tipo = Number(inv.tipoComprobante);
  if (!esFce(tipo)) return inv.comprobantesAsociados;
  return inv.comprobantesAsociados.map((a) => {
    if (FCE_NOTAS.includes(tipo) && !(a && a.fecha)) throw error('En las notas de FCE cada comprobante asociado necesita su fecha ("fecha").');
    return { ...a, ...(a && a.cuit ? {} : cuit ? { cuit: String(cuit) } : {}) };
  });
}

/** Decimales del precio unitario y la cantidad en el PDF (RCEL deja elegir): de 2 a 6. */
function normalizarDecimales(v) {
  if (v == null || v === '') return 2;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 2 || n > 6) throw error('"decimales" va de 2 a 6.');
  return n;
}

/**
 * Lo que sale de esta capa para guardar con el comprobante. Valida (422) y normaliza; lo que no vino
 * queda vacío. `condicionVenta` (texto libre) se respeta; si no vino, sale de `condicionesVenta`.
 * `cuit` es el del emisor (lo usan los asociados de FCE).
 */
function extrasOperacion(inv = {}, { cuit } = {}) {
  const out = {
    actividades: normalizarActividades(inv.actividades),
    referenciaComercial: normalizarReferencias(inv.referenciaComercial),
    receptorEmail: normalizarEmail(inv.receptorEmail),
    condicionVenta: (inv.condicionVenta && String(inv.condicionVenta).trim()) || condicionVentaTexto(inv.condicionesVenta),
    opcionales: opcionalesOperacion(inv),
    decimales: normalizarDecimales(inv.decimales),
  };
  const asoc = asociadosOperacion(inv, cuit);
  if (asoc) out.comprobantesAsociados = asoc;
  return out;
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
    tiposComprobante: TIPOS_COMPROBANTE.map(([id, nombre]) => ({ id, nombre, fce: esFce(id) })),
    remitos: REMITOS.map(([id, nombre]) => ({ id, nombre })),
    asociablesPorTipo: Object.fromEntries(TIPOS_COMPROBANTE.map(([id]) => [id, asociables(id)])),
    transferenciasFce: TRANSFERENCIAS_FCE.map((x) => ({ ...x })),
    decimales: [2, 3, 4, 5, 6],
    nota: 'Catálogos fijos de Arcanum (los de RCEL). Las actividades del emisor son propias de cada CUIT: GET /api/wsfev1/parametros/actividades?cuit=.',
  };
}

module.exports = {
  UNIDADES_MEDIDA, CONDICIONES_VENTA, DOCUMENTOS, ALICUOTAS_IVA, TIPOS_TRIBUTO, TIPOS_COMPROBANTE, NOMBRE_TIPO, REMITOS,
  FCE_FACTURAS, FCE_NOTAS, TRANSFERENCIAS_FCE, esFce, cbuValido, asociables, opcionalesOperacion, asociadosOperacion,
  documentosPara, condicionVentaTexto, normalizarActividades, normalizarReferencias, normalizarEmail, normalizarDecimales,
  extrasOperacion, catalogos,
};
