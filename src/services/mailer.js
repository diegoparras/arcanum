'use strict';

// Notificaciones por email (opcional). Se activa si hay SMTP configurado por env:
//   ARCANUM_SMTP_HOST, ARCANUM_SMTP_PORT, ARCANUM_SMTP_USER, ARCANUM_SMTP_PASS,
//   ARCANUM_SMTP_FROM, ARCANUM_NOTIFY_EMAIL (destinatario de los avisos).
// Complementa a los webhooks: los mismos eventos disparan un mail si esta seteado.

const nodemailer = require('nodemailer');

let transport;
let inited = false;

/** Valor de una variable sin espacios ni comillas alrededor (así se suele pegar en los paneles). */
function valorEnv(v) {
  const s = String(v ?? '').trim();
  const m = /^(["'])(.*)\1$/.exec(s);
  return (m ? m[2] : s).trim();
}

/** Una línea para el log de arranque: qué datos de correo llegaron, sin mostrar ningún valor secreto. */
function resumenSmtp(env = process.env) {
  const host = valorEnv(env.ARCANUM_SMTP_HOST);
  if (!host) return 'correo: sin correo configurado (ARCANUM_SMTP_HOST vacío)';
  const port = parseInt(valorEnv(env.ARCANUM_SMTP_PORT) || '587', 10);
  const user = valorEnv(env.ARCANUM_SMTP_USER);
  const pass = valorEnv(env.ARCANUM_SMTP_PASS);
  return `correo: ${host}:${port}, usuario: ${user ? 'sí' : 'NO'}, clave: ${pass ? `sí (${pass.length} caracteres)` : 'NO'}, remitente: ${valorEnv(env.ARCANUM_SMTP_FROM) ? 'sí' : 'NO'}`;
}

function init() {
  if (inited) return transport;
  inited = true;
  const host = valorEnv(process.env.ARCANUM_SMTP_HOST);
  if (!host) return null;
  const port = parseInt(valorEnv(process.env.ARCANUM_SMTP_PORT) || '587', 10);
  const user = valorEnv(process.env.ARCANUM_SMTP_USER);
  transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user ? { user, pass: valorEnv(process.env.ARCANUM_SMTP_PASS) } : undefined,
  });
  return transport;
}

function enabled() {
  return !!(process.env.ARCANUM_SMTP_HOST && process.env.ARCANUM_NOTIFY_EMAIL);
}

const ASUNTOS = {
  comprobante_emitido: 'Comprobante emitido',
  comprobante_rechazado: 'Comprobante rechazado',
  cert_por_vencer: 'Certificado por vencer',
  arca_caido: 'ARCA no responde',
  arca_restablecido: 'ARCA restablecido',
  comunicacion_nueva: 'Nueva comunicacion en e-Ventanilla',
  clave_por_vencer: 'Clave de API por vencer',
  clave_anomala: 'Uso anomalo de una clave de API',
  mis_comprobantes_sincronizado: 'Mis Comprobantes sincronizado',
  mis_comprobantes_fallo: 'Mis Comprobantes necesita atencion',
  tope_monotributo: 'Aviso de tope de Monotributo',
  comprobante_encolado: 'Comprobante en cola: ARCA no responde',
  cola_requiere_humano: 'Un comprobante de la cola necesita tu decision',
  caea_obtenido: 'CAEA obtenido',
  caea_informe_pendiente: 'CAEA: falta informar y vence el plazo',
  caea_informe_error: 'CAEA: ARCA rechazó un informe',
  emitidos_por_fuera: 'Comprobantes emitidos por fuera de Arcanum',
  backup_creado: 'Backup diario creado',
  backup_fallo: 'Falló el backup diario',
};

async function notify(evento, data) {
  const t = init();
  const to = process.env.ARCANUM_NOTIFY_EMAIL;
  if (!t || !to) return;
  try {
    await t.sendMail({
      from: process.env.ARCANUM_SMTP_FROM || 'arcanum@localhost',
      to,
      subject: `[Arcanum] ${ASUNTOS[evento] || evento}`,
      text: `Evento: ${evento}\n\n${JSON.stringify(data, null, 2)}`,
    });
  } catch (e) {
    console.error('[arcanum][mail]', e.message);
  }
}

