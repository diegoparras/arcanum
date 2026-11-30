'use strict';

// Mis Comprobantes (emitidos y recibidos) bajados de la pagina de ARCA con la sesion de agente
// de Fisherboy: no hay Web Service oficial para esto.
//
// Flujo de una corrida:
//   sincronizar() valida y crea la fila (una corrida viva por CUIT) -> seguir() en segundo plano:
//   por cada tipo (emitidos/recibidos) y tramo de fechas abre una sesion de Fisherboy con la
//   receta, sondea el estado (mirable en vivo desde la UI), baja el CSV, lo parsea y hace upsert.
//
// La clave fiscal vive cifrada con el vault. Se descifra solo para armar `secretos` del pedido
// a Fisherboy y nunca se registra, ni se devuelve por la API.

const { celdaCsv } = require('../lib/csv');
const { RECETA_DEFAULT, DOMINIOS, OK_AUTOMATICO } = require('./misComprobantes.receta');
const { RECETA_RETENCIONES } = require('./misRetenciones.receta');
const mrParser = require('./mrParser');

/** true si la URL es de un dominio de la receta (o no es http: about:blank, data:). */
function enDominiosArca(url) {
  let u;
  try { u = new URL(String(url)); } catch { return true; }
  if (!/^https?:$/.test(u.protocol)) return true;
  const h = u.hostname.toLowerCase();
  return DOMINIOS.some((d) => h === d || h.endsWith('.' + d));
}
const { desdeArchivo } = require('./mcParser');
const { analizar, periodoPorDefecto, periodoAnterior } = require('./mcAnalisis');
const { NOTAS_CREDITO, NOTAS_DEBITO } = require('./tiposCbte');

const ESTADOS_VIVOS = ['iniciando', 'corriendo', 'esperando_humano', 'humano', 'esperando_ok'];
const TIPOS = { emitidos: 'emitido', recibidos: 'recibido' };
const BOTON = { emitido: 'Emitidos', recibido: 'Recibidos' };
const SECCION = { emitido: 'E', recibido: 'R' };
const TIMEOUT_SESION_MS = 25 * 60 * 1000;
// Si el registro de Fisherboy no suma ni una linea en este tiempo (y no hay una persona al
// mando), la sesion esta trabada: se corta con el paso donde quedo en vez de esperar los 25 min.
const SIN_AVANCE_MS = (Number(process.env.ARCANUM_MC_SIN_AVANCE_MIN) > 0 ? Number(process.env.ARCANUM_MC_SIN_AVANCE_MIN) : 5) * 60 * 1000;
const TRAMO_DIAS = Number(process.env.ARCANUM_MC_TRAMO_DIAS) || 365;
// Tope del rango de una sincronizacion (B-13): cada tramo de un anio es un login con la clave
// fiscal; desde 1990 eran 74 logins seguidos, con riesgo de captcha o bloqueo de la cuenta.
const MAX_RANGO_DIAS = Number(process.env.ARCANUM_MC_MAX_DIAS) || 3 * 366;
// Sincronizacion incremental: la primera trae los ultimos 12 meses completos (lo que necesitan
// los topes de Monotributo); las siguientes arrancan en lo ultimo bajado menos un solape, porque
// ARCA muestra algunos comprobantes dias despues de su fecha (CAEA, servicios con fecha atras).
// Repetir dias no duplica: el guardado es sin duplicados.
const MESES_PRIMERA = 12;
// Tope de la foto del error que se guarda (una pantalla JPEG de Fisherboy pesa ~100 KB).
const MAX_CAPTURA = 3 * 1024 * 1024;
const SOLAPE_DIAS = Number(process.env.ARCANUM_MC_SOLAPE_DIAS) >= 0 && process.env.ARCANUM_MC_SOLAPE_DIAS !== undefined && process.env.ARCANUM_MC_SOLAPE_DIAS !== '' ? Number(process.env.ARCANUM_MC_SOLAPE_DIAS) : 30;

function err(message, httpStatus) {
  return Object.assign(new Error(message), { httpStatus });
}

function cuitDe(c) {
  const s = String(c || '').replace(/\D/g, '');
  if (s.length !== 11) throw err('CUIT inválido (11 dígitos)', 400);
  return s;
}

function iso(d) { return d.toISOString().slice(0, 10); }
function dia(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) throw err(`Fecha inválida: ${s} (use AAAA-MM-DD)`, 400);
  return new Date(`${s}T00:00:00Z`);
}
/** Fecha de hoy en Argentina (UTC-3), AAAA-MM-DD. */
function hoyAr(d) { return iso(new Date(d.getTime() - 3 * 3600000)); }
function ddmmaaaa(s) { const [a, m, d] = s.split('-'); return `${d}/${m}/${a}`; }

const CLASES = ['facturas', 'nc', 'nd'];
// Tope del analisis (B-16): con el periodo anterior se leen hasta 4 anios de comprobantes.
const MAX_DIAS_ANALISIS = 2 * 366;
const MAX_AGENTES_PADRON = 20; // agentes sin nombre que se buscan en el padron por listado
const MAX_FILAS_ANALISIS = 100000;
// Tope de recibidos en una respuesta para la conciliacion (Factorum los cruza en memoria).
const MAX_RECIBIDOS = 20000;

/** Filtros extra del listado y del analisis (los del clic): validados, o error 400. */
function filtrosExtra(o = {}) {
  const f = {};
  if (o.clase) {
    if (!CLASES.includes(o.clase)) throw err(`Clase inválida: ${o.clase} (facturas, nc o nd)`, 400);
    f.clase = o.clase;
  }
  if (o.cbte != null && o.cbte !== '') {
    if (!/^\d{1,4}$/.test(String(o.cbte))) throw err('Tipo de comprobante inválido', 400);
    f.cbte = Number(o.cbte);
  }
  if (o.contraparte) {
    const d = String(o.contraparte).replace(/\D/g, '');
    if (!d || d.length > 13) throw err('Contraparte inválida (CUIT o documento)', 400);
    f.contraparte = d;
  }
  if (o.q) f.q = String(o.q).slice(0, 80);
  return f;
}

/** WHERE del listado con todos los filtros como parametros (nada de texto pegado al SQL). */
function condicionesListado(cuit, { tipo, desde, hasta, clase, cbte, contraparte, q } = {}) {
  const cond = ['cuit = $1'];
  const vals = [cuit];
  const p = (v) => { vals.push(v); return `$${vals.length}`; };
  if (tipo) cond.push(`tipo = ${p(tipo)}`);
  if (desde) cond.push(`fecha >= ${p(desde)}`);
  if (hasta) cond.push(`fecha <= ${p(hasta)}`);
  if (cbte) cond.push(`cbte_tipo = ${p(Number(cbte))}`);
  if (clase === 'nc') cond.push(`cbte_tipo = ANY(${p([...NOTAS_CREDITO])}::int[])`);
  if (clase === 'nd') cond.push(`cbte_tipo = ANY(${p([...NOTAS_DEBITO])}::int[])`);
  if (clase === 'facturas') cond.push(`NOT (cbte_tipo = ANY(${p([...NOTAS_CREDITO, ...NOTAS_DEBITO])}::int[]))`);
  if (contraparte) cond.push(`doc_nro = ${p(String(contraparte))}`);
  if (q) {
    const escapado = String(q).replace(/[\\%_]/g, (m) => `\\${m}`);
    const texto = p(`%${escapado}%`);
    const digitos = String(q).replace(/\D/g, '');
    cond.push(digitos.length >= 3 ? `(contraparte ILIKE ${texto} OR doc_nro LIKE ${p(`%${digitos}%`)})` : `contraparte ILIKE ${texto}`);
  }
  return { where: cond.join(' AND '), vals };
}

/** Parte [desde, hasta] en tramos de a lo sumo `maxDias` dias (ARCA limita el rango). */
function tramos(desde, hasta, maxDias = TRAMO_DIAS) {
  const ini = dia(desde);
  const fin = dia(hasta);
  if (ini > fin) throw err('El "desde" es posterior al "hasta"', 400);
  const out = [];
  let a = ini;
  while (a <= fin) {
    const b = new Date(Math.min(fin.getTime(), a.getTime() + (maxDias - 1) * 86400000));
    out.push({ desde: iso(a), hasta: iso(b) });
    a = new Date(b.getTime() + 86400000);
  }
  return out;
}

