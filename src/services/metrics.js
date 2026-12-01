'use strict';

// Metricas para el dashboard: estado de ARCA, uptime, emisiones, tokens y certs.

const db = require('./../db');
const { config } = require('../config');
const catalog = require('../catalog');

/**
 * @param {{cuits?: string[]|null}} [o]  con `cuits`, los numeros de comprobantes, tickets,
 *   certificados y peticiones son solo de esos CUITs (identidades con alcance, B-08).
 */
async function resumen({ cuits = null } = {}) {
  const env = config.env;
  const filtro = Array.isArray(cuits) && cuits.length;
  const yCuit = (col, n) => (filtro ? ` AND ${col} = ANY($${n}::text[])` : '');
  const conCuits = (params) => (filtro ? [...params, cuits] : params);
  const [estado, uptime, emisiones, serie, tokens, certs, reqs] = await Promise.all([
    // Estado actual de cada servicio (ultimo chequeo).
    db.query(
      `SELECT DISTINCT ON (service) service, ok, latency_ms, checked_at, detail
       FROM service_status WHERE entorno = $1 ORDER BY service, checked_at DESC`,
      [env],
    ),
    // Uptime 24h por servicio (% de chequeos OK).
    db.query(
      `SELECT service, round(100.0 * sum(case when ok then 1 else 0 end) / count(*), 1) AS uptime, round(avg(latency_ms)) AS lat
       FROM service_status WHERE entorno = $1 AND checked_at > now() - interval '24 hours' GROUP BY service`,
      [env],
    ),
    // Emisiones de hoy / aprobadas.
    db.query(
      `SELECT count(*) FILTER (WHERE created_at::date = now()::date) AS hoy,
              count(*) AS total,
              coalesce(sum(importe_total) FILTER (WHERE created_at::date = now()::date),0) AS monto_hoy
       FROM comprobantes WHERE entorno = $1${yCuit('cuit', 2)}`,
      conCuits([env]),
    ),
    // Serie de emisiones de los ultimos 14 dias (hoy incluido), con TODOS los dias: los que no
    // tuvieron emisiones van en 0. Sin esto el grafico recibia solo los dias con datos y un unico
    // dia ocupaba todo el ancho. Las fechas salen de Postgres (su zona horaria), como created_at.
    db.query(
      `SELECT to_char(d.dia, 'YYYY-MM-DD') AS dia, count(c.id) AS n
       FROM generate_series(current_date - 13, current_date, interval '1 day') AS d(dia)
       LEFT JOIN comprobantes c ON c.entorno = $1 AND c.created_at::date = d.dia::date${yCuit('c.cuit', 2)}
       GROUP BY d.dia ORDER BY d.dia`,
      conCuits([env]),
    ),
    db.query(`SELECT count(*) AS n FROM access_tickets WHERE entorno = $1 AND expiration_time > now()${yCuit('cuit', 2)}`, conCuits([env])),
    db.query(
      `SELECT count(*) FILTER (WHERE cert_not_after < now() + interval '30 days') AS por_vencer,
              count(*) FILTER (WHERE cert_not_after < now()) AS vencidos
       FROM tenants WHERE entorno = $1 AND cert_not_after IS NOT NULL${yCuit('cuit', 2)}`,
      conCuits([env]),
    ),
    // Peticiones ultimas 24h: total, errores, latencia media.
    db.query(
      `SELECT count(*) AS total, count(*) FILTER (WHERE ok = false) AS errores, round(avg(duration_ms)) AS lat
       FROM requests WHERE ts > now() - interval '24 hours'${filtro ? ' AND cuit = ANY($1::text[])' : ''}`,
      filtro ? [cuits] : [],
    ),
  ]);

  const uptimeMap = {};
  for (const r of uptime.rows) uptimeMap[r.service] = { uptime: Number(r.uptime), latencia: Number(r.lat) };

  // Todos los servicios habilitados del catalogo: como se chequea cada uno (operacion de prueba o
  // contrato WSDL), su ultimo estado con el motivo si cayo, y los dados de baja. Caidos primero.
  const ultimo = new Map(estado.rows.map((r) => [r.service, r]));
  const peso = (a) => (a.ok === false ? 0 : a.ok === true ? 1 : a.chequeo === 'baja' ? 3 : 2);
  const arca = catalog.list().filter((s) => s.enabled !== false).map((s) => {
    const sin = s.baja ? null : catalog.motivoSinMonitor(s, env);
    const r = s.baja || sin ? null : ultimo.get(s.id);
    return {
      servicio: s.id,
      nombre: s.nombre || s.id,
      chequeo: s.baja ? 'baja' : sin ? 'sin-chequeo' : s.dummyOp ? 'prueba' : 'contrato',
      ok: r ? r.ok : null,
      motivo: sin || (r && !r.ok ? (r.detail || null) : null),
      latencia: r ? r.latency_ms : null,
      uptime24h: r ? uptimeMap[s.id]?.uptime ?? null : null,
      ultimoChequeo: r ? r.checked_at : null,
    };
  }).sort((a, b) => peso(a) - peso(b) || String(a.nombre).localeCompare(String(b.nombre), 'es'));

  return {
    entorno: env,
    arca,
    emisiones: {
      hoy: Number(emisiones.rows[0].hoy),
      total: Number(emisiones.rows[0].total),
      montoHoy: Number(emisiones.rows[0].monto_hoy),
      serie: serie.rows.map((r) => ({ dia: r.dia, n: Number(r.n) })),
    },
    tokensVigentes: Number(tokens.rows[0].n),
    certificados: { porVencer: Number(certs.rows[0].por_vencer), vencidos: Number(certs.rows[0].vencidos) },
    peticiones24h: {
      total: Number(reqs.rows[0].total),
      errores: Number(reqs.rows[0].errores),
      latenciaMedia: Number(reqs.rows[0].lat) || 0,
    },
  };
}

// Formato Prometheus para quien quiera Grafana.
async function prometheus() {
  const r = await resumen();
  const lines = [];
  lines.push('# HELP arcanum_emisiones_hoy Comprobantes emitidos hoy');
  lines.push('# TYPE arcanum_emisiones_hoy gauge');
  lines.push(`arcanum_emisiones_hoy ${r.emisiones.hoy}`);
  lines.push('# TYPE arcanum_tokens_vigentes gauge');
  lines.push(`arcanum_tokens_vigentes ${r.tokensVigentes}`);
  lines.push('# TYPE arcanum_certificados_por_vencer gauge');
  lines.push(`arcanum_certificados_por_vencer ${r.certificados.porVencer}`);
  lines.push('# TYPE arcanum_peticiones_errores_24h gauge');
  lines.push(`arcanum_peticiones_errores_24h ${r.peticiones24h.errores}`);
  for (const a of r.arca) {
    if (a.ok == null) continue; // sin chequeo todavia, o dado de baja
    lines.push(`arcanum_servicio_up{servicio="${a.servicio}"} ${a.ok ? 1 : 0}`);
    if (a.latencia != null) lines.push(`arcanum_servicio_latencia_ms{servicio="${a.servicio}"} ${a.latencia}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = { resumen, prometheus };
