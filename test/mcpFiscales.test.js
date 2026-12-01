'use strict';

// Herramientas MCP fiscales (2.7.0): mis_retenciones, posicion_iva, analisis_comprobantes,
// estado_caea, facturador_pendientes y chequeo_cliente. Todo con servicios falsos: sin red ni base.

const { test } = require('node:test');
const assert = require('node:assert');

const { crearHerramientasFiscales, _internos: f } = require('../src/mcp/herramientasFiscales');
const { _internos: h } = require('../src/mcp/herramientas');

const CUIT = '20314159269';
const OTRO = '27000000006';
const HOY = new Date('2026-11-30T15:00:00Z');
const admin = () => ({ principal: { username: 'clave:test', role: 'admin' } });
const acotado = () => ({ principal: { username: 'clave:x', role: 'lectura', cuitAllow: [CUIT] } });

const ayudas = {
  cuit11: h.cuit11,
  fechaIso: h.fechaIso,
  TIPOS: h.TIPOS,
  error: (m) => Object.assign(new Error(m), { httpStatus: 400 }),
  resolverEmisor: async (ctx, v) => { const c = h.cuit11(v); require('../src/auth/permisos').assertCuitAllowed(ctx.principal, c); return c; },
};

// Una retencion tal como la devuelve misComprobantes.retenciones().
const ret = (o) => ({ fecha: '2026-10-10', impuesto: null, codigoImpuesto: 767, regimen: null, codigoRegimen: 493, tipo: 'Percepción', importe: 100, cuitAgente: '30314159264', agente: 'AGENTE UNO SA', certificado: null, comprobante: null, fechaComprobante: null, ...o });
const RETENCIONES = [
  ret({ codigoImpuesto: 767, impuesto: '767 - SICORE - Retenciones y percepciones', importe: 1000 }),
  ret({ codigoImpuesto: 767, impuesto: '767 - SICORE - Retenciones y percepciones', importe: -250, fecha: '2026-10-12' }),
  ret({ codigoImpuesto: 216, impuesto: '216 - SIRE - IVA', tipo: 'Retención', importe: 300, cuitAgente: '30999999991', agente: 'AGENTE DOS SA', fecha: '2026-10-20' }),
  ret({ codigoImpuesto: 217, impuesto: '217 - Ganancias', tipo: 'Retención', importe: 5000, cuitAgente: '30999999991', agente: 'AGENTE DOS SA', fecha: '2026-10-25' }),
];
const COBERTURA_OK = { sincronizado: true, cubre: true, faltan: [], ultimaSincronizacion: { terminada: '2026-11-29T10:00:00Z' } };

function mcFalso(o = {}) {
  const pedidos = [];
  return {
    pedidos,
    retenciones: async (cuit, p) => { pedidos.push(['retenciones', cuit, p]); return { cuit, desde: p.desde, hasta: p.hasta, total: (o.retenciones || RETENCIONES).length, truncado: false, cobertura: o.coberturaMr || COBERTURA_OK, retenciones: o.retenciones || RETENCIONES }; },
    analisis: async (cuit, p) => { pedidos.push(['analisis', cuit, p]); return o.analisis || ANALISIS; },
    emitidos: async () => ({ cobertura: o.coberturaEm || COBERTURA_OK, comprobantes: [] }),
    recibidos: async () => ({ cobertura: o.coberturaRe || COBERTURA_OK, comprobantes: [] }),
    estadoCredencial: async () => o.credencial || { cargada: true, sincronizar: true, rechazada: null, rechazoMotivo: null },
    corridas: async () => o.corridas || [],
  };
}

