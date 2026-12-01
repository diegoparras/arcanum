'use strict';

// Rutinas de fondo (ARCANUM_DAEMONS=0 las apaga todas):
//  - monitor: hace dummy a cada servicio que lo soporte y guarda uptime/latencia. Los Tickets
//    de Acceso NO se renuevan de antemano: ARCA rechaza un TA nuevo mientras el anterior sigue
//    vigente, asi que se piden recien cuando hacen falta.
//  - vencimientos: avisa por webhook cuando un certificado o una clave de API esta por vencer.
//  - cola de emision: reintenta lo encolado durante una caida de ARCA.
//  - CAEA: pide los codigos de la quincena, avisa topes e informa lo emitido con CAEA.
//  - emitidos y backup: una vez por dia, trae lo facturado por fuera de Arcanum y hace el backup.
//  - e-Ventanilla: avisa por webhook cuando llega una comunicacion nueva de ARCA.
//  - Mis Comprobantes: una vez por dia baja emitidos y recibidos de los CUIT con sincronizacion
//    diaria desde la ultima vez que se bajaron (la primera vez, los ultimos 12 meses), y revisa
//    los topes de Monotributo. Cada CUIT entra a ARCA a su propio minuto dentro de una ventana
//    (ARCANUM_MC_HORA + ARCANUM_MC_VENTANA, hora argentina), distinto cada dia: no todos juntos
//    ni siempre a la misma hora.

const crypto = require('crypto');
const db = require('./db');
const { config } = require('./config');
const catalog = require('./catalog');
const engine = require('./soap/engine');
const webhooks = require('./services/webhooks');
const eventanilla = require('./services/eventanilla');
const tenants = require('./auth/tenants');
const apikeys = require('./auth/apikeys');

const timers = [];
let lastArcaOk = true;
const estadoPrevio = new Map(); // servicio -> ok del ultimo chequeo (para registrar solo los cambios)
const ultimoContrato = new Map(); // servicio -> ms del ultimo chequeo por contrato
const CADA_CONTRATO_MS = 30 * 60 * 1000; // el WSDL se pide cada 30 min, no en cada vuelta

/**
 * Servicios que chequea el monitor: habilitados, vigentes y sin "sinMonitor" en ese entorno (los que
 * ARCA no deja alcanzar desde afuera; el panel los muestra con el motivo, sin contarlos como caidos).
 */
function serviciosAMonitorear(lista, entorno) {
  return lista.filter((s) => s.enabled !== false && !s.baja && !catalog.motivoSinMonitor(s, entorno));
}

/** Una linea en el registro solo cuando un servicio cae o vuelve (no en cada chequeo). */
function avisarCambioDeEstado(previo, id, ok, detalle, log = console.warn) {
  const antes = previo.get(id);
  previo.set(id, ok);
  if (!ok && antes !== false) log(`[arcanum] monitor: ${id} caído: ${String(detalle || '').slice(0, 200)}`);
  else if (ok && antes === false) log(`[arcanum] monitor: ${id} volvió a responder`);
}

/**
 * Chequeo de un servicio sin operacion de prueba: pide su contrato (WSDL) por GET, sin
 * credenciales, y da OK si llega un WSDL. Confirma que el servicio responde, no que los datos del
 * catalogo (namespace, credenciales) esten bien.
 */
async function chequearContrato(svc, entorno, fetchFn) {
  const url = catalog.endpoint(svc, entorno);
  catalog.validarEndpoint(url); // solo hosts de ARCA
  const wsdlUrl = url.includes('?') ? url : url.toLowerCase().includes('.asmx') ? `${url}?WSDL` : `${url}?wsdl`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), config.soapTimeoutMs || 20000);
  try {
    const r = await (fetchFn || require('./soap/tlsArca').fetchArca)(wsdlUrl, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`El contrato (WSDL) respondió HTTP ${r.status}`);
    const txt = String(await r.text()).slice(0, 4000);
    if (!/<(\w+:)?definitions[\s>]/.test(txt)) throw new Error('La respuesta no es un WSDL (puede ser una página de mantenimiento)');
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Sin respuesta del contrato (WSDL) a tiempo');
    if (e.cause) throw new Error(require('./soap/tlsArca').causaDeFallo(e));
    throw e;
  } finally {
    clearTimeout(t);
  }
}

