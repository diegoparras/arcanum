'use strict';

// Arcanum — gateway REST para los Web Services de ARCA (ex-AFIP).
// Servidor HTTP nativo (sin frameworks), al estilo del resto de la suite Escriba.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { config } = require('./config');
const { conVersionEnEstaticos } = require('./lib/estaticos');
const { sendJson, sendError, readJsonBody, readTextBody } = require('./lib/http');
const db = require('./db');
const catalog = require('./catalog');
const engine = require('./soap/engine');
const introspect = require('./soap/introspect');
const daemon = require('./daemon');
const users = require('./auth/users');
const session = require('./auth/session');
const oidc = require('./auth/oidc');
const tenants = require('./auth/tenants');
const wsaa = require('./auth/wsaa');
const tokenStore = require('./auth/tokenStore');
const wsfev1 = require('./services/wsfev1');
const wsfex = require('./services/wsfex');
const wsmtxca = require('./services/wsmtxca');
const padron = require('./services/padron');
const apoc = require('./services/apoc');
const contribuyente = require('./services/contribuyente');
const eventanilla = require('./services/eventanilla');
const onboarding = require('./services/onboarding');
const comprobantes = require('./services/comprobantes');
const pdf = require('./services/pdf');
const emisores = require('./services/emisores');
const importar = require('./services/importar');
const metrics = require('./services/metrics');
// /metrics cacheado 5 s: un scrape frecuente (o malicioso) no pega 7 consultas cada vez.
let cacheMetricas = { hasta: 0, texto: null };
async function metricasCacheadas() {
  if (cacheMetricas.texto && Date.now() < cacheMetricas.hasta) return cacheMetricas.texto;
  const texto = await metrics.prometheus();
  cacheMetricas = { hasta: Date.now() + 5000, texto };
  return texto;
}
const webhooks = require('./services/webhooks');
const sesiones = require('./auth/sesiones');
const { chequearCsrf } = require('./lib/csrf');
const { cabecerasComunes, CSP_PANEL, CSP_DOCS } = require('./lib/cabeceras');
const { crearLimiteLogin, ipCliente, validarUsuario } = require('./auth/limiteLogin');
const { filaAuditoria, guardarFila, esCuit } = require('./lib/auditoria');
const lotes = require('./services/lotes');
const apikeys = require('./auth/apikeys');
const vistaPrevia = require('./services/vistaPrevia');
const datosImpresion = require('./services/datosImpresion');
const { crearLimitador, crearDetector } = require('./auth/limites');
const { requireRole, assertCuitAllowed, scopedRequiresCuit, assertPuedeEscribir } = require('./auth/permisos');
const { crearServidor: crearServidorMcp } = require('./mcp/servidor');
const { HERRAMIENTAS: HERRAMIENTAS_MCP } = require('./mcp/herramientas');
const { crearRutas: crearRutasMc } = require('./rutas/misComprobantes');

const { crearRutas: crearRutasMono } = require('./rutas/monotributo');
const { crearRutas: crearRutasCola, emitirOEncolar } = require('./rutas/cola');
const rutasMc = crearRutasMc();
const rutasCola = crearRutasCola();
const rutasCaea = require('./rutas/caea').crearRutas();
const rutasBackups = require('./rutas/backups').crearRutas();
const rutasMono = crearRutasMono();
const rutasFactorum = require('./rutas/factorum').crearRutas();

// Clave de API maestra: la del entorno o una generada que queda en el volumen (nunca en el log).
// Se resuelve al primer uso (start() la pide justo despues del cartel de version, para que la
// version siga siendo lo primero que se ve en los registros).
let API_KEY = null;
function apiKeyMaestra() {
  if (API_KEY === null) {
    API_KEY = require('./auth/secretosIniciales').resolverApiKey({ apiKey: config.apiKey, dataDir: config.dataDir }).clave;
  }
  return API_KEY;
}

function esClaveMaestra(clave) {
  const a = Buffer.from(String(clave || ''));
  const b = Buffer.from(apiKeyMaestra());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const MSG_SIN_CLAVE = 'No autenticado: enviá la clave en X-API-Key o en Authorization: Bearer <clave>, o iniciá sesión.';

/**
 * Principal de una clave (maestra o de la tabla api_keys), o null si no hay clave.
 * Una clave presente pero invalida o dada de baja es 401 (no se cae a la sesion).
 */
async function principalDeClave(req) {
  const clave = apikeys.extraerClave(req.headers);
  if (!clave) return null;
  if (esClaveMaestra(clave)) return { username: 'apikey', role: 'admin', via: 'maestra' };
  const p = await apikeys.verificar(clave);
  if (p) return p;
  throw Object.assign(new Error('Clave inválida o dada de baja.'), { httpStatus: 401 });
}

// Limite de pedidos por clave de API (por minuto) y deteccion de uso anomalo.
const limitador = crearLimitador();
const detector = crearDetector();

/** Marca el pedido con la clave (para la auditoria) y aplica su limite por minuto. */
function aplicarLimiteDeClave(req, res, principal) {
  if (principal.via !== 'clave') return;
  req._claveId = principal.claveId;
  req._claveNombre = principal.username;
  req._user = principal.username;
  const r = limitador.permitir(principal.claveId, principal.limitePorMinuto);
  if (r.restantes !== null) res.setHeader('X-RateLimit-Remaining', String(r.restantes));
  if (!r.ok) {
    res.setHeader('Retry-After', String(r.reintentarEnS));
    throw Object.assign(new Error(`Límite de pedidos de esta clave alcanzado. Probá de nuevo en ${r.reintentarEnS} s.`), { httpStatus: 429 });
  }
}

// Suite Escriba (pase entre apps): POST /api/suite/pase y GET /suite/entrar se atienden antes de
// la autenticacion general; el resto de /api/suite, con sesion. Ver src/rutas/suite.js.
const rutasSuite = require('./rutas/suite').crearRutas({ principalDeClave, aplicarLimite: aplicarLimiteDeClave });

// Autenticacion: clave maestra (rol admin, para n8n), clave con rol, o sesion de UI.
async function checkAuth(req, res) {
  const p = await principalDeClave(req);
  if (p) {
    aplicarLimiteDeClave(req, res, p);
    return p;
  }
  const sess = session.fromRequest(req);
  if (sess) {
    // Sesion registrada y no revocada (M-06). Usuario local: rol y CUITs actuales de la base.
    const ses = sesiones.servicio();
    if (!(await ses.vigente(sess.sid))) throw Object.assign(new Error('La sesión se cerró o venció: volvé a iniciar sesión.'), { httpStatus: 401 });
    if (sess.origen === 'local' || sess.origen === 'suite') {
      const u = await ses.usuarioLocal(sess.username);
      if (!u) throw Object.assign(new Error('El usuario ya no existe.'), { httpStatus: 401 });
      if (u.activo === false) throw Object.assign(new Error('Tu usuario está desactivado.'), { httpStatus: 401 });
      if (sess.origen === 'suite') {
        // Entro con un pase de la suite (2.2.0): el rol quedo topeado por la clave y los CUITs
        // intersecados al emitirlo. Si despues en Arcanum le bajan el rol o le cambian los CUITs,
        // vale lo mas restrictivo de las dos cosas; nunca mas que lo que dio el pase.
        const { topear, intersecar } = require('./services/suite');
        const role = topear(u.role, sess.role);
        const cuitAllow = intersecar(u.cuitAllow, sess.cuitAllow);
        if (!role || (cuitAllow && !cuitAllow.length)) throw Object.assign(new Error('La sesión ya no corresponde a tus permisos: volvé a entrar.'), { httpStatus: 401 });
        return { ...sess, role, cuitAllow, debeCambiar: u.debeCambiar, email: u.email || null, via: 'sesion' };
      }
      return { ...sess, role: u.role, cuitAllow: u.cuitAllow, debeCambiar: u.debeCambiar, email: u.email || null, via: 'sesion' };
    }
    // Federada (Lockatus): el email verificado que quedo en la sesion registrada (2.2.1).
    return { ...sess, email: await ses.emailFederado(sess.sid), via: 'sesion' };
  }
  throw Object.assign(new Error(MSG_SIN_CLAVE), { httpStatus: 401 });
}

// Servidor MCP de solo consulta (POST /mcp). Ver src/mcp/.
const mcp = crearServidorMcp({
  nombre: 'arcanum',
  titulo: 'Arcanum (ARCA, solo consulta)',
  version: config.version,
  herramientas: HERRAMIENTAS_MCP,
  timeoutMs: parseInt(process.env.ARCANUM_MCP_TIMEOUT_MS || '80000', 10),
  instrucciones:
    'Consulta de ARCA a traves de Arcanum: padron y riesgo fiscal de un CUIT, comprobantes, numeracion, puntos de venta, '
    + 'e-Ventanilla, certificados, estado de ARCA, Mis Comprobantes (emitidos y recibidos ya bajados) y, si Factorum '
    + 'esta conectado, las facturas recibidas que leyo y el veredicto de una factura (sin guardarla). Todas las '
    + 'herramientas son de solo lectura; vista_previa_comprobante valida un comprobante sin emitirlo.',
});

/** POST /mcp — Streamable HTTP sin estado. Solo con clave (Bearer o X-API-Key), nunca con cookie. */
async function handleMcp(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: false, error: 'Servidor MCP sin estado: usá POST /mcp (no ofrece stream SSE).' }));
  }
  // Anti DNS-rebinding: si el pedido viene de un navegador, el Origin debe ser este host.
  if (req.headers.origin) {
    let mismo = false;
    try { mismo = new URL(req.headers.origin).host === req.headers.host; } catch { mismo = false; }
    if (!mismo) throw Object.assign(new Error('Origin no permitido para /mcp'), { httpStatus: 403 });
  }
  const principal = await principalDeClave(req).catch((e) => { res.setHeader('WWW-Authenticate', 'Bearer realm="arcanum"'); throw e; });
  if (!principal) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="arcanum"');
    throw Object.assign(new Error('Falta la clave: enviá Authorization: Bearer <clave> (o X-API-Key).'), { httpStatus: 401 });
  }
  req._user = principal.username;
  req._ip = ipCliente(req); // la que agrego el proxy de confianza, no la que dice el cliente
  aplicarLimiteDeClave(req, res, principal);
  // Cada herramienta (tambien dentro de un lote) descuenta del limite de la clave, deja su fila de
  // auditoria y pasa por el detector de uso anomalo con su propio CUIT (M-01). La primera ya la
  // desconto aplicarLimiteDeClave al entrar el pedido.
  let herramientas = 0;
  const ctx = {
    principal,
    alLlamar: (herramienta) => { req._op = herramienta; },
    antesDeHerramienta: () => {
      herramientas += 1;
      if (herramientas > 1 && principal.via === 'clave') {
        const r = limitador.permitir(principal.claveId, principal.limitePorMinuto);
        if (!r.ok) throw Object.assign(new Error(`Límite de pedidos de esta clave alcanzado. Probá de nuevo en ${r.reintentarEnS} s.`), { httpStatus: 429 });
      }
    },
    despuesDeHerramienta: ({ herramienta, ok, cuit, cuitConsultado }) => {
      guardarFila(db, {
        cuit: esCuit(cuit), service: 'mcp', operation: `tools/call ${herramienta}`.slice(0, 200), http_method: 'MCP',
        path: '/mcp', status: ok ? 200 : 500, ok, duration_ms: null, usuario: principal.username || null,
        ip: req._ip || null, clave_id: principal.claveId || null,
      });
      if (principal.claveId) {
        for (const a of detector.registrar({ id: principal.claveId, nombre: principal.username, status: ok ? 200 : 500, cuitConsultado: esCuit(cuitConsultado) })) {
          console.warn(`[arcanum] uso anomalo de ${a.clave}: ${a.detalle}`);
          webhooks.emitir('clave_anomala', a).catch(() => {});
        }
      }
    },
  };
  const salida = await mcp.atender(await readTextBody(req), ctx);
  if (ctx.cuit) req._cuit = ctx.cuit;
  if (ctx.cuitConsultado) req._cuitConsultado = ctx.cuitConsultado;
  if (salida === null) {
    res.writeHead(202);
    return res.end();
  }
  return sendJson(res, 200, salida);
}