const ANALISIS = {
  periodo: { desde: '2026-10-01', hasta: '2026-10-31' },
  anterior: { desde: '2026-08-31', hasta: '2026-09-30' },
  kpis: { facturado: 12100, facturadoAnterior: 10000, variacion: 0.21, notasCredito: 0, comprado: 6050, compradoAnterior: 0, ivaDebito: 2100, ivaCredito: 1050, resultado: 6050, cantEmitidos: 2, cantRecibidos: 1 },
  porMes: [{ mes: '2026-10', emitido: 12100, recibido: 6050, cantEmitidos: 2, cantRecibidos: 1 }],
  clientes: { items: [{ docNro: '30111111118', nombre: 'CLIENTE SA', total: 12100, cantidad: 2 }], otros: { total: 0, cantidad: 0, contrapartes: 0 }, concentracion: 1 },
  proveedores: { items: [{ docNro: '30222222226', nombre: 'PROVEEDOR SRL', total: 6050, cantidad: 1 }], otros: { total: 0, cantidad: 0, contrapartes: 0 }, concentracion: 1 },
  porTipo: [{ tipo: 'emitido', cbteTipo: 1, cantidad: 2, total: 12100 }, { tipo: 'recibido', cbteTipo: 1, cantidad: 1, total: 6050 }],
  subtotales: [{ mes: '2026-10', tipo: 'emitido', contrapartes: [] }],
  total: { cantidad: 3, neto: 15000, iva: 3150, total: 18150 },
};

function herramientas(deps = {}) {
  const { cuits, ...resto } = deps;
  const mc = typeof deps.mc === 'function' ? deps.mc : () => deps.mc || mcFalso();
  const lista = crearHerramientasFiscales({ ...resto, ayudas, ahora: () => HOY, mc, cuitsCon: async () => cuits || [CUIT] });
  return Object.fromEntries(lista.map((t) => [t.nombre, t]));
}

// ---------- periodos ----------
test('fiscales: el periodo por defecto es el mes anterior completo', () => {
  assert.deepStrictEqual(f.periodoDe({}, '2026-11-30', ayudas), { desde: '2026-10-01', hasta: '2026-10-31' });
  assert.deepStrictEqual(f.periodoDe({}, '2026-01-05', ayudas), { desde: '2025-12-01', hasta: '2025-12-31' });
  assert.deepStrictEqual(f.periodoDe({ periodo: '2024-02' }, '2026-11-30', ayudas), { desde: '2024-02-01', hasta: '2024-02-29' });
  assert.deepStrictEqual(f.periodoDe({ desde: '2026-09-01', hasta: '2026-09-15' }, '2026-11-30', ayudas), { desde: '2026-09-01', hasta: '2026-09-15' });
  assert.throws(() => f.periodoDe({ periodo: '2026-13' }, '2026-11-30', ayudas), /AAAA-MM/);
  assert.throws(() => f.periodoDe({ desde: '2026-09-01' }, '2026-11-30', ayudas), /juntos/);
  assert.throws(() => f.periodoDe({ desde: '01/09/2026', hasta: '2026-09-30' }, '2026-11-30', ayudas), /AAAA-MM-DD/);
});

// ---------- mis_retenciones ----------
test('mis_retenciones: suma por impuesto, por agente y por tipo, con las anulaciones restando', async () => {
  const mc = mcFalso();
  const r = await herramientas({ mc }).mis_retenciones.ejecutar({ cuit: CUIT }, admin());
  assert.deepStrictEqual(mc.pedidos[0], ['retenciones', CUIT, { desde: '2026-10-01', hasta: '2026-10-31' }]);
  assert.strictEqual(r.cantidad, 4);
  assert.strictEqual(r.total, 6050);
  assert.deepStrictEqual(r.porTipo, { retencion: 5300, percepcion: 750 });
  assert.deepStrictEqual(r.porImpuesto.map((x) => [x.codigo, x.total, x.cantidad]), [[217, 5000, 1], [767, 750, 2], [216, 300, 1]]);
  assert.strictEqual(r.porImpuesto[0].impuesto, 'Ganancias');
  assert.deepStrictEqual(r.porAgente.map((x) => [x.cuit, x.nombre, x.total]), [['30999999991', 'AGENTE DOS SA', 5300], ['30314159264', 'AGENTE UNO SA', 750]]);
  assert.strictEqual(r.detalle, undefined, 'sin detalle salvo que se pida');
  assert.strictEqual(r.completo, true);
  assert.match(r.fuente, /Mis Retenciones/);
});

test('mis_retenciones: filtra por impuesto, tipo y agente, y da el detalle si se pide', async () => {
  const t = herramientas().mis_retenciones;
  const r = await t.ejecutar({ cuit: CUIT, impuesto: 767, detalle: true }, admin());
  assert.strictEqual(r.cantidad, 2);
  assert.strictEqual(r.total, 750);
  assert.strictEqual(r.detalle.length, 2);
  assert.strictEqual(r.detalle[0].fecha, '2026-10-12', 'mas nueva primero');
  assert.strictEqual((await t.ejecutar({ cuit: CUIT, tipo: 'retencion' }, admin())).total, 5300);
  assert.strictEqual((await t.ejecutar({ cuit: CUIT, agente: '30-99999999-1' }, admin())).total, 5300);
  await assert.rejects(t.ejecutar({ cuit: CUIT, tipo: 'otra' }, admin()), /retencion o percepcion/);
});