// Envio directo a un destinatario (ej. solicitar comprobante a un profesional).
async function send(to, subject, text) {
  const t = init();
  if (!t) throw Object.assign(new Error('SMTP no configurado (definí ARCANUM_SMTP_HOST)'), { httpStatus: 422 });
  if (!to) throw Object.assign(new Error('Falta el destinatario'), { httpStatus: 422 });
  await t.sendMail({ from: process.env.ARCANUM_SMTP_FROM || 'arcanum@localhost', to, subject: `[Arcanum] ${subject}`, text });
  return { enviado: true, to };
}

/** ¿Se pueden mandar emails a terceros (comprobantes a receptores)? Alcanza con el SMTP. */
function puedeEnviar() {
  return !!valorEnv(process.env.ARCANUM_SMTP_HOST);
}

/**
 * Traduce un error del servidor de correo a un mensaje que diga qué revisar (502: falló el correo,
 * no Arcanum). Nunca incluye la clave: solo el código y la respuesta del servidor.
 */
function explicarErrorSmtp(e) {
  if (!e || e.httpStatus) return e;
  const cod = Number(e.responseCode) || 0;
  let respuesta = String(e.response || e.message || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const pass = valorEnv(process.env.ARCANUM_SMTP_PASS);
  if (pass && pass.length >= 4) respuesta = respuesta.split(pass).join('[clave]');
  const conRespuesta = (m) => (respuesta && !m.includes(respuesta) ? `${m} Respuesta del servidor: ${respuesta}` : m);
  let msg;
  if (/missing credentials/i.test(respuesta)) {
    // Error local de la libreria: tiene el usuario pero no la clave, y ni intenta conectarse.
    msg = 'Arcanum tiene el usuario del correo, pero ARCANUM_SMTP_PASS llega vacía: el contenedor no la recibe. Revisá en el panel que el nombre sea exactamente ARCANUM_SMTP_PASS, sin espacios alrededor del "=", y volvé a implementar.';
  } else if (cod === 530 || /authentication required/i.test(respuesta)) {
    msg = 'El servidor de correo pide usuario y clave y Arcanum no los mandó: cargá ARCANUM_SMTP_USER y ARCANUM_SMTP_PASS (en Resend, el usuario es "resend" y la clave, la API key).';
  } else if (e.code === 'EAUTH' || cod === 535 || cod === 534) {
    msg = 'El servidor de correo rechazó el usuario o la clave: revisá ARCANUM_SMTP_USER y ARCANUM_SMTP_PASS.';
  } else if ([550, 551, 553, 554].includes(cod) && /MAIL FROM/i.test(String(e.command || '') + respuesta)) {
    msg = `El servidor de correo rechazó el remitente: revisá ARCANUM_SMTP_FROM (tiene que ser de un dominio verificado en el servicio de correo).`;
  } else if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'EDNS'].includes(e.code)) {
    msg = 'No se pudo conectar con el servidor de correo: revisá ARCANUM_SMTP_HOST y ARCANUM_SMTP_PORT (si el 465 está bloqueado, probá con 587).';
  } else {
    msg = 'El servidor de correo rechazó el envío.';
  }
  return Object.assign(new Error(conRespuesta(msg)), { httpStatus: 502 });
}

/** Email a un tercero con adjuntos (el comprobante al receptor): sin el prefijo "[Arcanum]". */
async function enviarConAdjunto({ to, subject, text, attachments = [] }) {
  const t = init();
  if (!t) throw Object.assign(new Error('SMTP no configurado (definí ARCANUM_SMTP_HOST)'), { httpStatus: 422 });
  if (!to) throw Object.assign(new Error('Falta el destinatario'), { httpStatus: 422 });
  try {
    await t.sendMail({ from: valorEnv(process.env.ARCANUM_SMTP_FROM) || 'arcanum@localhost', to, subject, text, attachments });
  } catch (e) {
    throw explicarErrorSmtp(e);
  }
  return { enviado: true, to };
}

module.exports = { notify, enabled, send, puedeEnviar, enviarConAdjunto, explicarErrorSmtp, resumenSmtp, valorEnv };
