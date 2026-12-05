'use strict';

// Facturador masivo: lotes de solicitudes con seguimiento y "semaforo" de aging.
//   - Cargas un lote (JSON o CSV): una fila por profesional/cliente a facturar.
//   - Cada item tiene un estado: pendiente -> (emitido | recibido | rechazado).
//   - "Emitir" saca el CAE por WSFEv1 en el acto; "recibido" registra que el
//     profesional emitio y te mando su comprobante; "solicitar" manda el mail.
//   - El aging (dias pendiente) da verde (<5) / amarillo (5-15) / rojo (>15).
//
// Mejora sobre un facturador que solo trackea: la emision es real (nuestro WSFEv1)
// y el numero de comprobante se resuelve solo (ultimo autorizado + 1).

const { celdaCsv } = require('../lib/csv');
const db = require('../db');
const wsfev1 = require('./wsfev1');
const mailer = require('./mailer');
const { config } = require('../config');
const { normalizeCuit } = require('../auth/tenants');

const ESTADOS = ['pendiente', 'solicitado', 'emitido', 'recibido', 'rechazado'];

function aging(item) {
  if (['emitido', 'recibido', 'rechazado'].includes(item.estado)) return { semaforo: null, dias: null };
  const ref = item.solicitado_at || item.created_at;
  const dias = Math.max(0, Math.floor((Date.now() - new Date(ref).getTime()) / 86400000));
  const semaforo = dias < 5 ? 'VERDE' : dias <= 15 ? 'AMARILLO' : 'ROJO';
  return { semaforo, dias };
}

/**
 * Importe desde número o texto. Acepta lo que guarda Excel en castellano: coma decimal y punto de
 * miles ("1.234,56"), además del punto decimal de siempre ("1234.56").
 */
function n(x) {
  if (x === '' || x === null || x === undefined) return null;
  if (typeof x === 'number') return Number.isFinite(x) ? x : null;
  let t = String(x).trim();
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}
function pInt(x) { if (x === '' || x === null || x === undefined) return null; const v = parseInt(x, 10); return Number.isFinite(v) ? v : null; }

// Infiere el id de alicuota IVA de ARCA desde la tasa (o usa el explicito).
function alicuotaId(neto, iva, explicit) {
  if (explicit != null) return parseInt(explicit, 10);
  if (!(iva > 0) || !(neto > 0)) return 5;
  const pct = Math.round((iva / neto) * 1000) / 10;
  const M = { 0: 3, 2.5: 9, 5: 8, 10.5: 4, 21: 5, 27: 6 };
  return M[pct] != null ? M[pct] : 5;
}

/** CUIT dueno de un lote (para chequear authz por CUIT antes de operar). */
async function cuitDe(loteId) {
  const r = await db.query('SELECT cuit FROM lotes WHERE id=$1', [loteId]);
  if (!r.rows.length) throw Object.assign(new Error('Lote no encontrado'), { httpStatus: 404 });
  return r.rows[0].cuit;
}

// Columnas del CSV de un lote, en el orden de la plantilla. Todas son opcionales salvo el importe.
const COLUMNAS_CSV = ['nombre', 'cuit', 'docTipo', 'docNro', 'condicionIva', 'email', 'tipoComprobante', 'puntoVenta',
  'concepto', 'descripcion', 'importeNeto', 'importeIva', 'importeTotal', 'periodo',
  // 2.8.11: datos de la operación (como RCEL). En una celda, varios valores van separados por "|".
  'condicionesVenta', 'referenciaComercial', 'actividades'];

/** Separa un CSV en filas y celdas (RFC 4180: comillas, comillas dobles y saltos dentro de comillas). */
function filasCsv(text, sep) {
  const filas = []; let fila = []; let celda = ''; let comillas = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (comillas) {
      if (c === '"' && text[i + 1] === '"') { celda += '"'; i++; } else if (c === '"') comillas = false; else celda += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) { fila.push(celda); celda = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      fila.push(celda); filas.push(fila); fila = []; celda = '';
    } else celda += c;
  }
  if (celda !== '' || fila.length) { fila.push(celda); filas.push(fila); }
  return filas.filter((f) => f.some((v) => v.trim()));
}

// CSV con cabecera (ver COLUMNAS_CSV). Separador ";" (el de Excel en castellano) o ",".
function parseCsv(text) {
  const limpio = String(text).replace(/^\uFEFF/, '');
  const primera = limpio.split(/\r?\n/, 1)[0] || '';
  const sep = primera.includes(';') ? ';' : ',';
  const [head, ...filas] = filasCsv(limpio, sep);
  if (!head) return [];
  const cab = head.map((h) => h.trim());
  return filas.map((cols) => {
    const o = {};
    cab.forEach((h, i) => { o[h] = (cols[i] || '').trim(); });
    return o;
  });
}

