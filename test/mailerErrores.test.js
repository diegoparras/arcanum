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
