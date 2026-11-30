'use strict';

// Webhooks salientes: avisan a n8n (o lo que sea) ante eventos. Cada webhook se
// suscribe a una lista de eventos. El payload va firmado con HMAC-SHA256 en el
// header X-Arcanum-Signature para que el receptor pueda validar el origen.

const crypto = require('crypto');
const db = require('../db');
const mailer = require('./mailer');
const { assertSafeUrl, agenteSeguro } = require('../lib/ssrfguard');

const EVENTOS = [
  'comprobante_emitido', 'comprobante_rechazado', 'cert_por_vencer', 'arca_caido', 'arca_restablecido',
  'comunicacion_nueva', // e-Ventanilla: llego una comunicacion de ARCA
  'clave_por_vencer', // una clave de API vence en menos de 7 dias
  'clave_anomala', // uso raro de una clave (barrido de CUITs, muchos rechazos)
  'mis_comprobantes_sincronizado', // termino una bajada de Mis Comprobantes
  'mis_comprobantes_fallo', // fallo una bajada, o necesita a una persona (captcha)
  'mis_retenciones_sincronizado', // termino una bajada de Mis Retenciones
  'mis_retenciones_fallo', // fallo una bajada de Mis Retenciones, o necesita a una persona
  'tope_monotributo', // un monotributista paso el 80% o el 100% de su categoria, o toca recategorizar
  'comprobante_encolado', // ARCA no respondia: el comprobante quedo en la cola de contingencia
  'cola_requiere_humano', // un comprobante de la cola necesita una decision (fecha vencida, error)
  'caea_obtenido', // se obtuvo el CAEA de una quincena
  'caea_informe_pendiente', // falta informar comprobantes CAEA (o sin movimiento) y la fecha tope esta a 2 dias
  'caea_informe_error', // ARCA rechazo el informe de un comprobante CAEA
  'emitidos_por_fuera', // aparecieron en ARCA comprobantes hechos por fuera de Arcanum (o diferencias)
  'backup_creado', // se hizo el backup diario
  'backup_fallo', // el backup diario fallo
  'conexion_cambiada', // cambio la URL o el token de Fisherboy o de Factorum (nunca lleva el token)
  'catalogo_cambiado', // un superadmin creo, edito, borro o restauro un servicio del catalogo
];

async function listar() {
  const { rows } = await db.query('SELECT id, url, eventos, activo, created_at FROM webhooks ORDER BY id');
  return rows;
}

async function crear({ url, eventos, secret }) {
  if (!url || !/^https?:\/\//.test(url)) throw err('URL inválida', 400);
  assertSafeUrl(url); // anti-SSRF: rechaza localhost / IPs privadas / metadata
  url = new URL(url).href; // se guarda la forma normalizada (codifica < > " del path): M-11
  const evs = (eventos && eventos.length ? eventos : EVENTOS).filter((e) => EVENTOS.includes(e));
  const { rows } = await db.query(
    'INSERT INTO webhooks (url, eventos, secret) VALUES ($1, $2, $3) RETURNING id, url, eventos, activo',
    [url, evs, secret || null],
  );
  return rows[0];
}

async function eliminar(id) {
  await db.query('DELETE FROM webhooks WHERE id = $1', [parseInt(id, 10)]);
  return { eliminado: id };
}

/** ¿Hay alguien escuchando este evento (webhook activo o email)? Evita trabajo inutil. */
async function hayInteresados(evento) {
  if (mailer.enabled()) return true;
  try {
    const { rows } = await db.query('SELECT 1 FROM webhooks WHERE activo = true AND $1 = ANY(eventos) LIMIT 1', [evento]);
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function enviar(w, body, { guarda = true } = {}) {
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Arcanum-Webhook' };
  if (w.secret) {
    headers['X-Arcanum-Signature'] = 'sha256=' + crypto.createHmac('sha256', w.secret).update(body).digest('hex');
  }
  if (guarda) assertSafeUrl(w.url); // defensa en profundidad por si el destino cambio
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    // Sin seguir redirecciones, y conectando solo a IPs validadas al resolver (B-01).
    const { fetch: undiciFetch } = require('undici');
    const r = await undiciFetch(w.url, {
      method: 'POST', headers, body, signal: ctrl.signal, redirect: 'manual',
      ...(guarda ? { dispatcher: agenteSeguro() } : {}),
    });
    await r.body?.cancel?.().catch(() => {});
    return { status: r.status, ok: r.ok };
  } finally {
    clearTimeout(t);
  }
}

/** Dispara un evento a todos los webhooks suscriptos (best-effort, no bloquea). */
async function emitir(evento, payload) {
  mailer.notify(evento, payload).catch(() => {}); // email opcional, en paralelo
  let rows = [];
  try {
    ({ rows } = await db.query('SELECT url, secret FROM webhooks WHERE activo = true AND $1 = ANY(eventos)', [evento]));
  } catch {
    return;
  }
  const body = JSON.stringify({ evento, ts: new Date().toISOString(), data: payload });
  await Promise.all(
    rows.map(async (w) => {
      try {
        await enviar(w, body);
      } catch (e) {
        console.error('[arcanum][webhook] falló', e.message);
      }
    }),
  );
}

/** Envia un evento "prueba" a UN webhook y devuelve lo que contesto el destino. */
async function probar(id) {
  const { rows } = await db.query('SELECT id, url, secret FROM webhooks WHERE id = $1', [parseInt(id, 10) || 0]);
  if (!rows.length) throw err('Webhook no encontrado', 404);
  const body = JSON.stringify({ evento: 'prueba', ts: new Date().toISOString(), data: { mensaje: 'Prueba de webhook de Arcanum' } });
  const t0 = Date.now();
  try {
    const r = await enviar(rows[0], body);
    return { entregado: r.ok, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { entregado: false, error: e.name === 'AbortError' ? 'El destino no respondió en 8 s' : e.message, ms: Date.now() - t0 };
  }
}

function err(message, httpStatus) {
  return Object.assign(new Error(message), { httpStatus });
}

// Solo para tests: el envio sin la guarda de IP (para probar contra 127.0.0.1).
const _enviarSinGuarda = (w, body) => enviar(w, body, { guarda: false });

module.exports = { _enviarSinGuarda, listar, crear, eliminar, emitir, probar, hayInteresados, EVENTOS };
