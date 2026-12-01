'use strict';

// Generador de código: el servicio del explorador y el del "Endpoint" van juntos. Al cambiar uno,
// las operaciones se releen solas (nunca queda la lista del servicio anterior) y la ruta, el cuerpo
// y los bloques de código pasan al servicio nuevo.
//
// Carga el script real de public/index.html en un contexto aislado con un DOM mínimo y un fetch
// que contesta lo que contestaría la API.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function elemento() {
  const datos = { innerHTML: '', textContent: '', value: '', className: '', hidden: false };
  const nulo = function () {};
  const proxy = new Proxy(nulo, {
    get(_t, k) {
      if (k in datos) return datos[k];
      if (k === 'then' || typeof k === 'symbol') return undefined;
      return proxy;
    },
    set(_t, k, v) { datos[k] = v; return true; },
    apply() { return proxy; },
  });
  return proxy;
}

const SERVICIOS = [
  { id: 'wsfev1', nombre: 'Factura Electrónica (WSFEv1)', categoria: 'facturacion', dummyOp: 'FEDummy' },
  { id: 'wsfexv1', nombre: 'Factura de Exportación (WSFEXv1)', categoria: 'facturacion', dummyOp: 'FEXDummy' },
  { id: 'wsfecred', nombre: 'Factura de Crédito MiPyME (WSFECRED)', categoria: 'facturacion' },
  { id: 'wscpe', nombre: 'Carta de Porte Electrónica (WSCPE)', categoria: 'agro', dummyOp: 'dummy' },
  { id: 'wgestiendaslibres', nombre: 'Tiendas libres', categoria: 'aduana', dummyOp: 'Dummy' },
  { id: 'wsctg', nombre: 'CTG', categoria: 'agro', baja: { desde: '2021-11-01', reemplazo: 'wscpe', motivo: 'Lo reemplazó WSCPE.' } },
  { id: 'eventanilla', nombre: 'e-Ventanilla', categoria: 'otros' },
];

const OPS = {
  wsfev1: { operaciones: [{ nombre: 'FECAESolicitar', parametros: [{ nombre: 'FeCAEReq' }] }, { nombre: 'FEDummy', parametros: [], prueba: true }], extras: [] },
  wsfexv1: { operaciones: [{ nombre: 'FEXAuthorize', parametros: [{ nombre: 'Cmp' }] }, { nombre: 'FEXDummy', parametros: [], prueba: true }], extras: [] },
  wsfecred: { operaciones: [{ nombre: 'aceptarFECred', parametros: [{ nombre: 'idCtaCte' }] }, { nombre: 'consultarComprobantes', parametros: [] }], extras: [] },
  wscpe: { operaciones: [{ nombre: 'consultarUltNroOrden', parametros: [{ nombre: 'solicitud' }] }, { nombre: 'dummy', parametros: [], prueba: true }], extras: [] },
  wgestiendaslibres: {
    operaciones: [
      { nombre: 'Dummy', parametros: [], prueba: true },
      { nombre: 'IngresarMercaderia', parametros: [{ nombre: 'argIngresarMercaderiaParams' }] },
      { nombre: 'Subir', parametros: [{ nombre: 'archivo' }], noSoportada: 'va como adjunto <MTOM>' },
    ],
    extras: [{ campo: 'tipoAgente', porDefecto: null }, { campo: 'rol', porDefecto: 'TILI' }],
  },
};

/**
 * Carga la UI. `responder(url)` devuelve el cuerpo JSON, { status, json } para un error, o una
 * promesa (para controlar el orden de llegada). Sin respuesta definida queda pendiente.
 */
