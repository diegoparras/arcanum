'use strict';

// Mis Retenciones (2.5): el parser del archivo de ARCA, la corrida (misma clave fiscal y mismas
// corridas que Mis Comprobantes, con su receta), el periodo sin resultados, lo que se devuelve a
// Fulgoria y los permisos de las rutas. Repo, Fisherboy y servicio son dobles (sin DB ni red).

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const mc = require('../src/services/misComprobantes');
const mr = require('../src/services/mrParser');
const { RECETA_RETENCIONES } = require('../src/services/misRetenciones.receta');
const { crearRutas } = require('../src/rutas/misComprobantes');
const { sendError } = require('../src/lib/http');

// Como lo exporta ARCA: Windows-1252, ';', coma decimal, encabezados con tildes y una fila de total.
const CSV = Buffer.from([
  'CUIT Agente Ret./Perc.;Denominación Agente;Impuesto;Descripción Impuesto;Régimen;Descripción Régimen;Fecha Ret./Perc.;Número Certificado;Descripción Operación;Importe Ret./Perc.;Número Comprobante;Fecha Comprobante',
  '30314159264;BANCO DEL RIO SA;767;SICORE - IVA;493;Percepción IVA RG 2408;05/06/2026;000123;Percepción;1.500,00;0001-00012345;05/06/2026',
  '30999999991;OTRO AGENTE SA;217;SICORE - GANANCIAS;078;Retención Ganancias;20/06/2026;000999;Retención;4.000,00;;',
  ';;;;;;;;Total;5.500,00;;',
].join('\r\n'), 'latin1');

test('parser: encabezados por palabra clave, Latin-1, coma decimal, sin la fila de total', () => {
  const r = mr.desdeArchivo(CSV, 'retenciones.csv');
  assert.strictEqual(r.length, 2);
  assert.deepStrictEqual(r[0], {
    fecha: '2026-06-05', impuesto: 767, impuestoDesc: 'SICORE - IVA', regimen: 493, regimenDesc: 'Percepción IVA RG 2408', tipo: 'percepcion',
    agenteCuit: '30314159264', agente: 'BANCO DEL RIO SA', certificado: '000123', comprobante: '0001-00012345', fechaComprobante: '2026-06-05', importe: 1500,
  });
  assert.strictEqual(r[1].tipo, 'retencion');
  assert.strictEqual(r[1].importe, 4000);
  assert.notStrictEqual(mr.claveDe(r[0]), mr.claveDe(r[1]));
  assert.throws(() => mr.desdeArchivo(Buffer.from('a;b\n1;2\n'), 'x.csv'), /fecha o el importe/);
  // Tambien como JSON.
  const j = mr.desdeArchivo(Buffer.from(JSON.stringify({ retenciones: [{ fechaRetencion: '2026-06-05', importeRetenido: '12,50', impuesto: '767 - IVA' }] })), 'r.json');
  assert.deepStrictEqual([j[0].fecha, j[0].importe, j[0].impuesto], ['2026-06-05', 12.5, 767]);
});

// Como responde la API de la version nueva de Mis Retenciones (api/retenciones-page), relevada en
// vivo el 2026-11-30: los nombres de campo y los tipos son los reales; los valores, inventados.
const API = {
  page: { size: 2000, number: 0, totalElements: 3, totalPages: 1 },
  retenciones: [
    { cuitAgenteRetencion: 30314159264, impuestoRetenido: 767, codigoRegimen: 493, fechaRetencion: '2026-10-05T00:00:00', numeroCertificado: '0000000123',
      descripcionOperacion: 'PERCEPCION', importeRetenido: 1500, numeroComprobante: '0000012345', codigoComprobante: 1, descripcionComprobante: 'FACTURA',
      fechaComprobante: '2026-10-05T00:00:00', fechaIngreso: '2026-10-06T00:00:00', codSeguridad: '1234' },
    { cuitAgenteRetencion: 30314159264, impuestoRetenido: 767, codigoRegimen: 493, fechaRetencion: '2026-10-20T00:00:00', numeroCertificado: '0000000456',
      descripcionOperacion: 'PERCEPCION', importeRetenido: -1500, numeroComprobante: '0000000077', codigoComprobante: 3, descripcionComprobante: 'NOTA DE CREDITO',
      fechaComprobante: '2026-10-20T00:00:00', fechaIngreso: '2026-10-21T00:00:00', codSeguridad: '5678' },
    { cuitAgenteRetencion: 30999999991, impuestoRetenido: 217, codigoRegimen: 110, fechaRetencion: '2026-10-28T00:00:00', numeroCertificado: '0000000999',
      descripcionOperacion: 'RETENCION', importeRetenido: 4000.5, numeroComprobante: '0000000001', codigoComprobante: 99, descripcionComprobante: 'ORDEN DE PAGO',
      fechaComprobante: '2026-10-28T00:00:00', fechaIngreso: '2026-10-29T00:00:00', codSeguridad: '9012' },
  ],
};