// Rate-limit en memoria para el login (anti fuerza bruta).
// Intentos de login: por IP del proxy de confianza + usuario, por usuario y global (M-04, M-05).
const limiteLogin = crearLimiteLogin();

// Rol tope admin o superadmin en una clave de la suite: solo lo pone un superadmin (una sesion,
// no la clave maestra), a proposito. Llegar como superadmin desde otra app exige eso.
function assertPuedeTopeSuite(principal, tope) {
  if (['admin', 'superadmin'].includes(tope) && principal.role !== 'superadmin') {
    throw Object.assign(new Error('Solo un superadmin pone el rol tope admin o superadmin en una clave de la suite'), { httpStatus: 403 });
  }
}

function notFound() {
  return Object.assign(new Error('Recurso no encontrado'), { httpStatus: 404 });
}

// --- Rutas ---
async function route(req, res, url) {
  const seg = url.pathname.split('/').filter(Boolean); // ej: ['api','wsfev1','status']
  const q = url.searchParams;

  // Publicas (sin API key)
  if (req.method === 'GET' && url.pathname === '/api/health') {
    // Sin version ni entorno: es publico (B-08). La version esta en /api/config, con sesion.
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/app')) {
    return serveDashboard(res);
  }
  // Estaticos de la UI (CSS canonico + fuentes vendorizadas). Publicos, solo lectura.
  if (req.method === 'GET' && (url.pathname === '/escriba-ui.css' || url.pathname.startsWith('/vendor/fonts/'))) {
    return serveStatic(res, url.pathname);
  }
  if (req.method === 'GET' && url.pathname === '/docs') {
    return serveDocsPage(res);
  }
  if (req.method === 'GET' && url.pathname === '/openapi.yaml') {
    return serveOpenapi(res);
  }
  // Metricas Prometheus: publicas (agregados, sin datos sensibles) para scrapers.
  if (req.method === 'GET' && url.pathname === '/metrics') {
    // Con ARCANUM_METRICS_TOKEN, solo quien scrapea con ese token. Primero se calcula y despues se
    // responde: un error de la base es un 503, nunca una caida del proceso (M-02).
    const tokenScrape = process.env.ARCANUM_METRICS_TOKEN || '';
    if (tokenScrape) {
      const dado = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const a = Buffer.from(dado); const b = Buffer.from(tokenScrape);
      if (a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) {
        throw Object.assign(new Error('Falta el token de /metrics (ARCANUM_METRICS_TOKEN)'), { httpStatus: 401 });
      }
    }
    let texto;
    try { texto = await metricasCacheadas(); } catch (e) {
      throw Object.assign(new Error('Metricas no disponibles: ' + e.message), { httpStatus: 503 });
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(texto);
  }

  // Config de auth (publico): la UI lo usa para mostrar "Entrar con Lockatus" y,
  // en federado, ocultar el login local (ssoOnly).
  if (req.method === 'GET' && url.pathname === '/api/auth/config') {
    const ssoOnly = oidc.enabled() && !config.allowLocalLogin;
    return sendJson(res, 200, { ok: true, oidc: oidc.enabled(), ssoOnly, entorno: config.env });
  }
  // OIDC: inicio del login
  if (req.method === 'GET' && url.pathname === '/api/auth/oidc/login') {
    if (!oidc.enabled()) throw badRequest('Federación OIDC no configurada');
    const redirectUri = oidcRedirect(req, url);
    const { url: authUrl, state, verifier } = await oidc.buildAuthUrl(redirectUri);
    res.setHeader('Set-Cookie', [
      `arcanum_oidc_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`,
      `arcanum_oidc_verifier=${verifier}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`,
    ]);
    res.writeHead(302, { Location: authUrl });
    return res.end();
  }
  // OIDC: callback
  if (req.method === 'GET' && url.pathname === '/api/auth/oidc/callback') {
    const cookies = (req.headers.cookie || '').split(';').reduce((a, p) => {
      const i = p.indexOf('='); if (i > 0) a[p.slice(0, i).trim()] = p.slice(i + 1).trim(); return a;
    }, {});
    if (!url.searchParams.get('code') || url.searchParams.get('state') !== cookies.arcanum_oidc_state) {
      throw Object.assign(new Error('OIDC: state inválido'), { httpStatus: 400 });
    }
    const principal = await oidc.exchangeCode(url.searchParams.get('code'), cookies.arcanum_oidc_verifier, oidcRedirect(req, url));
    const sid = await sesiones.servicio().crear(principal, 'oidc');
    res.setHeader('Set-Cookie', [
      session.cookieHeader(session.sign({ ...principal, sid, origen: 'oidc' }), req),
      'arcanum_oidc_state=; Path=/; Max-Age=0',
      'arcanum_oidc_verifier=; Path=/; Max-Age=0',
    ]);
    res.writeHead(302, { Location: '/' });
    return res.end();
  }

  // Login de la UI (publico)
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    // Federado: con OIDC habilitado el login local queda BLOQUEADO en el server
    // (no alcanza con ocultarlo en la UI) para que no se saltee Lockatus.
    if (oidc.enabled() && !config.allowLocalLogin) {
      throw Object.assign(new Error('Login local deshabilitado: ingresá con Lockatus (SSO).'), { httpStatus: 403 });
    }
    const cuerpo = await readJsonBody(req, { max: 8 * 1024 }); // un login no pesa mas
    if (!cuerpo || typeof cuerpo !== 'object') throw badRequest('Falta usuario y contraseña');
    const { username, password } = cuerpo;
    req._ip = ipCliente(req); // B-11: el login deja IP y usuario intentado en la auditoria
    req._op = 'login';
    validarUsuario(username);
    req._user = String(username).slice(0, 64);
    if (typeof password !== 'string' || password.length > 1024) throw badRequest('Contraseña inválida');
    const ip = ipCliente(req);
    limiteLogin.chequear(ip, username);
    try {
      const principal = await users.login(username, password);
      limiteLogin.exito(ip, username);
      const sid = await sesiones.servicio().crear(principal, 'local');
      res.setHeader('Set-Cookie', session.cookieHeader(session.sign({ ...principal, sid, origen: 'local' }), req));
      return sendJson(res, 200, { ok: true, usuario: { username: principal.username, role: principal.role, debeCambiar: !!principal.debeCambiar } });
    } catch (e) {
      if (e.httpStatus === 401) limiteLogin.fallo(ip, username);
      throw e;
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    // Revoca la sesion en el servidor: una copia de la cookie deja de valer (M-06).
    const sess = session.fromRequest(req);
    req._ip = ipCliente(req); req._op = 'logout'; if (sess) req._user = sess.username;
    if (sess) await sesiones.servicio().revocar(sess.sid).catch(() => {});
    res.setHeader('Set-Cookie', session.clearCookieHeader());
    return sendJson(res, 200, { ok: true });
  }

  // Suite Escriba: pedir un pase (solo con una clave habilitada para la suite) y entrar con el pase.
  if (await rutasSuite.publicas(req, res, url)) return;

  // Servidor MCP de solo consulta (autentica por su cuenta: solo con clave).
  if (url.pathname === '/mcp') return handleMcp(req, res);

  // A partir de aca, todo requiere autenticacion (clave o sesion).
  req._ip = ipCliente(req); // la que agrego el proxy de confianza, no la que dice el cliente
  const principal = await checkAuth(req, res);
  req._user = principal.username;
  chequearCsrf(req, principal); // sesion por cookie: solo desde el panel y con JSON (M-07)
  // Contrasena generada al instalar: hasta cambiarla, solo se puede cambiarla o salir (B-07).
  if (principal.debeCambiar && !['/api/auth/me', '/api/auth/password', '/api/auth/logout'].includes(url.pathname)) {
    throw Object.assign(new Error('Antes de seguir, cambiá la contraseña inicial.'), { httpStatus: 403 });
  }

  // POST /api/auth/password { actual, nueva } -> cambia la contrasena del usuario local (B-07)
  if (req.method === 'POST' && url.pathname === '/api/auth/password') {
    if (principal.via !== 'sesion' || principal.origen !== 'local') {
      throw badRequest('Solo los usuarios locales cambian la contraseña acá; los de Lockatus, en Lockatus.');
    }
    const { actual, nueva } = await readJsonBody(req, { max: 8 * 1024 });
    const ip = ipCliente(req);
    limiteLogin.chequear(ip, principal.username);
    try {
      await users.cambiarClave(principal.username, String(actual || ''), nueva, principal.sid);
      sesiones.servicio().olvidarUsuario(principal.username);
    } catch (e) {
      if (e.httpStatus === 401) limiteLogin.fallo(ip, principal.username);
      throw e;
    }
    return sendJson(res, 200, { ok: true, mensaje: 'Contraseña cambiada. Las otras sesiones abiertas se cerraron.' });
  }
  // Rol "lectura" (usuario o clave): solo GET/HEAD (mas una lista cerrada de POST que
  // no escriben, como la vista previa), en todas las rutas. Falla cerrado.
  assertPuedeEscribir(principal, req.method, url.pathname);

  // GET /api/auth/me  -> quien soy
  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    // funciones: que partes opcionales estan disponibles, para que la UI no muestre secciones
    // que no pueden andar (Mis Comprobantes sin Fisherboy configurado).
    const misComprobantes = await require('./services/fisherboy').configurado();
    // Analisis: solo si hay comprobantes bajados de algun CUIT que esta persona puede ver.
    const analisis = await require('./services/misComprobantes').servicio().hayComprobantes(principal).catch(() => false);
    // Sin sid ni datos internos de la sesion: solo lo que la UI necesita.
    // email (2.2.1): el que Arcanum usa en la suite. El de la ficha; si entro por Lockatus y no hay
    // ficha con email, el verificado de la sesion; null si no hay ninguno.
    let email = principal.email || null;
    if (principal.via === 'sesion' && principal.origen === 'oidc') {
      const ficha = await sesiones.servicio().usuarioLocal(principal.username).catch(() => null);
      if (ficha && ficha.email) email = ficha.email;
    }
    const usuario = { username: principal.username, role: principal.role, cuitAllow: principal.cuitAllow || null, origen: principal.origen || null, debeCambiar: !!principal.debeCambiar, via: principal.via || null, email };
    return sendJson(res, 200, { ok: true, usuario, funciones: { misComprobantes, analisis } });
  }

  // Mis Comprobantes (via Fisherboy) y la conexion con Fisherboy: ver src/rutas/misComprobantes.js
  if (await rutasMc(req, res, url, seg, principal)) return;
  // Facturas recibidas (via Factorum): ver src/rutas/factorum.js
  if (await rutasFactorum(req, res, url, seg, principal)) return;
  // Suite Escriba: apps conectadas, abrir otra app con un pase, ajustes y auditoria.
  if (await rutasSuite.privadas(req, res, url, seg, principal)) return;
  if (await rutasMono(req, res, url, seg, principal)) return;
  if (await rutasCola(req, res, url, seg, principal)) return;
  if (await rutasCaea(req, res, url, seg, principal)) return;
  if (await rutasBackups(req, res, url, seg, principal)) return;

  // --- Config del sistema ---
  // GET /api/config  -> entorno activo + version (para el "Acerca de")
  if (req.method === 'GET' && url.pathname === '/api/config') {
    return sendJson(res, 200, { ok: true, entorno: config.env, version: config.version, entornos: ['homo', 'prod'] });
  }
  // GET /api/novedades?desde=X.Y.Z  -> que cambio desde la ultima version vista (CHANGELOG)
  if (req.method === 'GET' && url.pathname === '/api/novedades') {
    const nov = require('./services/novedades');
    const vista = /^\d+\.\d+\.\d+$/.test(url.searchParams.get('desde') || '') ? url.searchParams.get('desde') : null;
    const todas = url.searchParams.get('todas') === '1';
    const versiones = todas ? nov.todas().filter((x) => nov.comparar(x.version, config.version) <= 0) : nov.desde(nov.todas(), vista, config.version);
    return sendJson(res, 200, { ok: true, version: config.version, versiones });
  }
  // POST /api/config/entorno  { entorno }  -> cambia homo/prod (admin+), persistido
  if (req.method === 'POST' && url.pathname === '/api/config/entorno') {
    requireRole(principal, 'superadmin', 'admin');
    const { entorno } = await readJsonBody(req);
    const v = config.setEnv(entorno);
    await db.query(
      "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('entorno',$1,$2,now()) ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()",
      [v, principal.username],
    );
    return sendJson(res, 200, { ok: true, entorno: v });
  }

  // GET /api/tenants  -> CUITs con certificado cargado
  if (req.method === 'GET' && url.pathname === '/api/tenants') {
    let lista = await tenants.list(config.env);
    if (scopedRequiresCuit(principal)) lista = lista.filter((t) => principal.cuitAllow.includes(t.cuit));
    return sendJson(res, 200, { ok: true, tenants: lista, env: config.env });
  }

  // --- Catalogo de servicios ---
  // GET /api/services  -> lista completa con estado de activacion por CUIT (?cuit=)
  if (req.method === 'GET' && url.pathname === '/api/services') {
    // extras: datos de Aduana que el pedido generico de cada servicio tiene que traer (Generador).
    const servicios = catalog.list();
    return sendJson(res, 200, { ok: true, env: config.env, categorias: catalog.categorias(), servicios, extras: introspect.extrasPorServicio(servicios) });
  }
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'services' && seg[2] && !seg[3]) {
    const svc = catalog.get(seg[2]);
    if (!svc) throw notFound();
    return sendJson(res, 200, { ok: true, servicio: svc });
  }
  // GET /api/services/:id/operaciones[?actualizar=1] -> introspeccion del WSDL en vivo, con los datos
  // de Aduana que el pedido generico tiene que traer (extras). actualizar=1 relee el contrato.
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'services' && seg[2] && seg[3] === 'operaciones') {
    const operaciones = await introspect.operaciones(seg[2], { fresco: q.get('actualizar') === '1' });
    return sendJson(res, 200, { ok: true, servicio: seg[2], operaciones, extras: introspect.extrasDelPedido(catalog.get(seg[2])) });
  }
  // GET /api/services/:id/verificar?cuit=  -> ¿el cert esta asociado a este WS?
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'services' && seg[2] && seg[3] === 'verificar') {
    const cuit = requireQ(q, 'cuit');
    assertCuitAllowed(principal, cuit);
    const svc = catalog.get(seg[2]);
    if (!svc) throw notFound();
    try {
      const ta = await wsaa.getAccessTicket(cuit, svc.wsaaService, config.env);
      return sendJson(res, 200, { ok: true, asociado: true, servicio: seg[2], wsaaService: svc.wsaaService, expira: ta.expirationTime });
    } catch (e) {
      return sendJson(res, 200, { ok: true, asociado: false, servicio: seg[2], wsaaService: svc.wsaaService, motivo: e.message });
    }
  }
  // Admin de catalogo: SOLO superadmin con sesion (no claves de API, ni la maestra). El catalogo
  // decide a donde viaja el Ticket de Acceso de cada CUIT (auditoria 2026-11-26, A-08).
  if (seg[0] === 'api' && seg[1] === 'services' && req.method !== 'GET') {
    requireRole(principal, 'superadmin');
    if (principal.via === 'clave' || principal.via === 'maestra') {
      throw Object.assign(new Error('El catálogo de servicios se edita desde el panel, con sesión de superadmin'), { httpStatus: 403 });
    }
    const quien = principal.username || 'superadmin';
    const avisar = (accion, id) => webhooks.emitir('catalogo_cambiado', { servicio: id, accion, usuario: quien }).catch(() => {});
    if (req.method === 'POST' && !seg[2]) {
      const def = await readJsonBody(req);
      const servicio = await catalog.upsert(def, quien);
      avisar('creado o editado', servicio && servicio.id);
      return sendJson(res, 200, { ok: true, servicio });
    }
    if (req.method === 'PUT' && seg[2]) {
      const def = await readJsonBody(req);
      def.id = seg[2];
      const servicio = await catalog.upsert(def, quien);
      avisar('editado', seg[2]);
      return sendJson(res, 200, { ok: true, servicio });
    }
    if (req.method === 'DELETE' && seg[2]) {
      const resultado = await catalog.remove(seg[2], quien);
      avisar('borrado', seg[2]);
      return sendJson(res, 200, { ok: true, resultado });
    }
    if (req.method === 'POST' && seg[2] && seg[3] === 'reset') {
      const servicio = await catalog.reset(seg[2], quien);
      avisar('restaurado', seg[2]);
      return sendJson(res, 200, { ok: true, servicio });
    }
    if (req.method === 'POST' && seg[2] && seg[3] === 'enabled') {
      const { enabled } = await readJsonBody(req);
      const servicio = await catalog.setEnabled(seg[2], enabled, quien);
      avisar(enabled ? 'habilitado' : 'deshabilitado', seg[2]);
      return sendJson(res, 200, { ok: true, servicio });
    }
  }

  // --- Passthrough generico: invocar cualquier operacion de cualquier servicio ---
  // POST /api/ws/:serviceId/:operacion   { cuit, params }
  if (req.method === 'POST' && seg[0] === 'api' && seg[1] === 'ws' && seg[2] && seg[3]) {
    // Por aca se llega a operaciones que escriben (ej. FECAESolicitar): rol de emision.
    requireRole(principal, 'superadmin', 'admin', 'operador');
    const body = await readJsonBody(req);
    if (body.cuit) assertCuitAllowed(principal, body.cuit);
    // Otro entorno que el del sistema, solo admin (B-09): cambiar de entorno exige admin.
    const entornoPedido = body.entorno && ['superadmin', 'admin'].includes(principal.role) ? body.entorno : undefined;
    // Aduana: tipo de agente, rol, aduana y lugar operativo viajan en la credencial (el motor los valida).
    const result = await engine.call(seg[2], seg[3], body.params || {}, { cuit: body.cuit, entorno: entornoPedido, ...engine.opcionesDelPedido(body) });
    return sendJson(res, 200, { ok: true, servicio: seg[2], operacion: seg[3], resultado: result });
  }

  // GET /api/wsaa/:cuit/:service  -> fuerza/inspecciona el TA (diagnostico)
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'wsaa' && seg[2] && seg[3]) {
    // Diagnostico que dispara un login a ARCA: operador o mas, y solo servicios del catalogo (M-03).
    requireRole(principal, 'superadmin', 'admin', 'operador');
    assertCuitAllowed(principal, seg[2]);
    if (!catalog.list().some((s) => s.wsaaService === seg[3])) throw badRequest(`Servicio WSAA desconocido: ${seg[3]}`);
    const ta = await wsaa.getAccessTicket(seg[2], seg[3]);
    return sendJson(res, 200, { ok: true, token: ta.token.slice(0, 12) + '…', sign: '***', expirationTime: ta.expirationTime, service: ta.service });
  }
  // DELETE /api/wsaa/:cuit/:service -> invalida el TA cacheado
  if (req.method === 'DELETE' && seg[0] === 'api' && seg[1] === 'wsaa' && seg[2] && seg[3]) {
    requireRole(principal, 'superadmin', 'admin', 'operador');
    assertCuitAllowed(principal, seg[2]);
    await tokenStore.invalidate(tenants.normalizeCuit(seg[2]), seg[3], config.env);
    return sendJson(res, 200, { ok: true, mensaje: 'Ticket de acceso invalidado' });
  }

  // --- WSFEv1 ---
  if (seg[0] === 'api' && seg[1] === 'wsfev1') {
    // GET /api/wsfev1/status  (FEDummy)
    if (req.method === 'GET' && seg[2] === 'status') {
      return sendJson(res, 200, { ok: true, ...(await wsfev1.dummy()) });
    }
    // GET /api/wsfev1/parametros/:nombre?cuit=
    if (req.method === 'GET' && seg[2] === 'parametros' && seg[3]) {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, parametro: seg[3], valores: await wsfev1.getParams(cuit, seg[3]) });
    }
    // GET /api/wsfev1/catalogos  -> unidades de medida, condiciones de venta, documentos... (fijos, sin ARCA)
    if (req.method === 'GET' && seg[2] === 'catalogos' && !seg[3]) {
      return sendJson(res, 200, { ok: true, ...require('./services/datosOperacion').catalogos() });
    }
    // GET /api/wsfev1/cotizacion?cuit=&moneda=DOL  (FEParamGetCotizacion)
    if (req.method === 'GET' && seg[2] === 'cotizacion' && !seg[3]) {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, ...(await wsfev1.cotizacion(cuit, requireQ(q, 'moneda'))) });
    }
    // GET /api/wsfev1/ultimo-autorizado?cuit=&puntoVenta=&tipoComprobante=
    if (req.method === 'GET' && seg[2] === 'ultimo-autorizado') {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      const pv = requireQ(q, 'puntoVenta');
      const tc = requireQ(q, 'tipoComprobante');
      return sendJson(res, 200, { ok: true, ...(await wsfev1.lastAuthorized(cuit, pv, tc)) });
    }
    // GET /api/wsfev1/consultar?cuit=&puntoVenta=&tipoComprobante=&numero=
    if (req.method === 'GET' && seg[2] === 'consultar') {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      const r = await wsfev1.consultar(cuit, requireQ(q, 'puntoVenta'), requireQ(q, 'tipoComprobante'), requireQ(q, 'numero'));
      return sendJson(res, 200, { ok: true, comprobante: r });
    }
    // POST /api/wsfev1/lote   (JSON {comprobantes:[...]} o CSV)  -> emision por lote
    if (req.method === 'POST' && seg[2] === 'lote') {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const ctype = req.headers['content-type'] || '';
      let invoices;
      if (ctype.includes('csv') || ctype.includes('text/plain')) {
        invoices = wsfev1.parseLoteCsv(await readTextBody(req));
      } else {
        const b = await readJsonBody(req);
        invoices = Array.isArray(b) ? b : b.comprobantes || [];
      }
      if (!invoices.length) throw badRequest('El lote no tiene comprobantes');
      for (const inv of invoices) if (inv.cuit) assertCuitAllowed(principal, inv.cuit);
      return sendJson(res, 200, { ok: true, ...(await wsfev1.authorizeBatch(invoices)) });
    }
    // POST /api/wsfev1/comprobantes/vista-previa  { cuit, ...comprobante } -> valida, NO emite
    if (req.method === 'POST' && seg[2] === 'comprobantes' && seg[3] === 'vista-previa' && !seg[4]) {
      const inv = conIdempotencia(req, await readJsonBody(req));
      if (!inv.cuit) throw badRequest('Falta "cuit" (emisor) en el body');
      assertCuitAllowed(principal, inv.cuit);
      return sendJson(res, 200, { ok: true, vistaPrevia: await vistaPrevia.vistaPrevia(inv.cuit, inv) });
    }
    // POST /api/wsfev1/comprobantes   { cuit, ...comprobante }
    // POST /api/wsfev1/sincronizar { cuit, dias? }: trae lo emitido por fuera de Arcanum.
    if (req.method === 'POST' && seg[2] === 'sincronizar' && !seg[3]) {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const b = await readJsonBody(req);
      if (!b.cuit) throw badRequest('Falta "cuit"');
      assertCuitAllowed(principal, b.cuit);
      req._cuit = tenants.normalizeCuit(b.cuit);
      const r = await require('./services/syncEmitidos').servicio().sincronizar(req._cuit, { dias: b.dias ? Number(b.dias) : undefined });
      return sendJson(res, 200, { ok: true, sincronizacion: r });
    }
    if (req.method === 'POST' && seg[2] === 'comprobantes' && !seg[3]) {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const inv = conIdempotencia(req, await readJsonBody(req));
      if (!inv.cuit) throw badRequest('Falta "cuit" (emisor) en el body');
      assertCuitAllowed(principal, inv.cuit);
      // contingencia: si ARCA no responde, el comprobante queda en la cola (202) y sale solo.
      const contingencia = inv.contingencia === true || req.headers['x-arcanum-contingencia'] === '1';
      delete inv.contingencia;
      const r = await emitirOEncolar(inv.cuit, inv, { contingencia, usuario: principal.username, origen: req._claveId ? 'api' : 'ui' });
      return sendJson(res, r.status, r.body);
    }
  }

  // --- WSFEXv1 (Factura E de exportacion) ---
  if (seg[0] === 'api' && seg[1] === 'wsfex') {
    if (req.method === 'GET' && seg[2] === 'status') return sendJson(res, 200, { ok: true, ...(await wsfex.dummy()) });
    if (req.method === 'GET' && seg[2] === 'ultimo-autorizado') {
      const cuit = requireQ(q, 'cuit'); assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, ...(await wsfex.lastAuthorized(cuit, requireQ(q, 'puntoVenta'))) });
    }
    if (req.method === 'GET' && seg[2] === 'ultimo-id') {
      const cuit = requireQ(q, 'cuit'); assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, ultimoId: await wsfex.lastId(cuit) });
    }
    if (req.method === 'GET' && seg[2] === 'consultar') {
      const cuit = requireQ(q, 'cuit'); assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, comprobante: await wsfex.consultar(cuit, requireQ(q, 'puntoVenta'), requireQ(q, 'numero')) });
    }
    if (req.method === 'POST' && seg[2] === 'comprobantes') {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const inv = conIdempotencia(req, await readJsonBody(req));
      if (!inv.cuit) throw badRequest('Falta "cuit" (emisor) en el body');
      assertCuitAllowed(principal, inv.cuit);
      const result = await wsfex.authorize(inv.cuit, inv);
      return sendJson(res, result.aprobado ? 200 : 422, { ok: result.aprobado, comprobante: result });
    }
  }

  // --- WSMTXCA (Factura con detalle: IVA por item) ---
  if (seg[0] === 'api' && seg[1] === 'wsmtxca') {
    if (req.method === 'GET' && seg[2] === 'status') return sendJson(res, 200, { ok: true, ...(await wsmtxca.dummy()) });
    if (req.method === 'GET' && seg[2] === 'ultimo-autorizado') {
      const cuit = requireQ(q, 'cuit'); assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, ...(await wsmtxca.lastAuthorized(cuit, requireQ(q, 'puntoVenta'), requireQ(q, 'tipoComprobante'))) });
    }
    if (req.method === 'GET' && seg[2] === 'alicuotas') {
      const cuit = requireQ(q, 'cuit'); assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, alicuotas: await wsmtxca.alicuotasIVA(cuit) });
    }
    if (req.method === 'GET' && seg[2] === 'consultar') {
      const cuit = requireQ(q, 'cuit'); assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, comprobante: await wsmtxca.consultar(cuit, requireQ(q, 'puntoVenta'), requireQ(q, 'tipoComprobante'), requireQ(q, 'numero')) });
    }
    if (req.method === 'POST' && seg[2] === 'comprobantes') {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const inv = conIdempotencia(req, await readJsonBody(req));
      if (!inv.cuit) throw badRequest('Falta "cuit" (emisor) en el body');
      assertCuitAllowed(principal, inv.cuit);
      const result = await wsmtxca.authorize(inv.cuit, inv);
      return sendJson(res, result.aprobado ? 200 : 422, { ok: result.aprobado, comprobante: result });
    }
  }

  // --- Clientes (alta + ciclo de vida del certificado) ---
  if (seg[0] === 'api' && seg[1] === 'tenants' && seg.length > 1) {
    // Operaciones sensibles: nunca rol lectura; ademas scope por CUIT.
    if (req.method !== 'GET' || seg[3]) requireRole(principal, 'superadmin', 'admin', 'operador');
    if (seg[2]) assertCuitAllowed(principal, seg[2]);
    // POST /api/tenants  { cuit, nombre } -> genera CSR
    if (req.method === 'POST' && !seg[2]) {
      const { cuit, nombre } = await readJsonBody(req);
      assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, ...(await onboarding.crearCliente(cuit, nombre)) });
    }
    // GET/PUT /api/tenants/:cuit/emisor  -> datos fiscales del emisor (encabezado del PDF)
    if (seg[2] && seg[3] === 'emisor') {
      // POST /api/tenants/:cuit/emisor/completar -> trae de ARCA (padron) lo que falte, sin pisar lo cargado
      if (req.method === 'POST' && seg[4] === 'completar' && !seg[5]) {
        return sendJson(res, 200, { ok: true, ...(await datosImpresion.completarEmisor(seg[2], { forzar: true })) });
      }
      if (seg[4]) throw notFound();
      if (req.method === 'GET') {
        const emisor = await emisores.get(seg[2]);
        return sendJson(res, 200, { ok: true, emisor, faltan: datosImpresion.faltantesEmisor(emisor) });
      }
      if (req.method === 'PUT') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, emisor: await emisores.set(seg[2], body) });
      }
    }
    // GET /api/tenants/:cuit/csr  -> recupera el CSR generado
    if (req.method === 'GET' && seg[2] && seg[3] === 'csr') {
      const csr = await onboarding.getCsr(seg[2]);
      res.writeHead(200, { 'Content-Type': 'application/x-pem-file', 'Content-Disposition': `attachment; filename="${seg[2]}.csr"` });
      return res.end(csr);
    }
    // POST /api/tenants/:cuit/certificate  { certPem } -> pega el .crt de ARCA
    if (req.method === 'POST' && seg[2] && seg[3] === 'certificate') {
      const { certPem } = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, ...(await onboarding.cargarCertificado(seg[2], certPem)) });
    }
    // POST /api/tenants/:cuit/importar  { nombre, keyPem, certPem } -> importa un par existente
    if (req.method === 'POST' && seg[2] && seg[3] === 'importar') {
      const { nombre, keyPem, certPem } = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, ...(await onboarding.importarPar(seg[2], nombre, keyPem, certPem)) });
    }
    // DELETE /api/tenants/:cuit
    if (req.method === 'DELETE' && seg[2]) {
      return sendJson(res, 200, { ok: true, ...(await onboarding.eliminarCliente(seg[2])) });
    }
  }

  // --- Metricas ---
  if (req.method === 'GET' && url.pathname === '/api/metrics') {
    // Con alcance por CUIT, los numeros son solo de esos CUITs (B-08).
    const cuits = scopedRequiresCuit(principal) ? principal.cuitAllow : null;
    return sendJson(res, 200, { ok: true, metricas: await metrics.resumen({ cuits }) });
  }

  // --- Comprobantes emitidos ---
  if (seg[0] === 'api' && seg[1] === 'comprobantes') {
    // Usuarios con scope por CUIT deben especificar un cuit autorizado.
    if (scopedRequiresCuit(principal) && (req.method === 'GET' && (!seg[2] || seg[2] === 'export.csv'))) {
      if (!q.get('cuit')) throw badRequest('Debes indicar un CUIT autorizado en ?cuit=');
      assertCuitAllowed(principal, q.get('cuit'));
    }
    // GET /api/comprobantes?cuit=&desde=&hasta=
    if (req.method === 'GET' && !seg[2]) {
      if (q.get('cuit')) assertCuitAllowed(principal, q.get('cuit'));
      const rows = await comprobantes.list({ cuit: q.get('cuit'), desde: q.get('desde'), hasta: q.get('hasta'), limit: q.get('limit') });
      return sendJson(res, 200, { ok: true, comprobantes: rows });
    }
    // GET /api/comprobantes/export.csv?...
    if (req.method === 'GET' && seg[2] === 'export.csv') {
      if (q.get('cuit')) assertCuitAllowed(principal, q.get('cuit'));
      const csv = await comprobantes.exportCsv({ cuit: q.get('cuit'), desde: q.get('desde'), hasta: q.get('hasta') });
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="comprobantes.csv"' });
      return res.end(csv);
    }
    // POST /api/comprobantes/importar  { cuit, qr }  -> importa un comprobante ajeno
    if (req.method === 'POST' && seg[2] === 'importar') {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const body = await readJsonBody(req);
      if (!body.cuit) throw badRequest('Falta "cuit" (el CUIT con certificado, que constata)');
      assertCuitAllowed(principal, body.cuit);
      const r = await importar.importar(body.cuit, body);
      return sendJson(res, 200, { ok: true, comprobante: r });
    }
    // GET /api/comprobantes/:cuit/:pv/:tipo/:nro/pdf
    if (req.method === 'GET' && seg[2] && seg[3] && seg[4] && seg[5] && seg[6] === 'pdf') {
      assertCuitAllowed(principal, seg[2]);
      const cmp = await comprobantes.get(seg[2], seg[3], seg[4], seg[5]);
      if (!cmp) throw notFound();
      // Un importado es de un tercero: Arcanum no arma su PDF (saldria con este CUIT como emisor). M-09.
      if (cmp.origen === 'importado') {
        throw Object.assign(new Error('Es un comprobante importado de un tercero: su PDF lo tiene quien lo emitió.'), { httpStatus: 409 });
      }
      // Multi-emisor: el encabezado legal sale de los datos fiscales de ESE CUIT.
      // Modelo y nombre: los del pedido (?modelo, ?nombre, ?copias), si no los elegidos al facturar,
      // si no el modelo de ARCA y su nombre (CUIT_TIPO_PV_NUMERO.pdf).
      const elegido = pdf.preferencias({ ...(cmp.raw && cmp.raw.pdf), ...(q.get('modelo') ? { modelo: q.get('modelo') } : {}), ...(q.get('nombre') ? { nombreArchivo: q.get('nombre') } : {}) });
      // Lo que falte y ARCA expone (padron) se completa y se guarda; si el padron no contesta, sale igual.
      const { emisor } = await datosImpresion.completarEmisor(cmp.cuit).catch(() => ({ emisor: null }));
      const raw = cmp.raw || {};
      const extra = await datosImpresion.completarReceptor(cmp.cuit, { tipoDocReceptor: cmp.doc_tipo, nroDocReceptor: cmp.doc_nro, receptorNombre: raw.receptorNombre || raw.razonSocialReceptor, receptorDomicilio: raw.receptorDomicilio });
      if (Object.keys(extra).length) {
        cmp.raw = { ...raw, ...extra };
        await comprobantes.completarRaw(cmp.id, extra).catch(() => {});
      }
      const buf = await pdf.generar(cmp, emisor || await emisores.get(cmp.cuit), { modelo: elegido.modelo, copias: q.get('copias') || 3 });
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': pdf.contentDisposition(pdf.nombreArchivo(cmp, elegido.nombreArchivo)) });
      return res.end(buf);
    }
  }

  // --- Usuarios (superadmin) ---
  if (seg[0] === 'api' && seg[1] === 'usuarios') {
    if (req.method === 'GET' && !seg[2]) {
      requireRole(principal, 'superadmin', 'admin');
      return sendJson(res, 200, { ok: true, usuarios: await users.listar() });
    }
    if (req.method === 'POST' && !seg[2]) {
      requireRole(principal, 'superadmin');
      return sendJson(res, 200, { ok: true, usuario: await users.crear(await readJsonBody(req)) });
    }
    // PATCH /api/usuarios/:username  { email?, nombre?, role?, activo? }. Desactivar a alguien corta
    // sus sesiones al instante (tambien las abiertas con un pase de la suite).
    if (req.method === 'PATCH' && seg[2] && !seg[3]) {
      requireRole(principal, 'superadmin');
      const quien = decodeURIComponent(seg[2]);
      const usuario = await users.actualizar(quien, await readJsonBody(req, { max: 8 * 1024 }), principal.username);
      sesiones.servicio().olvidarUsuario(quien);
      return sendJson(res, 200, { ok: true, usuario });
    }
    // DELETE /api/usuarios/:username -> baja (B-07). No a uno mismo ni al ultimo superadmin.
    if (req.method === 'DELETE' && seg[2] && !seg[3]) {
      requireRole(principal, 'superadmin');
      await users.borrar(decodeURIComponent(seg[2]), principal.username);
      sesiones.servicio().olvidarUsuario(decodeURIComponent(seg[2]));
      return sendJson(res, 200, { ok: true, borrado: decodeURIComponent(seg[2]) });
    }
  }

  // --- Claves de API con rol (integraciones: n8n, SecretarIA) ---
  if (seg[0] === 'api' && seg[1] === 'claves') {
    requireRole(principal, 'superadmin', 'admin');
    // Una clave de API no administra claves (evita que una clave filtrada se multiplique).
    if (principal.via === 'clave') throw Object.assign(new Error('Las claves se administran desde la UI o con la clave maestra.'), { httpStatus: 403 });
    // GET /api/claves
    if (req.method === 'GET' && !seg[2]) return sendJson(res, 200, { ok: true, claves: await apikeys.listar(), roles: apikeys.ROLES, rolesTope: apikeys.ROLES_TOPE });
    // POST /api/claves  { nombre, rol, cuits? }  -> devuelve la clave en claro UNA vez
    if (req.method === 'POST' && !seg[2]) {
      const body = await readJsonBody(req);
      if (body.rol === 'admin' && principal.role !== 'superadmin' && principal.via !== 'maestra') {
        throw Object.assign(new Error('Solo un superadmin crea claves con rol admin'), { httpStatus: 403 });
      }
      if (body.suite === true) assertPuedeTopeSuite(principal, body.suiteRolTope);
      return sendJson(res, 200, { ok: true, clave: await apikeys.crear(body, principal.username) });
    }
    // POST /api/claves/:id/rotar  { graciaDias? } -> clave nueva; la anterior vence en N dias
    if (req.method === 'POST' && seg[2] && seg[3] === 'rotar' && !seg[4]) {
      const { rows } = await db.query('SELECT role, suite, suite_rol_tope FROM api_keys WHERE id = $1', [parseInt(seg[2], 10) || 0]);
      if (rows[0] && rows[0].role === 'admin' && principal.role !== 'superadmin' && principal.via !== 'maestra') {
        throw Object.assign(new Error('Solo un superadmin rota claves con rol admin'), { httpStatus: 403 });
      }
      if (rows[0] && rows[0].suite) assertPuedeTopeSuite(principal, rows[0].suite_rol_tope);
      const body = await readJsonBody(req).catch(() => ({}));
      return sendJson(res, 200, { ok: true, clave: await apikeys.rotar(seg[2], body, principal.username) });
    }
    // PATCH /api/claves/:id/suite  { suite, suiteRolTope? }  -> puede abrir sesiones de la suite
    if (req.method === 'PATCH' && seg[2] && seg[3] === 'suite' && !seg[4]) {
      const body = await readJsonBody(req);
      const { rows } = await db.query('SELECT suite, suite_rol_tope FROM api_keys WHERE id = $1', [parseInt(seg[2], 10) || 0]);
      // Tocar una clave que ya topea en admin o superadmin, o ponerle ese tope, es de superadmin.
      if (rows[0] && rows[0].suite) assertPuedeTopeSuite(principal, rows[0].suite_rol_tope);
      if (body.suite === true) assertPuedeTopeSuite(principal, body.suiteRolTope === undefined && rows[0] ? rows[0].suite_rol_tope : body.suiteRolTope);
      return sendJson(res, 200, { ok: true, clave: await apikeys.configurarSuite(seg[2], body) });
    }
    // GET /api/claves/:id/uso?dias=30
    if (req.method === 'GET' && seg[2] && seg[3] === 'uso' && !seg[4]) {
      return sendJson(res, 200, { ok: true, uso: await apikeys.uso(seg[2], q.get('dias')) });
    }
    // DELETE /api/claves/:id  -> la da de baja (deja de funcionar al instante)
    if (req.method === 'DELETE' && seg[2] && !seg[3]) return sendJson(res, 200, { ok: true, ...(await apikeys.darDeBaja(seg[2])) });
  }

  // --- Webhooks (configuracion del sistema: solo admin/superadmin) ---
  if (seg[0] === 'api' && seg[1] === 'webhooks') {
    requireRole(principal, 'superadmin', 'admin');
    if (req.method === 'GET' && !seg[2]) return sendJson(res, 200, { ok: true, webhooks: await webhooks.listar(), eventos: webhooks.EVENTOS });
    if (req.method === 'POST' && !seg[2]) return sendJson(res, 200, { ok: true, webhook: await webhooks.crear(await readJsonBody(req)) });
    // POST /api/webhooks/:id/probar -> manda un evento "prueba" y devuelve la respuesta del destino
    if (req.method === 'POST' && seg[2] && seg[3] === 'probar') return sendJson(res, 200, { ok: true, prueba: await webhooks.probar(seg[2]) });
    if (req.method === 'DELETE' && seg[2] && !seg[3]) return sendJson(res, 200, { ok: true, ...(await webhooks.eliminar(seg[2])) });
  }

  // --- Facturador masivo (lotes con seguimiento y aging) ---
  if (seg[0] === 'api' && seg[1] === 'lotes') {
    // GET /api/lotes/plantilla.csv -> plantilla para completar en Excel (antes del scoping: no es un lote)
    if (req.method === 'GET' && seg[2] === 'plantilla.csv' && !seg[3]) {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="plantilla-lote.csv"' });
      return res.end(lotes.plantillaCsv());
    }
    // Scoping por CUIT: en TODA ruta con :id, se resuelve el CUIT dueño del lote y se
    // valida contra el principal (cierra el IDOR multi-tenant, igual que /api/comprobantes).
    if (seg[2]) assertCuitAllowed(principal, await lotes.cuitDe(seg[2]));
    // GET /api/lotes?cuit=   -> lista con resumen de aging
    if (req.method === 'GET' && !seg[2]) {
      const cuit = q.get('cuit');
      if (scopedRequiresCuit(principal) && !cuit) throw badRequest('Indicá un CUIT autorizado en ?cuit=');
      if (cuit) assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, lotes: await lotes.listar(cuit) });
    }
    // POST /api/lotes   { cuit, nombre, perfil, items|csv }
    if (req.method === 'POST' && !seg[2]) {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const body = await readJsonBody(req);
      if (!body.cuit) throw badRequest('Falta "cuit" (emisor del lote)');
      assertCuitAllowed(principal, body.cuit);
      return sendJson(res, 200, { ok: true, lote: await lotes.crear(body.cuit, body) });
    }
    // GET /api/lotes/:id            -> detalle con items + aging
    if (req.method === 'GET' && seg[2] && !seg[3]) return sendJson(res, 200, { ok: true, lote: await lotes.detalle(seg[2]) });
    // GET /api/lotes/:id/export.csv
    if (req.method === 'GET' && seg[2] && seg[3] === 'export.csv') {
      const csv = await lotes.exportCsv(seg[2]);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="lote-${seg[2]}.csv"` });
      return res.end(csv);
    }
    // POST /api/lotes/:id/emitir            -> emite todos los pendientes
    if (req.method === 'POST' && seg[2] && seg[3] === 'emitir' && !seg[4]) {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      return sendJson(res, 200, { ok: true, ...(await lotes.emitirLote(seg[2], await readJsonBody(req).catch(() => ({}))))});
    }
    // POST /api/lotes/:id/items/:itemId/(emitir|recibido|solicitar)
    if (req.method === 'POST' && seg[2] && seg[3] === 'items' && seg[4] && seg[5]) {
      requireRole(principal, 'superadmin', 'admin', 'operador');
      const body = await readJsonBody(req).catch(() => ({}));
      if (seg[5] === 'emitir') return sendJson(res, 200, { ok: true, item: await lotes.emitirItem(seg[2], seg[4], body) });
      if (seg[5] === 'recibido') return sendJson(res, 200, { ok: true, item: await lotes.marcarRecibido(seg[2], seg[4], body) });
      if (seg[5] === 'solicitar') return sendJson(res, 200, { ok: true, item: await lotes.solicitarItem(seg[2], seg[4]) });
    }
  }

  // --- e-Ventanilla (Ventanilla Electronica) ---
  if (seg[0] === 'api' && seg[1] === 'eventanilla') {
    // GET /api/eventanilla/status  -> health (dummy)
    if (req.method === 'GET' && seg[2] === 'status') {
      return sendJson(res, 200, { ok: true, ...(await eventanilla.dummy()) });
    }
    // GET /api/eventanilla/comunicaciones?cuit=&desde=&hasta=&pagina=&porPagina=
    if (req.method === 'GET' && seg[2] === 'comunicaciones') {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      const r = await eventanilla.consultarComunicaciones(cuit, {
        desde: q.get('desde'), hasta: q.get('hasta'), pagina: q.get('pagina'), porPagina: q.get('porPagina'),
      });
      return sendJson(res, 200, { ok: true, ...r });
    }
    // GET /api/eventanilla/comunicacion/:id?cuit=        -> cuerpo del mensaje
    // Leer una comunicacion (o sus adjuntos) la marca como leida en ARCA: es una escritura, rol
    // operador o mas (P-01). Listarlas sigue abierto a lectura.
    if (req.method === 'GET' && seg[2] === 'comunicacion' && seg[3]) requireRole(principal, 'superadmin', 'admin', 'operador');
    if (req.method === 'GET' && seg[2] === 'comunicacion' && seg[3] && !seg[4]) {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      return sendJson(res, 200, { ok: true, ...(await eventanilla.consumirComunicacion(cuit, seg[3])) });
    }
    // GET /api/eventanilla/comunicacion/:id/adjuntos?cuit=  -> metadata de los PDF
    if (req.method === 'GET' && seg[2] === 'comunicacion' && seg[3] && seg[4] === 'adjuntos') {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      const att = await eventanilla.obtenerAdjuntos(cuit, seg[3]);
      return sendJson(res, 200, { ok: true, total: att.length, adjuntos: att.map((a, i) => ({ n: i, filename: a.filename, type: a.type, bytes: a.data.length })) });
    }
    // GET /api/eventanilla/comunicacion/:id/adjunto?cuit=&n=0  -> descarga el PDF
    if (req.method === 'GET' && seg[2] === 'comunicacion' && seg[3] && seg[4] === 'adjunto') {
      const cuit = requireQ(q, 'cuit');
      assertCuitAllowed(principal, cuit);
      const att = await eventanilla.obtenerAdjuntos(cuit, seg[3]);
      if (!att.length) throw notFound();
      const a = att[parseInt(q.get('n') || '0', 10)] || att[0];
      res.writeHead(200, { 'Content-Type': a.type || 'application/pdf', 'Content-Disposition': `attachment; filename="${a.filename}"`, 'Content-Length': a.data.length });
      return res.end(a.data);
    }
  }

  // --- Padron / Constancia ---
  // GET /api/padron/:alcance/:cuitConsulta?cuit=   (alcance: a13 | a5)
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'padron' && seg[2] && seg[3]) {
    const cuitRepre = requireQ(q, 'cuit');
    assertCuitAllowed(principal, cuitRepre);
    req._cuitConsultado = tenants.normalizeCuit(seg[3]);
    // ?fresco=1 ignora el cache del padron (por defecto se reusa la respuesta de la ultima hora).
    const { datos, cache } = await padron.consultarPersonaConMeta(seg[2], cuitRepre, seg[3], { fresco: q.get('fresco') === '1' });
    return sendJson(res, 200, { ok: true, alcance: seg[2], cuit: seg[3], datos, cache });
  }

  // --- WSAPOC (base de apocrifos) ---
  // GET /api/apoc/:cuitConsulta?cuit=   (cuit = representada / titular del certificado)
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'apoc' && seg[2]) {
    const cuitRepre = requireQ(q, 'cuit');
    assertCuitAllowed(principal, cuitRepre);
    req._cuitConsultado = tenants.normalizeCuit(seg[2]);
    const datos = await apoc.consultar(cuitRepre, seg[2]);
    return sendJson(res, 200, { ok: true, ...datos });
  }

  // --- Vista consolidada (padron A5 + APOC) con semaforo de riesgo fiscal ---
  // GET /api/contribuyente/:cuitConsulta?cuit=<representada>
  if (req.method === 'GET' && seg[0] === 'api' && seg[1] === 'contribuyente' && seg[2]) {
    const cuitRepre = requireQ(q, 'cuit');
    assertCuitAllowed(principal, cuitRepre);
    req._cuitConsultado = tenants.normalizeCuit(seg[2]);
    let emisorCondicion = '';
    try { emisorCondicion = (await emisores.get(cuitRepre)).condicionIva || ''; } catch { /* sin datos del emisor */ }
    const datos = await contribuyente.consolidar(cuitRepre, seg[2], { emisorCondicion, fresco: q.get('fresco') === '1' });
    return sendJson(res, 200, { ok: true, ...datos });
  }

  throw notFound();
}

// Clave de idempotencia: campo idempotencyKey del body o cabecera estandar Idempotency-Key.
// Si se reintenta el mismo pedido, se devuelve el comprobante ya emitido en vez de otro.
function conIdempotencia(req, inv) {
  const h = req.headers['idempotency-key'];
  if (!inv.idempotencyKey && h) inv.idempotencyKey = String(h).trim().slice(0, 200);
  return inv;
}

function requireQ(q, name) {
  const v = q.get(name);
  if (!v) throw badRequest(`Falta el parámetro de query "${name}"`);
  return v;
}
function badRequest(msg) {
  return Object.assign(new Error(msg), { httpStatus: 400 });
}
function oidcRedirect(req, url) {
  if (oidc.CFG.redirectUri) return oidc.CFG.redirectUri;
  const proto = req.headers['x-forwarded-proto'] || (config.isProd ? 'https' : 'http');
  return `${proto}://${req.headers.host || url.host}/api/auth/oidc/callback`;
}

