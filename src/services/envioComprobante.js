'use strict';

// Envío del comprobante por email al receptor: el PDF (solo el ORIGINAL) adjunto, con el SMTP del
// servidor (ARCANUM_SMTP_*). Se puede pedir al emitir ("enviarPorEmail") o después, a mano. Cada
// envío queda registrado en el comprobante (raw.envios). Si falla al emitir, la emisión NO falla:
// el resultado dice que no se mandó y por qué.

const { normalizarEmail, NOMBRE_TIPO } = require('./datosOperacion');
const { numero, ymd } = require('./pdfComun');

const unaLinea = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const err = (msg, httpStatus) => Object.assign(new Error(msg), { httpStatus });

function crear({ comprobantes, mailer, armarPdf, emisorDe }) {
  async function enviar(cuit, pv, tipo, nro, { email } = {}) {
    const cmp = await comprobantes.get(cuit, pv, tipo, nro);
    if (!cmp) throw err('No encontré ese comprobante.', 404);
    if (cmp.origen === 'importado') throw err('Es un comprobante importado de un tercero: no lo manda Arcanum.', 409);
    const raw = cmp.raw || {};
    const to = normalizarEmail(email || raw.receptorEmail);
    if (!to) throw err('El comprobante no tiene email del receptor: indicá a qué dirección mandarlo ("email").', 422);
    if (!mailer.puedeEnviar()) throw err('No hay SMTP configurado para mandar emails (ARCANUM_SMTP_HOST y ARCANUM_SMTP_FROM).', 422);

    const { buf, nombre } = await armarPdf(cmp);
    const emisor = (await emisorDe(cmp.cuit).catch(() => null)) || {};
    const razon = unaLinea(emisor.razonSocial) || `CUIT ${cmp.cuit}`;
    const t = Number(cmp.tipo_cbte);
    const ident = `${NOMBRE_TIPO[t] || `Comprobante tipo ${t}`} ${String(cmp.punto_venta).padStart(5, '0')}-${String(cmp.numero).padStart(8, '0')}`;
    const moneda = raw.moneda && raw.moneda !== 'PES' ? raw.moneda : '$';
    const receptor = unaLinea(raw.receptorNombre || raw.razonSocialReceptor);
    const text = [
      `Hola${receptor ? ` ${receptor}` : ''}:`,
      '',
      `Te enviamos ${ident} de ${razon}, del ${ymd(cmp.fecha)}, por ${moneda} ${numero(cmp.importe_total, 2, { miles: true })}.`,
      `${raw.modo === 'CAEA' ? 'CAEA' : 'CAE'} ${cmp.cae}, vencimiento ${ymd(cmp.cae_vto)}.`,
      '',
      'El comprobante va adjunto en PDF. Su validez se puede verificar en ARCA con el código QR.',
    ].join('\n');
    await mailer.enviarConAdjunto({
      to,
      subject: unaLinea(`${ident} de ${razon}`),
      text,
      attachments: [{ filename: nombre, content: buf, contentType: 'application/pdf' }],
    });
    await comprobantes.registrarEnvio(cmp.id, { to, fecha: new Date().toISOString() }).catch(() => {});
    return { enviado: true, to, archivo: nombre };
  }

  /** Después de emitir con "enviarPorEmail": manda el PDF; nunca tira (la emisión ya salió). */
  async function despuesDeEmitir(out, inv) {
    if (!out || !out.aprobado || !inv || !inv.enviarPorEmail) return undefined;
    try {
      return await enviar(out.cuit, out.puntoVenta, out.tipoComprobante, out.numero, { email: inv.emailEnvio });
    } catch (e) {
      return { enviado: false, error: e.message };
    }
  }

  return { enviar, despuesDeEmitir };
}

let porDefecto;
function servicio() {
  if (!porDefecto) {
    const { armarPdf, emisorDe } = require('./pdfComprobante');
    porDefecto = crear({
      comprobantes: require('./comprobantes'),
      mailer: require('./mailer'),
      armarPdf: (cmp) => armarPdf(cmp, { copias: 1 }).then(({ buf, nombre }) => ({ buf, nombre })),
      emisorDe,
    });
  }
  return porDefecto;
}

module.exports = {
  crear,
  servicio,
  enviar: (...a) => servicio().enviar(...a),
  despuesDeEmitir: (...a) => servicio().despuesDeEmitir(...a),
};