function maskCuit(c) {
  const s = String(c || '');
  return s.length >= 5 ? s.slice(0, 2) + '*****' + s.slice(-2) : '***';
}

async function monitor() {
  // Limpieza: historial de status mas viejo que 7 dias.
  db.query("DELETE FROM service_status WHERE checked_at < now() - interval '7 days'").catch(() => {});
  // Retencion de la auditoria de pedidos (M-12): ARCANUM_AUDITORIA_DIAS, 90 por defecto.
  const dias = Math.max(7, parseInt(process.env.ARCANUM_AUDITORIA_DIAS || '90', 10) || 90);
  db.query('DELETE FROM requests WHERE ts < now() - make_interval(days => $1)', [dias]).catch(() => {});
  // La auditoria de la suite Escriba (2.2.0) con la misma retencion.
  db.query('DELETE FROM suite_auditoria WHERE ts < now() - make_interval(days => $1)', [dias]).catch(() => {});
  // Todos los servicios habilitados y vigentes: con su operacion de prueba si la tienen; si no,
  // pidiendo el contrato (WSDL), cada 30 minutos.
  const servicios = serviciosAMonitorear(catalog.list(), config.env);
  for (const s of servicios) {
    if (!s.dummyOp) {
      const ult = ultimoContrato.get(s.id);
      if (ult && Date.now() - ult < CADA_CONTRATO_MS) continue;
      ultimoContrato.set(s.id, Date.now());
    }
    const t0 = Date.now();
    let ok = false;
    let detail = '';
    try {
      // e-Ventanilla es SOAP 1.2 + MTOM: usa su modulo rico, no el generico.
      if (s.id === 'eventanilla') await eventanilla.dummy(config.env);
      else if (s.dummyOp) await engine.call(s.id, s.dummyOp, {}, { entorno: config.env });
      else await chequearContrato(s, config.env);
      ok = true;
    } catch (e) {
      detail = String(e.message || e).slice(0, 200);
    }
    avisarCambioDeEstado(estadoPrevio, s.id, ok, detail);
    const latency = Date.now() - t0;
    try {
      await db.query('INSERT INTO service_status (service, entorno, ok, latency_ms, detail) VALUES ($1,$2,$3,$4,$5)', [
        s.id, config.env, ok, latency, detail,
      ]);
    } catch {
      /* ignore */
    }
    // Aviso de caida/restablecimiento de ARCA basado en wsfev1 (el termometro).
    if (s.id === 'wsfev1') {
      if (!ok && lastArcaOk) webhooks.emitir('arca_caido', { servicio: s.id, detail }).catch(() => {});
      if (ok && !lastArcaOk) {
        webhooks.emitir('arca_restablecido', { servicio: s.id }).catch(() => {});
        procesarCola().catch((e) => console.error('[arcanum][cola]', e.message)); // volvio ARCA: sale lo encolado
        setTimeout(() => caeaInformar().catch(() => {}), 1000); // y se informa lo emitido con CAEA
      }
      lastArcaOk = ok;
    }
  }
}

async function avisarVencimientos() {
  let rows = [];
  try {
    ({ rows } = await db.query(
      `SELECT cuit, nombre, cert_not_after FROM tenants
       WHERE entorno = $1 AND cert_not_after IS NOT NULL
         AND cert_not_after < now() + interval '30 days'`,
      [config.env],
    ));
  } catch {
    return;
  }
  for (const r of rows) {
    const dias = Math.ceil((new Date(r.cert_not_after).getTime() - Date.now()) / 86400000);
    console.warn(`[arcanum] certificado del CUIT ${maskCuit(r.cuit)} vence en ${dias} días`);
    webhooks.emitir('cert_por_vencer', { cuit: r.cuit, nombre: r.nombre, vence: r.cert_not_after, dias }).catch(() => {});
  }
  // Claves de API que vencen en menos de 7 dias (se avisa una vez por clave).
  try {
    for (const k of await apikeys.porVencerSinAviso(7)) {
      console.warn(`[arcanum] la clave de API "${k.nombre}" vence en ${k.dias} días`);
      webhooks.emitir('clave_por_vencer', k).catch(() => {});
    }
  } catch (e) {
    console.error('[arcanum][daemon] claves por vencer:', e.message);
  }
}