function serveOpenapi(res) {
  const p = path.join(__dirname, '..', 'openapi.yaml');
  try {
    const yaml = fs.readFileSync(p, 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/yaml; charset=utf-8' });
    res.end(yaml);
  } catch {
    sendError(res, Object.assign(new Error('openapi.yaml no encontrado'), { httpStatus: 404 }));
  }
}

function serveDashboard(res) {
  const p = path.join(__dirname, '..', 'public', 'index.html');
  try {
    const html = conVersionEnEstaticos(fs.readFileSync(p, 'utf8'), config.version);
    // El HTML lleva todo el JS/CSS inline: nunca servir una version cacheada vieja
    // (evita quedar con un bundle stale tras un update -> UI rara/lenta).
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate', 'Content-Security-Policy': CSP_PANEL });
    res.end(html);
  } catch {
    sendError(res, Object.assign(new Error('UI no encontrada'), { httpStatus: 404 }));
  }
}

const STATIC_TYPES = { '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
function serveStatic(res, pathname) {
  // Sirve solo desde public/, sin permitir traversal (la ruta ya viene de un allowlist
  // de prefijos en route(); igual normalizamos y verificamos que quede dentro de public/).
  const root = path.join(__dirname, '..', 'public');
  const target = path.normalize(path.join(root, pathname));
  if (target !== root && !target.startsWith(root + path.sep)) {
    return sendError(res, Object.assign(new Error('no encontrado'), { httpStatus: 404 }));
  }
  try {
    const buf = fs.readFileSync(target);
    const type = STATIC_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
    res.end(buf);
  } catch {
    sendError(res, Object.assign(new Error('no encontrado'), { httpStatus: 404 }));
  }
}

function serveDocsPage(res) {
  // Documentacion interactiva con Redoc (CDN). Solo la pagina de docs usa CDN;
  // la API en si no depende de nada externo.
  const html =
    '<!doctype html><html lang="es"><head><meta charset="utf-8">' +
    '<title>Arcanum — API ARCA</title>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '</head><body style="margin:0">' +
    '<redoc spec-url="/openapi.yaml"></redoc>' +
    // Version fija con SRI: "latest" paso a Redoc 3 (modulo ES) y dejo la pagina en blanco, y una
    // version movil permite que el CDN cambie el script que corre en este origen.
    '<script src="https://cdn.redoc.ly/redoc/v2.5.0/bundles/redoc.standalone.js" ' +
    'integrity="sha384-4vOjrBu7SuDWXcAw1qFznVLA/sKL+0l4nn+J1HY8w7cpa6twQEYuh4b0Cwuo7CyX" crossorigin="anonymous"></script>' +
    '</body></html>';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP_DOCS });
  res.end(html);
}