function cargarUi(responder) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const principal = scripts.sort((a, b) => b.length - a.length)[0];
  const elementos = new Map();
  const el = (sel) => { if (!elementos.has(sel)) elementos.set(sel, elemento()); return elementos.get(sel); };
  const pedidos = [];
  const pendiente = new Promise(() => {});
  const fetch = async (url) => {
    pedidos.push(String(url));
    let r = responder(String(url));
    if (r === undefined) return pendiente;
    r = await r;
    const status = r && r.status ? r.status : 200;
    const json = r && r.status ? r.json : r;
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => json };
  };
  const contexto = {
    document: { querySelector: el, getElementById: (id) => el('#' + id), querySelectorAll: () => [], addEventListener() {}, createElement: () => elemento(), documentElement: elemento(), body: elemento() },
    fetch, console,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { hash: '', href: 'http://localhost/', origin: 'http://localhost', pathname: '/', reload() {} },
    navigator: { clipboard: { writeText() {} } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    addEventListener() {}, confirm: () => false, alert() {}, history: { replaceState() {} },
    URL, URLSearchParams, Date, JSON, Math, Intl, Promise, Number, String, Array, Object, Error, Map, Set,
    encodeURIComponent,
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  vm.createContext(contexto);
  vm.runInContext(principal, contexto, { filename: 'public/index.html (script)' });
  return { ui: contexto, $: el, pedidos };
}

const apiNormal = (url) => {
  if (url === '/api/services') return { ok: true, servicios: SERVICIOS, extras: { wgestiendaslibres: OPS.wgestiendaslibres.extras } };
  const m = url.match(/^\/api\/services\/([^/?]+)\/operaciones/);
  if (m && OPS[m[1]]) return { ok: true, servicio: m[1], ...OPS[m[1]] };
  return undefined;
};

const esperar = () => new Promise((r) => setTimeout(r, 0));
async function cambiarExplorador(ui, $, id) { $('#g_svc').value = id; await $('#g_svc').onchange(); await esperar(); }

test('al abrir, el explorador ya muestra las operaciones del servicio del endpoint (WSFEv1)', async () => {
  const { ui, $, pedidos } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  assert.strictEqual($('#g_svc').value, 'wsfev1');
  assert.ok(pedidos.includes('/api/services/wsfev1/operaciones'));
  assert.match($('#g_ops').innerHTML, /FECAESolicitar/);
});

test('cambiar el servicio del explorador relee sus operaciones y pasa el generador a ese servicio', async () => {
  const { ui, $, pedidos } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  $('#g_base').value = 'http://localhost'; // en el navegador lo toma del value del HTML
  await cambiarExplorador(ui, $, 'wscpe');
  assert.ok(pedidos.includes('/api/services/wscpe/operaciones'));
  assert.match($('#g_ops').innerHTML, /consultarUltNroOrden/);
  assert.doesNotMatch($('#g_ops').innerHTML, /FECAESolicitar/);
  assert.strictEqual($('#g_preset').value, 's:wscpe');
  assert.strictEqual($('#g_path').value, '/api/ws/wscpe/dummy');
  assert.match($('#g_out').innerHTML, /http:\/\/localhost\/api\/ws\/wscpe\/dummy/);
});

test('mientras carga, no queda la lista del servicio anterior; si cambia rápido, gana el último elegido', async () => {
  let soltarFex; let soltarCred;
  const { ui, $ } = cargarUi((url) => {
    if (url === '/api/services/wsfexv1/operaciones') return new Promise((r) => { soltarFex = () => r({ ok: true, ...OPS.wsfexv1 }); });
    if (url === '/api/services/wsfecred/operaciones') return new Promise((r) => { soltarCred = () => r({ ok: true, ...OPS.wsfecred }); });
    return apiNormal(url);
  });
  await ui.vGenerador(); await esperar();
  $('#g_svc').value = 'wsfexv1'; $('#g_svc').onchange(); await esperar();
  assert.doesNotMatch($('#g_ops').innerHTML, /FECAESolicitar/, 'mientras lee, no muestra las operaciones del anterior');
  $('#g_svc').value = 'wsfecred'; $('#g_svc').onchange(); await esperar();
  soltarCred(); await esperar();
  soltarFex(); await esperar();
  assert.match($('#g_ops').innerHTML, /aceptarFECred/);
  assert.doesNotMatch($('#g_ops').innerHTML, /FEXAuthorize/);
  assert.strictEqual(ui._OPS.id, 'wsfecred');
  assert.strictEqual($('#g_preset').value, 's:wsfecred');
});

test('elegir un servicio en "Endpoint" pasa el explorador a ese servicio y lee sus operaciones', async () => {
  const { ui, $, pedidos } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  $('#g_preset').value = 's:wsfexv1'; await $('#g_preset').onchange(); await esperar();
  assert.strictEqual($('#g_svc').value, 'wsfexv1');
  assert.ok(pedidos.includes('/api/services/wsfexv1/operaciones'));
  assert.match($('#g_ops').innerHTML, /FEXAuthorize/);
  assert.strictEqual($('#g_path').value, '/api/ws/wsfexv1/FEXDummy');
});

test('sin operación de prueba, el generador toma la primera operación del servicio', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wsfecred');
  assert.strictEqual($('#g_path').value, '/api/ws/wsfecred/aceptarFECred');
  assert.deepStrictEqual(JSON.parse($('#g_body').value).params, { idCtaCte: '' });
});