// e-Ventanilla: avisa (webhook comunicacion_nueva) cuando ARCA publica una comunicacion
// nueva para un CUIT con certificado. Solo consulta el listado (no la marca como leida).
// La primera vez por CUIT se toma linea de base sin avisar lo historico.
const fallosVentanilla = new Set();
async function revisarVentanilla() {
  if (!(await webhooks.hayInteresados('comunicacion_nueva'))) return;
  const lista = (await tenants.list(config.env)).filter((t) => t.tieneCertificado && !t.certVencido);
  for (const t of lista) {
    let r;
    try {
      r = await eventanilla.consultarComunicaciones(t.cuit, { entorno: config.env });
      fallosVentanilla.delete(t.cuit);
    } catch (e) {
      // Un aviso por CUIT hasta que vuelva a andar (ej. cert sin el servicio e-Ventanilla asociado).
      if (!fallosVentanilla.has(t.cuit)) console.warn(`[arcanum][ventanilla] ${maskCuit(t.cuit)}: ${e.message.slice(0, 160)}`);
      fallosVentanilla.add(t.cuit);
      continue;
    }
    const { rows: base } = await db.query(
      'SELECT 1 FROM ventanilla_vistas WHERE cuit = $1 AND entorno = $2 AND id_comunicacion = 0',
      [t.cuit, config.env],
    );
    const primeraVez = !base.length;
    const ids = [0, ...r.comunicaciones.map((c) => c.idComunicacion).filter((x) => x > 0)];
    const { rows: nuevas } = await db.query(
      `INSERT INTO ventanilla_vistas (cuit, entorno, id_comunicacion)
       SELECT $1, $2, unnest($3::bigint[]) ON CONFLICT DO NOTHING RETURNING id_comunicacion`,
      [t.cuit, config.env, ids],
    );
    if (primeraVez) continue;
    for (const n of nuevas) {
      const c = r.comunicaciones.find((x) => Number(x.idComunicacion) === Number(n.id_comunicacion));
      if (!c) continue;
      webhooks.emitir('comunicacion_nueva', {
        cuit: t.cuit,
        nombre: t.nombre,
        idComunicacion: c.idComunicacion,
        asunto: c.asunto,
        organismo: c.sistemaPublicadorDesc,
        fechaPublicacion: c.fechaPublicacion,
        fechaVencimiento: c.fechaVencimiento,
        prioridad: c.prioridad,
        tieneAdjunto: c.tieneAdjunto,
      }).catch(() => {});
    }
  }
}

/**
 * Envuelve una tarea para que no se apile: si la vuelta anterior sigue corriendo (ARCA lento, 100
 * items x 15 s), la nueva se saltea. Sin esto, en una caida larga se acumulan vueltas, cada una
 * con conexiones tomadas, y se agota el pool de Postgres (se cae la API entera).
 */
function sinSolapar(fn) {
  let corriendo = false;
  return async (...args) => {
    if (corriendo) return undefined;
    corriendo = true;
    try {
      return await fn(...args);
    } finally {
      corriendo = false;
    }
  };
}

// --- Cola de emision (contingencia) ---
const procesarCola = sinSolapar(procesarColaUnaVez);
async function procesarColaUnaVez() {
  const hechos = await require('./services/colaEmision').servicio().procesarPendientes();
  const emitidos = hechos.filter((h) => h && h.estado === 'emitido').length;
  if (emitidos) console.log(`[arcanum][cola] ${emitidos} comprobante(s) emitidos desde la cola`);
  return hechos;
}

