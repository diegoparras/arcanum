'use strict';

// El PDF de un comprobante ya emitido, como lo baja la pantalla: modelo y nombre elegidos al
// facturar (o los pedidos), emisor de ESE CUIT y receptor completado del padrón si faltaba.
// Lo usan la descarga (GET .../pdf) y el envío por email.

const pdf = require('./pdf');
const comprobantes = require('./comprobantes');
const datosImpresion = require('./datosImpresion');
const emisores = require('./emisores');

/** Emisor para imprimir: lo cargado y lo que ARCA expone; si el padrón no contesta, lo guardado. */
async function emisorDe(cuit) {
  const { emisor } = await datosImpresion.completarEmisor(cuit).catch(() => ({ emisor: null }));
  return emisor || (await emisores.get(cuit));
}

/** -> { buf, nombre, emisor }. Un importado es de un tercero: su PDF no lo arma Arcanum (409, M-09). */
async function armarPdf(cmp, { modelo, nombreArchivo, copias = 3 } = {}) {
  if (cmp.origen === 'importado') {
    throw Object.assign(new Error('Es un comprobante importado de un tercero: su PDF lo tiene quien lo emitió.'), { httpStatus: 409 });
  }
  const elegido = pdf.preferencias({ ...(cmp.raw && cmp.raw.pdf), ...(modelo ? { modelo } : {}), ...(nombreArchivo ? { nombreArchivo } : {}) });
  const emisor = await emisorDe(cmp.cuit);
  const raw = cmp.raw || {};
  const extra = await datosImpresion.completarReceptor(cmp.cuit, { tipoDocReceptor: cmp.doc_tipo, nroDocReceptor: cmp.doc_nro, receptorNombre: raw.receptorNombre || raw.razonSocialReceptor, receptorDomicilio: raw.receptorDomicilio });
  if (Object.keys(extra).length) {
    cmp.raw = { ...raw, ...extra };
    await comprobantes.completarRaw(cmp.id, extra).catch(() => {});
  }
  const buf = await pdf.generar(cmp, emisor, { modelo: elegido.modelo, copias });
  return { buf, nombre: pdf.nombreArchivo(cmp, elegido.nombreArchivo), emisor };
}

module.exports = { armarPdf, emisorDe };