test('"Usar" carga la operación con los datos de Aduana que pide el servicio y deja el endpoint en ese servicio', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wgestiendaslibres');
  const i = ui._OPS.ops.findIndex((o) => o.nombre === 'IngresarMercaderia');
  ui.usarOp(i);
  assert.strictEqual($('#g_preset').value, 's:wgestiendaslibres');
  assert.strictEqual($('#g_path').value, '/api/ws/wgestiendaslibres/IngresarMercaderia');
  const body = JSON.parse($('#g_body').value);
  assert.strictEqual(body.tipoAgente, '');
  assert.strictEqual(body.rol, 'TILI');
  assert.deepStrictEqual(body.params, { argIngresarMercaderiaParams: '' });
});

test('al pasar a un servicio de Aduana, el cuerpo del generador suma los datos que pide', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wgestiendaslibres');
  assert.strictEqual($('#g_path').value, '/api/ws/wgestiendaslibres/Dummy');
  const body = JSON.parse($('#g_body').value);
  assert.strictEqual(body.rol, 'TILI');
  assert.strictEqual(body.tipoAgente, '');
});

test('una operación no soportada muestra el motivo, sin botón "Usar", y no se carga', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wgestiendaslibres');
  const html = $('#g_ops').innerHTML;
  assert.match(html, /va como adjunto &lt;MTOM&gt;/);
  const i = ui._OPS.ops.findIndex((o) => o.nombre === 'Subir');
  assert.doesNotMatch(html, new RegExp(`usarOp\\(${i}\\)`));
  const antes = $('#g_path').value;
  ui.usarOp(i);
  assert.strictEqual($('#g_path').value, antes);
});

test('un servicio dado de baja muestra el motivo sin pedir el contrato', async () => {
  const { ui, $, pedidos } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wsctg');
  assert.ok(!pedidos.some((u) => u.startsWith('/api/services/wsctg/operaciones')));
  assert.match($('#g_ops').innerHTML, /WSCPE/);
  assert.strictEqual(ui._OPS, null);
});

test('si ARCA no entrega el contrato, no quedan operaciones viejas y "Volver a leer" lo pide de nuevo', async () => {
  let falla = true;
  const { ui, $, pedidos } = cargarUi((url) => {
    if (url.startsWith('/api/services/wscpe/operaciones')) return falla ? { status: 502, json: { ok: false, error: 'ARCA no devolvió el contrato (WSDL)' } } : { ok: true, ...OPS.wscpe };
    return apiNormal(url);
  });
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wscpe');
  assert.match($('#g_ops').innerHTML, /no devolvió el contrato/);
  assert.strictEqual(ui._OPS, null);
  falla = false;
  await ui.cargarOps(true); await esperar();
  assert.ok(pedidos.includes('/api/services/wscpe/operaciones?actualizar=1'));
  assert.match($('#g_ops').innerHTML, /consultarUltNroOrden/);
});

test('volver a un servicio ya leído no pide el contrato de nuevo', async () => {
  const { ui, $, pedidos } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wscpe');
  await cambiarExplorador(ui, $, 'wsfev1');
  assert.strictEqual(pedidos.filter((u) => u === '/api/services/wsfev1/operaciones').length, 1);
  assert.match($('#g_ops').innerHTML, /FECAESolicitar/);
});