// --- CAEA (solo CUIT con CAEA prendido) ---
const caeaPedirYAvisar = sinSolapar(caeaPedirYAvisarUnaVez);
async function caeaPedirYAvisarUnaVez() {
  const caea = require('./services/caea').servicio();
  for (const cuit of await caea.activos()) {
    try { await caea.asegurar(cuit); } catch (e) { console.error(`[arcanum][caea] ${maskCuit(cuit)}: ${e.message}`); }
  }
  // Avisos para todo CUIT con algo pendiente, aunque haya apagado CAEA.
  for (const cuit of await caea.paraInformar()) {
    try { await caea.avisos(cuit); } catch (e) { console.error(`[arcanum][caea] avisos ${maskCuit(cuit)}: ${e.message}`); }
  }
}

const caeaInformar = sinSolapar(caeaInformarUnaVez);
async function caeaInformarUnaVez() {
  if (!lastArcaOk) return; // con ARCA caido no tiene sentido: se informa cuando vuelve
  const caea = require('./services/caea').servicio();
  for (const cuit of await caea.paraInformar()) { // prendido o no: lo pedido se informa igual
    try {
      const r = await caea.informarPendientes(cuit);
      await caea.informarSinMovimiento(cuit);
      if (r.informados) console.log(`[arcanum][caea] ${maskCuit(cuit)}: ${r.informados} comprobante(s) CAEA informados`);
    } catch (e) { console.error(`[arcanum][caea] informar ${maskCuit(cuit)}: ${e.message}`); }
  }
}

// --- Emitidos por fuera de Arcanum (diario) ---
async function sincronizarEmitidos(ahoraFecha = new Date()) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'sync_ultima_diaria'");
  if (!tocaDiaria(ahoraFecha, parseInt(process.env.ARCANUM_SYNC_HORA || '5', 10), rows[0] && rows[0].value)) return;
  const { hoy } = rangoDiario(ahoraFecha);
  await db.query(
    "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('sync_ultima_diaria',$1,'daemon',now()) ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=now()", [hoy]);
  const sync = require('./services/syncEmitidos').servicio();
  for (const t of (await tenants.list(config.env)).filter((x) => x.tieneCertificado)) {
    try {
      const r = await sync.sincronizar(t.cuit);
      if (r.traidos) console.log(`[arcanum][sync] ${maskCuit(t.cuit)}: ${r.traidos} comprobante(s) emitidos por fuera de Arcanum`);
    } catch (e) { console.error(`[arcanum][sync] ${maskCuit(t.cuit)}: ${e.message}`); }
  }
}

// --- Backup diario (ARCANUM_BACKUP_HORA, 3 hora argentina) ---
async function backupDiario(ahoraFecha = new Date()) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'backup_ultimo_diario'");
  if (!tocaDiaria(ahoraFecha, parseInt(process.env.ARCANUM_BACKUP_HORA || '3', 10), rows[0] && rows[0].value)) return;
  const { hoy } = rangoDiario(ahoraFecha);
  await db.query(
    "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('backup_ultimo_diario',$1,'daemon',now()) ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=now()", [hoy]);
  try {
    const r = await require('./services/backup').crear();
    console.log(`[arcanum][backup] ${r.nombre} (${r.bytes} bytes)`);
    webhooks.emitir('backup_creado', { nombre: r.nombre, bytes: r.bytes, tablas: r.tablas }).catch(() => {});
  } catch (e) {
    console.error('[arcanum][backup] falló:', e.message);
    webhooks.emitir('backup_fallo', { error: e.message }).catch(() => {});
  }
}

// --- Mis Comprobantes diario ---
const AR_OFFSET_MS = 3 * 60 * 60 * 1000; // Argentina: UTC-3 todo el ano
function fechaAr(ahora) { return new Date(ahora.getTime() - AR_OFFSET_MS); }

/** ¿Corresponde correr la diaria? Despues de `hora` (Argentina) y si hoy todavia no corrio. */
function tocaDiaria(ahora, hora, ultima) {
  const ar = fechaAr(ahora);
  const hoy = ar.toISOString().slice(0, 10);
  return ar.getUTCHours() >= hora && ultima !== hoy;
}

