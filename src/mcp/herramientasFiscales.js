'use strict';

// Herramientas MCP fiscales (2.7.0), de SOLO CONSULTA como todas las demas: leen lo que Arcanum ya
// tiene guardado (Mis Comprobantes, Mis Retenciones, CAEA, lotes, cola) y, en chequeo_cliente, la
// e-Ventanilla en vivo, sin abrir las comunicaciones. Ninguna emite ni cambia nada.
//
//   mis_retenciones       -> retenciones y percepciones del periodo, sumadas por impuesto y agente
//   posicion_iva          -> debito - credito - retenciones de IVA del mes (estimacion)
//   analisis_comprobantes -> indicadores, meses y principales clientes y proveedores
//   estado_caea           -> quincenas pedidas, que falta informar y cuanto falta para la fecha tope
//   facturador_pendientes -> lo pendiente del facturador masivo, el mas atrasado primero
//   chequeo_cliente       -> lo que hay que mirar de un CUIT antes de trabajar con el
//
// Los servicios se inyectan (crearHerramientasFiscales), asi se prueban sin base ni red. Los
// helpers de herramientas.js (validar CUIT, resolver el emisor) llegan en `ayudas` para no armar
// un require circular.

const { assertCuitAllowed } = require('../auth/permisos');
const { IMPUESTOS } = require('../services/mrParser');

// Codigos de Mis Retenciones que son IVA: 30 (IVA), 216 (SIRE - IVA) y 767 (SICORE: las
// retenciones y percepciones de IVA, tambien las aduaneras).
const IMPUESTOS_IVA = [30, 216, 767];
// Comprobantes clase C: los emite quien no liquida IVA (monotributo, exento).
const CLASE_C = [11, 12, 13, 15, 211, 212, 213];

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const ADMIN = ['superadmin', 'admin'];

function hoyAr(ahora) {
  return new Date(ahora().getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

function ultimoDia(anio, mes) {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

/**
 * Periodo pedido: `periodo` (AAAA-MM), o `desde` y `hasta` (AAAA-MM-DD, juntos). Sin nada, el mes
 * anterior completo: el que se declara.
 */
function periodoDe(args, hoyIso, { error }) {
  if (args.periodo) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(args.periodo));
    if (!m || +m[2] < 1 || +m[2] > 12) throw error('"periodo" debe tener la forma AAAA-MM (ej. 2026-10)');
    return { desde: `${m[1]}-${m[2]}-01`, hasta: `${m[1]}-${m[2]}-${String(ultimoDia(+m[1], +m[2])).padStart(2, '0')}` };
  }
  if (args.desde || args.hasta) {
    if (!args.desde || !args.hasta) throw error('"desde" y "hasta" van juntos (o usá "periodo": AAAA-MM)');
    for (const campo of ['desde', 'hasta']) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(args[campo]))) throw error(`"${campo}" debe tener la forma AAAA-MM-DD`);
    }
    if (args.desde > args.hasta) throw error('"desde" es posterior a "hasta"');
    return { desde: String(args.desde), hasta: String(args.hasta) };
  }
  const [a, m] = hoyIso.split('-').map(Number);
  const anio = m === 1 ? a - 1 : a;
  const mes = m === 1 ? 12 : m - 1;
  const mm = String(mes).padStart(2, '0');
  return { desde: `${anio}-${mm}-01`, hasta: `${anio}-${mm}-${String(ultimoDia(anio, mes)).padStart(2, '0')}` };
}

function nombreImpuesto(codigo, texto) {
  if (codigo != null && IMPUESTOS[codigo]) return IMPUESTOS[codigo];
  const t = String(texto || '').replace(/^\d+\s*-\s*/, '').trim();
  return t || (codigo != null ? `Impuesto ${codigo}` : 'Sin impuesto');
}