/** Plantilla para completar en Excel: BOM (acentos), ";" y dos filas de ejemplo que se cargan tal cual. */
function plantillaCsv() {
  const ejemplos = [
    ['Consumidor final', '', '99', '0', '5', '', '11', '1', '2', 'Honorarios profesionales noviembre 2026', '', '', '85000', '2026-11', 'contado', '', ''],
    ['Cliente SA', '30711111118', '80', '30711111118', '1', 'pagos@cliente.com.ar', '1', '1', '2', 'Asesoramiento contable noviembre 2026', '100000', '21000', '121000', '2026-11', 'transferencia|cuenta_corriente', 'OC 1234', ''],
  ];
  return '\uFEFF' + [COLUMNAS_CSV, ...ejemplos].map((f) => f.map((v) => celdaCsv(v, ';')).join(';')).join('\r\n') + '\r\n';
}

// Condición frente al IVA del receptor (RG 5616), los códigos que acepta ARCA.
const CONDICIONES_IVA = [1, 4, 5, 6, 7, 8, 9, 10, 13, 15, 16];
function condicionIva(v) {
  const c = pInt(v);
  if (c == null) return null;
  if (!CONDICIONES_IVA.includes(c)) {
    throw Object.assign(new Error(`Condición de IVA del receptor inválida (${String(v).slice(0, 10)}): 1 Responsable Inscripto, 4 Exento, 5 Consumidor Final, 6 Monotributo`), { httpStatus: 422 });
  }
  return c;
}

// Descripción para el PDF: sin caracteres de control, hasta 500 caracteres.
const descripcion = (v) => (v == null ? null : String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500) || null);

// Textos que van al cuerpo de un correo: una linea, sin caracteres de control (B-12).
const unaLinea = (v) => (v == null || v === '' ? null : String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || null);

/** Una sola direccion de email valida, o null. Varias direcciones o saltos de linea: 422 (B-12). */
function emailItem(v) {
  if (v == null || String(v).trim() === '') return null;
  const e = String(v).trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@<>,;:"()[\]\\]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) {
    throw Object.assign(new Error(`Email inválido: tiene que ser una sola dirección (${String(v).slice(0, 40)})`), { httpStatus: 422 });
  }
  return e;
}

/** Una celda con varios valores ("a|b") o una lista -> lista sin vacíos. */
const lista = (v) => (v == null ? [] : (Array.isArray(v) ? v : String(v).split('|')).map((x) => String(x).trim()).filter(Boolean));

/** Datos de la operación de RCEL de una fila (valida con las mismas reglas que la emisión). */
function extrasItem(raw) {
  const op = require('./datosOperacion');
  const condicionesVenta = lista(raw.condicionesVenta).map((x) => x.toLowerCase());
  op.condicionVentaTexto(condicionesVenta); // 422 si hay un código desconocido
  const extras = {
    condicionesVenta,
    referenciaComercial: op.normalizarReferencias(lista(raw.referenciaComercial)),
    actividades: op.normalizarActividades(lista(raw.actividades)),
  };
  return Object.values(extras).some((x) => x.length) ? extras : null;
}

function normItem(raw) {
  return {
    extras: extrasItem(raw),
    nombre: unaLinea(raw.nombre || raw.razonSocial),
    cuit: raw.cuit ? normalizeCuit(raw.cuit) : null,
    doc_tipo: pInt(raw.docTipo) != null ? pInt(raw.docTipo) : (raw.cuit ? 80 : 99),
    doc_nro: raw.docNro != null ? String(raw.docNro) : (raw.cuit ? normalizeCuit(raw.cuit) : '0'),
    email: emailItem(raw.email),
    condicion_iva: condicionIva(raw.condicionIva ?? raw.condicionIvaReceptor),
    descripcion: descripcion(raw.descripcion),
    concepto: pInt(raw.concepto) != null ? pInt(raw.concepto) : 1,
    periodo: unaLinea(raw.periodo),
    tipo_comprobante: pInt(raw.tipoComprobante),
    punto_venta: pInt(raw.puntoVenta),
    importe_neto: n(raw.importeNeto),
    importe_iva: n(raw.importeIva),
    importe_total: n(raw.importeTotal),
  };
}