test('parser: la respuesta JSON de la API de Mis Retenciones (campos reales)', () => {
  const r = mr.desdeArchivo(Buffer.from(JSON.stringify(API)), 'mis-retenciones-impositivas.json');
  assert.strictEqual(r.length, 3);
  assert.deepStrictEqual(r[0], {
    fecha: '2026-10-05', impuesto: 767, impuestoDesc: 'SICORE - Retenciones y percepciones', regimen: 493, regimenDesc: null, tipo: 'percepcion',
    agenteCuit: '30314159264', agente: null, certificado: '0000000123', comprobante: 'FACTURA 0000012345', fechaComprobante: '2026-10-05', importe: 1500,
  });
  // Una anulacion llega con el importe en negativo y no se pisa con la original.
  assert.strictEqual(r[1].importe, -1500);
  assert.notStrictEqual(mr.claveDe(r[0]), mr.claveDe(r[1]));
  assert.deepStrictEqual([r[2].tipo, r[2].impuesto, r[2].impuestoDesc, r[2].importe], ['retencion', 217, 'Ganancias', 4000.5]);
  // Periodo sin nada: la API devuelve la lista vacia y eso son 0 retenciones, no un error.
  assert.deepStrictEqual(mr.desdeArchivo(Buffer.from(JSON.stringify({ page: { size: 2000, number: 0, totalElements: 0, totalPages: 0 }, retenciones: [] })), 'x.json'), []);
});

test('parser: si ARCA dice que hay mas filas de las que vinieron, falla en vez de guardar la mitad', () => {
  const cortada = { ...API, page: { ...API.page, totalElements: 2500, totalPages: 2 } };
  assert.throws(() => mr.desdeArchivo(Buffer.from(JSON.stringify(cortada)), 'x.json'), /2500/);
});

test('receta: pide los datos a la API (impositivas, seguridad social y aduaneras) con las fechas en AAAA-MM-DD', () => {
  const pasos = RECETA_RETENCIONES.pasos;
  assert.ok(!pasos.some((p) => p.do === 'download'), 'ya no exporta: la exportacion de ARCA es un .xls asincronico');
  const fetches = pasos.filter((p) => p.do === 'fetch');
  assert.deepStrictEqual(fetches.map((p) => /tipoImpuesto=([A-Z]+)/.exec(p.url)[1]), ['IMP', 'SS', 'ADU']);
  for (const p of fetches) {
    assert.match(p.url, /^api\/retenciones-page\?/);
    assert.match(p.url, /cuitRetenido=\{\{var:cuit\}\}/);
    assert.match(p.url, /fechaRetencionDesde=\{\{var:desde_iso\}\}&fechaRetencionHasta=\{\{var:hasta_iso\}\}/);
    assert.match(p.url, /size=2000/);
    assert.ok(p.name && p.objetivo, 'cada pedido guarda su archivo y dice para que es');
  }
  for (const p of pasos) assert.ok(p.objetivo || ['human_if', 'wait_url', 'switch_tab'].includes(p.do), `paso ${p.do} sin objetivo`);
});