test('mis_retenciones: avisa cuando el periodo no esta bajado entero', async () => {
  const mc = mcFalso({ coberturaMr: { sincronizado: true, cubre: false, faltan: [{ desde: '2026-10-16', hasta: '2026-10-31' }], ultimaSincronizacion: null } });
  const r = await herramientas({ mc }).mis_retenciones.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.completo, false);
  assert.deepStrictEqual(r.faltaBajar, [{ desde: '2026-10-16', hasta: '2026-10-31' }]);
  assert.match(r.aviso, /2026-10-16/);
});

test('mis_retenciones: sin cuit usa el unico con datos; con varios pide cual; respeta el alcance', async () => {
  const r = await herramientas({ cuits: [CUIT] }).mis_retenciones.ejecutar({}, admin());
  assert.strictEqual(r.cuit, CUIT);
  await assert.rejects(herramientas({ cuits: [CUIT, OTRO] }).mis_retenciones.ejecutar({}, admin()), /indicá "cuit"/);
  await assert.rejects(herramientas().mis_retenciones.ejecutar({ cuit: OTRO }, acotado()), /No autorizado/);
  const solo = await herramientas({ cuits: [CUIT, OTRO] }).mis_retenciones.ejecutar({}, acotado());
  assert.strictEqual(solo.cuit, CUIT, 'la clave acotada ve uno solo');
});

// ---------- posicion_iva ----------
test('posicion_iva: debito menos credito menos retenciones de IVA (sin Ganancias)', () => {
  const p = f.calcularPosicionIva({ debito: 2100, credito: 1050, retencionesIva: 1050 });
  assert.deepStrictEqual(p, { debitoFiscal: 2100, creditoFiscal: 1050, saldoTecnico: 1050, saldoTecnicoAFavor: 0, retencionesYPercepciones: 1050, aPagar: 0, saldoLibreDisponibilidad: 0 });
  const q = f.calcularPosicionIva({ debito: 2100, credito: 1050, retencionesIva: 300 });
  assert.strictEqual(q.aPagar, 750);
  // Saldo tecnico a favor: las retenciones no lo agrandan, quedan de libre disponibilidad.
  const s = f.calcularPosicionIva({ debito: 500, credito: 800, retencionesIva: 200 });
  assert.strictEqual(s.saldoTecnicoAFavor, 300);
  assert.strictEqual(s.aPagar, 0);
  assert.strictEqual(s.saldoLibreDisponibilidad, 200);
});

test('posicion_iva: la herramienta junta Mis Comprobantes y Mis Retenciones del mes', async () => {
  const r = await herramientas().posicion_iva.ejecutar({ cuit: CUIT, periodo: '2026-10' }, admin());
  assert.deepStrictEqual(r.periodo, { desde: '2026-10-01', hasta: '2026-10-31' });
  assert.strictEqual(r.debitoFiscal, 2100);
  assert.strictEqual(r.creditoFiscal, 1050);
  assert.strictEqual(r.retencionesYPercepciones, 1050, '767 + 216, sin el 217 de Ganancias');
  assert.deepStrictEqual(r.detalleRetenciones.map((x) => x.codigo).sort(), [216, 767]);
  assert.strictEqual(r.aPagar, 0);
  assert.strictEqual(r.completo, true);
  assert.ok(r.advertencias.some((a) => /no reemplaza la declaración jurada/i.test(a)));
});

test('posicion_iva: avisa lo que falta bajar y si el CUIT no liquida IVA', async () => {
  const mc = mcFalso({
    coberturaRe: { sincronizado: true, cubre: false, faltan: [{ desde: '2026-10-20', hasta: '2026-10-31' }] },
    analisis: { ...ANALISIS, kpis: { ...ANALISIS.kpis, ivaDebito: 0, ivaCredito: 0 }, porTipo: [{ tipo: 'emitido', cbteTipo: 11, cantidad: 2, total: 5000 }] },
  });
  const r = await herramientas({ mc }).posicion_iva.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.completo, false);
  assert.ok(r.advertencias.some((a) => /recibidos.*2026-10-20/.test(a)));
  assert.strictEqual(r.aplica, false);
  assert.ok(r.advertencias.some((a) => /clase C/.test(a)));
});