// Auditoria de pedidos. Nunca se registran cabeceras (ni la clave), ni bodies.
function logRequest(req, res, url, startedAt) {
  // Fila acotada (ruta truncada, CUIT validado, sin anonimos rechazados): ver lib/auditoria.js (M-12).
  guardarFila(db, filaAuditoria(req, res, url, Date.now() - startedAt));
  // Uso anomalo de una clave (barrido de CUITs, muchos rechazos): aviso por webhook/email.
  if (req._claveId) {
    for (const a of detector.registrar({ id: req._claveId, nombre: req._claveNombre, status: res.statusCode, cuitConsultado: req._cuitConsultado })) {
      console.warn(`[arcanum] uso anomalo de ${a.clave}: ${a.detalle}`);
      webhooks.emitir('clave_anomala', a).catch(() => {});
    }
  }
}

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    cabecerasComunes(req, res); // M-08
    res.on('finish', () => logRequest(req, res, url, startedAt));
    await route(req, res, url);
  } catch (err) {
    sendError(res, err);
  }
});

// Timeouts y tope de conexiones propios (B-10): los de Node dejan 300 s para mandar un cuerpo y no
// limitan conexiones. 120 s alcanza para subir un lote de facturas a Factorum.
server.headersTimeout = 30_000;
server.requestTimeout = parseInt(process.env.ARCANUM_REQUEST_TIMEOUT_MS || '120000', 10);
server.maxConnections = parseInt(process.env.ARCANUM_MAX_CONEXIONES || '1000', 10);

