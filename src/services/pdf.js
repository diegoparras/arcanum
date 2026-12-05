'use strict';

// Representacion impresa legal del comprobante (RG 1415 / 5616 / 4892 / 5866):
//  - Datos del emisor (razon social, condicion IVA, CUIT, IIBB, inicio act.)
//  - Datos del receptor con su CONDICION FRENTE AL IVA (obligatoria)
//  - Discriminacion de IVA por alicuota (comprobantes A/M) o total (B/C)
//  - Periodo facturado (servicios), condicion de venta
//  - Leyendas: "A CONSUMIDOR FINAL" (RG 5866, >= umbral) y Ley 27.743 (B/C a CF)
//  - CAE + vencimiento, QR de ARCA (RG 4892) y codigo de barras Interleaved 2of5

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { config } = require('../config');
const { condicionIvaLabel } = require('./reglas-comprobante');

const TINTA = '#1c1a17';
const GRIS = '#6b6358';
const LINEA = '#c9c3b8';

const { ARCA_PATHS, TIPOS, LETRA, condicionEmisor, DOC_TIPO, money, numero, tributosDetalle, datosFce, ymd, isoFecha, qrUrl } = require('./pdfComun');

// --- Codigo de barras Interleaved 2 of 5 (RG 1415) ---
const I25 = { 0: 'NNWWN', 1: 'WNNNW', 2: 'NWNNW', 3: 'WWNNN', 4: 'NNWNW', 5: 'WNWNN', 6: 'NWWNN', 7: 'NNNWW', 8: 'WNNWN', 9: 'NWNWN' };
function digitoVerificadorAfip(num) {
  // Modulo 10: posiciones impares (desde la derecha) x3 + pares, complemento a 10.
  let impares = 0;
  let pares = 0;
  const rev = num.split('').reverse();
  for (let i = 0; i < rev.length; i++) {
    const d = Number(rev[i]);
    if (i % 2 === 0) impares += d; else pares += d;
  }
  const total = impares * 3 + pares;
  return String((10 - (total % 10)) % 10);
}
function drawBarcode(doc, cmp) {
  try {
    const base =
      String(cmp.cuit).padStart(11, '0') +
      String(cmp.tipo_cbte).padStart(3, '0') +
      String(cmp.punto_venta).padStart(4, '0') +
      String(cmp.cae || '0').padStart(14, '0') +
      isoFecha(cmp.cae_vto).replace(/-/g, '').padStart(8, '0');
    let data = base + digitoVerificadorAfip(base);
    if (data.length % 2 !== 0) data = '0' + data;

    const x0 = 40;
    const y0 = 752;
    const height = 30;
    const narrow = 1.05;
    const wide = narrow * 3;
    let x = x0;
    const bar = (w, on) => { if (on) doc.rect(x, y0, w, height).fill(TINTA); x += w; };
    // Start: N N (barra-espacio-barra-espacio angostos)
    bar(narrow, true); bar(narrow, false); bar(narrow, true); bar(narrow, false);
    for (let i = 0; i < data.length; i += 2) {
      const b = I25[data[i]];
      const s = I25[data[i + 1]];
      for (let k = 0; k < 5; k++) {
        bar(b[k] === 'W' ? wide : narrow, true);
        bar(s[k] === 'W' ? wide : narrow, false);
      }
    }
    // Stop: W N N
    bar(wide, true); bar(narrow, false); bar(narrow, true);
    doc.fillColor(GRIS).fontSize(6).text(data, x0, y0 + height + 2);
  } catch {
    // El codigo de barras es best-effort: nunca debe romper el PDF.
  }
}

/**
 * Devuelve un Buffer con el PDF del comprobante.
 * @param {object} cmp        fila de comprobantes (con raw)
 * @param {object} [emisorDe] datos fiscales del emisor de ESE CUIT (multi-emisor).
 *                            Si no se pasa, cae al emisor global por env.
 */