// ---------- analisis_comprobantes ----------
test('analisis_comprobantes: indicadores, meses, principales clientes y proveedores, sin los subtotales', async () => {
  const mc = mcFalso();
  const r = await herramientas({ mc }).analisis_comprobantes.ejecutar({ cuit: CUIT, desde: '2026-10-01', hasta: '2026-10-31' }, admin());
  assert.deepStrictEqual(mc.pedidos[0], ['analisis', CUIT, { desde: '2026-10-01', hasta: '2026-10-31', tipo: undefined }]);
  assert.strictEqual(r.indicadores.facturado, 12100);
  assert.strictEqual(r.clientes.principales[0].nombre, 'CLIENTE SA');
  assert.strictEqual(r.proveedores.principales[0].cuit, '30222222226');
  assert.strictEqual(r.porTipo[0].tipoNombre, 'Factura A');
  assert.strictEqual(r.subtotales, undefined);
  assert.strictEqual(r.porMes.length, 1);
});

test('analisis_comprobantes: sin fechas usa los 12 meses del servicio', async () => {
  const mc = mcFalso();
  await herramientas({ mc }).analisis_comprobantes.ejecutar({ cuit: CUIT }, admin());
  assert.deepStrictEqual(mc.pedidos[0][2], { desde: undefined, hasta: undefined, tipo: undefined });
});

// ---------- estado_caea ----------
test('estado_caea: CUIT sin CAEA lo dice y no inventa nada', async () => {
  const caea = { resumen: async () => ({ activo: false, caeas: [], pendientesInformar: 0 }) };
  const r = await herramientas({ caea: () => caea }).estado_caea.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.activo, false);
  assert.match(r.mensaje, /no usa CAEA/);
});

test('estado_caea: devuelve el resumen del servicio con el CUIT', async () => {
  const caea = { resumen: async (c) => ({ cuit: c, activo: true, alerta: 'urgente', caeas: [{ caea: '1' }], pendientesInformar: 2 }) };
  const r = await herramientas({ caea: () => caea }).estado_caea.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.alerta, 'urgente');
  assert.strictEqual(r.pendientesInformar, 2);
  assert.match(r.fuente, /CAEA/);
});

// ---------- facturador_pendientes ----------
const LOTES = [
  { id: 1, cuit: CUIT, nombre: 'Noviembre', resumen: { total: 3, pendientes: 2, emitidos: 1, recibidos: 0, rechazados: 0, rojo: 1, amarillo: 0, verde: 1 } },
  { id: 2, cuit: OTRO, nombre: 'Ajeno', resumen: { total: 1, pendientes: 1, emitidos: 0, recibidos: 0, rechazados: 0, rojo: 1, amarillo: 0, verde: 0 } },
  { id: 3, cuit: CUIT, nombre: 'Octubre', resumen: { total: 1, pendientes: 0, emitidos: 1, recibidos: 0, rechazados: 0, rojo: 0, amarillo: 0, verde: 0 } },
];
const DETALLES = {
  1: { id: 1, cuit: CUIT, nombre: 'Noviembre', items: [
    { id: 11, nombre: 'Dra. Uno', cuit: '20111111112', email: 'uno@ejemplo.com', periodo: '2026-11', importe_total: '1000', estado: 'pendiente', aging: { semaforo: 'VERDE', dias: 2 } },
    { id: 12, nombre: 'Dr. Dos', cuit: '20222222223', email: null, periodo: '2026-10', importe_total: '2000', estado: 'solicitado', aging: { semaforo: 'ROJO', dias: 20 } },
    { id: 13, nombre: 'Tres', cuit: null, email: null, periodo: '2026-11', importe_total: '3000', estado: 'emitido', aging: { semaforo: null, dias: null } },
  ] },
  2: { id: 2, cuit: OTRO, nombre: 'Ajeno', items: [{ id: 21, nombre: 'X', estado: 'pendiente', importe_total: '1', aging: { semaforo: 'ROJO', dias: 30 } }] },
};
const lotesFalso = { listar: async (cuit) => LOTES.filter((l) => !cuit || l.cuit === cuit), detalle: async (id) => DETALLES[id] };

