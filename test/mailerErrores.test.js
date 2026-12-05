'use strict';

// Cuando el servidor de correo rechaza un envío (usuario o clave, remitente, conexión), el panel
// tiene que decir en castellano qué pasó y qué revisar, no "Error interno".

const { test } = require('node:test');
const assert = require('node:assert');
const { explicarErrorSmtp } = require('../src/services/mailer');

const smtpError = (props) => Object.assign(new Error(props.message || 'x'), props);

test('530 "authentication Required": falta el usuario (ARCANUM_SMTP_USER)', () => {
  const e = explicarErrorSmtp(smtpError({ code: 'EENVELOPE', responseCode: 530, message: 'Mail command failed: 530 Error: authentication Required' }));
  assert.strictEqual(e.httpStatus, 502);
  assert.match(e.message, /ARCANUM_SMTP_USER/);
  assert.match(e.message, /ARCANUM_SMTP_PASS/);
});

test('usuario o clave rechazados (EAUTH / 535)', () => {
  for (const err of [smtpError({ code: 'EAUTH', responseCode: 535 }), smtpError({ responseCode: 535 })]) {
    const e = explicarErrorSmtp(err);
    assert.strictEqual(e.httpStatus, 502);
    assert.match(e.message, /rechazó el usuario o la clave/);
  }
});

test('cada mensaje trae la respuesta textual del servidor de correo, para saber la causa exacta', () => {
  const e = explicarErrorSmtp(smtpError({ code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN', response: '535 Invalid username or password', message: 'Invalid login: 535 Invalid username or password' }));
  assert.match(e.message, /Respuesta del servidor: 535 Invalid username or password/);
  const sin = explicarErrorSmtp(smtpError({ code: 'ECONNECTION', message: 'Connection timeout' }));
  assert.match(sin.message, /Respuesta del servidor: Connection timeout/);
});

test('la respuesta nunca repite la clave aunque el servidor la devuelva', () => {
  const ant = process.env.ARCANUM_SMTP_PASS;
  process.env.ARCANUM_SMTP_PASS = 're_secreta123456';
  try {
    const e = explicarErrorSmtp(smtpError({ code: 'EAUTH', responseCode: 535, response: '535 bad key re_secreta123456' }));
    assert.doesNotMatch(e.message, /re_secreta123456/);
  } finally {
    if (ant === undefined) delete process.env.ARCANUM_SMTP_PASS; else process.env.ARCANUM_SMTP_PASS = ant;
  }
});

test('remitente rechazado (550/553 en el MAIL FROM): dominio sin verificar', () => {
  const e = explicarErrorSmtp(smtpError({ code: 'EENVELOPE', responseCode: 550, command: 'MAIL FROM', message: 'Mail command failed: 550 domain not verified' }));
  assert.match(e.message, /ARCANUM_SMTP_FROM/);
  assert.match(e.message, /verificado/);
});

test('no conecta: sugiere el otro puerto', () => {
  for (const code of ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED']) {
    const e = explicarErrorSmtp(smtpError({ code }));
    assert.strictEqual(e.httpStatus, 502);
    assert.match(e.message, /587/);
  }
});

test('otro rechazo: muestra la respuesta del servidor, sin la clave', () => {
  const e = explicarErrorSmtp(smtpError({ responseCode: 552, response: '552 mensaje demasiado grande' }));
  assert.strictEqual(e.httpStatus, 502);
  assert.match(e.message, /552 mensaje demasiado grande/);
});

test('un error que ya trae su código HTTP pasa tal cual', () => {
  const orig = Object.assign(new Error('Falta el destinatario'), { httpStatus: 422 });
  assert.strictEqual(explicarErrorSmtp(orig), orig);
});

test('"Missing credentials for PLAIN": la clave llega vacía a Arcanum (no la rechazó el servidor)', () => {
  const e = explicarErrorSmtp(smtpError({ code: 'EAUTH', command: 'API', message: 'Missing credentials for "PLAIN"' }));
  assert.strictEqual(e.httpStatus, 502);
  assert.match(e.message, /ARCANUM_SMTP_PASS llega vacía/);
  assert.doesNotMatch(e.message, /rechazó el usuario o la clave/);
});

test('resumen del correo al arrancar: qué variables llegaron, sin mostrar valores', () => {
  const { resumenSmtp } = require('../src/services/mailer');
  const r = resumenSmtp({ ARCANUM_SMTP_HOST: 'smtp.resend.com', ARCANUM_SMTP_PORT: '465', ARCANUM_SMTP_USER: 'resend', ARCANUM_SMTP_PASS: '', ARCANUM_SMTP_FROM: 'Facturas <f@ejemplo.com>' });
  assert.match(r, /smtp\.resend\.com:465/);
  assert.match(r, /usuario: sí/);
  assert.match(r, /clave: NO/);
  assert.doesNotMatch(r, /resend"|f@ejemplo/);
  const ok = resumenSmtp({ ARCANUM_SMTP_HOST: 'smtp.resend.com', ARCANUM_SMTP_USER: 'resend', ARCANUM_SMTP_PASS: 're_secreta123456', ARCANUM_SMTP_FROM: 'f@ejemplo.com' });
  assert.match(ok, /clave: sí \(16 caracteres\)/);
  assert.doesNotMatch(ok, /re_secreta/);
  assert.match(resumenSmtp({}), /sin correo/);
});

test('valores con espacios o comillas alrededor (pegados así en el panel) se limpian', () => {
  const { valorEnv } = require('../src/services/mailer');
  assert.strictEqual(valorEnv('  re_abc  '), 're_abc');
  assert.strictEqual(valorEnv('"re_abc"'), 're_abc');
  assert.strictEqual(valorEnv("'resend'"), 'resend');
  assert.strictEqual(valorEnv(undefined), '');
});