async function generarArcanum(cmp, emisorDe) {
  const raw = cmp.raw || {};
  const tipo = Number(cmp.tipo_cbte);
  const letra = LETRA[tipo] || 'X';
  const tipoNombre = TIPOS[tipo] || `COMPROBANTE TIPO ${tipo}`;
  const discrimina = letra === 'A' || letra === 'M'; // A/M discriminan IVA
  const emisor = (emisorDe && Object.keys(emisorDe).length ? emisorDe : config.emisor) || {};

  const url = await qrUrl(cmp);
  const qrPng = await QRCode.toBuffer(url, { margin: 1, width: 220 });

  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const L = 40;
  const R = 555;
  const MID = 300;

  // ---------- Encabezado con caja de letra ----------
  doc.fontSize(9).font('Helvetica-Bold').fillColor(TINTA).text('ORIGINAL', L, 43, { width: R - L, align: 'center' });
  doc.rect(L, 58, R - L, 110).lineWidth(0.8).strokeColor(LINEA).stroke();
  // La division arranca debajo de "COD. xx" para no tacharlo.
  doc.moveTo(MID, 110).lineTo(MID, 168).strokeColor(LINEA).stroke();
  // Caja de letra centrada, montada sobre el borde superior
  doc.rect(MID - 24, 56, 48, 42).fillAndStroke('#ffffff', TINTA);
  doc.fillColor(TINTA).fontSize(28).font('Helvetica-Bold').text(letra, MID - 24, 61, { width: 48, align: 'center' });
  doc.fontSize(7).font('Helvetica').fillColor(GRIS).text(`COD. ${String(tipo).padStart(2, '0')}`, MID - 40, 100, { width: 80, align: 'center' });

  // Columna izquierda: emisor
  let y = 78;
  const razon = emisor.razonSocial || `CUIT ${cmp.cuit}`;
  doc.fillColor(TINTA).font('Helvetica-Bold').fontSize(15).text(razon, L + 10, y, { width: 218 });
  y += doc.heightOfString(razon, { width: 218 }) + 3;
  doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
  if (emisor.nombreFantasia) { doc.text(emisor.nombreFantasia, L + 10, y, { width: 258 }); y += 12; }
  if (emisor.domicilio) { doc.text(emisor.domicilio, L + 10, y, { width: 258 }); y += 12; }
  const condEmisor = condicionEmisor(emisor, cmp.tipo_cbte);
  doc.text(`Condicion frente al IVA: ${condEmisor}`, L + 10, y, { width: 258 }); y += 12;
  if (emisor.iibb) { doc.text(`Ingresos Brutos: ${emisor.iibb}`, L + 10, y); y += 12; }
  if (emisor.inicioActividades) { doc.text(`Inicio de actividades: ${ymd(emisor.inicioActividades)}`, L + 10, y); y += 12; }

  // Columna derecha: datos del comprobante (a la derecha de la caja de letra)
  const RX = MID + 30;
  let yr = 78;
  doc.fillColor(TINTA).font('Helvetica-Bold').fontSize(13).text(tipoNombre, RX, yr, { width: R - RX - 4 }); yr += 20;
  doc.font('Helvetica').fontSize(9).fillColor(TINTA);
  doc.text(`Punto de Venta: ${String(cmp.punto_venta).padStart(5, '0')}`, RX, yr); yr += 13;
  doc.text(`Comp. Nro: ${String(cmp.numero).padStart(8, '0')}`, RX, yr); yr += 13;
  doc.text(`Fecha de Emision: ${ymd(cmp.fecha)}`, RX, yr); yr += 13;
  doc.text(`CUIT: ${cmp.cuit}`, RX, yr); yr += 13;

  // ---------- Periodo facturado (servicios) ----------
  y = 170;
  if (Number(raw.concepto) === 2 || Number(raw.concepto) === 3) {
    doc.rect(L, y, R - L, 22).strokeColor(LINEA).stroke();
    doc.fontSize(8.5).fillColor(TINTA).font('Helvetica')
      .text(`Periodo Facturado  Desde: ${ymd(raw.fechaServicioDesde) || ymd(cmp.fecha)}   Hasta: ${ymd(raw.fechaServicioHasta) || ymd(cmp.fecha)}   Vto. para el pago: ${ymd(raw.fechaVtoPago) || ymd(cmp.fecha)}`, L + 8, y + 7);
    y += 30;
  }
  // Factura de Crédito Electrónica MiPyME: CBU, alias, transferencia y vencimiento del pago.
  const fce = datosFce(raw);
  if ([201, 206, 211].includes(tipo)) {
    doc.rect(L, y, R - L, 22).strokeColor(LINEA).stroke();
    const partes = [`CBU del Emisor: ${fce.cbu || '-'}`, fce.alias ? `Alias: ${fce.alias}` : '', `Transferencia: ${fce.transferencia || '-'}`,
      Number(raw.concepto) === 1 ? `Vto. para el pago: ${ymd(raw.fechaVtoPago) || ymd(cmp.fecha)}` : ''].filter(Boolean);
    doc.fontSize(8).fillColor(TINTA).font('Helvetica').text(partes.join('   '), L + 8, y + 7, { width: R - L - 16, height: 10, ellipsis: true });
    y += 30;
  } else if (fce.anulacion) {
    doc.fontSize(8.5).fillColor(TINTA).font('Helvetica').text(`Comprobante de anulación: ${fce.anulacion === 'S' ? 'Sí' : 'No'}`, L + 8, y);
    y += 16;
  }

  // ---------- Receptor ----------
  const docTipoNom = DOC_TIPO[Number(cmp.doc_tipo)] || `Doc ${cmp.doc_tipo}`;
  let condRecId = raw.condicionIvaReceptor;
  let condRec = condicionIvaLabel(condRecId);
  if (!condRec) condRec = letra === 'A' ? 'Responsable Inscripto' : 'Consumidor Final';
  // Varias condiciones de venta pueden ocupar mas de una linea: el recuadro crece.
  const condVenta = raw.condicionVenta || 'Contado';
  doc.font('Helvetica').fontSize(8.5);
  const boxH = Math.max(58, 36 + doc.heightOfString(condVenta, { width: R - MID - 168 }) + 8);
  doc.rect(L, y, R - L, boxH).strokeColor(LINEA).stroke();
  doc.fontSize(8.5).fillColor(GRIS).font('Helvetica');
  doc.text(`${docTipoNom}:`, L + 8, y + 8);
  doc.fillColor(TINTA).text(`${cmp.doc_nro || '-'}`, L + 70, y + 8);
  if (raw.receptorNombre) { doc.fillColor(GRIS).text('Nombre / Razon Social:', L + 8, y + 22); doc.fillColor(TINTA).text(raw.receptorNombre, L + 130, y + 22, { width: R - L - 140 }); }
  doc.fillColor(GRIS).text('Condicion frente al IVA:', L + 8, y + 36);
  doc.fillColor(TINTA).text(condRec, L + 130, y + 36);
  doc.fillColor(GRIS).text('Condicion de venta:', MID + 60, y + 36);
  doc.fillColor(TINTA).text(condVenta, MID + 160, y + 36, { width: R - MID - 168 });
  const refs = Array.isArray(raw.referenciaComercial) ? raw.referenciaComercial.filter(Boolean) : [];
  if (refs.length) {
    doc.fillColor(GRIS).text('Referencia comercial:', MID + 60, y + 8);
    doc.fillColor(TINTA).text(refs.join(' - '), MID + 160, y + 8, { width: R - MID - 168, height: 11, ellipsis: true });
  }
  y += boxH + 12;

  // ---------- Tabla de conceptos ----------
  const COL = { cod: L + 4, desc: L + 48, um: 306 };
  doc.rect(L, y, R - L, 20).fill('#f2efe9');
  doc.fillColor(GRIS).fontSize(7.5).font('Helvetica-Bold');
  const hy = y + 7;
  doc.text('Codigo', COL.cod, hy);
  doc.text('Producto / Servicio', COL.desc, hy);
  doc.text('Cant.', 250, hy, { width: 34, align: 'right' });
  doc.text('U. Med.', COL.um, hy);
  doc.text('P. Unit.', 342, hy, { width: 62, align: 'right' });
  doc.text('% Bonif', 408, hy, { width: 46, align: 'right' });
  doc.text('Subtotal', 470, hy, { width: 81, align: 'right' });
  y += 26;

  const items = Array.isArray(raw.items) && raw.items.length ? raw.items : null;
  doc.font('Helvetica').fontSize(8.5).fillColor(TINTA);
  if (items) {
    for (const it of items.slice(0, 12)) {
      const desc = String(it.descripcion || it.desc || '');
      const dh = Math.max(12, doc.heightOfString(desc, { width: 196 }));
      doc.fillColor(TINTA);
      doc.text(String(it.codigo || ''), COL.cod, y, { width: 42 });
      doc.text(desc, COL.desc, y, { width: 196 });
      doc.text(numero(it.cantidad ?? 1, raw.decimales, { miles: true }), 250, y, { width: 34, align: 'right' });
      doc.text(String(it.unidadMedida || 'unidades'), COL.um, y, { width: 40 });
      doc.text(numero(it.precioUnitario ?? it.subtotal ?? 0, raw.decimales, { miles: true }), 342, y, { width: 62, align: 'right' });
      doc.text(money(it.bonifPct ?? 0), 408, y, { width: 46, align: 'right' });
      doc.text(money(it.subtotal ?? 0), 470, y, { width: 81, align: 'right' });
      y += dh + 4;
    }
    if (raw.items.length > 12) { doc.fillColor(GRIS).text(`... y ${raw.items.length - 12} item(s) mas`, COL.desc, y); y += 12; }
  } else {
    const baseFila = discrimina ? Number(raw.importeNeto || 0) || Number(cmp.importe_total || 0) : Number(cmp.importe_total || 0);
    const conceptoNom = { 1: 'Productos', 2: 'Servicios', 3: 'Productos y Servicios' }[Number(raw.concepto)] || 'Productos / Servicios';
    doc.text(conceptoNom + ' segun detalle', COL.desc, y, { width: 196 });
    doc.text('1,00', 250, y, { width: 34, align: 'right' });
    doc.text('unidades', COL.um, y, { width: 40 });
    doc.text(money(baseFila), 342, y, { width: 62, align: 'right' });
    doc.text('0,00', 408, y, { width: 46, align: 'right' });
    doc.text(money(baseFila), 470, y, { width: 81, align: 'right' });
    y += 16;
  }
  doc.moveTo(L, y).lineTo(R, y).strokeColor(LINEA).stroke();

  // ---------- Totales (bloque inferior) ----------
  const moneda = raw.moneda || 'PES';
  const cotiz = Number(raw.cotizacion || 1);
  const simb = moneda !== 'PES' ? moneda : '$';
  // Los totales siguen a la tabla (con pocas lineas no queda un hueco), sin bajar de 548
  // para no pisar leyendas ni el pie.
  const yTotales = Math.min(y + 18, 548);
  let ty = yTotales;
  const rowTot = (label, val, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 9).fillColor(bold ? TINTA : GRIS);
    doc.text(`${label}:`, 350, ty, { width: 108, align: 'right' });
    doc.fillColor(TINTA).text(simb, 464, ty);
    doc.fillColor(TINTA).text(money(val), 470, ty, { width: R - 470, align: 'right' });
    ty += bold ? 20 : 15;
  };
  if (discrimina) {
    rowTot('Neto Gravado', raw.importeNeto);
    if (Number(raw.importeNoGravado)) rowTot('No Gravado', raw.importeNoGravado);
    if (Number(raw.importeExento)) rowTot('Exento', raw.importeExento);
    const alic = Array.isArray(raw.alicuotasIva) ? raw.alicuotasIva : [];
    if (alic.length) {
      const IVA_PCT = { 3: '0%', 4: '10,5%', 5: '21%', 6: '27%', 8: '5%', 9: '2,5%' };
      for (const a of alic) rowTot(`IVA ${IVA_PCT[Number(a.id)] || ''}`, a.importe);
    } else if (Number(raw.importeIva)) {
      rowTot('IVA', raw.importeIva);
    }
    if (Number(raw.importeTributos)) rowTot('Importe Otros Tributos', raw.importeTributos);
  } else {
    rowTot('Subtotal', cmp.importe_total);
    if (Number(raw.importeTributos)) rowTot('Importe Otros Tributos', raw.importeTributos);
  }
  rowTot('Importe Total', cmp.importe_total, true);

  // Moneda extranjera: dejar constancia de la moneda y la cotizacion usada.
  if (moneda !== 'PES') {
    const MONEDAS = { DOL: 'Dolar Estadounidense', '060': 'Euro', '012': 'Real', '033': 'Peso Chileno', '011': 'Peso Uruguayo' };
    doc.font('Helvetica').fontSize(8).fillColor(GRIS);
    doc.text(`Moneda: ${MONEDAS[moneda] || moneda}   Cotizacion: $ ${money(cotiz)}`, 300, ty + 2, { width: R - 300, align: 'right' });
    doc.text(`Equivalente en pesos: $ ${money(Number(cmp.importe_total) * cotiz)}`, 300, ty + 14, { width: R - 300, align: 'right' });
    if (raw.canMisMonExt === 'S') doc.font('Helvetica-Oblique').text('Pagadero en la moneda de emision.', 300, ty + 26, { width: R - 300, align: 'right' });
  }

  // ---------- Regimen de Transparencia Fiscal (Ley 27.743): solo Factura B (emisor RI) a consumidor final ----------
  const esCF = condRecId === 5 || (!condRecId && (letra === 'B' || letra === 'C'));
  if (letra === 'B' && esCF) {
    const bx = L;
    const by = yTotales - 3;
    const bw = 280;
    const bh = 50;
    doc.rect(bx, by, bw, bh).lineWidth(0.8).strokeColor('#a32d2d').stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor(TINTA).text('Regimen de Transparencia Fiscal al Consumidor (Ley 27.743)', bx + 6, by + 6, { width: bw - 12 });
    doc.font('Helvetica').fontSize(8).fillColor(GRIS).text('IVA Contenido:', bx + 6, by + 24);
    doc.fillColor(TINTA).text(`${simb} ${money(raw.importeIva || 0)}`, bx + 6, by + 24, { width: bw - 12, align: 'right' });
    doc.fillColor(GRIS).text('Otros Impuestos Nacionales Indirectos:', bx + 6, by + 37);
    doc.fillColor(TINTA).text(`${simb} ${money(raw.importeTributos || 0)}`, bx + 6, by + 37, { width: bw - 12, align: 'right' });
  }

  // ---------- Otros tributos (detalle, a la izquierda de los totales) ----------
  const tribs = tributosDetalle(raw);
  let finTribs = 0;
  if (tribs.length) {
    let ry = letra === 'B' && esCF ? yTotales + 56 : yTotales;
    const tcol = [['Otros tributos', L, 110], ['Detalle', L + 112, 90], ['Alic. %', L + 204, 36], ['Importe', L + 242, 50]];
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(GRIS);
    for (const [i, [t, x, w]] of tcol.entries()) doc.text(t, x, ry, { width: w, align: i >= 2 ? 'right' : 'left', lineBreak: false });
    ry += 11;
    doc.font('Helvetica').fontSize(7.5).fillColor(TINTA);
    for (const t of tribs.slice(0, 8)) {
      const celdas = [t.nombre, t.detalle, money(t.alicuota), money(t.importe)];
      for (const [i, [, x, w]] of tcol.entries()) doc.text(celdas[i], x, ry, { width: w, height: 9, ellipsis: true, align: i >= 2 ? 'right' : 'left', lineBreak: false });
      ry += 10;
    }
    if (tribs.length > 8) { doc.font('Helvetica-Oblique').fillColor(GRIS).text(`... y ${tribs.length - 8} más`, L, ry, { lineBreak: false }); ry += 10; }
    finTribs = ry + 4;
  }

  // ---------- Leyendas ----------
  let ly = Math.max(ty + (moneda !== 'PES' ? 40 : 6), letra === 'B' && esCF ? yTotales + 56 : 0, finTribs);
  ly = Math.min(ly, 630);
  if (esCF && Number(cmp.importe_total) >= 10000000) { doc.font('Helvetica-Bold').fontSize(9).fillColor(TINTA).text('A CONSUMIDOR FINAL', L, ly); ly += 13; }
  if (letra === 'B' || letra === 'C') { doc.font('Helvetica-Oblique').fontSize(7.5).fillColor(GRIS).text('*147 Telefono gratuito CABA - Area de Defensa y Proteccion del Consumidor.', L, ly); ly += 11; }
  if (letra === 'C') { doc.font('Helvetica-Oblique').fontSize(7.5).fillColor(GRIS).text('El presente comprobante no genera credito fiscal.', L, ly); ly += 11; }

  // ---------- Pie: ARCA + CAE + QR + codigo de barras ----------
  doc.image(qrPng, L, 650, { width: 80 });
  // Isologo ARCA: vector real (paths oficiales) escalado, en negro.
  doc.save().translate(138, 650).scale(0.3);
  for (const d of ARCA_PATHS) doc.path(d).fill(TINTA);
  doc.restore();
  doc.font('Helvetica').fontSize(5.5).fillColor(TINTA).text('AGENCIA DE RECAUDACION', 138, 673, { characterSpacing: 0.8 });
  doc.text('Y CONTROL ADUANERO', 138, 680, { characterSpacing: 0.8 });
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TINTA).text('Comprobante Autorizado', 138, 692);
  doc.font('Helvetica').fontSize(6).fillColor(GRIS).text('Esta Administracion no se responsabiliza por los datos ingresados en el detalle de la operacion.', 138, 703, { width: 205 });

  doc.font('Helvetica').fontSize(8).fillColor(GRIS).text('Pag. 1/1', 360, 648, { width: R - 360, align: 'right' });
  doc.fontSize(10).fillColor(GRIS).text('CAE N°:', 360, 668);
  doc.fillColor(TINTA).font('Helvetica-Bold').text(cmp.cae || '-', 415, 668);
  doc.font('Helvetica').fontSize(10).fillColor(GRIS).text('Fecha de Vto. de CAE:', 360, 686);
  doc.fillColor(TINTA).font('Helvetica-Bold').text(ymd(cmp.cae_vto), 480, 686);

  drawBarcode(doc, cmp);

  doc.font('Helvetica').fontSize(7).fillColor('#9a9388').text('Generado por Arcanum — Escriba Suite', L, 792, { align: 'center', width: R - L });

  doc.end();
  return done;
}