function repoFalso({ credencial = { cuit: '20314159269', cuit_login: '20314159269', clave_cifrada: 'cif:clave-real' } } = {}) {
  const r = {
    corridas: {}, retenciones: [], siguiente: 1, agentes: {},
    credencial: async () => credencial,
    corrida: async (id) => r.corridas[id] || null,
    crearCorridaExclusiva: async (d) => { const id = r.siguiente++; r.corridas[id] = { id, ...d }; return { corrida: r.corridas[id] }; },
    actualizarCorrida: async (id, campos) => { Object.assign(r.corridas[id], campos); return r.corridas[id]; },
    guardarComprobantes: async () => { throw new Error('no deberia guardar comprobantes'); },
    guardarRetenciones: async (cuit, corridaId, filas) => { r.retenciones.push(...filas.map((f) => ({ ...f, cuit, corridaId }))); return filas.length; },
    receta: async () => null,
    recetaRetenciones: async () => null,
    marcarRechazada: async () => { r.rechazo = true; },
    retencionesRango: async (cuit, desde, hasta) => r.retenciones.filter((x) => x.fecha >= desde && x.fecha <= hasta).map((x) => ({
      fecha: x.fecha, impuesto: x.impuesto, impuesto_desc: x.impuestoDesc, regimen: x.regimen, regimen_desc: x.regimenDesc, tipo: x.tipo,
      agente_cuit: x.agenteCuit, agente: x.agente || r.agentes[x.agenteCuit] || null, certificado: x.certificado, comprobante: x.comprobante, fecha_comprobante: x.fechaComprobante, importe: x.importe,
    })),
    guardarNombreAgente: async (cuit, nombre) => { r.agentes[cuit] = nombre; },
    corridasRetenciones: async () => Object.values(r.corridas).filter((c) => c.tipo === 'retenciones').map((c) => ({ ...c, terminada_at: c.terminada_at || null })),
  };
  return r;
}
function fisherboyFalso(estados, archivo = CSV) {
  const f = { iniciados: [], cerrados: [] };
  let i = 0;
  f.iniciar = async (o) => { f.iniciados.push(o); return { token: `tok-${f.iniciados.length}` }; };
  f.estado = async () => estados[Math.min(i++, estados.length - 1)];
  f.archivo = async () => archivo;
  f.cerrar = async (t) => { f.cerrados.push(t); };
  return f;
}
const vault = { decrypt: (s) => s.replace(/^cif:/, ''), encrypt: (s) => `cif:${s}` };
const webhooks = () => { const w = { eventos: [] }; w.emitir = async (e, p) => { w.eventos.push([e, p]); }; return w; };
const servicio = (repo, fb, w = webhooks(), extra = {}) => ({ s: mc.crear({ repo, fisherboy: fb, vault, webhooks: w, esperaMs: 1, ...extra }), w });

test('corrida de retenciones: su receta, sus variables, la clave solo en secretos, y lo que ve Fulgoria', async () => {
  const repo = repoFalso();
  const fb = fisherboyFalso([{ estado: 'corriendo' }, { estado: 'terminado', archivos: [{ n: 0, nombre: 'r.csv' }], log: [] }]);
  const { s, w } = servicio(repo, fb);
  const c = await s.sincronizar('20314159269', { tipo: 'retenciones', desde: '2026-06-01', hasta: '2026-06-30' });
  await s.seguir(c.id);
  assert.strictEqual(repo.corridas[c.id].estado, 'terminado');
  assert.strictEqual(repo.corridas[c.id].cantidad, 2);
  const ini = fb.iniciados[0];
  assert.deepStrictEqual(ini.receta, RECETA_RETENCIONES.pasos);
  assert.deepStrictEqual(ini.variables, { cuit_login: '20314159269', cuit: '20314159269', desde: '01/06/2026', hasta: '30/06/2026', desde_iso: '2026-06-01', hasta_iso: '2026-06-30' });
  assert.deepStrictEqual(ini.secretos, { clave_fiscal: 'clave-real' });
  assert.ok(!JSON.stringify(ini.variables).includes('clave-real'));
  assert.strictEqual(ini.ia, false);
  assert.deepStrictEqual(w.eventos.map((e) => e[0]), ['mis_retenciones_sincronizado']);
  const r = await s.retenciones('20314159269', { desde: '2026-06-01', hasta: '2026-06-30' });
  assert.strictEqual(r.total, 2);
  assert.strictEqual(r.cobertura.credencial, true);
  assert.deepStrictEqual(r.retenciones[0], {
    fecha: '2026-06-05', impuesto: '767 - SICORE - IVA', codigoImpuesto: 767, regimen: '493 - Percepción IVA RG 2408', codigoRegimen: 493, tipo: 'Percepción',
    importe: 1500, cuitAgente: '30314159264', agente: 'BANCO DEL RIO SA', certificado: '000123', comprobante: '0001-00012345', fechaComprobante: '2026-06-05',
  });
});

test('periodo sin retenciones: si ARCA lo dice en la pagina, la corrida termina bien con 0', async () => {
  const repo = repoFalso();
  const { s } = servicio(repo, fisherboyFalso([{ estado: 'error', error: 'paso #15 (download): timeout', alerta: 'No se encontraron resultados para la consulta', log: [{ n: 15, do: 'download', ok: false }] }]));
  const c = await s.sincronizar('20314159269', { tipo: 'retenciones', desde: '2026-06-01', hasta: '2026-06-30' });
  await s.seguir(c.id);
  assert.strictEqual(repo.corridas[c.id].estado, 'terminado');
  assert.strictEqual(repo.corridas[c.id].cantidad, 0);
});