// --- repo en Postgres (los tests le pasan un doble) -------------------------------
function repoSql() {
  const db = require('../db');
  return {
    async credencial(cuit) {
      const { rows } = await db.query('SELECT * FROM mc_credenciales WHERE cuit = $1', [cuit]);
      return rows[0] || null;
    },
    async guardarCredencial(cuit, { cuitLogin, claveCifrada, sincronizar, usuario }) {
      await db.query(
        `INSERT INTO mc_credenciales (cuit, cuit_login, clave_cifrada, sincronizar, actualizada_at, actualizada_por)
         VALUES ($1, $2, $3, COALESCE($4, false), now(), $5)
         ON CONFLICT (cuit) DO UPDATE SET cuit_login = $2,
           clave_cifrada = COALESCE($3, mc_credenciales.clave_cifrada),
           sincronizar = COALESCE($4, mc_credenciales.sincronizar),
           rechazada_at = CASE WHEN $3 IS NULL THEN mc_credenciales.rechazada_at ELSE NULL END,
           rechazo_motivo = CASE WHEN $3 IS NULL THEN mc_credenciales.rechazo_motivo ELSE NULL END,
           actualizada_at = now(), actualizada_por = $5`,
        [cuit, cuitLogin, claveCifrada, sincronizar, usuario || null],
      );
    },
    async marcarRechazada(cuit, motivo) {
      await db.query('UPDATE mc_credenciales SET rechazada_at = now(), rechazo_motivo = $2 WHERE cuit = $1', [cuit, String(motivo || '').slice(0, 300)]);
    },
    async borrarCredencial(cuit) {
      await db.query('DELETE FROM mc_credenciales WHERE cuit = $1', [cuit]);
    },
    /** Hasta que fecha se bajo cada tipo, segun las corridas que terminaron bien. */
    async cubierto(cuit) {
      const { rows } = await db.query(
        `SELECT tipo, to_char(MAX(hasta), 'YYYY-MM-DD') AS hasta FROM mc_corridas
          WHERE cuit = $1 AND estado = 'terminado' GROUP BY tipo`, [cuit]);
      const out = { emitido: null, recibido: null };
      const mayor = (a, b) => (!a || (b && b > a) ? b : a);
      for (const r of rows) {
        if (r.tipo === 'emitidos' || r.tipo === 'ambos') out.emitido = mayor(out.emitido, r.hasta);
        if (r.tipo === 'recibidos' || r.tipo === 'ambos') out.recibido = mayor(out.recibido, r.hasta);
      }
      return out;
    },
    async conSincronizacion() {
      const { rows } = await db.query('SELECT cuit FROM mc_credenciales WHERE sincronizar = true AND rechazada_at IS NULL ORDER BY cuit');
      return rows.map((r) => r.cuit);
    },
    // Chequeo de "hay una viva" + alta en UNA transaccion con lock por CUIT: dos pedidos
    // simultaneos (o el daemon y un manual) no pueden arrancar dos logins del mismo CUIT.
    // Viva = estado vivo y latido de los ultimos 10 minutos (seguir() lo renueva en cada sondeo).
    async crearCorridaExclusiva(d) {
      return db.tx(async (c) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtext('mc:' || $1))", [d.cuit]);
        const { rows: vivas } = await c.query(
          `SELECT * FROM mc_corridas WHERE cuit = $1 AND estado = ANY($2)
             AND COALESCE(latido_at, iniciada_at) > now() - interval '10 minutes' ORDER BY id DESC LIMIT 1`,
          [d.cuit, ESTADOS_VIVOS]);
        if (vivas[0]) return { viva: vivas[0] };
        const { rows } = await c.query(
          `INSERT INTO mc_corridas (cuit, tipo, desde, hasta, estado, origen, usuario, latido_at)
           VALUES ($1,$2,$3,$4,'iniciando',$5,$6, now()) RETURNING *`,
          [d.cuit, d.tipo, d.desde, d.hasta, d.origen, d.usuario || null]);
        return { corrida: rows[0] };
      });
    },
    async marcarHuerfanas(motivo) {
      const { rowCount } = await db.query(
        "UPDATE mc_corridas SET estado = 'error', error = $2, terminada_at = now() WHERE estado = ANY($1)",
        [ESTADOS_VIVOS, motivo]);
      return rowCount;
    },
    async corrida(id) {
      const { rows } = await db.query(
        `SELECT c.*, EXISTS (SELECT 1 FROM mc_capturas k WHERE k.corrida_id = c.id) AS tiene_captura
           FROM mc_corridas c WHERE c.id = $1`, [id]);
      return rows[0] || null;
    },
    async guardarCaptura(id, img) {
      await db.query(`DELETE FROM mc_capturas WHERE tomada_at < now() - interval '30 days'`);
      await db.query(
        `INSERT INTO mc_capturas (corrida_id, img) VALUES ($1, $2)
         ON CONFLICT (corrida_id) DO UPDATE SET img = EXCLUDED.img, tomada_at = now()`, [id, img]);
    },
    async captura(id) {
      const { rows } = await db.query('SELECT img FROM mc_capturas WHERE corrida_id = $1', [id]);
      return rows[0] ? rows[0].img : null;
    },
    async actualizarCorrida(id, campos) {
      const cols = Object.keys(campos);
      if (!cols.length) return null;
      const set = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const vals = cols.map((c) => (c === 'log' || c === 'progreso' ? JSON.stringify(campos[c]) : campos[c]));
      const { rows } = await db.query(`UPDATE mc_corridas SET ${set} WHERE id = $1 RETURNING *`, [id, ...vals]);
      return rows[0];
    },
    // Un archivo entra entero o no entra (transaccion): nada de medio CSV guardado.
    async guardarComprobantes(cuit, tipo, corridaId, filas) {
      return db.tx(async (c) => {
      let n = 0;
      for (const f of filas) {
        await c.query(
          `INSERT INTO mc_comprobantes (cuit, tipo, fecha, cbte_tipo, punto_venta, numero_desde, numero_hasta, cae,
             doc_tipo, doc_nro, contraparte, moneda, tipo_cambio, neto_gravado, no_gravado, exento, iva, total,
             corrida_id, alicuotas, otros_tributos, actualizado_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21, now())
           ON CONFLICT (cuit, tipo, cbte_tipo, punto_venta, numero_desde, doc_nro) DO UPDATE SET
             fecha = EXCLUDED.fecha, numero_hasta = EXCLUDED.numero_hasta, cae = EXCLUDED.cae,
             doc_tipo = EXCLUDED.doc_tipo, contraparte = EXCLUDED.contraparte, moneda = EXCLUDED.moneda,
             tipo_cambio = EXCLUDED.tipo_cambio, neto_gravado = EXCLUDED.neto_gravado,
             no_gravado = EXCLUDED.no_gravado, exento = EXCLUDED.exento, iva = EXCLUDED.iva,
             total = EXCLUDED.total, corrida_id = EXCLUDED.corrida_id,
             alicuotas = EXCLUDED.alicuotas, otros_tributos = EXCLUDED.otros_tributos, actualizado_at = now()`,
          [cuit, tipo, f.fecha, f.cbteTipo, f.puntoVenta || 0, f.numeroDesde, f.numeroHasta, f.cae, f.docTipo,
            f.docNro || '', f.contraparte, f.moneda, f.tipoCambio, f.netoGravado, f.noGravado, f.exento, f.iva,
            f.total, corridaId, Array.isArray(f.alicuotas) && f.alicuotas.length ? JSON.stringify(f.alicuotas) : null,
            f.otrosTributos == null ? null : f.otrosTributos]);
        n += 1;
      }
      return n;
      });
    },
    // --- Mis Retenciones (2.5): mismas corridas (tipo 'retenciones'), su receta y su tabla ---
    async recetaRetenciones() {
      const { rows } = await db.query("SELECT value FROM settings WHERE key = 'mr_receta'");
      return rows[0] && rows[0].value ? JSON.parse(rows[0].value) : null;
    },
    async guardarRecetaRetenciones(receta, usuario) {
      await db.query(
        "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('mr_receta',$1,$2,now()) ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()",
        [JSON.stringify(receta), usuario || null]);
    },
    async borrarRecetaRetenciones() {
      await db.query("DELETE FROM settings WHERE key = 'mr_receta'");
    },
    // Un archivo entra entero o no entra; repetir un periodo no duplica (clave por fila).
    async guardarRetenciones(cuit, corridaId, filas) {
      return db.tx(async (c) => {
        let n = 0;
        for (const f of filas) {
          await c.query(
            `INSERT INTO mr_retenciones (cuit, clave, fecha, impuesto, impuesto_desc, regimen, regimen_desc, tipo, agente_cuit,
               agente, certificado, comprobante, fecha_comprobante, importe, corrida_id, actualizado_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
             ON CONFLICT (cuit, clave) DO UPDATE SET impuesto_desc = EXCLUDED.impuesto_desc, regimen_desc = EXCLUDED.regimen_desc,
               tipo = EXCLUDED.tipo, agente = EXCLUDED.agente, fecha_comprobante = EXCLUDED.fecha_comprobante,
               corrida_id = EXCLUDED.corrida_id, actualizado_at = now()`,
            [cuit, mrParser.claveDe(f), f.fecha, f.impuesto, f.impuestoDesc, f.regimen, f.regimenDesc, f.tipo, f.agenteCuit,
              f.agente, f.certificado, f.comprobante, f.fechaComprobante, f.importe, corridaId]);
          n += 1;
        }
        return n;
      });
    },
    async retencionesRango(cuit, desde, hasta, tope) {
      const { rows } = await db.query(
        `SELECT to_char(r.fecha, 'YYYY-MM-DD') AS fecha, r.impuesto, r.impuesto_desc, r.regimen, r.regimen_desc, r.tipo, r.agente_cuit,
                COALESCE(NULLIF(r.agente, ''), a.nombre) AS agente, r.certificado, r.comprobante,
                to_char(r.fecha_comprobante, 'YYYY-MM-DD') AS fecha_comprobante, r.importe::float8 AS importe
           FROM mr_retenciones r LEFT JOIN mr_agentes a ON a.cuit = r.agente_cuit
          WHERE r.cuit = $1 AND r.fecha >= $2 AND r.fecha <= $3
          ORDER BY r.fecha, r.agente_cuit, r.certificado LIMIT $4`, [cuit, desde, hasta, tope + 1]);
      return rows;
    },
    // El nombre va por CUIT de agente y aparte de las filas: volver a bajar un periodo no lo borra.
    async guardarNombreAgente(cuit, nombre) {
      await db.query(
        `INSERT INTO mr_agentes (cuit, nombre, actualizado_at) VALUES ($1, $2, now())
         ON CONFLICT (cuit) DO UPDATE SET nombre = EXCLUDED.nombre, actualizado_at = now()`, [cuit, nombre]);
    },
    async corridasRetenciones(cuit) {
      const { rows } = await db.query(
        `SELECT id, tipo, to_char(desde, 'YYYY-MM-DD') AS desde, to_char(hasta, 'YYYY-MM-DD') AS hasta, estado,
                iniciada_at, terminada_at, cantidad, error, COALESCE(latido_at, iniciada_at) AS latido_at
           FROM mc_corridas WHERE cuit = $1 AND tipo = 'retenciones' ORDER BY id DESC LIMIT 2000`, [cuit]);
      return rows;
    },
    async receta() {
      const { rows } = await db.query("SELECT value FROM settings WHERE key = 'mc_receta'");
      return rows[0] && rows[0].value ? JSON.parse(rows[0].value) : null;
    },
    async guardarReceta(receta, usuario) {
      await db.query(
        "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('mc_receta',$1,$2,now()) ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()",
        [JSON.stringify(receta), usuario || null]);
    },
    async borrarReceta() {
      await db.query("DELETE FROM settings WHERE key = 'mc_receta'");
    },
    async listar(cuit, filtros = {}) {
      const { where, vals } = condicionesListado(cuit, filtros);
      vals.push(Math.min(Number(filtros.limite) || 500, 5000));
      const { rows } = await db.query(
        `SELECT * FROM mc_comprobantes WHERE ${where} ORDER BY fecha DESC, id DESC LIMIT $${vals.length}`, vals);
      return rows;
    },
    // cuits: null = cualquiera; si no, solo esos (alcance de la persona).
    async hayComprobantes(cuits) {
      const { rows } = cuits
        ? await db.query('SELECT EXISTS (SELECT 1 FROM mc_comprobantes WHERE cuit = ANY($1::text[])) AS hay', [cuits])
        : await db.query('SELECT EXISTS (SELECT 1 FROM mc_comprobantes) AS hay');
      return !!(rows[0] && rows[0].hay);
    },
    // Solo las columnas que usa el analisis; el periodo y el anterior en una sola consulta.
    async paraAnalisis(cuit, desde, hasta) {
      const { rows } = await db.query(
        `SELECT tipo, fecha, cbte_tipo, doc_nro, contraparte, tipo_cambio, iva, total
           FROM mc_comprobantes WHERE cuit = $1 AND fecha >= $2 AND fecha <= $3 LIMIT 100001`, [cuit, desde, hasta]);
      return rows;
    },
    // Recibidos de un rango para la conciliacion de Factorum: solo las columnas que hacen falta,
    // fechas como texto (sin corrimiento de zona) e importes como numeros. Trae uno mas del tope
    // para saber si se corto.
    async recibidosRango(cuit, desde, hasta, tope) {
      const { rows } = await db.query(
        `SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, cbte_tipo, punto_venta, numero_desde, numero_hasta, cae,
                doc_tipo, doc_nro, contraparte, moneda, tipo_cambio::float8 AS tipo_cambio,
                neto_gravado::float8 AS neto_gravado, no_gravado::float8 AS no_gravado, exento::float8 AS exento,
                iva::float8 AS iva, total::float8 AS total,
                CASE WHEN constatacion->'apoc'->>'esApocrifo' IN ('true', 'false') THEN (constatacion->'apoc'->>'esApocrifo')::boolean END AS emisor_apocrifo
           FROM mc_comprobantes WHERE cuit = $1 AND tipo = 'recibido' AND fecha >= $2 AND fecha <= $3
          ORDER BY fecha, doc_nro, cbte_tipo, punto_venta, numero_desde LIMIT $4`, [cuit, desde, hasta, tope + 1]);
      const { rows: n } = await db.query(
        "SELECT count(*)::int AS n FROM mc_comprobantes WHERE cuit = $1 AND tipo = 'recibido' AND fecha >= $2 AND fecha <= $3", [cuit, desde, hasta]);
      return { filas: rows, total: n[0].n };
    },
    // Emitidos de un rango para el libro de ventas de Factorum: como recibidosRango, con el detalle
    // por alicuota y los otros tributos cuando se bajaron.
    async emitidosRango(cuit, desde, hasta, tope) {
      const { rows } = await db.query(
        `SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, cbte_tipo, punto_venta, numero_desde, numero_hasta, cae,
                doc_tipo, doc_nro, contraparte, moneda, tipo_cambio::float8 AS tipo_cambio,
                neto_gravado::float8 AS neto_gravado, no_gravado::float8 AS no_gravado, exento::float8 AS exento,
                iva::float8 AS iva, total::float8 AS total, otros_tributos::float8 AS otros_tributos, alicuotas
           FROM mc_comprobantes WHERE cuit = $1 AND tipo = 'emitido' AND fecha >= $2 AND fecha <= $3
          ORDER BY fecha, cbte_tipo, punto_venta, numero_desde LIMIT $4`, [cuit, desde, hasta, tope + 1]);
      const { rows: n } = await db.query(
        "SELECT count(*)::int AS n FROM mc_comprobantes WHERE cuit = $1 AND tipo = 'emitido' AND fecha >= $2 AND fecha <= $3", [cuit, desde, hasta]);
      return { filas: rows, total: n[0].n };
    },
    // Lo que Arcanum emitio por sus Web Services (aprobado) en el rango, con el detalle que mando a
    // ARCA: alicuotas, tributos e importes. Solo del entorno en el que corre (homologacion o produccion).
    async propiasRango(cuit, desde, hasta) {
      const { config } = require('../config');
      const { rows } = await db.query(
        `SELECT punto_venta, tipo_cbte, numero, importe_total::float8 AS importe_total, raw
           FROM comprobantes WHERE cuit = $1 AND entorno = $2 AND resultado = 'A' AND fecha >= $3 AND fecha <= $4
          LIMIT 50001`, [cuit, config.env, desde, hasta]);
      return rows;
    },
    // Corridas de emitidos (o de ambos) para calcular que periodo esta bajado.
    async corridasEmitidos(cuit) {
      const { rows } = await db.query(
        `SELECT id, tipo, to_char(desde, 'YYYY-MM-DD') AS desde, to_char(hasta, 'YYYY-MM-DD') AS hasta, estado,
                iniciada_at, terminada_at, cantidad, error, COALESCE(latido_at, iniciada_at) AS latido_at
           FROM mc_corridas WHERE cuit = $1 AND tipo IN ('emitidos', 'ambos') ORDER BY id DESC LIMIT 2000`, [cuit]);
      return rows;
    },
    // Corridas de recibidos (o de ambos) para calcular que periodo esta bajado.
    async corridasRecibidos(cuit) {
      const { rows } = await db.query(
        `SELECT id, tipo, to_char(desde, 'YYYY-MM-DD') AS desde, to_char(hasta, 'YYYY-MM-DD') AS hasta, estado,
                iniciada_at, terminada_at, cantidad, error, COALESCE(latido_at, iniciada_at) AS latido_at
           FROM mc_corridas WHERE cuit = $1 AND tipo IN ('recibidos', 'ambos') ORDER BY id DESC LIMIT 2000`, [cuit]);
      return rows;
    },
    async corridas(cuit, limite = 20) {
      const { rows } = await db.query(
        `SELECT id, cuit, tipo, desde, hasta, estado, origen, usuario, iniciada_at, terminada_at, cantidad, error, progreso,
                EXISTS (SELECT 1 FROM mc_capturas k WHERE k.corrida_id = mc_corridas.id) AS tiene_captura
           FROM mc_corridas WHERE cuit = $1 ORDER BY id DESC LIMIT $2`, [cuit, Math.min(Number(limite) || 20, 200)]);
      return rows;
    },
  };
}