/** Retenciones (de misComprobantes.retenciones) -> filtradas, totales por tipo, impuesto y agente. */
function resumirRetenciones(lista, filtros = {}, fechaIso = (v) => v) {
  const filas = (lista || []).filter((x) => (filtros.impuesto == null || Number(x.codigoImpuesto) === Number(filtros.impuesto))
    && (!filtros.tipo || (filtros.tipo === 'retencion' ? /^Ret/ : /^Perc/).test(x.tipo || ''))
    && (!filtros.agente || String(x.cuitAgente || '') === filtros.agente));
  const porTipo = { retencion: 0, percepcion: 0 };
  const imp = new Map();
  const ag = new Map();
  let total = 0;
  for (const x of filas) {
    const v = Number(x.importe) || 0;
    total += v;
    if (/^Ret/.test(x.tipo || '')) porTipo.retencion += v;
    else if (/^Perc/.test(x.tipo || '')) porTipo.percepcion += v;
    const ci = x.codigoImpuesto == null ? null : Number(x.codigoImpuesto);
    const i = imp.get(ci) || { codigo: ci, impuesto: nombreImpuesto(ci, x.impuesto), cantidad: 0, total: 0 };
    i.cantidad += 1; i.total += v;
    imp.set(ci, i);
    const ka = x.cuitAgente || x.agente || '?';
    const a = ag.get(ka) || { cuit: x.cuitAgente || null, nombre: x.agente || null, cantidad: 0, total: 0 };
    a.cantidad += 1; a.total += v;
    if (!a.nombre && x.agente) a.nombre = x.agente;
    ag.set(ka, a);
  }
  const ordenar = (m) => [...m.values()].map((x) => ({ ...x, total: r2(x.total) })).sort((a, b) => b.total - a.total);
  const detalle = [...filas].sort((a, b) => String(fechaIso(b.fecha)).localeCompare(String(fechaIso(a.fecha)))).map((x) => ({
    fecha: fechaIso(x.fecha),
    tipo: x.tipo || null,
    impuesto: { codigo: x.codigoImpuesto ?? null, nombre: nombreImpuesto(x.codigoImpuesto, x.impuesto) },
    regimen: x.regimen || (x.codigoRegimen != null ? String(x.codigoRegimen) : null),
    importe: r2(x.importe),
    agente: { cuit: x.cuitAgente || null, nombre: x.agente || null },
    certificado: x.certificado || null,
    comprobante: x.comprobante || null,
  }));
  return {
    cantidad: filas.length,
    total: r2(total),
    porTipo: { retencion: r2(porTipo.retencion), percepcion: r2(porTipo.percepcion) },
    porImpuesto: ordenar(imp),
    porAgente: ordenar(ag),
    detalle,
  };
}

/**
 * Posicion de IVA del mes. Las retenciones y percepciones se descuentan del impuesto a pagar; si
 * sobran (o si el saldo tecnico ya es a favor) quedan como saldo de libre disponibilidad: no
 * agrandan el saldo tecnico a favor.
 */
function calcularPosicionIva({ debito, credito, retencionesIva }) {
  const saldoTecnico = r2(debito - credito);
  const ret = r2(retencionesIva);
  const resultado = r2(Math.max(saldoTecnico, 0) - ret);
  return {
    debitoFiscal: r2(debito),
    creditoFiscal: r2(credito),
    saldoTecnico,
    saldoTecnicoAFavor: saldoTecnico < 0 ? r2(-saldoTecnico) : 0,
    retencionesYPercepciones: ret,
    aPagar: resultado > 0 ? resultado : 0,
    saldoLibreDisponibilidad: resultado < 0 ? r2(-resultado) : 0,
  };
}

/** "falta del X al Y" a partir de la cobertura de una sincronizacion. */
function textoFaltan(cob) {
  return (cob.faltan || []).map((f) => (f.desde === f.hasta ? `el ${f.desde}` : `del ${f.desde} al ${f.hasta}`)).join(', ');
}

function cobertura(cob, nombre) {
  if (!cob) return { completo: null, aviso: null };
  if (cob.cubre) return { completo: true, aviso: null };
  if (!cob.sincronizado) return { completo: false, aviso: `Nunca se bajaron ${nombre} para este CUIT: el resultado sale vacío o incompleto.` };
  return { completo: false, aviso: `Faltan ${nombre} ${textoFaltan(cob)}: el resultado está incompleto. Sincronizalo desde el panel.` };
}

const fechaTexto = (v) => (v instanceof Date ? v.toISOString() : v || null);

/** Corridas de Mis Comprobantes o Mis Retenciones (de la mas nueva a la mas vieja) -> estado. */
function estadoSincronizacion(corridas, ahora, fechaIso = (v) => v) {
  const ok = corridas.find((c) => c.estado === 'terminado');
  const ultima = corridas[0] || null;
  const dias = ok && ok.terminada_at ? Math.floor((ahora().getTime() - new Date(ok.terminada_at).getTime()) / 86400000) : null;
  return {
    ultimaSincronizacion: ok ? { fecha: fechaTexto(ok.terminada_at), desde: fechaIso(ok.desde), hasta: fechaIso(ok.hasta), tipo: ok.tipo, cantidad: ok.cantidad ?? null } : null,
    diasDesdeLaUltima: dias,
    ultimaCorrida: ultima ? { estado: ultima.estado, fecha: fechaTexto(ultima.terminada_at || ultima.iniciada_at), error: ultima.estado === 'error' ? String(ultima.error || '').slice(0, 300) : null } : null,
  };
}