test('sin exportar y sin aviso de ARCA: la corrida falla (no se da por vacio un periodo que no se leyo)', async () => {
  const repo = repoFalso();
  const { s, w } = servicio(repo, fisherboyFalso([{ estado: 'error', error: 'paso #15 (download): timeout', alerta: '', log: [{ n: 15, do: 'download', ok: false }] }]));
  const c = await s.sincronizar('20314159269', { tipo: 'retenciones', desde: '2026-06-01', hasta: '2026-06-30' });
  await s.seguir(c.id);
  assert.strictEqual(repo.corridas[c.id].estado, 'error');
  assert.strictEqual(repo.rechazo, undefined);
  assert.deepStrictEqual(w.eventos.map((e) => e[0]), ['mis_retenciones_fallo']);
});

test('receta de retenciones: editable y restaurable; tipo invalido rechazado', async () => {
  const repo = repoFalso();
  let guardada = null;
  repo.guardarRecetaRetenciones = async (r) => { guardada = r; };
  repo.recetaRetenciones = async () => guardada;
  repo.borrarRecetaRetenciones = async () => { guardada = null; };
  const { s } = servicio(repo, fisherboyFalso([]));
  assert.deepStrictEqual(await s.recetaRetenciones(), RECETA_RETENCIONES);
  await assert.rejects(s.guardarRecetaRetenciones({ url: 'http://x', pasos: [] }), (e) => e.httpStatus === 400);
  const nueva = { url: 'https://auth.afip.gob.ar/x', pasos: [{ do: 'click', sel: '#a' }] };
  assert.deepStrictEqual(await s.guardarRecetaRetenciones(nueva), nueva);
  assert.deepStrictEqual(await s.restaurarRecetaRetenciones(), RECETA_RETENCIONES);
  await assert.rejects(s.sincronizar('20314159269', { tipo: 'otro' }), (e) => e.httpStatus === 400);
  // Que la receta marque el paso que verifica el login (para no bloquear la clave fiscal).
  assert.ok(RECETA_RETENCIONES.pasos.some((p) => p.verifica_login));
});

async function conServidor(principal, deps, fn) {
  const manejar = crearRutas(deps);
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      const ok = await manejar(req, res, url, url.pathname.split('/').filter(Boolean), principal);
      if (!ok) { res.writeHead(404); res.end(); }
    } catch (e) { sendError(res, e); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}