// --- cobertura de los recibidos (para la conciliacion de Factorum) ---------------------
const DIA_MS = 86400000;
const masDias = (s, n) => iso(new Date(dia(s).getTime() + n * DIA_MS));

/** Une los rangos [desde, hasta] que se tocan o se pisan (dias corridos). Ordenados. */
function unirRangos(rangos) {
  const r = rangos.filter((x) => x && x.desde && x.hasta && x.desde <= x.hasta)
    .map((x) => ({ desde: x.desde, hasta: x.hasta })).sort((a, b) => (a.desde < b.desde ? -1 : a.desde > b.desde ? 1 : 0));
  const out = [];
  for (const x of r) {
    const u = out[out.length - 1];
    if (u && x.desde <= masDias(u.hasta, 1)) { if (x.hasta > u.hasta) u.hasta = x.hasta; } else out.push(x);
  }
  return out;
}

/**
 * Que parte de [desde, hasta] esta bajada de Mis Comprobantes, segun las corridas que (las de
 * recibidos para la conciliacion, las de emitidos para el libro de ventas: quien llama las filtra)
 * terminaron bien. Una corrida que fallo a mitad puede haber guardado algunos tramos, pero no se
 * sabe cuales: no cuenta como cubierta. Devuelve los rangos bajados, los huecos del periodo pedido,
 * la ultima sincronizacion que termino bien y la ultima corrida (cualquiera sea su estado).
 */