/** Mes anterior completo + mes en curso hasta hoy (Argentina). */
function rangoDiario(ahora) {
  const ar = fechaAr(ahora);
  const hoy = ar.toISOString().slice(0, 10);
  const desde = new Date(Date.UTC(ar.getUTCFullYear(), ar.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  return { desde, hasta: hoy, hoy };
}

/**
 * Horario (argentino) de la diaria de Mis Comprobantes y si los daemons corren.
 * hora: desde cuando (ARCANUM_MC_HORA, 6 por defecto). ventana: en cuantos minutos se reparten
 * los CUIT (ARCANUM_MC_VENTANA, 120 por defecto; 0 = todos a la hora fija). Nunca pasa de la
 * medianoche, para que ningun CUIT se quede sin su corrida del dia.
 */
function horaMcDiaria(env = process.env) {
  const n = Number(env.ARCANUM_MC_HORA);
  const hora = env.ARCANUM_MC_HORA !== undefined && env.ARCANUM_MC_HORA !== '' && Number.isInteger(n) && n >= 0 && n <= 23 ? n : 6;
  const v = Number(env.ARCANUM_MC_VENTANA);
  const pedida = env.ARCANUM_MC_VENTANA !== undefined && env.ARCANUM_MC_VENTANA !== '' && Number.isInteger(v) && v >= 0 ? v : 120;
  return { hora, ventana: Math.min(pedida, 24 * 60 - hora * 60), activa: env.ARCANUM_DAEMONS !== '0' };
}

/** Minuto de la ventana que le toca a un CUIT ese dia: estable en el dia, distinto entre dias. */
function minutoDelCuit(cuit, hoy, ventana) {
  if (!ventana) return 0;
  const h = crypto.createHash('sha256').update(`arcanum-mc|${cuit}|${hoy}`).digest();
  return h.readUInt32BE(0) % ventana;
}

/** Horario del CUIT ese dia: minutos desde la medianoche (Argentina) y "H:MM" para mostrar. */
function horarioMc({ hora, ventana }, cuit, hoy) {
  const minutos = hora * 60 + minutoDelCuit(cuit, hoy, ventana);
  return { minutos, texto: `${Math.floor(minutos / 60)}:${String(minutos % 60).padStart(2, '0')}` };
}

/** Ya paso el horario del CUIT (hora argentina) y todavia no corrio hoy. */
function tocaCuit(ahora, minutos, ultima) {
  const ar = fechaAr(ahora);
  const hoy = ar.toISOString().slice(0, 10);
  return ar.getUTCHours() * 60 + ar.getUTCMinutes() >= minutos && ultima !== hoy;
}

const marcar = (clave, valor) => db.query(
  "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1,$2,'daemon',now()) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()", [clave, valor]);

async function sincronizarMisComprobantesUnaVez(ahora = new Date()) {
  const cfg = horaMcDiaria();
  const { hoy } = rangoDiario(ahora);
  const { rows } = await db.query("SELECT key, value FROM settings WHERE key LIKE 'mc_ultima_diaria%' OR key = 'mc_avisos_diarios'");
  const marcas = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  // Hasta 2.3.1 la marca era una sola para todos: si ya corrio hoy con ese esquema, no repetir.
  const yaCorrioTodo = marcas.mc_ultima_diaria === hoy;
  const mc = require('./services/misComprobantes').servicio();
  for (const cuit of await mc.conSincronizacion()) {
    const ultima = yaCorrioTodo ? hoy : marcas[`mc_ultima_diaria:${cuit}`];
    if (!tocaCuit(ahora, horarioMc(cfg, cuit, hoy).minutos, ultima)) continue;
    await marcar(`mc_ultima_diaria:${cuit}`, hoy); // antes de correr: un error no se repite cada 10 minutos
    try {
      // Sin rango: arranca desde lo ultimo que se bajo de ese CUIT (incremental).
      const corrida = await mc.sincronizar(cuit, { tipo: 'ambos', origen: 'diaria', usuario: 'daemon' });
      await mc.seguir(corrida.id); // de a un CUIT por vez: Fisherboy admite 2 sesiones
    } catch (e) {
      console.error(`[arcanum][mis-comprobantes] ${maskCuit(cuit)}: ${e.message}`);
    }
  }
  // Topes de Monotributo: una vez por dia, cuando ya cerro la ventana.
  if (marcas.mc_avisos_diarios !== hoy && tocaCuit(ahora, cfg.hora * 60 + cfg.ventana, null)) {
    await marcar('mc_avisos_diarios', hoy);
    const { rows: conMc } = await db.query('SELECT DISTINCT cuit FROM mc_comprobantes');
    await require('./services/monotributo').revisarAvisos(conMc.map((r) => r.cuit)).catch((e) => console.error('[arcanum][monotributo]', e.message));
  }
}
// Una vuelta puede tardar mas que el intervalo de 10 minutos: nunca dos a la vez.
const sincronizarMisComprobantes = sinSolapar(sincronizarMisComprobantesUnaVez);

function every(ms, fn) {
  const t = setInterval(() => fn().catch((e) => console.error('[arcanum][daemon]', e.message)), ms);
  t.unref?.();
  timers.push(t);
}

function start() {
  if (process.env.ARCANUM_DAEMONS === '0') {
    console.log('[arcanum] daemons deshabilitados (ARCANUM_DAEMONS=0)');
    return;
  }
  // Primer monitoreo a los 5s del arranque, luego cada 5 min.
  // NO renovamos tokens proactivamente: ARCA rechaza pedir un TA nuevo mientras
  // el anterior siga vigente. El token se renueva solo, on-demand, recien cuando
  // vencio (asi hay un unico login cada ~12h por servicio).
  setTimeout(() => monitor().catch(() => {}), 5000);
  every(5 * 60 * 1000, monitor);
  setTimeout(() => avisarVencimientos().catch(() => {}), 60 * 1000);
  every(12 * 60 * 60 * 1000, avisarVencimientos);
  const ventanillaMin = parseInt(process.env.ARCANUM_VENTANILLA_MIN || '60', 10);
  if (ventanillaMin > 0) {
    setTimeout(() => revisarVentanilla().catch((e) => console.error('[arcanum][ventanilla]', e.message)), 2 * 60 * 1000);
    every(ventanillaMin * 60 * 1000, revisarVentanilla);
  }
  // Cola de emision: cada minuto intenta lo que ya toca (espera creciente por item).
  every(60 * 1000, procesarCola);
  // CAEA: pedir/recuperar codigos y avisar topes cada 6 h; informar cada 15 min si ARCA responde.
  setTimeout(() => caeaPedirYAvisar().catch((e) => console.error('[arcanum][caea]', e.message)), 4 * 60 * 1000);
  every(6 * 60 * 60 * 1000, caeaPedirYAvisar);
  every(15 * 60 * 1000, caeaInformar);
  // Emitidos por fuera de Arcanum: una vez por dia (ARCANUM_SYNC_HORA, 5 hora argentina).
  every(10 * 60 * 1000, sincronizarEmitidos);
  if (process.env.ARCANUM_BACKUP_DIARIO !== '0') every(10 * 60 * 1000, backupDiario);
  // Mis Comprobantes: se fija cada 10 minutos si ya toca la corrida diaria.
  setTimeout(() => sincronizarMisComprobantes().catch((e) => console.error('[arcanum][mis-comprobantes]', e.message)), 3 * 60 * 1000);
  every(10 * 60 * 1000, sincronizarMisComprobantes);
  console.log(`[arcanum] daemons activos (monitor 5m, vencimientos 12h, e-Ventanilla ${ventanillaMin > 0 ? `${ventanillaMin}m` : 'apagado'}, Mis Comprobantes diario desde las ${horaMcDiaria().hora} h, repartido en ${horaMcDiaria().ventana} min)`);
}

function stop() {
  timers.forEach(clearInterval);
}

module.exports = { start, stop, monitor, avisarCambioDeEstado, chequearContrato, serviciosAMonitorear, avisarVencimientos, revisarVentanilla, sincronizarMisComprobantes, procesarCola, caeaPedirYAvisar, caeaInformar, sincronizarEmitidos, backupDiario, sinSolapar, tocaDiaria, rangoDiario, horaMcDiaria, minutoDelCuit, horarioMc, tocaCuit };