test('rutas: leer con cualquier rol dentro de sus CUITs; sincronizar admin u operador; receta solo superadmin', async () => {
  const llamadas = [];
  const mcF = {
    retenciones: async (cuit, o) => { llamadas.push(['ret', cuit, o]); return { cuit, retenciones: [], cobertura: { cubre: false } }; },
    sincronizar: async (cuit, o) => { llamadas.push(['sync', cuit, o]); return { id: 3, cuit }; },
    lanzar: (id) => llamadas.push(['lanzar', id]),
    recetaRetenciones: async () => RECETA_RETENCIONES,
    guardarRecetaRetenciones: async (r) => r,
  };
  const pedir = (base, method, ruta, cuerpo) => fetch(base + ruta, { method, headers: cuerpo ? { 'Content-Type': 'application/json' } : {}, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  await conServidor({ username: 'lee', role: 'lectura', cuitAllow: ['20314159269'] }, { mc: mcF }, async (base) => {
    const r = await pedir(base, 'GET', '/api/mis-retenciones/20314159269?desde=2026-06-01&hasta=2026-06-30');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(llamadas[0], ['ret', '20314159269', { desde: '2026-06-01', hasta: '2026-06-30', limite: undefined }]);
    assert.strictEqual((await pedir(base, 'GET', '/api/mis-retenciones/30711111118?desde=2026-06-01&hasta=2026-06-30')).status, 403);
    assert.strictEqual((await pedir(base, 'POST', '/api/mis-retenciones/20314159269/sincronizar', { desde: '2026-06-01', hasta: '2026-06-30' })).status, 403);
  });
  await conServidor({ username: 'op', role: 'operador', cuitAllow: ['20314159269'] }, { mc: mcF }, async (base) => {
    const r = await pedir(base, 'POST', '/api/mis-retenciones/20314159269/sincronizar', { desde: '2026-06-01', hasta: '2026-06-30', origen: 'fulgoria' });
    assert.strictEqual(r.status, 202);
    assert.deepStrictEqual(llamadas.slice(-2), [['sync', '20314159269', { tipo: 'retenciones', desde: '2026-06-01', hasta: '2026-06-30', origen: 'fulgoria', usuario: 'op' }], ['lanzar', 3]]);
    assert.strictEqual((await pedir(base, 'GET', '/api/mis-retenciones/receta')).status, 403);
  });
  await conServidor({ username: 'admin', role: 'admin' }, { mc: mcF }, async (base) => {
    assert.strictEqual((await pedir(base, 'GET', '/api/mis-retenciones/receta')).status, 200);
    assert.strictEqual((await pedir(base, 'PUT', '/api/mis-retenciones/receta', RECETA_RETENCIONES)).status, 403);
  });
});

test('CSV de Mis Retenciones: filtros del panel y sin fórmulas', async () => {
  const repo = repoFalso();
  const fb = fisherboyFalso([{ estado: 'terminado', archivos: [{ n: 0, nombre: 'r.csv' }], log: [] }]);
  const { s } = servicio(repo, fb);
  const c = await s.sincronizar('20314159269', { tipo: 'retenciones', desde: '2026-06-01', hasta: '2026-06-30' });
  await s.seguir(c.id);
  repo.retenciones[1].agente = '=HYPERLINK("x")';
  const todo = await s.exportarRetencionesCsv('20314159269', { desde: '2026-06-01', hasta: '2026-06-30' });
  const lineas = todo.trim().split('\n');
  assert.strictEqual(lineas[0], 'fecha;codigo_impuesto;impuesto;codigo_regimen;regimen;tipo;cuit_agente;agente;certificado;comprobante;fecha_comprobante;importe');
  assert.strictEqual(lineas.length, 3);
  assert.ok(!/;=HYPERLINK/.test(todo), 'una celda que empieza con = no sale como fórmula');
  const perc = await s.exportarRetencionesCsv('20314159269', { desde: '2026-06-01', hasta: '2026-06-30', tipo: 'percepcion' });
  assert.strictEqual(perc.trim().split('\n').length, 2);
  const porImp = await s.exportarRetencionesCsv('20314159269', { desde: '2026-06-01', hasta: '2026-06-30', impuesto: '217 - SICORE - GANANCIAS' });
  assert.match(porImp, /4000/);
  assert.doesNotMatch(porImp, /1500/);
  await assert.rejects(s.exportarRetencionesCsv('20314159269', { desde: '2026-06-01', hasta: '2026-06-30', tipo: 'otro' }), (e) => e.httpStatus === 400);
});

test('agentes sin nombre (la API de ARCA no lo trae): se buscan en el padrón una vez y quedan guardados', async () => {
  const repo = repoFalso();
  const fb = fisherboyFalso([{ estado: 'terminado', archivos: [{ n: 0, nombre: 'r.json' }], log: [] }], Buffer.from(JSON.stringify(API)));
  const pedidos = [];
  const nombreAgente = async (titular, agente) => { pedidos.push([titular, agente]); return agente === '30314159264' ? 'BANCO DE PRUEBA SA' : null; };
  const { s } = servicio(repo, fb, webhooks(), { nombreAgente });
  const c = await s.sincronizar('20314159269', { tipo: 'retenciones', desde: '2026-10-01', hasta: '2026-10-31' });
  await s.seguir(c.id);
  const r = await s.retenciones('20314159269', { desde: '2026-10-01', hasta: '2026-10-31' });
  // Una consulta por agente, no por fila, y con el CUIT titular para elegir con que certificado.
  assert.deepStrictEqual(pedidos.sort(), [['20314159269', '30314159264'], ['20314159269', '30999999991']]);
  assert.deepStrictEqual(r.retenciones.map((x) => x.agente), ['BANCO DE PRUEBA SA', 'BANCO DE PRUEBA SA', null]);
  assert.strictEqual(repo.agentes['30314159264'], 'BANCO DE PRUEBA SA');
  // La segunda vez: el nombre ya esta guardado y al que el padron no encontro no se lo vuelve a pedir enseguida.
  await s.retenciones('20314159269', { desde: '2026-10-01', hasta: '2026-10-31' });
  assert.strictEqual(pedidos.length, 2);
});

test('si el padrón falla, el listado sale igual (sin nombre) y no se rompe', async () => {
  const repo = repoFalso();
  const fb = fisherboyFalso([{ estado: 'terminado', archivos: [{ n: 0, nombre: 'r.json' }], log: [] }], Buffer.from(JSON.stringify(API)));
  const { s } = servicio(repo, fb, webhooks(), { nombreAgente: async () => { throw new Error('padron caido'); } });
  const c = await s.sincronizar('20314159269', { tipo: 'retenciones', desde: '2026-10-01', hasta: '2026-10-31' });
  await s.seguir(c.id);
  const r = await s.retenciones('20314159269', { desde: '2026-10-01', hasta: '2026-10-31' });
  assert.strictEqual(r.total, 3);
  assert.ok(r.retenciones.every((x) => x.agente === null));
});