function coberturaRecibidos(corridas, desde, hasta, ahora = new Date()) {
  const lista = Array.isArray(corridas) ? corridas : [];
  const ok = lista.filter((c) => c.estado === 'terminado');
  const rangos = unirRangos(ok);
  const faltan = [];
  let cursor = desde;
  for (const r of rangos) {
    if (r.hasta < cursor) continue;
    if (r.desde > hasta) break;
    if (r.desde > cursor) faltan.push({ desde: cursor, hasta: masDias(r.desde, -1) });
    cursor = masDias(r.hasta, 1);
    if (cursor > hasta) break;
  }
  if (cursor <= hasta) faltan.push({ desde: cursor, hasta });
  const fechaDe = (v) => (v instanceof Date ? v.toISOString() : v || null);
  const terminadas = ok.filter((c) => c.terminada_at).sort((a, b) => new Date(b.terminada_at) - new Date(a.terminada_at));
  const ultimaOk = terminadas[0] || null;
  const ultima = lista.slice().sort((a, b) => b.id - a.id)[0] || null;
  const vivaHasta = ahora.getTime() - 10 * 60 * 1000;
  const enCurso = lista.find((c) => ESTADOS_VIVOS.includes(c.estado) && new Date(c.latido_at || c.iniciada_at).getTime() > vivaHasta) || null;
  return {
    sincronizado: rangos.length > 0,
    cubre: faltan.length === 0,
    rangos,
    faltan,
    ultimaSincronizacion: ultimaOk ? { corrida: ultimaOk.id, terminada: fechaDe(ultimaOk.terminada_at), desde: ultimaOk.desde, hasta: ultimaOk.hasta, cantidad: ultimaOk.cantidad } : null,
    ultimaCorrida: ultima ? { corrida: ultima.id, estado: ultima.estado, iniciada: fechaDe(ultima.iniciada_at), terminada: fechaDe(ultima.terminada_at), desde: ultima.desde, hasta: ultima.hasta, error: ultima.estado === 'error' ? String(ultima.error || '').slice(0, 300) : null } : null,
    enCurso: enCurso ? { corrida: enCurso.id, estado: enCurso.estado, desde: enCurso.desde, hasta: enCurso.hasta } : null,
  };
}

/** ARCA no acepto la clave: fallo el paso marcado verifica_login, o el aviso de la pagina lo dice. */
/**
 * En que paso de la receta va la sesion, a partir del registro de Fisherboy.
 * `paso` es el que se esta ejecutando (el siguiente al ultimo que salio bien, o el que fallo y
 * la IA esta reintentando); `ia` cuenta las acciones de la IA desde ese fallo. La descripcion
 * sale del `objetivo` del paso con las variables reemplazadas; un secreto nunca se muestra.
 */
function progresoDe(log, pasos, variables = {}) {
  const total = (pasos || []).length;
  const lineas = Array.isArray(log) ? log : [];
  let ultima = -1;
  for (let i = lineas.length - 1; i >= 0; i -= 1) {
    const l = lineas[i];
    if (l && l.origen !== 'ia' && Number.isInteger(l.n)) { ultima = i; break; }
  }
  const ref = ultima >= 0 ? lineas[ultima] : null;
  const fallo = !!(ref && ref.ok === false);
  const paso = ref ? (fallo ? ref.n : Math.min(ref.n + 1, total || ref.n + 1)) : 1;
  const ia = fallo ? lineas.slice(ultima + 1).filter((l) => l && l.origen === 'ia').length : 0;
  const def = (pasos || [])[paso - 1] || {};
  const descripcion = String(def.objetivo || def.do || '')
    .replace(/\{\{secret:[A-Za-z0-9_]+\}\}/g, '')
    .replace(/\{\{var:([A-Za-z0-9_]+)\}\}/g, (m, k) => (k === 'clave_fiscal' || variables[k] === undefined ? '' : String(variables[k])))
    .replace(/\s{2,}/g, ' ').trim();
  return { paso, total, descripcion, ia, error: fallo ? String(ref.error || '').slice(0, 200) : null };
}

/**
 * La receta es RPA: pasos fijos verificados sobre la pagina real. La IA de Fisherboy (que toma
 * un paso fallido y le manda la pagina a un modelo) queda apagada salvo ARCANUM_MC_IA=1: sin
 * ella un paso roto falla enseguida y con un error claro, no se manda la pagina de ARCA a un
 * modelo y no hay costo por intento.
 */
function iaPorEntorno(env = process.env) {
  return env.ARCANUM_MC_IA === '1';
}
/** Igual para Mis Retenciones (su propia variable: ARCANUM_MR_IA=1). */
function iaRetencionesPorEntorno(env = process.env) {
  return env.ARCANUM_MR_IA === '1';
}
// ARCA avisa que no hay nada en el periodo: la consulta salio bien, solo que vacia.
const SIN_RESULTADOS = /no (se )?(encontr|exist|hay|registra)|sin (resultados|datos|retenciones)/i;
const TIPOS_SINC = ['emitidos', 'recibidos', 'ambos', 'retenciones'];