test('facturador_pendientes: lista lo pendiente, el mas atrasado primero', async () => {
  const r = await herramientas({ lotes: () => lotesFalso }).facturador_pendientes.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.lotes.length, 2);
  assert.deepStrictEqual(r.totales, { pendientes: 2, rojo: 1, amarillo: 0, verde: 1 });
  assert.deepStrictEqual(r.pendientes.map((x) => [x.item, x.semaforo, x.dias]), [[12, 'ROJO', 20], [11, 'VERDE', 2]]);
  assert.strictEqual(r.pendientes[0].lote.nombre, 'Noviembre');
  assert.strictEqual(r.pendientes[0].importeTotal, 2000);
});

test('facturador_pendientes: filtra por semaforo y no muestra lotes de otros CUIT a una clave acotada', async () => {
  const t = herramientas({ lotes: () => lotesFalso }).facturador_pendientes;
  const r = await t.ejecutar({ semaforo: 'ROJO' }, acotado());
  assert.deepStrictEqual(r.pendientes.map((x) => x.item), [12]);
  assert.ok(r.lotes.every((l) => l.cuit === CUIT));
  await assert.rejects(t.ejecutar({ lote: 2 }, acotado()), /No autorizado/);
  await assert.rejects(t.ejecutar({ semaforo: 'AZUL' }, admin()), /semaforo/);
});

// ---------- chequeo_cliente ----------
function depsChequeo(o = {}) {
  return {
    mc: () => mcFalso({ corridas: o.corridas || [
      { id: 9, tipo: 'retenciones', estado: 'terminado', terminada_at: '2026-11-29T10:00:00Z', desde: '2026-09-01', hasta: '2026-11-29' },
      { id: 8, tipo: 'ambos', estado: 'terminado', terminada_at: '2026-11-28T10:00:00Z', desde: '2026-11-01', hasta: '2026-11-28' },
    ], credencial: o.credencial }),
    tenants: async () => o.tenants || [{ cuit: CUIT, nombre: 'CLIENTE', tieneCertificado: true, certVencido: false, diasParaVencer: 120, certVigenciaHasta: '2027-03-30' }],
    emisores: async () => o.emisor || { razonSocial: 'CLIENTE', domicilio: 'Calle 1', condicionIva: 'RI', iibb: '123', inicioActividades: '2020-01-01' },
    ventanilla: async () => { if (o.ventanillaFalla) throw new Error('ARCA no responde'); return { comunicaciones: o.comunicaciones || [] }; },
    caea: () => ({ resumen: async () => o.caea || { activo: false, caeas: [], pendientesInformar: 0, alerta: 'ok' } }),
    cola: async () => o.cola || [],
  };
}

test('chequeo_cliente: todo en orden -> sin alertas', async () => {
  const r = await herramientas(depsChequeo()).chequeo_cliente.ejecutar({ cuit: CUIT }, admin());
  assert.deepStrictEqual(r.alertas, []);
  assert.strictEqual(r.certificado.estado, 'vigente');
  assert.strictEqual(r.misComprobantes.ultimaSincronizacion.fecha, '2026-11-28T10:00:00Z');
  assert.strictEqual(r.misRetenciones.ultimaSincronizacion.fecha, '2026-11-29T10:00:00Z');
  assert.deepStrictEqual(r.datosFactura.faltan, []);
  assert.strictEqual(r.ventanilla.noLeidas, 0);
});