async function start() {
  // Lo primero que se ve en los registros al levantar: version y que cambia (CHANGELOG).
  const nov = require('./services/novedades');
  for (const l of nov.cartelArranque(config.version, nov.todas())) console.log(`[arcanum] ${l}`);
  apiKeyMaestra();
  fs.mkdirSync(config.dataDir, { recursive: true });
  console.log('[arcanum] conectando a Postgres...');
  await db.waitForDb();
  await db.migrate();
  await catalog.init();
  console.log(`[arcanum] catálogo: ${catalog.list().length} servicios cargados`);
  // Entorno persistido (si el admin lo cambio desde la UI) pisa al del env var.
  try {
    const { rows } = await db.query("SELECT value FROM settings WHERE key = 'entorno'");
    if (rows[0] && rows[0].value) config.setEnv(rows[0].value);
  } catch { /* primera vez: aun no existe */ }
  const secretos = require('./auth/secretosIniciales');
  const seeded = await users.seedAdmin({
    guardarClave: (pass) => secretos.guardarSecreto(config.dataDir, secretos.ARCHIVO_CLAVE_ADMIN, pass),
  });
  if (seeded && seeded.generated && seeded.creado) {
    // La contrasena NUNCA va al log: queda en un archivo 0600 del volumen.
    console.log(`\n[arcanum] Usuario superadmin creado: ${seeded.username} (contraseña generada, no se muestra en el log)`);
    console.log(`[arcanum]   Leela desde la consola del servicio: cat ${seeded.ruta}`);
    console.log('[arcanum]   Cambiala después de entrar y borrá ese archivo. (definí ARCANUM_ADMIN_PASS para fijarla)\n');
  } else if (seeded && seeded.generated) {
    console.error(`[arcanum] No se creó el superadmin: no se pudo guardar la contraseña generada (${seeded.error}).`);
    console.error('[arcanum]   Definí ARCANUM_ADMIN_PASS y reiniciá: el superadmin se crea con esa contraseña.');
  }
  try {
    const n = await require('./services/colaEmision').servicio().reencolarProcesando();
    if (n) console.log(`[arcanum] ${n} comprobante(s) de la cola vuelven a pendiente tras el reinicio`);
  } catch (e) { console.error('[arcanum] cola de emisión:', e.message); }
  try {
    const n = await require('./services/misComprobantes').servicio().marcarHuerfanas();
    if (n) console.log(`[arcanum] ${n} corrida(s) de Mis Comprobantes interrumpidas por el reinicio`);
  } catch (e) { console.error('[arcanum] mis comprobantes:', e.message); }
  daemon.start();
  server.listen(config.port, () => {
    console.log(`[arcanum] v${config.version} escuchando en :${config.port} (entorno ARCA: ${config.env})`);
    console.log(`[arcanum] Docs: http://localhost:${config.port}/docs`);
  });
}

if (require.main === module) {
  // Red de contencion (M-02): una promesa rechazada sin manejar se registra, no tira el gateway
  // (con emisiones en vuelo). Una excepcion sincronica no atrapada si termina el proceso: el
  // estado puede haber quedado inconsistente y el orquestador lo reinicia.
  process.on('unhandledRejection', (e) => console.error('[arcanum] promesa rechazada sin manejar:', (e && e.stack) || e));
  start().catch((e) => {
    console.error('[arcanum] falló el arranque:', e.message);
    process.exit(1);
  });
}

module.exports = { server, start };