test('e-Ventanilla no aparece en el explorador: tiene sus propios endpoints en "Endpoint"', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  assert.doesNotMatch($('#view').innerHTML, /value="eventanilla"/);
});

test('aunque ARCA no entregue el contrato, el cuerpo de un servicio de Aduana trae sus datos (salen del catálogo)', async () => {
  const { ui, $ } = cargarUi((url) => {
    if (url.startsWith('/api/services/wgestiendaslibres/operaciones')) return { status: 502, json: { ok: false, error: 'ARCA no devolvió el contrato (WSDL)' } };
    return apiNormal(url);
  });
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wgestiendaslibres');
  const body = JSON.parse($('#g_body').value);
  assert.deepStrictEqual(Object.keys(body), ['cuit', 'tipoAgente', 'rol', 'params']);
  assert.strictEqual(body.rol, 'TILI');
});

test('un ejemplo armado de "Endpoint" también lleva el explorador a su servicio', async () => {
  const { ui, $, pedidos } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wscpe');
  $('#g_preset').value = 'r:Exportación: último Nº (WSFEX)'; await $('#g_preset').onchange(); await esperar();
  assert.strictEqual($('#g_svc').value, 'wsfexv1');
  assert.ok(pedidos.includes('/api/services/wsfexv1/operaciones'));
  assert.strictEqual($('#g_path').value, '/api/wsfex/ultimo-autorizado?cuit=20111111112&puntoVenta=1', 'el ejemplo armado no se pisa');
});

test('Python: el cuerpo queda con la sangría de su argumento', async () => {
  const { ui } = cargarUi(apiNormal);
  const py = ui.genPy('POST', 'http://x/api', 'K', { cuit: '1', params: { a: 1 } });
  assert.ok(py.includes('    json={\n        "cuit": "1",\n        "params": {\n            "a": 1\n        }\n    },\n)'), py);
});

test('si el usuario se va de la vista mientras se lee el contrato, la respuesta no rompe nada', async () => {
  let soltar;
  const { ui, $ } = cargarUi((url) => {
    if (url === '/api/services/wscpe/operaciones') return new Promise((r) => { soltar = () => r({ ok: true, ...OPS.wscpe }); });
    return apiNormal(url);
  });
  await ui.vGenerador(); await esperar();
  $('#g_svc').value = 'wscpe'; const p = $('#g_svc').onchange(); await esperar();
  $('#g_ops').isConnected = false; // el usuario pasó a otra vista
  const antes = $('#g_ops').innerHTML;
  soltar(); await p;
  assert.strictEqual($('#g_ops').innerHTML, antes);
  assert.strictEqual(ui._OPS, null);
});

test('si el usuario escribe el cuerpo mientras se lee el contrato, no se lo pisa', async () => {
  let soltar;
  const { ui, $ } = cargarUi((url) => {
    if (url === '/api/services/wsfecred/operaciones') return new Promise((r) => { soltar = () => r({ ok: true, ...OPS.wsfecred }); });
    return apiNormal(url);
  });
  await ui.vGenerador(); await esperar();
  $('#g_svc').value = 'wsfecred'; const p = $('#g_svc').onchange(); await esperar();
  $('#g_body').value = '{"cuit":"20111111112","params":{"mio":1}}';
  soltar(); await p; await esperar();
  assert.strictEqual($('#g_body').value, '{"cuit":"20111111112","params":{"mio":1}}');
});

test('si no se puede leer el catálogo, lo dice en vez de "no hay servicios"', async () => {
  const { ui, $ } = cargarUi((url) => (url === '/api/services' ? { status: 500, json: { ok: false, error: 'Error interno' } } : undefined));
  await ui.vGenerador(); await esperar();
  assert.match($('#g_ops').innerHTML, /No se pudo leer el catálogo de servicios: Error interno/);
});