/** Crea un lote con sus items (desde JSON {items:[...]} o CSV). */
async function crear(cuit, { nombre, perfil, items, csv }) {
  const c = normalizeCuit(cuit);
  const filas = (Array.isArray(items) ? items : csv ? parseCsv(csv) : []).map(normItem).filter((i) => i.importe_total != null || i.cuit || i.nombre);
  if (!filas.length) throw Object.assign(new Error('El lote no tiene items (pasa `items[]` o `csv`)'), { httpStatus: 422 });
  return db.tx(async (client) => {
    const lote = (await client.query('INSERT INTO lotes (cuit, entorno, nombre, perfil) VALUES ($1,$2,$3,$4) RETURNING *',
      [c, config.env, nombre || 'Lote', perfil === 'asociacion' ? 'asociacion' : 'pyme'])).rows[0];
    for (const it of filas) {
      await client.query(
        `INSERT INTO lote_items (lote_id, nombre, cuit, doc_tipo, doc_nro, email, concepto, periodo,
           tipo_comprobante, punto_venta, importe_neto, importe_iva, importe_total, condicion_iva, descripcion, extras)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [lote.id, it.nombre, it.cuit, it.doc_tipo, it.doc_nro, it.email, it.concepto, it.periodo,
          it.tipo_comprobante, it.punto_venta, it.importe_neto, it.importe_iva, it.importe_total, it.condicion_iva, it.descripcion,
          it.extras ? JSON.stringify(it.extras) : null],
      );
    }
    return { ...lote, items: filas.length };
  });
}

function resumen(items) {
  const r = { total: items.length, pendientes: 0, emitidos: 0, recibidos: 0, rechazados: 0, rojo: 0, amarillo: 0, verde: 0 };
  for (const it of items) {
    if (it.estado === 'emitido') r.emitidos++;
    else if (it.estado === 'recibido') r.recibidos++;
    else if (it.estado === 'rechazado') r.rechazados++;
    else {
      r.pendientes++;
      const a = aging(it);
      if (a.semaforo === 'ROJO') r.rojo++; else if (a.semaforo === 'AMARILLO') r.amarillo++; else r.verde++;
    }
  }
  return r;
}

/** Lista los lotes del entorno con su resumen de aging. */
async function listar(cuit) {
  const rows = (await db.query(
    `SELECT l.*, coalesce(json_agg(json_build_object('estado',i.estado,'created_at',i.created_at,'solicitado_at',i.solicitado_at))
       FILTER (WHERE i.id IS NOT NULL), '[]') AS items
     FROM lotes l LEFT JOIN lote_items i ON i.lote_id=l.id
     WHERE l.entorno=$1 ${cuit ? 'AND l.cuit=$2' : ''}
     GROUP BY l.id ORDER BY l.created_at DESC`,
    cuit ? [config.env, normalizeCuit(cuit)] : [config.env],
  )).rows;
  return rows.map((l) => ({ id: l.id, cuit: l.cuit, nombre: l.nombre, perfil: l.perfil, created_at: l.created_at, resumen: resumen(l.items) }));
}

/** Detalle de un lote con cada item + su aging. */
async function detalle(id) {
  const lote = (await db.query('SELECT * FROM lotes WHERE id=$1', [id])).rows[0];
  if (!lote) throw Object.assign(new Error('Lote no encontrado'), { httpStatus: 404 });
  const items = (await db.query('SELECT * FROM lote_items WHERE lote_id=$1 ORDER BY id', [id])).rows
    .map((it) => ({ ...it, aging: aging(it) }));
  return { ...lote, items, resumen: resumen(items) };
}

async function getItem(loteId, itemId) {
  const it = (await db.query('SELECT * FROM lote_items WHERE id=$1 AND lote_id=$2', [itemId, loteId])).rows[0];
  if (!it) throw Object.assign(new Error('Item no encontrado'), { httpStatus: 404 });
  return it;
}

/** Período "AAAA-MM" -> primer y último día del mes (para servicios). */
function fechasDelPeriodo(periodo) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periodo || '').trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  const ultimo = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return { desde: `${m[1]}-${m[2]}-01`, hasta: `${m[1]}-${m[2]}-${String(ultimo).padStart(2, '0')}` };
}

/** El comprobante que se pide a ARCA para un item (función pura: la prueban los tests). */
function invDeItem(it, loteId, extra = {}) {
  const tipo = it.tipo_comprobante || extra.tipoComprobante;
  const pv = it.punto_venta || extra.puntoVenta;
  if (!tipo || !pv) throw Object.assign(new Error('El item necesita tipoComprobante y puntoVenta'), { httpStatus: 422 });
  // Si solo se cargo el total (caso tipico Factura C / monotributo), el neto = total
  // y no hay IVA. Si vino el desglose, se respeta.
  const total = Number(it.importe_total ?? 0);
  let neto = it.importe_neto != null ? Number(it.importe_neto) : null;
  let iva = it.importe_iva != null ? Number(it.importe_iva) : null;
  if (neto == null && iva == null) { neto = total; iva = 0; }
  else { neto = neto ?? 0; iva = iva ?? 0; }

  const inv = {
    puntoVenta: pv,
    tipoComprobante: tipo,
    concepto: it.concepto || 1,
    tipoDocReceptor: it.doc_tipo || 99,
    nroDocReceptor: it.doc_nro || '0',
    condicionIvaReceptor: it.condicion_iva ?? extra.condicionIvaReceptor,
    importeNeto: neto,
    importeIva: iva,
    importeTotal: total,
    alicuotasIva: iva > 0 ? [{ id: alicuotaId(neto, iva, it.alicuota_id ?? extra.alicuotaId), baseImponible: neto, importe: iva }] : [],
    idempotencyKey: `lote-${loteId}-item-${it.id}`,
    receptorNombre: it.nombre,
  };
  // La descripción no viaja a ARCA: es la línea de detalle del PDF. A discrimina IVA (va por el
  // neto); B y C muestran precios finales (va por el total).
  if (it.descripcion) {
    const base = [1, 3].includes(Number(tipo)) ? neto : total;
    inv.items = [{ descripcion: it.descripcion, cantidad: 1, unidadMedida: 'unidades', precioUnitario: base, subtotal: base }];
  }
  // 2.8.11: datos de la operación, el email del cliente y, en servicios, el período facturado.
  const ex = it.extras || {};
  if (Array.isArray(ex.condicionesVenta) && ex.condicionesVenta.length) inv.condicionesVenta = ex.condicionesVenta;
  if (Array.isArray(ex.referenciaComercial) && ex.referenciaComercial.length) inv.referenciaComercial = ex.referenciaComercial;
  if (Array.isArray(ex.actividades) && ex.actividades.length) inv.actividades = ex.actividades;
  if (it.email) inv.receptorEmail = it.email;
  const per = Number(inv.concepto) !== 1 ? fechasDelPeriodo(it.periodo) : null;
  if (per) { inv.fechaServicioDesde = per.desde; inv.fechaServicioHasta = per.hasta; }
  if (extra.enviarPorEmail === true) inv.enviarPorEmail = true;
  return inv;
}

/** Emite el comprobante de un item por WSFEv1 y guarda el CAE. */
async function emitirItem(loteId, itemId, extra = {}) {
  const lote = (await db.query('SELECT * FROM lotes WHERE id=$1', [loteId])).rows[0];
  if (!lote) throw Object.assign(new Error('Lote no encontrado'), { httpStatus: 404 });
  // Reclamo atomico: solo un request pasa el item de pendiente/solicitado a 'emitiendo'
  // (cierra el TOCTOU frente a dos emisiones concurrentes del mismo item).
  const claim = await db.query(
    "UPDATE lote_items SET estado='emitiendo' WHERE id=$1 AND lote_id=$2 AND estado IN ('pendiente','solicitado') RETURNING *",
    [itemId, loteId],
  );
  if (!claim.rows.length) {
    const cur = await getItem(loteId, itemId);
    return { ...cur, yaEmitido: cur.estado === 'emitido' };
  }
  const it = claim.rows[0];

  try {
    const inv = invDeItem(it, loteId, extra);
    const r = await wsfev1.authorizeInvoice(lote.cuit, inv);
    if (!r.aprobado) throw Object.assign(new Error('ARCA rechazó la emisión: ' + (r.errores?.[0]?.message || r.observaciones?.[0]?.message || 'ver detalle')), { httpStatus: 422, extra: r });
    await db.query(
      `UPDATE lote_items SET estado='emitido', cae=$1, numero=$2, cae_vto=to_date($3,'YYYYMMDD'), resuelto_at=now() WHERE id=$4`,
      [r.cae, r.numero, r.caeVencimiento, itemId],
    );
    return { ...it, estado: 'emitido', cae: r.cae, numero: r.numero, comprobante: r, ...(r.email ? { email_envio: r.email } : {}) };
  } catch (e) {
    // Fallo antes de emitir: devolver el item a 'pendiente' para poder reintentar.
    await db.query("UPDATE lote_items SET estado='pendiente' WHERE id=$1 AND estado='emitiendo'", [itemId]).catch(() => {});
    throw e;
  }
}

/** Emite TODOS los pendientes de un lote (best-effort, informa por item). */
async function emitirLote(loteId, extra = {}) {
  const { items } = await detalle(loteId);
  const pend = items.filter((i) => i.estado === 'pendiente' || i.estado === 'solicitado');
  const resultados = [];
  for (const it of pend) {
    try {
      const r = await emitirItem(loteId, it.id, extra);
      resultados.push({ id: it.id, ok: true, cae: r.cae, numero: r.numero, ...(r.email_envio ? { email: r.email_envio } : {}) });
    } catch (e) {
      resultados.push({ id: it.id, ok: false, error: e.message });
    }
  }
  return { total: pend.length, emitidos: resultados.filter((r) => r.ok).length, resultados };
}

/** CAE y numero de un recibido: solo digitos (o vacios). Se muestran en el panel (auditoria 2026-11-26, A-04). */
function validarRecibido(datos = {}) {
  const limpio = (v, campo, max) => {
    const s = v == null ? '' : String(v).trim();
    if (!s) return null;
    if (!/^\d+$/.test(s) || s.length > max) throw Object.assign(new Error(`El ${campo} solo puede tener dígitos`), { httpStatus: 422 });
    return s;
  };
  return { cae: limpio(datos.cae, 'CAE', 14), numero: limpio(datos.numero, 'numero', 8) };
}

/** Marca un item como "recibido" (el profesional emitio y te mando su comprobante). */
async function marcarRecibido(loteId, itemId, datos = {}) {
  const { cae, numero } = validarRecibido(datos);
  await getItem(loteId, itemId);
  await db.query(
    'UPDATE lote_items SET estado=$1, cae=$2, numero=$3, nota=$4, resuelto_at=now() WHERE id=$5 AND lote_id=$6',
    [datos.estado === 'rechazado' ? 'rechazado' : 'recibido', cae, numero, datos.nota || null, itemId, loteId],
  );
  return getItem(loteId, itemId);
}

/** Manda el mail de solicitud al profesional y marca la fecha. */
async function solicitarItem(loteId, itemId) {
  const it = await getItem(loteId, itemId);
  if (!it.email) throw Object.assign(new Error('El item no tiene email'), { httpStatus: 422 });
  // Un recordatorio por dia por item (B-12): sin esto se podia mandar una y otra vez.
  if (it.solicitado_at && Date.now() - new Date(it.solicitado_at).getTime() < 24 * 3600 * 1000) {
    throw Object.assign(new Error('Ya se solicitó en las últimas 24 horas: se puede volver a pedir mañana'), { httpStatus: 429 });
  }
  await mailer.send(
    it.email,
    `Solicitud de comprobante${it.periodo ? ' — ' + it.periodo : ''}`,
    `Hola ${it.nombre || ''},\n\nTe solicitamos el comprobante correspondiente${it.periodo ? ' al período ' + it.periodo : ''}${it.importe_total ? ' por $' + Number(it.importe_total).toFixed(2) : ''}.\n\nGracias.`,
  );
  await db.query("UPDATE lote_items SET estado=CASE WHEN estado='pendiente' THEN 'solicitado' ELSE estado END, solicitado_at=now() WHERE id=$1", [itemId]);
  return getItem(loteId, itemId);
}

async function exportCsv(loteId) {
  const { items } = await detalle(loteId);
  const cols = ['id', 'nombre', 'cuit', 'estado', 'periodo', 'importe_total', 'cae', 'numero', 'diasPendiente', 'semaforo'];
  const lines = [cols.join(',')];
  for (const it of items) {
    lines.push([it.id, it.nombre, it.cuit, it.estado, it.periodo, it.importe_total, it.cae, it.numero, it.aging.dias ?? '', it.aging.semaforo ?? ''].map((v) => celdaCsv(v, ',')).join(',')); // sin formulas (B-03)
  }
  return lines.join('\n');
}

module.exports = { crear, plantillaCsv, listar, detalle, emitirItem, emitirLote, marcarRecibido, validarRecibido, solicitarItem, exportCsv, aging, cuitDe, ESTADOS,
  // Expuestos para tests unitarios (funciones puras).
  _internos: { parseCsv, normItem, invDeItem, fechasDelPeriodo, alicuotaId, n, pInt } };