test('chequeo_cliente: junta las alertas de cada parte y una falla no rompe el resto', async () => {
  const r = await herramientas(depsChequeo({
    tenants: [{ cuit: CUIT, tieneCertificado: true, certVencido: false, diasParaVencer: 12, certVigenciaHasta: '2026-12-12' }],
    emisor: { razonSocial: 'CLIENTE' },
    credencial: { cargada: true, sincronizar: false, rechazada: '2026-11-20T00:00:00Z', rechazoMotivo: 'Clave incorrecta' },
    corridas: [{ id: 3, tipo: 'ambos', estado: 'error', error: 'ARCA no respondio', iniciada_at: '2026-11-20T00:00:00Z' }],
    ventanillaFalla: true,
    caea: { activo: true, caeas: [], pendientesInformar: 3, alerta: 'urgente' },
    cola: [{ estado: 'requiere_humano' }, { estado: 'pendiente' }, { estado: 'emitido' }],
  })).chequeo_cliente.ejecutar({ cuit: CUIT }, admin());
  const texto = r.alertas.join(' | ');
  assert.match(texto, /certificado vence en 12 días/);
  assert.match(texto, /rechazó la clave fiscal/);
  assert.match(texto, /nunca se bajó Mis Comprobantes/);
  assert.match(texto, /Mis Retenciones/);
  assert.match(texto, /Ingresos Brutos/);
  assert.match(texto, /CAEA/);
  assert.match(texto, /1 comprobante.*persona/);
  assert.strictEqual(r.ventanilla.error, 'ARCA no responde');
  assert.match(texto, /e-Ventanilla/);
});

test('chequeo_cliente: comunicaciones sin leer y certificado vencido', async () => {
  const r = await herramientas(depsChequeo({
    tenants: [{ cuit: CUIT, tieneCertificado: true, certVencido: true, diasParaVencer: -3, certVigenciaHasta: '2026-11-27' }],
    comunicaciones: [
      { idComunicacion: 1, asunto: 'Intimación', estadoDesc: 'No leída', fechaPublicacion: '2026-11-25' },
      { idComunicacion: 2, asunto: 'Aviso', estadoDesc: 'Leída', fechaPublicacion: '2026-11-20' },
    ],
  })).chequeo_cliente.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.certificado.estado, 'vencido');
  assert.strictEqual(r.ventanilla.noLeidas, 1);
  assert.deepStrictEqual(r.ventanilla.sinLeer.map((c) => c.asunto), ['Intimación']);
  assert.ok(r.alertas[0].match(/certificado.*venció/), 'lo mas grave primero');
  assert.ok(r.alertas.some((a) => /1 comunicación sin leer/.test(a)));
});

// ---------- catalogo ----------
test('fiscales: seis herramientas de solo lectura con esquema y descripcion', () => {
  const lista = crearHerramientasFiscales({ ayudas });
  assert.deepStrictEqual(lista.map((t) => t.nombre), ['mis_retenciones', 'posicion_iva', 'analisis_comprobantes', 'estado_caea', 'facturador_pendientes', 'chequeo_cliente']);
  for (const t of lista) {
    assert.match(t.descripcion, /Solo lectura\.$/);
    assert.strictEqual(t.esquema.type, 'object');
    assert.strictEqual(t.esquema.additionalProperties, false);
  }
});

// ---------- formatos que trae Postgres (prueba de humo 2.7.0) ----------
test('facturador_pendientes: los id BIGINT (texto en pg) salen como numero', async () => {
  const lotesPg = {
    listar: async () => [{ id: '7', cuit: CUIT, nombre: 'L', resumen: { pendientes: 1, rojo: 0, amarillo: 0, verde: 1 } }],
    detalle: async () => ({ id: '7', cuit: CUIT, nombre: 'L', items: [{ id: '70', estado: 'pendiente', importe_total: '5', aging: { semaforo: 'VERDE', dias: 1 } }] }),
  };
  const r = await herramientas({ lotes: () => lotesPg }).facturador_pendientes.ejecutar({ cuit: CUIT }, admin());
  assert.strictEqual(r.lotes[0].id, 7);
  assert.strictEqual(r.pendientes[0].item, 70);
  assert.strictEqual(r.pendientes[0].lote.id, 7);
});

test('chequeo_cliente: las fechas DATE de las corridas salen AAAA-MM-DD', async () => {
  const r = await herramientas(depsChequeo({ corridas: [
    { id: 2, tipo: 'ambos', estado: 'terminado', terminada_at: new Date('2026-11-29T10:00:00Z'), desde: new Date('2026-09-01T00:00:00Z'), hasta: new Date('2026-11-29T00:00:00Z') },
  ] })).chequeo_cliente.ejecutar({ cuit: CUIT }, admin());
  assert.deepStrictEqual(r.misComprobantes.ultimaSincronizacion, { fecha: '2026-11-29T10:00:00.000Z', desde: '2026-09-01', hasta: '2026-11-29', tipo: 'ambos', cantidad: null });
});