test('una respuesta descartada por un cambio rápido queda guardada: volver a ese servicio no la pide de nuevo', async () => {
  let soltarFex;
  const { ui, $, pedidos } = cargarUi((url) => {
    if (url === '/api/services/wsfexv1/operaciones') return new Promise((r) => { soltarFex = () => r({ ok: true, ...OPS.wsfexv1 }); });
    return apiNormal(url);
  });
  await ui.vGenerador(); await esperar();
  $('#g_svc').value = 'wsfexv1'; const p = $('#g_svc').onchange(); await esperar();
  await cambiarExplorador(ui, $, 'wscpe');
  soltarFex(); await p;
  await cambiarExplorador(ui, $, 'wsfexv1');
  assert.strictEqual(pedidos.filter((u) => u === '/api/services/wsfexv1/operaciones').length, 1);
  assert.match($('#g_ops').innerHTML, /FEXAuthorize/);
});

test('un servicio dado de baja dice cuál lo reemplaza', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wsctg');
  assert.match($('#g_ops').innerHTML, /Usá wscpe/);
});

// --- De a 5 operaciones, con flechas -----------------------------------------------------------
const MUCHAS = { operaciones: Array.from({ length: 12 }, (_, i) => ({ nombre: `Op${String(i + 1).padStart(2, '0')}`, parametros: [] })), extras: [] };
const conMuchas = (url) => (url === '/api/services/wsfexv1/operaciones' ? { ok: true, ...MUCHAS } : apiNormal(url));
const visibles = (html) => [...html.matchAll(/>(Op\d\d)</g)].map((m) => m[1]);

test('el explorador muestra 5 operaciones a la vez, con el rango y flechas para moverse', async () => {
  const { ui, $ } = cargarUi(conMuchas);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wsfexv1');
  let html = $('#g_ops').innerHTML;
  assert.deepStrictEqual(visibles(html), ['Op01', 'Op02', 'Op03', 'Op04', 'Op05']);
  assert.match(html, /1–5 de 12/);
  assert.match(html, /aria-label="Operaciones anteriores" disabled/);
  ui.moverOps(1);
  html = $('#g_ops').innerHTML;
  assert.deepStrictEqual(visibles(html), ['Op06', 'Op07', 'Op08', 'Op09', 'Op10']);
  assert.match(html, /6–10 de 12/);
  ui.moverOps(1);
  html = $('#g_ops').innerHTML;
  assert.deepStrictEqual(visibles(html), ['Op08', 'Op09', 'Op10', 'Op11', 'Op12'], 'la última tanda también trae 5: el código no salta');
  assert.match(html, /8–12 de 12/);
  assert.match(html, /aria-label="Operaciones siguientes" disabled/);
  ui.moverOps(-1); ui.moverOps(-1); ui.moverOps(-1);
  assert.deepStrictEqual(visibles($('#g_ops').innerHTML), ['Op01', 'Op02', 'Op03', 'Op04', 'Op05']);
});

test('"Usar" en otra tanda carga la operación correcta', async () => {
  const { ui, $ } = cargarUi(conMuchas);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wsfexv1');
  ui.moverOps(1);
  const m = $('#g_ops').innerHTML.match(/usarOp\((\d+)\)/);
  ui.usarOp(Number(m[1]));
  assert.strictEqual($('#g_path').value, '/api/ws/wsfexv1/Op06');
});

test('al cambiar de servicio vuelve a la primera tanda; con 5 o menos no hay flechas', async () => {
  const { ui, $ } = cargarUi(conMuchas);
  await ui.vGenerador(); await esperar();
  await cambiarExplorador(ui, $, 'wsfexv1');
  ui.moverOps(1);
  await cambiarExplorador(ui, $, 'wscpe');
  assert.doesNotMatch($('#g_ops').innerHTML, /Operaciones siguientes/);
  await cambiarExplorador(ui, $, 'wsfexv1');
  assert.match($('#g_ops').innerHTML, /1–5 de 12/);
});

test('todas las tarjetas del generador tienen el mismo ancho (ninguna con un tope propio)', async () => {
  const { ui, $ } = cargarUi(apiNormal);
  await ui.vGenerador(); await esperar();
  const tarjetas = [...$('#view').innerHTML.matchAll(/<div class="card"[^>]*>/g)].map((m) => m[0]);
  assert.ok(tarjetas.length >= 2);
  for (const t of tarjetas) assert.doesNotMatch(t, /max-width/, t);
});