function leida(desc) {
  const e = String(desc || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (!e.includes('leid')) return null;
  return !/\bno\s+leid/.test(e);
}

function crearHerramientasFiscales(deps = {}) {
  const { ayudas } = deps;
  const { cuit11, error, resolverEmisor, fechaIso, TIPOS } = ayudas;
  const ahora = deps.ahora || (() => new Date());
  const mc = deps.mc || (() => require('../services/misComprobantes').servicio());
  const caea = deps.caea || (() => require('../services/caea').servicio());
  const lotes = deps.lotes || (() => require('../services/lotes'));
  const tenantsLista = deps.tenants || (async () => {
    const { config } = require('../config');
    return require('../auth/tenants').list(config.env);
  });
  const emisor = deps.emisores || (async (cuit) => require('../services/emisores').get(cuit));
  const ventanilla = deps.ventanilla || (async (cuit, o) => {
    const { config } = require('../config');
    return require('../services/eventanilla').consultarComunicaciones(cuit, { ...o, entorno: config.env });
  });
  const cola = deps.cola || (async (cuit) => require('../services/colaEmision').servicio().listar({ cuit, limite: 200 }));
  const cuitsCon = deps.cuitsCon || (async (fuente) => {
    const tabla = fuente === 'mr' ? 'mr_retenciones' : 'mc_comprobantes';
    const { rows } = await require('../db').query(`SELECT DISTINCT cuit FROM ${tabla} ORDER BY cuit`);
    return rows.map((r) => r.cuit);
  });

  const limitado = (p) => !ADMIN.includes(p.role) && Array.isArray(p.cuitAllow) && p.cuitAllow.length > 0;

  /** El CUIT titular de datos ya bajados: el indicado o, si falta, el unico con datos que ve la clave. */
  async function titular(ctx, valor, fuente) {
    let cuit;
    if (valor) {
      cuit = cuit11(valor, 'cuit');
    } else {
      let lista = await cuitsCon(fuente);
      if (limitado(ctx.principal)) lista = lista.filter((c) => ctx.principal.cuitAllow.includes(c));
      const que = fuente === 'mr' ? 'Mis Retenciones' : 'Mis Comprobantes';
      if (lista.length !== 1) throw error(lista.length ? `Hay ${lista.length} CUITs con ${que}; indicá "cuit": ${lista.join(', ')}.` : `Todavía no se bajó ${que} para ningún CUIT.`);
      cuit = lista[0];
    }
    assertCuitAllowed(ctx.principal, cuit);
    ctx.cuit = cuit;
    return cuit;
  }

  async function cuitConsultado(ctx, valor) {
    if (!valor) {
      const c = await resolverEmisor(ctx, undefined, 'cuit');
      ctx.cuit = c;
      return c;
    }
    const c = cuit11(valor, 'cuit');
    assertCuitAllowed(ctx.principal, c);
    ctx.cuit = c;
    return c;
  }

  const periodoEsquema = {
    periodo: { type: 'string', description: 'Opcional. Mes, AAAA-MM. Por defecto, el mes anterior completo.' },
    desde: { type: 'string', description: 'Opcional, en lugar de "periodo". Fecha mínima, AAAA-MM-DD (va con "hasta").' },
    hasta: { type: 'string', description: 'Opcional, en lugar de "periodo". Fecha máxima, AAAA-MM-DD (va con "desde").' },
  };

  // ---------- mis_retenciones ----------
  const misRetenciones = {
    nombre: 'mis_retenciones',
    titulo: 'Mis Retenciones (retenciones y percepciones sufridas)',
    descripcion:
      'Retenciones y percepciones que los agentes le informaron a ARCA para un CUIT, tal como Arcanum las bajó de Mis '
      + 'Retenciones. JSON con el total, lo retenido y lo percibido por separado, los totales por impuesto (IVA, SIRE, SICORE, '
      + 'Ganancias, etc.) y por agente (con su nombre del padrón), y si el período está bajado entero. Las anulaciones restan. '
      + 'Con "detalle": true trae también hasta 50 movimientos, el más nuevo primero. Por defecto, el mes anterior. No entra '
      + 'a ARCA ni dispara una sincronización. Solo lectura.',
    esquema: {
      type: 'object',
      properties: {
        cuit: { type: 'string', description: 'CUIT al que le retuvieron. Opcional si Arcanum tiene uno solo con Mis Retenciones.' },
        ...periodoEsquema,
        impuesto: { type: 'integer', description: 'Opcional. Código de impuesto: 767 SICORE (IVA), 216 SIRE - IVA, 217 Ganancias, 353 Seguridad social, etc.' },
        tipo: { type: 'string', enum: ['retencion', 'percepcion'], description: 'Opcional. Solo retenciones o solo percepciones.' },
        agente: { type: 'string', description: 'Opcional. CUIT del agente que retuvo o percibió.' },
        detalle: { type: 'boolean', description: 'Opcional. true para traer los movimientos (hasta 50).' },
      },
      additionalProperties: false,
    },
    async ejecutar(args, ctx) {
      if (args.tipo && !['retencion', 'percepcion'].includes(args.tipo)) throw error('"tipo" debe ser retencion o percepcion');
      const agente = args.agente ? cuit11(args.agente, 'agente') : null;
      const cuit = await titular(ctx, args.cuit, 'mr');
      const per = periodoDe(args, hoyAr(ahora), ayudas);
      const r = await mc().retenciones(cuit, per);
      const res = resumirRetenciones(r.retenciones, { impuesto: args.impuesto, tipo: args.tipo, agente }, fechaIso);
      const cob = cobertura(r.cobertura, 'las retenciones de Mis Retenciones');
      const { detalle, ...totales } = res;
      return {
        cuit,
        periodo: per,
        filtros: { impuesto: args.impuesto ?? null, tipo: args.tipo || null, agente },
        ...totales,
        porAgente: totales.porAgente.slice(0, 20),
        ...(args.detalle === true ? { detalle: detalle.slice(0, 50) } : {}),
        completo: cob.completo,
        ...(cob.completo === false ? { faltaBajar: (r.cobertura && r.cobertura.faltan) || [], aviso: cob.aviso } : {}),
        ...(r.truncado ? { truncado: true } : {}),
        ultimaSincronizacion: r.cobertura && r.cobertura.ultimaSincronizacion ? r.cobertura.ultimaSincronizacion : null,
        fuente: 'Mis Retenciones de ARCA, bajado por Arcanum (nombres de los agentes: padrón A5)',
      };
    },
  };

  // ---------- posicion_iva ----------
  const posicionIva = {
    nombre: 'posicion_iva',
    titulo: 'Posición de IVA estimada del mes',
    descripcion:
      'Estimación del IVA de un mes para un responsable inscripto, con lo que Arcanum ya bajó: débito fiscal (IVA de los '
      + 'comprobantes emitidos en Mis Comprobantes), menos crédito fiscal (IVA de los recibidos), menos las retenciones y '
      + 'percepciones de IVA de Mis Retenciones (códigos 30, 216 y 767). JSON con saldo técnico, retenciones, monto a pagar o '
      + 'saldo de libre disponibilidad, el detalle de las retenciones de IVA, si los datos del mes están completos y las '
      + 'advertencias. No suma saldos de meses anteriores: no reemplaza la declaración jurada. Por defecto, el mes anterior. '
      + 'Solo lectura.',
    esquema: {
      type: 'object',
      properties: {
        cuit: { type: 'string', description: 'CUIT del responsable inscripto. Opcional si Arcanum tiene uno solo con Mis Comprobantes.' },
        ...periodoEsquema,
      },
      additionalProperties: false,
    },
    async ejecutar(args, ctx) {
      const cuit = await titular(ctx, args.cuit, 'mc');
      const per = periodoDe(args, hoyAr(ahora), ayudas);
      const m = mc();
      const [a, r, em, re] = await Promise.all([
        m.analisis(cuit, per), m.retenciones(cuit, per),
        m.emitidos(cuit, { ...per, limite: 1 }), m.recibidos(cuit, { ...per, limite: 1 }),
      ]);
      const deIva = (r.retenciones || []).filter((x) => IMPUESTOS_IVA.includes(Number(x.codigoImpuesto)));
      const ret = resumirRetenciones(deIva, {}, fechaIso);
      const calc = calcularPosicionIva({ debito: a.kpis.ivaDebito, credito: a.kpis.ivaCredito, retencionesIva: ret.total });
      const tiposEmitidos = (a.porTipo || []).filter((t) => t.tipo === 'emitido');
      const aplica = !(tiposEmitidos.length && tiposEmitidos.every((t) => CLASE_C.includes(Number(t.cbteTipo))));
      const coberturas = [
        cobertura(em.cobertura, 'los comprobantes emitidos'),
        cobertura(re.cobertura, 'los comprobantes recibidos'),
        cobertura(r.cobertura, 'las retenciones de Mis Retenciones'),
      ];
      const advertencias = coberturas.map((c) => c.aviso).filter(Boolean);
      if (!aplica) advertencias.push('Los comprobantes emitidos son todos clase C (monotributo o exento): este CUIT no liquida IVA y este cálculo no aplica.');
      advertencias.push('Es una estimación: toma como crédito fiscal todo el IVA de los comprobantes recibidos, no suma saldos a favor de meses anteriores, ni retenciones o percepciones que no estén en Mis Retenciones (por ejemplo, las bancarias), ni ajustes. No reemplaza la declaración jurada.');
      return {
        cuit,
        periodo: per,
        aplica,
        ...calc,
        detalleRetenciones: ret.porImpuesto,
        comprobantes: { emitidos: a.kpis.cantEmitidos, recibidos: a.kpis.cantRecibidos },
        completo: coberturas.every((c) => c.completo !== false),
        advertencias,
        fuente: 'Mis Comprobantes y Mis Retenciones de ARCA, bajados por Arcanum',
      };
    },
  };

  // ---------- analisis_comprobantes ----------
  const principales = (rk) => ({
    principales: (rk.items || []).map((x) => ({ cuit: x.docNro || null, nombre: x.nombre || null, total: x.total, cantidad: x.cantidad })),
    otros: rk.otros,
    concentracion: rk.concentracion,
  });
  const analisis = {
    nombre: 'analisis_comprobantes',
    titulo: 'Análisis de comprobantes (clientes, proveedores, meses)',
    descripcion:
      'Análisis de lo emitido y recibido por un CUIT según Mis Comprobantes (ya bajado por Arcanum): facturado y comprado '
      + 'en pesos contra el período anterior de igual largo, IVA débito y crédito, notas de crédito, evolución mes a mes, los 5 '
      + 'principales clientes y proveedores (con cuánto se concentra en el primero) y totales por tipo de comprobante. Las '
      + 'notas de crédito restan y la moneda extranjera se pasa a pesos con su cotización. Por defecto, los últimos 12 meses '
      + '(hasta 2 años). No entra a ARCA. Solo lectura.',
    esquema: {
      type: 'object',
      properties: {
        cuit: { type: 'string', description: 'CUIT del contribuyente. Opcional si Arcanum tiene uno solo con Mis Comprobantes.' },
        desde: { type: 'string', description: 'Opcional. Fecha mínima, AAAA-MM-DD.' },
        hasta: { type: 'string', description: 'Opcional. Fecha máxima, AAAA-MM-DD.' },
        tipo: { type: 'string', enum: ['emitido', 'recibido'], description: 'Opcional. Solo emitidos o solo recibidos.' },
      },
      additionalProperties: false,
    },
    async ejecutar(args, ctx) {
      for (const campo of ['desde', 'hasta']) {
        if (args[campo] && !/^\d{4}-\d{2}-\d{2}$/.test(String(args[campo]))) throw error(`"${campo}" debe tener la forma AAAA-MM-DD`);
      }
      if (args.tipo && !['emitido', 'recibido'].includes(args.tipo)) throw error('"tipo" debe ser emitido o recibido');
      const cuit = await titular(ctx, args.cuit, 'mc');
      const a = await mc().analisis(cuit, { desde: args.desde || undefined, hasta: args.hasta || undefined, tipo: args.tipo || undefined });
      return {
        cuit,
        periodo: a.periodo,
        periodoAnterior: a.anterior,
        indicadores: a.kpis,
        porMes: a.porMes,
        clientes: principales(a.clientes || {}),
        proveedores: principales(a.proveedores || {}),
        porTipo: (a.porTipo || []).map((t) => ({ ...t, tipoNombre: TIPOS[t.cbteTipo] || null })),
        total: a.total,
        fuente: 'Mis Comprobantes de ARCA, bajado por Arcanum',
      };
    },
  };

  // ---------- estado_caea ----------
  const estadoCaea = {
    nombre: 'estado_caea',
    titulo: 'Estado del CAEA',
    descripcion:
      'Cómo está el CAEA (código de autorización anticipado, para facturar cuando ARCA no responde) de un CUIT: si está '
      + 'prendido, si ya tiene el de esta quincena y el de la próxima, y por cada CAEA pedido su vigencia, la fecha tope para '
      + 'informar, los días que faltan, los comprobantes emitidos con él, los que faltan informar (y los que ARCA rechazó al '
      + 'informar) y si falta informarlo "sin movimiento". Alerta: ok, pendiente, urgente (2 días o menos) o tope_vencido. '
      + 'Lee lo guardado en Arcanum: no consulta a ARCA ni informa nada. Solo lectura.',
    esquema: {
      type: 'object',
      properties: { cuit: { type: 'string', description: 'CUIT con certificado en Arcanum. Opcional si hay uno solo.' } },
      additionalProperties: false,
    },
    async ejecutar(args, ctx) {
      const cuit = await cuitConsultado(ctx, args.cuit);
      const r = await caea().resumen(cuit);
      const fuente = 'CAEA guardado en Arcanum (no consulta a ARCA)';
      if (!r.activo && !(r.caeas || []).length && !r.pendientesInformar) {
        return { cuit, activo: false, mensaje: 'Este CUIT no usa CAEA: está apagado y nunca se pidió uno.', fuente };
      }
      return { ...r, cuit, fuente };
    },
  };

  // ---------- facturador_pendientes ----------
  const SEMAFOROS = ['ROJO', 'AMARILLO', 'VERDE'];
  const facturador = {
    nombre: 'facturador_pendientes',
    titulo: 'Facturador masivo: lo pendiente',
    descripcion:
      'Lo que sigue pendiente en el facturador masivo de Arcanum (pedidos de factura a profesionales o clientes): por cada '
      + 'lote, cuántos hay pendientes, emitidos, recibidos y rechazados y su semáforo de atraso (verde menos de 5 días, '
      + 'amarillo de 5 a 15, rojo más de 15), y la lista de hasta 50 pendientes, el más atrasado primero, con nombre, CUIT, '
      + 'correo, período, importe y días de atraso. Sirve para saber a quién reclamar. No emite ni manda correos. Solo lectura.',
    esquema: {
      type: 'object',
      properties: {
        cuit: { type: 'string', description: 'Opcional. CUIT dueño de los lotes.' },
        lote: { type: 'integer', minimum: 1, description: 'Opcional. Un lote puntual, por su id.' },
        semaforo: { type: 'string', enum: SEMAFOROS, description: 'Opcional. Solo los pendientes con ese semáforo.' },
      },
      additionalProperties: false,
    },
    async ejecutar(args, ctx) {
      const semaforo = args.semaforo ? String(args.semaforo).toUpperCase() : null;
      if (semaforo && !SEMAFOROS.includes(semaforo)) throw error('"semaforo" debe ser ROJO, AMARILLO o VERDE');
      const p = ctx.principal;
      const L = lotes();
      let lista;
      let detalles;
      if (args.lote) {
        const id = parseInt(args.lote, 10);
        if (!Number.isFinite(id) || id <= 0) throw error('"lote" debe ser un número entero positivo');
        const d = await L.detalle(id);
        if (!d) throw error(`No existe el lote ${id}`);
        assertCuitAllowed(p, d.cuit);
        ctx.cuit = d.cuit;
        lista = [{ id: d.id, cuit: d.cuit, nombre: d.nombre, created_at: d.created_at, resumen: d.resumen || null }];
        detalles = [d];
      } else {
        const cuit = args.cuit ? cuit11(args.cuit, 'cuit') : undefined;
        if (cuit) { assertCuitAllowed(p, cuit); ctx.cuit = cuit; }
        lista = await L.listar(cuit);
        if (limitado(p)) lista = lista.filter((l) => p.cuitAllow.includes(l.cuit));
        detalles = await Promise.all(lista.filter((l) => l.resumen && l.resumen.pendientes > 0).slice(0, 10).map((l) => L.detalle(l.id)));
      }
      const totales = { pendientes: 0, rojo: 0, amarillo: 0, verde: 0 };
      for (const l of lista) for (const k of Object.keys(totales)) totales[k] += Number(l.resumen && l.resumen[k]) || 0;
      const pendientes = [];
      for (const d of detalles) {
        for (const it of d.items || []) {
          if (!['pendiente', 'solicitado'].includes(it.estado)) continue;
          const ag = it.aging || {};
          if (semaforo && ag.semaforo !== semaforo) continue;
          pendientes.push({
            lote: { id: Number(d.id), nombre: d.nombre || null },
            item: Number(it.id),
            nombre: it.nombre || null,
            cuit: it.cuit || (it.doc_nro && it.doc_nro !== '0' ? it.doc_nro : null),
            email: it.email || null,
            periodo: it.periodo || null,
            importeTotal: it.importe_total == null ? null : Number(it.importe_total),
            estado: it.estado,
            dias: ag.dias ?? null,
            semaforo: ag.semaforo || null,
          });
        }
      }
      pendientes.sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
      return {
        filtros: { cuit: args.cuit ? cuit11(args.cuit, 'cuit') : null, lote: args.lote || null, semaforo },
        totales,
        lotes: lista.slice(0, 50).map((l) => ({ id: Number(l.id), cuit: l.cuit, nombre: l.nombre || null, creado: fechaTexto(l.created_at), ...(l.resumen || {}) })),
        pendientes: pendientes.slice(0, 50),
        ...(pendientes.length > 50 ? { hayMas: pendientes.length - 50 } : {}),
        fuente: 'Facturador masivo de Arcanum',
      };
    },
  };

  // ---------- chequeo_cliente ----------
  const chequeo = {
    nombre: 'chequeo_cliente',
    titulo: 'Chequeo de un cliente',
    descripcion:
      'Lo que conviene mirar de un CUIT antes de trabajar con él, en una sola respuesta: vencimiento del certificado, si la '
      + 'clave fiscal está cargada o ARCA la rechazó, cuándo se bajaron por última vez Mis Comprobantes y Mis Retenciones (y '
      + 'si la última corrida falló), datos que faltan para el PDF de las facturas, comunicaciones sin leer en la e-Ventanilla '
      + 'de los últimos 30 días (consulta en vivo, sin abrirlas: no las marca leídas), el estado del CAEA y lo trabado en la '
      + 'cola de emisión. JSON con "alertas" (lo más grave primero) y el detalle de cada parte; si una parte no se puede '
      + 'revisar, lo dice y sigue con las demás. Solo lectura.',
    esquema: {
      type: 'object',
      properties: { cuit: { type: 'string', description: 'CUIT del cliente. Opcional si la clave ve un solo CUIT con certificado.' } },
      additionalProperties: false,
    },
    async ejecutar(args, ctx) {
      const cuit = await cuitConsultado(ctx, args.cuit);
      const alertas = [];
      const alerta = (nivel, texto) => alertas.push({ nivel, texto });
      const parte = async (nombre, fn) => {
        try {
          return await fn();
        } catch (e) {
          const msg = String((e && e.message) || e).slice(0, 200);
          alerta(3, `No se pudo revisar ${nombre}: ${msg}`);
          return { error: msg };
        }
      };

      let tenant = null;
      const certificado = await parte('el certificado', async () => {
        tenant = (await tenantsLista()).find((t) => t.cuit === cuit) || null;
        if (!tenant) {
          alerta(3, 'El CUIT no está dado de alta en Arcanum: no puede facturar ni consultar a ARCA por web service.');
          return { estado: 'no cargado' };
        }
        const vence = fechaIso(tenant.certVigenciaHasta);
        const estado = !tenant.tieneCertificado ? 'sin certificado' : tenant.certVencido ? 'vencido' : tenant.diasParaVencer <= 30 ? 'por vencer' : 'vigente';
        if (estado === 'vencido') alerta(1, `El certificado venció el ${vence}: no se puede facturar ni consultar a ARCA con este CUIT.`);
        else if (estado === 'por vencer') alerta(2, `El certificado vence en ${tenant.diasParaVencer} días (${vence}): hay que renovarlo.`);
        else if (estado === 'sin certificado') alerta(3, 'No tiene certificado cargado: no puede facturar ni consultar a ARCA por web service.');
        return { estado, vence, diasParaVencer: tenant.diasParaVencer ?? null };
      });
      const nombre = tenant && tenant.nombre ? tenant.nombre : null;

      const datosFactura = await parte('los datos del PDF', async () => {
        const { faltantesEmisor } = require('../services/datosImpresion');
        const faltan = faltantesEmisor(await emisor(cuit)).map((c) => c.etiqueta);
        if (faltan.length) alerta(3, `Faltan datos para el PDF de las facturas: ${faltan.join(', ')}.`);
        return { faltan };
      });

      let corridas = [];
      const credencial = await parte('la clave fiscal', async () => {
        const m = mc();
        const [cred, cs] = await Promise.all([m.estadoCredencial(cuit), m.corridas(cuit, 50)]);
        corridas = cs || [];
        if (cred.rechazada) alerta(1, `ARCA rechazó la clave fiscal guardada${cred.rechazoMotivo ? ` (${cred.rechazoMotivo})` : ''}: hay que cargarla de nuevo para bajar Mis Comprobantes y Mis Retenciones.`);
        else if (!cred.cargada) alerta(3, 'No tiene la clave fiscal cargada: Arcanum no puede bajar Mis Comprobantes ni Mis Retenciones.');
        return { cargada: !!cred.cargada, sincronizacionDiaria: !!cred.sincronizar, rechazada: fechaTexto(cred.rechazada), motivoRechazo: cred.rechazoMotivo || null };
      });
      const sincro = (servicio, filtro) => {
        const s = estadoSincronizacion(corridas.filter(filtro), ahora, fechaIso);
        if (credencial.error) return s;
        if (!s.ultimaSincronizacion) alerta(3, `Para este CUIT nunca se bajó ${servicio}.`);
        else if (s.diasDesdeLaUltima > 7) alerta(3, `${servicio} se bajó por última vez hace ${s.diasDesdeLaUltima} días.`);
        if (s.ultimaCorrida && s.ultimaCorrida.estado === 'error') alerta(2, `La última sincronización de ${servicio} falló${s.ultimaCorrida.error ? `: ${s.ultimaCorrida.error}` : ''}.`);
        return s;
      };
      const misComprobantes = { ...sincro('Mis Comprobantes', (c) => c.tipo !== 'retenciones'), credencial };
      const misRetenciones = sincro('Mis Retenciones', (c) => c.tipo === 'retenciones');

      let ventanillaInfo;
      if (tenant && tenant.tieneCertificado) {
        ventanillaInfo = await parte('la e-Ventanilla', async () => {
          const desde = new Date(ahora().getTime() - 30 * 86400000).toISOString().slice(0, 10);
          const r = await ventanilla(cuit, { desde });
          const sinLeer = (r.comunicaciones || []).filter((c) => leida(c.estadoDesc) === false)
            .sort((a, b) => String(b.fechaPublicacion || '').localeCompare(String(a.fechaPublicacion || '')));
          if (sinLeer.length) alerta(2, `Hay ${sinLeer.length} ${sinLeer.length === 1 ? 'comunicación' : 'comunicaciones'} sin leer en la e-Ventanilla (últimos 30 días).`);
          return {
            noLeidas: sinLeer.length,
            sinLeer: sinLeer.slice(0, 10).map((c) => ({ id: c.idComunicacion, fecha: c.fechaPublicacion || null, vence: c.fechaVencimiento || null, asunto: c.asunto || null, organismo: c.sistemaPublicadorDesc || null })),
          };
        });
      } else {
        ventanillaInfo = { revisada: false, motivo: 'Sin certificado no se puede consultar la e-Ventanilla.' };
      }

      const caeaInfo = await parte('el CAEA', async () => {
        const r = await caea().resumen(cuit);
        if (r.alerta === 'tope_vencido') alerta(1, 'CAEA: pasó la fecha tope y queda algo sin informar a ARCA.');
        else if (r.alerta === 'urgente') alerta(1, 'CAEA: faltan 2 días o menos para la fecha tope y queda algo sin informar.');
        else if (r.alerta === 'pendiente') alerta(3, `CAEA: hay ${r.pendientesInformar} comprobantes sin informar (todavía hay tiempo).`);
        return { activo: !!r.activo, alerta: r.alerta || 'ok', pendientesInformar: r.pendientesInformar || 0 };
      });

      const colaInfo = await parte('la cola de emisión', async () => {
        const porEstado = {};
        for (const x of await cola(cuit)) porEstado[x.estado] = (porEstado[x.estado] || 0) + 1;
        const humano = porEstado.requiere_humano || 0;
        const esperando = (porEstado.pendiente || 0) + (porEstado.procesando || 0);
        if (humano) alerta(2, `Hay ${humano} ${humano === 1 ? 'comprobante' : 'comprobantes'} en la cola de emisión que necesitan que una persona los revise.`);
        if (esperando) alerta(3, `Hay ${esperando} ${esperando === 1 ? 'comprobante esperando' : 'comprobantes esperando'} que ARCA vuelva para emitirse.`);
        return { porEstado };
      });

      return {
        cuit,
        nombre,
        alertas: alertas.sort((a, b) => a.nivel - b.nivel).map((a) => a.texto),
        certificado,
        datosFactura,
        misComprobantes,
        misRetenciones,
        ventanilla: ventanillaInfo,
        caea: caeaInfo,
        colaEmision: colaInfo,
        fuente: 'Arcanum (lo guardado) y la e-Ventanilla de ARCA (en vivo)',
      };
    },
  };

  return [misRetenciones, posicionIva, analisis, estadoCaea, facturador, chequeo];
}

module.exports = {
  crearHerramientasFiscales,
  _internos: { periodoDe, resumirRetenciones, calcularPosicionIva, estadoSincronizacion, IMPUESTOS_IVA },
};
