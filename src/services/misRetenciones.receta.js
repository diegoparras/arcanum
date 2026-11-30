'use strict';

// Receta por defecto para bajar Mis Retenciones de ARCA (las retenciones y percepciones que los
// agentes informaron para un CUIT). La corre la sesion de agente de Fisherboy, igual que la de Mis
// Comprobantes, con la misma clave fiscal del CUIT. El superadmin la edita en vivo desde el panel
// (Ajustes de Fisherboy, settings 'mr_receta') y la vuelve a esta con "Restaurar".
//
// ESTADO: borrador a verificar en la primera corrida real. El login y la apertura del servicio por
// el buscador del portal son los mismos que Mis Comprobantes (verificados); los pasos dentro de
// Mis Retenciones salen de la pantalla publica del servicio y usan selectores por texto y por
// rotulo, que resisten mejor los cambios de maquetado, pero NO se probaron todavia contra ARCA.
// La primera vez conviene mirarla en vivo: si un paso falla, se toma el control, se completa a
// mano y se ajusta el selector aca. Cada paso lleva `objetivo` para eso (y para la IA de
// Fisherboy, si se habilita con ARCANUM_MR_IA=1).
//
// Variables que pone Arcanum: cuit_login (con el que se entra), cuit (el representado),
// desde y hasta (dd/mm/aaaa). Secreto: clave_fiscal (solo el placeholder: nunca un valor).

const CAPTCHA = "[id*='captcha' i], iframe[src*='recaptcha'], iframe[src*='hcaptcha']";

const RECETA_RETENCIONES = {
  url: 'https://auth.afip.gob.ar/contribuyente_/login.xhtml',
  pasos: [
    { do: 'type', sel: "[id='F1:username']", text: '{{var:cuit_login}}', objetivo: 'Escribir el CUIT {{var:cuit_login}} en el campo CUIT/CUIL del login de ARCA' },
    { do: 'click', sel: "[id='F1:btnSiguiente']", objetivo: 'Apretar Siguiente en el login de ARCA' },
    { do: 'human_if', sel: CAPTCHA, motivo: 'ARCA pide resolver un captcha antes de la clave' },
    { do: 'type', sel: "[id='F1:password']", text: '{{secret:clave_fiscal}}', objetivo: 'Escribir la clave fiscal {{secret:clave_fiscal}} en el campo Clave' },
    { do: 'click', sel: "[id='F1:btnIngresar']", objetivo: 'Apretar Ingresar en el login de ARCA' },
    { do: 'human_if', sel: CAPTCHA, motivo: 'ARCA pide resolver un captcha para ingresar' },
    { do: 'wait_url', contains: 'portal', timeout_s: 30, verifica_login: true },
    { do: 'fill', sel: '#buscadorInput', text: 'Mis Retenciones', timeout_s: 20, objetivo: "Buscar 'Mis Retenciones' en el buscador del portal de ARCA" },
    { do: 'click', sel: 'li[role="option"]:has-text("Mis Retenciones")', timeout_s: 15, objetivo: "Abrir el servicio 'Mis Retenciones' desde los resultados del buscador" },
    { do: 'switch_tab', timeout_s: 30 },
    // Si la persona representa a varios contribuyentes, ARCA pide elegir a cual.
    { do: 'click', sel: 'text={{var:cuit}}', timeout_s: 8, optional: true, objetivo: 'Elegir el contribuyente {{var:cuit}} si ARCA pregunta a quién representar' },
    // A VERIFICAR: el formulario de consulta (fechas de retención/percepción desde y hasta).
    { do: 'fill', sel: 'internal:label=/desde/i >> nth=0', text: '{{var:desde}}', timeout_s: 20, objetivo: 'Escribir {{var:desde}} en la fecha de retención/percepción DESDE' },
    { do: 'fill', sel: 'internal:label=/hasta/i >> nth=0', text: '{{var:hasta}}', timeout_s: 10, objetivo: 'Escribir {{var:hasta}} en la fecha de retención/percepción HASTA' },
    { do: 'click', sel: 'button:has-text("Consultar"), input[type=submit][value*="Consultar" i]', timeout_s: 15, objetivo: 'Apretar Consultar para ver las retenciones y percepciones del período' },
    // A VERIFICAR: exportar el resultado (CSV o Excel). No es opcional: si no se exporta nada, la
    // corrida falla (no se da por "sin retenciones" un periodo que no se pudo leer). Si ARCA dice en
    // la pagina que no hay resultados, Arcanum lo toma como un periodo vacio, bien bajado.
    { do: 'download', sel: 'text=/exportar.*(csv|excel)|^csv$/i', timeout_s: 60, objetivo: 'Exportar el resultado de la consulta a CSV' },
  ],
};

const DOMINIOS = ['afip.gob.ar', 'arca.gob.ar'];

module.exports = { RECETA_RETENCIONES, DOMINIOS };