// --- modelo, nombre de archivo y preferencias -----------------------------------
const MODELOS = ['arca', 'arcanum'];

/** Preferencias de PDF de un comprobante: { modelo: 'arca' (defecto) | 'arcanum', nombreArchivo }. */
function preferencias(p) {
  const modelo = (p && p.modelo) || 'arca';
  if (!MODELOS.includes(modelo)) throw Object.assign(new Error(`pdf.modelo: ${MODELOS.join(' | ')}`), { httpStatus: 400 });
  const nombre = p && typeof p.nombreArchivo === 'string' && p.nombreArchivo.trim() ? p.nombreArchivo.trim().slice(0, 200) : null;
  return { modelo, nombreArchivo: nombre };
}

/**
 * Nombre del archivo. Sin plantilla, el de ARCA: CUIT_TIPO(3)_PV(5)_NUMERO(8).pdf.
 * Plantilla: texto libre con {cuit} {tipo} {letra} {pv} {numero} {fecha} {receptor} {total}.
 */
function nombreArchivo(cmp, plantilla) {
  const raw = cmp.raw || {};
  const tipo = String(cmp.tipo_cbte).padStart(3, '0');
  const pv = String(cmp.punto_venta).padStart(5, '0');
  const numero = String(cmp.numero).padStart(8, '0');
  const arca = `${cmp.cuit}_${tipo}_${pv}_${numero}.pdf`;
  if (!plantilla || !String(plantilla).trim()) return arca;
  const valores = {
    cuit: cmp.cuit, tipo, letra: LETRA[Number(cmp.tipo_cbte)] || '', pv, numero,
    fecha: isoFecha(cmp.fecha), receptor: raw.receptorNombre || raw.razonSocialReceptor || cmp.doc_nro || '',
    total: Number(cmp.importe_total || 0).toFixed(2),
  };
  let n = String(plantilla).replace(/\{(\w+)\}/g, (m, k) => (k in valores ? String(valores[k]) : m));
  n = n.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!n) return arca;
  return /\.pdf$/i.test(n) ? n : `${n}.pdf`;
}

/** Content-Disposition que respeta acentos (filename* RFC 5987) con un respaldo ASCII. */
function contentDisposition(nombre) {
  const ascii = String(nombre).replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nombre)}`;
}

/** Genera el PDF con el modelo pedido (por defecto el de ARCA). */
async function generar(cmp, emisorDe, { modelo = 'arca', copias = 3 } = {}) {
  if (modelo === 'arcanum') return generarArcanum(cmp, emisorDe);
  return require('./pdfArca').generar(cmp, emisorDe, { copias });
}

module.exports = { generar, generarArcanum, qrUrl, nombreArchivo, contentDisposition, preferencias, MODELOS };