function plano(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function loginRechazado(st) {
  if ((st.log || []).some((l) => l && l.verifica_login && l.ok === false)) return true;
  return /clave|contrase|usuario/i.test(String(st.alerta || ''));
}

// --- el servicio --------------------------------------------------------------
function crear({ repo, fisherboy, vault, webhooks, esperaMs = 2000, ahora = () => new Date(), sinAvanceMs = SIN_AVANCE_MS, ia = iaPorEntorno(), iaRetenciones = iaRetencionesPorEntorno(), nombreAgente = null } = {}) {
  const lanzados = new Set();
  const cancelados = new Map(); // id de corrida -> quien la cancelo (B-13)

  async function receta() {
    return (await repo.receta()) || RECETA_DEFAULT;
  }

  function validarReceta(r) {
    const http = process.env.ARCANUM_MC_RECETA_HTTP === '1'; // SOLO pruebas locales (maqueta)
    if (!r || typeof r.url !== 'string' || !(http ? /^https?:\/\//.test(r.url) : /^https:\/\//.test(r.url)) || !Array.isArray(r.pasos) || !r.pasos.length) {
      throw err('La receta necesita `url` (https) y una lista `pasos`', 400);
    }
    if (r.pasos.length > 60 || r.pasos.some((p) => !p || typeof p.do !== 'string')) {
      throw err('Cada paso es un objeto con `do` (tope 60 pasos)', 400);
    }
    if (JSON.stringify(r).length > 64 * 1024) throw err('La receta es demasiado grande', 413);
    return { url: r.url, pasos: r.pasos };
  }

  async function guardarReceta(r, usuario) {
    await repo.guardarReceta(validarReceta(r), usuario);
    return receta();
  }

  async function recetaRetenciones() {
    return (repo.recetaRetenciones && await repo.recetaRetenciones()) || RECETA_RETENCIONES;
  }
  async function guardarRecetaRetenciones(r, usuario) {
    await repo.guardarRecetaRetenciones(validarReceta(r), usuario);
    return recetaRetenciones();
  }
  async function restaurarRecetaRetenciones() {
    await repo.borrarRecetaRetenciones();
    return RECETA_RETENCIONES;
  }

  async function restaurarReceta() {
    await repo.borrarReceta();
    return RECETA_DEFAULT;
  }

  async function estadoCredencial(cuit) {
    const c = await repo.credencial(cuitDe(cuit));
    return c
      ? { cargada: !!c.clave_cifrada, cuitLogin: c.cuit_login, sincronizar: !!c.sincronizar, actualizada: c.actualizada_at || null, actualizadaPor: c.actualizada_por || null, rechazada: c.rechazada_at || null, rechazoMotivo: c.rechazo_motivo || null }
      : { cargada: false, cuitLogin: null, sincronizar: false, actualizada: null, actualizadaPor: null, rechazada: null, rechazoMotivo: null };
  }

  async function guardarCredencial(cuit, { cuitLogin, clave, sincronizar } = {}, usuario) {
    const c = cuitDe(cuit);
    const login = cuitDe(cuitLogin || c);
    const previa = await repo.credencial(c);
    if (!clave && !(previa && previa.clave_cifrada)) throw err('Falta la clave fiscal', 400);
    if (clave && String(clave).length > 200) throw err('Clave demasiado larga', 400);
    await repo.guardarCredencial(c, {
      cuitLogin: login,
      claveCifrada: clave ? vault.encrypt(String(clave)) : null,
      sincronizar: sincronizar === undefined ? null : !!sincronizar,
      usuario,
    });
    return estadoCredencial(c);
  }

  /**
   * Rango de la proxima sincronizacion de `tipo` para el CUIT: si alguno de los tipos pedidos
   * nunca se bajo, es la primera (12 meses completos); si no, arranca en lo ultimo bajado del
   * tipo mas atrasado menos SOLAPE_DIAS. Siempre hasta hoy (Argentina).
   */
  async function rangoSugerido(cuit, tipo = 'ambos') {
    const c = cuitDe(cuit);
    if (tipo === 'retenciones') {
      // Mis Retenciones: el mes en curso y los dos anteriores (lo que se suele conciliar).
      const h = dia(hoyAr(ahora()));
      return { desde: iso(new Date(Date.UTC(h.getUTCFullYear(), h.getUTCMonth() - 2, 1))), hasta: iso(h), primera: false, cubierto: null };
    }
    if (!['emitidos', 'recibidos', 'ambos'].includes(tipo)) throw err('tipo: emitidos | recibidos | ambos | retenciones', 400);
    const cubierto = await repo.cubierto(c);
    const hasta = hoyAr(ahora());
    const tipos = tipo === 'ambos' ? ['emitido', 'recibido'] : [TIPOS[tipo]];
    const fechas = tipos.map((t) => cubierto[t]);
    if (fechas.some((f) => !f)) {
      const h = dia(hasta);
      const desde = iso(new Date(Date.UTC(h.getUTCFullYear(), h.getUTCMonth() - MESES_PRIMERA, 1)));
      return { desde, hasta, primera: true, cubierto };
    }
    const base = fechas.sort()[0];
    let desde = iso(new Date(dia(base).getTime() - SOLAPE_DIAS * 86400000));
    if (desde > hasta) desde = hasta;
    return { desde, hasta, primera: false, cubierto };
  }

  async function sincronizar(cuit, { tipo = 'ambos', desde, hasta, origen = 'manual', usuario } = {}) {
    const c = cuitDe(cuit);
    if (!TIPOS_SINC.includes(tipo)) throw err('tipo: emitidos | recibidos | ambos | retenciones', 400);
    if (!desde || !hasta) {
      const r = await rangoSugerido(c, tipo);
      desde = desde || r.desde;
      hasta = hasta || r.hasta;
    }
    tramos(desde, hasta); // valida fechas
    if ((dia(hasta) - dia(desde)) / 86400000 + 1 > MAX_RANGO_DIAS) {
      throw err(`El rango es demasiado largo: máximo 3 años por sincronización (cada año es un login con la clave fiscal en ARCA).`, 400);
    }
    const cred = await repo.credencial(c);
    if (!cred || !cred.clave_cifrada) throw err('Este CUIT no tiene clave fiscal cargada en Mis Comprobantes', 400);
    if (cred.rechazada_at) {
      throw err(`ARCA rechazó esta clave fiscal${cred.rechazo_motivo ? ` (${cred.rechazo_motivo})` : ''}. Para no bloquear la cuenta no se reintenta: volvé a cargar la clave antes de sincronizar`, 409);
    }
    const r = await repo.crearCorridaExclusiva({ cuit: c, tipo, desde, hasta, origen, usuario });
    if (r.viva) throw Object.assign(err(`Ya hay una sincronización en curso para este CUIT (corrida ${r.viva.id})`, 409), { corrida: r.viva.id });
    return r.corrida;
  }

  /** Lanza seguir() sin esperar (lo usa la API). */
  function lanzar(id) {
    if (lanzados.has(id)) return;
    lanzados.add(id);
    seguir(id).catch((e) => console.error('[arcanum] mis comprobantes: corrida', id, e.message))
      .finally(() => lanzados.delete(id));
  }

  async function correrSesion(id, corrida, cred, tipo, tramo, r, secretos, avisado) {
    const esMr = tipo === 'retenciones';
    const evFallo = esMr ? 'mis_retenciones_fallo' : 'mis_comprobantes_fallo';
    const servicioArca = esMr ? 'Mis Retenciones' : 'Mis Comprobantes';
    const variables = esMr
      // La pantalla de Mis Retenciones usa dd/mm/aaaa y su API AAAA-MM-DD: van las dos.
      ? { cuit_login: cred.cuit_login || corrida.cuit, cuit: corrida.cuit, desde: ddmmaaaa(tramo.desde), hasta: ddmmaaaa(tramo.hasta), desde_iso: tramo.desde, hasta_iso: tramo.hasta }
      : { cuit_login: cred.cuit_login || corrida.cuit, cuit: corrida.cuit, tipo_boton: BOTON[tipo], t: SECCION[tipo], rango: `${ddmmaaaa(tramo.desde)} - ${ddmmaaaa(tramo.hasta)}` };
    // Como lo arma el formulario de ARCA: barras codificadas y espacios como '+'.
    if (!esMr) variables.rango_url = encodeURIComponent(variables.rango).replace(/%20/g, '+');
    const { token } = await fisherboy.iniciar({
      url: r.url,
      receta: r.pasos,
      variables,
      secretos,
      dominios: DOMINIOS,
      ia: esMr ? iaRetenciones : ia,
    });
    await repo.actualizarCorrida(id, { token_fb: token, estado: 'corriendo', latido_at: ahora() });
    try {
      const fin = Date.now() + TIMEOUT_SESION_MS;
      let st;
      let lineas = -1;
      let avance = Date.now();
      let okDado = false;
      for (;;) {
        if (cancelados.has(id)) throw err(`Cancelada por ${cancelados.get(id)}.`, 499);
        st = await fisherboy.estado(token);
        // Segunda barrera (P-02): Fisherboy limita los dominios al navegar, pero no revalida tras
        // una redireccion HTTP. Si el navegador, ya con la clave fiscal adentro, quedo fuera de
        // ARCA, se corta la sesion.
        if (st.url && !enDominiosArca(st.url)) {
          throw err(`El navegador quedó fuera de los dominios de ARCA (${String(st.url).slice(0, 80)}): se cortó la sesión.`, 502);
        }
        if (['terminado', 'error', 'cerrado'].includes(st.estado)) break;
        const n = Array.isArray(st.log) ? st.log.length : 0;
        const pideOk = st.estado === 'esperando_ok';
        const pedido = pideOk ? { texto: String((st.ok_pedido && st.ok_pedido.texto) || '').slice(0, 120), motivo: String((st.ok_pedido && st.ok_pedido.motivo) || '').slice(0, 300) } : null;
        const okSolo = pideOk && OK_AUTOMATICO.includes(plano(pedido.texto));
        const conPersona = st.estado === 'humano' || st.estado === 'esperando_humano' || (pideOk && !okSolo);
        if (n !== lineas || conPersona) { lineas = n; avance = Date.now(); }
        const progreso = { ...progresoDe(st.log, r.pasos, variables), tipo, desde: tramo.desde, hasta: tramo.hasta, avance: new Date(avance).toISOString(), ok: pedido };
        if (['corriendo', 'esperando_humano', 'humano', 'esperando_ok'].includes(st.estado)) {
          await repo.actualizarCorrida(id, { estado: st.estado, latido_at: ahora(), progreso });
        }
        if (okSolo && !okDado) {
          okDado = true;
          await Promise.resolve(fisherboy.ok(token)).catch(() => {}); // 409 = ya no lo esperaba
        } else if (pideOk && !okSolo && !avisado.ok) {
          avisado.ok = true;
          await webhooks.emitir(evFallo, { cuit: corrida.cuit, corrida: id, necesitaHumano: true, motivo: `Fisherboy pide un OK para tocar "${pedido.texto}"` }).catch(() => {});
        }
        if (!pideOk) okDado = false;
        // Con una persona al mando (o un OK pendiente) no hay corte: la espera es de ella, no del robot.
        if (!conPersona && Date.now() - avance > sinAvanceMs) {
          const min = Math.max(1, Math.round(sinAvanceMs / 60000));
          const e = err(`Sin avance hace ${min} min en el paso ${progreso.paso} de ${progreso.total} (${progreso.descripcion})${progreso.error ? `: ${progreso.error}` : ''}. Se cortó la sesión para no dejarla abierta.`, 504);
          e.logFb = (st.log || []).slice(-40);
          throw e;
        }
        if (st.estado === 'esperando_humano' && !avisado.hecho) {
          avisado.hecho = true;
          await webhooks.emitir(evFallo, { cuit: corrida.cuit, corrida: id, necesitaHumano: true, motivo: st.motivo_humano || 'ARCA pide a una persona' }).catch(() => {});
        }
        if (Date.now() > fin) throw err('La sesión de Fisherboy no terminó en 25 minutos', 504);
        await new Promise((res) => setTimeout(res, esperaMs));
      }
      // Mis Retenciones sin nada en el periodo: ARCA lo dice en la pagina y no hay que exportar.
      if (esMr && st.estado !== 'terminado' && !loginRechazado(st) && SIN_RESULTADOS.test(String(st.alerta || ''))) {
        return { n: 0, log: st.log || [] };
      }
      if (st.estado !== 'terminado') {
        const motivo = st.error || 'la sesión se cerró antes de terminar';
        const e = err(st.alerta ? `${motivo} (ARCA dice: ${st.alerta})` : motivo, 502);
        e.logFb = (st.log || []).slice(-40);
        if (loginRechazado(st)) {
          e.message = `ARCA rechazó el ingreso: ${e.message}. La credencial queda bloqueada hasta que la vuelvas a cargar.`;
          await repo.marcarRechazada(corrida.cuit, st.alerta || motivo);
        }
        throw e;
      }
      const archivos = st.archivos || [];
      if (!archivos.length) {
        if (esMr && SIN_RESULTADOS.test(String(st.alerta || ''))) return { n: 0, log: st.log || [] };
        const e = err(`La receta terminó sin descargar nada de ${servicioArca}`, 502);
        e.logFb = (st.log || []).slice(-40);
        throw e;
      }
      let n = 0;
      for (const a of archivos) {
        const datos = await fisherboy.archivo(token, a.n);
        n += esMr
          ? await repo.guardarRetenciones(corrida.cuit, id, mrParser.desdeArchivo(datos, a.nombre))
          : await repo.guardarComprobantes(corrida.cuit, tipo, id, desdeArchivo(datos, a.nombre, tipo));
      }
      return { n, log: st.log || [] };
    } catch (e) {
      // Antes de cerrar: la ultima pantalla del navegador es lo unico que muestra que vio el
      // robot cuando fallo (un cartel de ARCA, una tabla que no llego, etc.).
      if (!e.captura) e.captura = await ultimaPantalla(token);
      throw e;
    } finally {
      await Promise.resolve(fisherboy.cerrar(token)).catch(() => {});
    }
  }

  /** JPEG de la ultima foto de la sesion, o null si no hay o Fisherboy no la da. Nunca tira. */
  async function ultimaPantalla(token) {
    if (typeof fisherboy.frame !== 'function') return null;
    try {
      const fr = await fisherboy.frame(token, 0);
      const img = fr && fr.status === 200 && fr.body ? Buffer.from(fr.body) : null;
      return img && img.length > 0 && img.length <= MAX_CAPTURA ? img : null;
    } catch {
      return null;
    }
  }

  async function seguir(id) {
    const fila = await repo.corrida(id);
    if (!fila) throw err(`No existe la corrida ${id}`, 404);
    const avisado = { hecho: false };
    let total = 0;
    let log = [];
    try {
      const cred = await repo.credencial(fila.cuit);
      if (!cred || !cred.clave_cifrada) throw err('La clave fiscal se borró durante la corrida', 400);
      const esMr = fila.tipo === 'retenciones';
      const r = esMr ? await recetaRetenciones() : await receta();
      const secretos = { clave_fiscal: vault.decrypt(cred.clave_cifrada) };
      const tipos = esMr ? ['retenciones'] : fila.tipo === 'ambos' ? ['emitido', 'recibido'] : [TIPOS[fila.tipo]];
      const desde = typeof fila.desde === 'string' ? fila.desde : iso(new Date(fila.desde));
      const hasta = typeof fila.hasta === 'string' ? fila.hasta : iso(new Date(fila.hasta));
      for (const tipo of tipos) {
        for (const tramo of tramos(desde, hasta)) {
          if (cancelados.has(id)) throw err(`Cancelada por ${cancelados.get(id)}.`, 499);
          const res = await correrSesion(id, fila, cred, tipo, tramo, r, secretos, avisado);
          total += res.n;
          log = log.concat(res.log.slice(-40));
        }
      }
      await repo.actualizarCorrida(id, { estado: 'terminado', cantidad: total, terminada_at: ahora(), log, error: null });
      await webhooks.emitir(esMr ? 'mis_retenciones_sincronizado' : 'mis_comprobantes_sincronizado', { cuit: fila.cuit, corrida: id, tipo: fila.tipo, desde, hasta, cantidad: total }).catch(() => {});
    } catch (e) {
      if (e.logFb) log = log.concat(e.logFb);
      let msg = String(e.message || e);
      if (total > 0) msg += ` Se guardaron ${total} ${fila.tipo === 'retenciones' ? 'retenciones' : 'comprobantes'} de los tramos que terminaron antes del error; el resto no se bajo.`;
      await repo.actualizarCorrida(id, { estado: 'error', cantidad: total, terminada_at: ahora(), log, error: msg.slice(0, 600) });
      if (e.captura && typeof repo.guardarCaptura === 'function') {
        await repo.guardarCaptura(id, e.captura).catch((x) => console.error('[arcanum] mis comprobantes: no se guardó la pantalla de la corrida', id, x.message));
      }
      await webhooks.emitir(fila.tipo === 'retenciones' ? 'mis_retenciones_fallo' : 'mis_comprobantes_fallo', { cuit: fila.cuit, corrida: id, error: String(e.message || e).slice(0, 300) }).catch(() => {});
    }
  }

  /**
   * Cancela una corrida en curso (B-13): el seguimiento corta en el proximo sondeo, cierra la
   * sesion de Fisherboy y la corrida queda en error con quien la cancelo. Lo ya bajado queda.
   */
  async function cancelar(id, usuario) {
    const fila = await repo.corrida(Number(id));
    if (!fila) throw err(`No existe la corrida ${id}`, 404);
    if (!ESTADOS_VIVOS.includes(fila.estado) || cancelados.has(fila.id)) throw err('La corrida no está en curso', 409);
    cancelados.set(fila.id, usuario || 'alguien');
    setTimeout(() => cancelados.delete(fila.id), 30 * 60 * 1000).unref?.();
    return { ok: true };
  }

  /** JPEG de la pantalla del robot cuando fallo la corrida, o null. */
  async function captura(id) {
    return typeof repo.captura === 'function' ? repo.captura(Number(id)) : null;
  }

  /** La persona responde el OK que pidio Fisherboy (si = true). */
  async function responderOk(id, si) {
    const fila = await repo.corrida(Number(id));
    if (!fila) throw err(`No existe la corrida ${id}`, 404);
    if (fila.estado !== 'esperando_ok' || !fila.token_fb) throw err('La corrida no está esperando un OK', 409);
    return si ? fisherboy.ok(fila.token_fb) : fisherboy.no(fila.token_fb);
  }

  /** Totales, graficos y subtotales de lo bajado (vista Analisis). Por defecto, 12 meses. */
  async function analisis(cuit, o = {}) {
    const c = cuitDe(cuit);
    const def = periodoPorDefecto(dia(hoyAr(ahora())));
    const desde = o.desde ? iso(dia(o.desde)) : def.desde;
    const hasta = o.hasta ? iso(dia(o.hasta)) : def.hasta;
    if (desde > hasta) throw err('"desde" es posterior a "hasta"', 400);
    if ((dia(hasta) - dia(desde)) / 86400000 > MAX_DIAS_ANALISIS) throw err('El período del análisis no puede pasar de 2 años', 400);
    if (o.tipo && !['emitido', 'recibido'].includes(o.tipo)) throw err('Tipo inválido (emitido o recibido)', 400);
    const ant = periodoAnterior({ desde, hasta });
    const filas = await repo.paraAnalisis(c, ant.desde, hasta);
    if (filas.length > MAX_FILAS_ANALISIS) throw err('Hay demasiados comprobantes en ese período para analizarlos juntos: achicá el rango.', 413);
    return analizar(filas, { desde, hasta, tipo: o.tipo || undefined, ...filtrosExtra(o) });
  }

  /**
   * Recibidos de [desde, hasta] (por fecha de emision) y la cobertura de la sincronizacion, para
   * que Factorum los cruce con lo que cargo el estudio. Hasta `tope` filas en una respuesta (20.000
   * por defecto); si hay mas, `truncado` y el total. El rango va de a lo sumo 2 anios.
   */
  async function recibidos(cuit, o = {}) {
    const c = cuitDe(cuit);
    if (!o.desde || !o.hasta) throw err('Faltan "desde" y "hasta" (AAAA-MM-DD)', 400);
    const desde = iso(dia(o.desde));
    const hasta = iso(dia(o.hasta));
    if (desde > hasta) throw err('"desde" es posterior a "hasta"', 400);
    if ((dia(hasta) - dia(desde)) / 86400000 > MAX_DIAS_ANALISIS) throw err('El período no puede pasar de 2 años', 400);
    const pedido = Number(o.limite);
    const tope = Number.isInteger(pedido) && pedido > 0 ? Math.min(pedido, MAX_RECIBIDOS) : MAX_RECIBIDOS;
    const [{ filas, total }, corridas, cred] = await Promise.all([
      repo.recibidosRango(c, desde, hasta, tope), repo.corridasRecibidos(c), repo.credencial(c)]);
    const comprobantes = filas.slice(0, tope).map((f) => ({
      fecha: f.fecha, cbteTipo: f.cbte_tipo, puntoVenta: f.punto_venta, numeroDesde: Number(f.numero_desde),
      numeroHasta: f.numero_hasta == null ? Number(f.numero_desde) : Number(f.numero_hasta), cae: f.cae || null,
      docTipo: f.doc_tipo, cuitEmisor: f.doc_nro, emisor: f.contraparte || '', moneda: f.moneda || 'PES',
      tipoCambio: f.tipo_cambio == null ? 1 : Number(f.tipo_cambio),
      netoGravado: f.neto_gravado, noGravado: f.no_gravado, exento: f.exento, iva: f.iva, total: f.total,
      emisorApocrifo: f.emisor_apocrifo == null ? null : !!f.emisor_apocrifo,
    }));
    return {
      cuit: c, desde, hasta, total, tope, truncado: total > comprobantes.length,
      cobertura: { ...coberturaRecibidos(corridas, desde, hasta, ahora()), credencial: !!(cred && cred.clave_cifrada), sincronizarDiaria: !!(cred && cred.sincronizar) },
      comprobantes,
    };
  }

  /**
   * Emitidos de [desde, hasta] para el libro de ventas de Factorum: lo que ARCA tiene en Mis
   * Comprobantes (la lista y los totales), con el detalle por alicuota de donde se pueda y la
   * cobertura de las corridas de emitidos. Mismos topes y validaciones que recibidos().
   *
   * Prioridad del desglose (decision 2.4.0):
   *   1. el detalle por alicuota de Mis Comprobantes, si se bajo y cierra con sus totales;
   *   2. si no, el de la emision propia de Arcanum (WSFEv1: lo que se mando a ARCA y ARCA aprobo),
   *      si el comprobante es el mismo (punto de venta, tipo y numero) y el total coincide;
   *   3. si no, ninguno (`alicuotas: null`): Factorum avisa y solo deduce la alicuota si hay una sola.
   * Los tributos separados (percepciones, impuestos internos) solo los tiene la emision propia: van
   * en `tributos` cuando el total coincide. Si las dos fuentes tienen alicuotas y no coinciden, va
   * la de Mis Comprobantes y `desgloseDistinto` avisa.
   */
  async function emitidos(cuit, o = {}) {
    const c = cuitDe(cuit);
    if (!o.desde || !o.hasta) throw err('Faltan "desde" y "hasta" (AAAA-MM-DD)', 400);
    const desde = iso(dia(o.desde));
    const hasta = iso(dia(o.hasta));
    if (desde > hasta) throw err('"desde" es posterior a "hasta"', 400);
    if ((dia(hasta) - dia(desde)) / 86400000 > MAX_DIAS_ANALISIS) throw err('El período no puede pasar de 2 años', 400);
    const pedido = Number(o.limite);
    const tope = Number.isInteger(pedido) && pedido > 0 ? Math.min(pedido, MAX_RECIBIDOS) : MAX_RECIBIDOS;
    const [{ filas, total }, corridas, cred, propias] = await Promise.all([
      repo.emitidosRango(c, desde, hasta, tope), repo.corridasEmitidos(c), repo.credencial(c),
      repo.propiasRango ? repo.propiasRango(c, desde, hasta) : []]);
    const porClave = new Map();
    for (const p of propias || []) porClave.set(`${p.tipo_cbte}-${p.punto_venta}-${p.numero}`, p);
    const comprobantes = filas.slice(0, tope).map((f) => {
      const desdeN = Number(f.numero_desde);
      const totalMc = Number(f.total);
      const propia = porClave.get(`${f.cbte_tipo}-${f.punto_venta}-${desdeN}`);
      const raw = propia && propia.raw && typeof propia.raw === 'object' ? propia.raw : null;
      const coincide = !!raw && Math.abs(Number(propia.importe_total) - totalMc) < 0.005;
      const deMc = Array.isArray(f.alicuotas) && f.alicuotas.length ? f.alicuotas.map((a) => ({ id: Number(a.id), netoGravado: Number(a.netoGravado), iva: Number(a.iva) })) : null;
      const dePropia = coincide && Array.isArray(raw.alicuotasIva) && raw.alicuotasIva.length
        ? raw.alicuotasIva.map((a) => ({ id: Number(a.id), netoGravado: Number(a.baseImponible || 0), iva: Number(a.importe || 0) })) : null;
      const igual = (x, y) => x.length === y.length && x.every((a) => y.some((b) => b.id === a.id && Math.abs(b.netoGravado - a.netoGravado) < 0.005 && Math.abs(b.iva - a.iva) < 0.005));
      const tributos = coincide && Array.isArray(raw.tributos)
        ? raw.tributos.map((t) => ({ id: Number(t.id), descripcion: String(t.descripcion || '').slice(0, 80), importe: Number(t.importe || 0) })) : null;
      return {
        fecha: f.fecha, cbteTipo: f.cbte_tipo, puntoVenta: f.punto_venta, numeroDesde: desdeN,
        numeroHasta: f.numero_hasta == null ? desdeN : Number(f.numero_hasta), cae: f.cae || null,
        docTipo: f.doc_tipo, docNro: f.doc_nro || '', receptor: f.contraparte || '', moneda: f.moneda || 'PES',
        tipoCambio: f.tipo_cambio == null ? 1 : Number(f.tipo_cambio),
        netoGravado: f.neto_gravado, noGravado: f.no_gravado, exento: f.exento, iva: f.iva,
        otrosTributos: f.otros_tributos == null ? (coincide && raw.importeTributos != null ? Number(raw.importeTributos) : null) : Number(f.otros_tributos),
        total: f.total,
        alicuotas: deMc || dePropia,
        fuenteAlicuotas: deMc ? 'mis_comprobantes' : dePropia ? 'arcanum' : null,
        desgloseDistinto: !!(deMc && dePropia && !igual(deMc, dePropia)),
        tributos,
        emisionArcanum: coincide,
        fechaVtoPago: coincide && raw.fechaVtoPago ? String(raw.fechaVtoPago).replace(/\D/g, '').slice(0, 8) || null : null,
      };
    });
    return {
      cuit: c, desde, hasta, total, tope, truncado: total > comprobantes.length,
      cobertura: { ...coberturaRecibidos(corridas, desde, hasta, ahora()), credencial: !!(cred && cred.clave_cifrada), sincronizarDiaria: !!(cred && cred.sincronizar) },
      comprobantes,
    };
  }

  /**
   * Retenciones y percepciones de [desde, hasta] (por fecha de retencion) y que parte del periodo
   * esta bajada (para la conciliacion fiscal de Fulgoria). Mismos topes que recibidos().
   */
  async function retenciones(cuit, o = {}) {
    const c = cuitDe(cuit);
    if (!o.desde || !o.hasta) throw err('Faltan "desde" y "hasta" (AAAA-MM-DD)', 400);
    const desde = iso(dia(o.desde));
    const hasta = iso(dia(o.hasta));
    if (desde > hasta) throw err('"desde" es posterior a "hasta"', 400);
    if ((dia(hasta) - dia(desde)) / 86400000 > MAX_DIAS_ANALISIS) throw err('El período no puede pasar de 2 años', 400);
    const pedido = Number(o.limite);
    const tope = Number.isInteger(pedido) && pedido > 0 ? Math.min(pedido, MAX_RECIBIDOS) : MAX_RECIBIDOS;
    const [filas, corridas, cred] = await Promise.all([repo.retencionesRango(c, desde, hasta, tope), repo.corridasRetenciones(c), repo.credencial(c)]);
    const lista = filas.slice(0, tope).map((f) => ({
      fecha: f.fecha,
      impuesto: f.impuesto_desc ? `${f.impuesto != null ? `${f.impuesto} - ` : ''}${f.impuesto_desc}` : f.impuesto != null ? String(f.impuesto) : null,
      codigoImpuesto: f.impuesto,
      regimen: f.regimen_desc ? `${f.regimen != null ? `${f.regimen} - ` : ''}${f.regimen_desc}` : f.regimen != null ? String(f.regimen) : null,
      codigoRegimen: f.regimen,
      tipo: f.tipo === 'percepcion' ? 'Percepción' : f.tipo === 'retencion' ? 'Retención' : null,
      importe: Number(f.importe),
      cuitAgente: f.agente_cuit || null, agente: f.agente || null, certificado: f.certificado || null,
      comprobante: f.comprobante || null, fechaComprobante: f.fecha_comprobante || null,
    }));
    await completarAgentes(c, lista);
    return {
      cuit: c, desde, hasta, total: lista.length, truncado: filas.length > tope,
      cobertura: { ...coberturaRecibidos(corridas, desde, hasta, ahora()), credencial: !!(cred && cred.clave_cifrada) },
      retenciones: lista,
    };
  }

  // Al que el padron no encontro (o fallo) no se lo vuelve a pedir en cada listado: espera una hora.
  const agentesSinNombre = new Map();
  /**
   * La API de Mis Retenciones trae solo el CUIT del agente: el nombre sale del padron de ARCA, una
   * vez por agente (queda guardado en mr_agentes). Un padron caido no rompe el listado.
   */
  async function completarAgentes(cuit, lista) {
    if (!nombreAgente) return;
    const ahoraMs = Date.now();
    const faltan = [...new Set(lista.filter((x) => !x.agente && x.cuitAgente).map((x) => x.cuitAgente))]
      .filter((a) => !(agentesSinNombre.get(a) > ahoraMs))
      .slice(0, MAX_AGENTES_PADRON);
    if (!faltan.length) return;
    const hallados = {};
    await Promise.all(faltan.map(async (a) => {
      try {
        const nombre = await nombreAgente(cuit, a);
        if (!nombre) throw new Error('sin nombre');
        await repo.guardarNombreAgente(a, nombre);
        hallados[a] = nombre;
      } catch {
        agentesSinNombre.set(a, ahoraMs + 3600 * 1000);
      }
    }));
    for (const x of lista) if (!x.agente && hallados[x.cuitAgente]) x.agente = hallados[x.cuitAgente];
  }

  /**
   * CSV de Mis Retenciones del período, con los mismos filtros que el listado del panel: tipo
   * (retencion | percepcion), impuesto (el texto que muestra el panel) y q (agente, CUIT o
   * certificado). Sin formulas (B-03).
   */
  async function exportarRetencionesCsv(cuit, o = {}) {
    if (o.tipo && !['retencion', 'percepcion'].includes(o.tipo)) throw err('tipo: retencion | percepcion', 400);
    const r = await retenciones(cuit, { desde: o.desde, hasta: o.hasta });
    const q = String(o.q || '').toLowerCase().slice(0, 80);
    const qd = q.replace(/\D/g, '');
    const imp = (x) => x.impuesto || (x.codigoImpuesto != null ? String(x.codigoImpuesto) : 'Sin impuesto');
    const filas = r.retenciones.filter((x) => (!o.tipo || (o.tipo === 'retencion' ? /^Ret/ : /^Perc/).test(x.tipo || ''))
      && (!o.impuesto || imp(x) === String(o.impuesto))
      && (!q || String(x.agente || '').toLowerCase().includes(q) || (qd.length >= 3 && String(x.cuitAgente || '').includes(qd)) || String(x.certificado || '').toLowerCase().includes(q)));
    const cols = [['fecha', 'fecha'], ['codigo_impuesto', 'codigoImpuesto'], ['impuesto', 'impuesto'], ['codigo_regimen', 'codigoRegimen'], ['regimen', 'regimen'], ['tipo', 'tipo'],
      ['cuit_agente', 'cuitAgente'], ['agente', 'agente'], ['certificado', 'certificado'], ['comprobante', 'comprobante'], ['fecha_comprobante', 'fechaComprobante'], ['importe', 'importe']];
    const esc = (v) => celdaCsv(v, ';');
    return [cols.map((c) => c[0]).join(';'), ...filas.map((f) => cols.map((c) => esc(f[c[1]])).join(';'))].join('\n') + '\n';
  }

  async function exportarCsv(cuit, filtros) {
    const filas = await repo.listar(cuitDe(cuit), { ...filtros, ...filtrosExtra(filtros), limite: 5000 });
    const cols = ['tipo', 'fecha', 'cbte_tipo', 'punto_venta', 'numero_desde', 'numero_hasta', 'cae', 'doc_tipo', 'doc_nro', 'contraparte', 'moneda', 'tipo_cambio', 'neto_gravado', 'no_gravado', 'exento', 'iva', 'total'];
    const esc = (v) => celdaCsv(v instanceof Date ? iso(v) : v, ';'); // sin formulas (B-03)
    return [cols.join(';'), ...filas.map((f) => cols.map((k) => esc(f[k])).join(';'))].join('\n') + '\n';
  }

  return {
    receta, guardarReceta, restaurarReceta,
    recetaRetenciones, guardarRecetaRetenciones, restaurarRecetaRetenciones, retenciones, exportarRetencionesCsv,
    estadoCredencial, guardarCredencial,
    borrarCredencial: async (cuit) => repo.borrarCredencial(cuitDe(cuit)),
    sincronizar, seguir, lanzar, cancelar, responderOk, rangoSugerido, captura,
    /** Al arrancar: las corridas que seguian vivas perdieron su seguimiento (estaba en memoria). */
    marcarHuerfanas: async () => repo.marcarHuerfanas('Arcanum se reinició durante la corrida: volvé a sincronizar'),
    corrida: async (id) => repo.corrida(Number(id)),
    listar: async (cuit, filtros = {}) => repo.listar(cuitDe(cuit), { ...filtros, ...filtrosExtra(filtros) }),
    analisis,
    recibidos,
    emitidos,
    /** Hay algo bajado que esta persona pueda ver: decide si la UI muestra "Analisis". */
    hayComprobantes: async (principal = {}) => {
      const admin = ['superadmin', 'admin'].includes(principal.role);
      const allow = !admin && Array.isArray(principal.cuitAllow) && principal.cuitAllow.length ? principal.cuitAllow : null;
      return repo.hayComprobantes(allow);
    },
    corridas: async (cuit, limite) => repo.corridas(cuitDe(cuit), limite),
    conSincronizacion: async () => repo.conSincronizacion(),
    exportarCsv,
  };
}

/**
 * Nombre de un agente de retencion segun el padron A5 de ARCA. Consulta con el certificado del CUIT
 * titular si lo tiene en Arcanum; si no (un cliente que solo cargo la clave fiscal), con el de
 * cualquier otro CUIT con certificado vigente: el padron responde por cualquier CUIT.
 */
async function nombrePorPadron(cuitTitular, cuitAgente) {
  const { config } = require('../config');
  const tenants = require('../auth/tenants');
  const padron = require('./padron');
  const { analizarPadron } = require('./contribuyente');
  const usables = (await tenants.list(config.env)).filter((t) => t.tieneCertificado && t.tieneClave && t.certVencido !== true);
  const repre = usables.find((t) => t.cuit === cuitTitular) || usables[0];
  if (!repre) return null;
  const { nombre } = analizarPadron(await padron.consultarPersona('a5', repre.cuit, cuitAgente));
  return nombre && nombre !== 'N/A' ? String(nombre).slice(0, 160) : null;
}

let porDefecto = null;
function servicio() {
  if (!porDefecto) {
    porDefecto = crear({
      repo: repoSql(),
      fisherboy: require('./fisherboy'),
      vault: require('../crypto/vault'),
      webhooks: require('./webhooks'),
      nombreAgente: nombrePorPadron,
    });
  }
  return porDefecto;
}

module.exports = { crear, servicio, repoSql, tramos, cuitDe, progresoDe, coberturaRecibidos, cobertura: coberturaRecibidos, unirRangos, MAX_RECIBIDOS, iaPorEntorno, iaRetencionesPorEntorno, condicionesListado, filtrosExtra, ESTADOS_VIVOS, RECETA_DEFAULT, RECETA_RETENCIONES };
