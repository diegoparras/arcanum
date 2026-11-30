'use strict';

// Receta por defecto para bajar Mis Retenciones de ARCA (las retenciones y percepciones que los
// agentes informaron para un CUIT). La corre la sesion de agente de Fisherboy, igual que la de Mis
// Comprobantes, con la misma clave fiscal del CUIT. El superadmin la edita en vivo desde el panel
// (Ajustes de Fisherboy, settings 'mr_receta') y la vuelve a esta con "Restaurar".
//
// Como baja los datos: igual que Mis Comprobantes, no exporta por pantalla sino que le pide los
// datos a la misma API que usa la pagina (api/retenciones-page de mirequa-web.arca.gob.ar), desde
// adentro de la sesion (paso `fetch`: sale con las cookies del login, sin token aparte). Sin
// impuesto elegido, la API devuelve TODOS los impuestos de un tipo juntos, asi que alcanzan tres
// pedidos por tramo: impositivas (IVA, Ganancias, SICORE, etc.), seguridad social y aduaneras.
// Por que no la pantalla: el desplegable "Impuesto" obliga a elegir uno por consulta, y "Exportar"
// solo ofrece Excel (.xls) y lo genera en diferido (aparece despues en "Consultas Exportadas").
//
// ESTADO (relevado en vivo el 2026-11-30, solo consultas):
//  - Verificado en vivo: el buscador del portal abre el servicio en una pestana nueva en
//    https://mirequa-web.arca.gob.ar/; el formulario tiene #selectImpuestos; la API responde con
//    las cookies de la sesion, con fechas AAAA-MM-DD, tope 2000 filas por pedido, y devuelve
//    { page: { totalElements, ... }, retenciones: [...] } (lista vacia si no hay nada en el periodo).
//    Los tres tipos (IMP, SS, ADU) responden 200; sin `tipoImpuesto` la API da 400.
//  - Verificado por Mis Comprobantes (no repetido aca): el login.
//  - NO verificado: la corrida completa dentro de Fisherboy (falta la primera corrida real); el
//    paso de elegir a quien representar (con el CUIT propio no aparece ninguna pantalla de
//    eleccion); que la API acepte un `cuitRetenido` representado distinto del que entra; y los
//    certificados SIRE (216, 218 y 353 del grupo "Certificados SIRE"), que la pagina manda a otro
//    servicio (SIRE) y pueden no venir por esta API.
//  - No existe en el servicio: el Impuesto sobre los Debitos y Creditos bancarios (no esta entre
//    los impuestos del desplegable).
// Si un paso falla, se toma el control, se completa a mano y se ajusta aca. Cada paso lleva
// `objetivo` para eso (y para la IA de Fisherboy, si se habilita con ARCANUM_MR_IA=1).
//
// Variables que pone Arcanum: cuit_login (con el que se entra), cuit (el representado),
// desde y hasta (dd/mm/aaaa, la pantalla) y desde_iso y hasta_iso (AAAA-MM-DD, la API).
// Secreto: clave_fiscal (solo el placeholder: nunca un valor).

const CAPTCHA = "[id*='captcha' i], iframe[src*='recaptcha'], iframe[src*='hcaptcha']";

// Un pedido a la API por tipo de impuesto. Sin `impuestoRetenido`: trae todos los del tipo.
// percepciones y retenciones en true y tipoOperacion=0 son lo que manda la pagina para "ambas".
function pedido(tipo, archivo, que) {
  return {
    do: 'fetch',
    url: 'api/retenciones-page?exportarAplicativo=false&cuitRetenido={{var:cuit}}&tipoOperacion=0'
      + '&fechaRetencionDesde={{var:desde_iso}}&fechaRetencionHasta={{var:hasta_iso}}'
      + `&tipoImpuesto=${tipo}&percepciones=true&retenciones=true&size=2000&page=0&sort=fechaRetencion,desc`,
    name: archivo,
    timeout_s: 90,
    objetivo: `Pedir a ARCA las retenciones y percepciones ${que} del ${'{{var:desde}}'} al ${'{{var:hasta}}'}`,
  };
}

const RECETA_RETENCIONES = {
  url: 'https://auth.afip.gob.ar/contribuyente_/login.xhtml',
  pasos: [
    // Login: igual que Mis Comprobantes (verificado ahi).
    { do: 'type', sel: "[id='F1:username']", text: '{{var:cuit_login}}', objetivo: 'Escribir el CUIT {{var:cuit_login}} en el campo CUIT/CUIL del login de ARCA' },
    { do: 'click', sel: "[id='F1:btnSiguiente']", objetivo: 'Apretar Siguiente en el login de ARCA' },
    { do: 'human_if', sel: CAPTCHA, motivo: 'ARCA pide resolver un captcha antes de la clave' },
    { do: 'type', sel: "[id='F1:password']", text: '{{secret:clave_fiscal}}', objetivo: 'Escribir la clave fiscal {{secret:clave_fiscal}} en el campo Clave' },
    { do: 'click', sel: "[id='F1:btnIngresar']", objetivo: 'Apretar Ingresar en el login de ARCA' },
    { do: 'human_if', sel: CAPTCHA, motivo: 'ARCA pide resolver un captcha para ingresar' },
    { do: 'wait_url', contains: 'portal', timeout_s: 30, verifica_login: true },
    // Abrir el servicio (verificado en vivo). El buscador ofrece dos resultados ("Mis Retenciones"
    // y "Mis Retenciones - Reclamos"): el selector apunta al que dice "Percepciones".
    { do: 'fill', sel: '#buscadorInput', text: 'Mis Retenciones', timeout_s: 20, objetivo: "Buscar 'Mis Retenciones' en el buscador del portal de ARCA" },
    { do: 'click', sel: 'li[role="option"]:has-text("Mis Retenciones / Percepciones")', timeout_s: 15, objetivo: "Abrir el servicio 'Mis Retenciones' (el resultado que dice 'Mis Retenciones / Percepciones', no el de Reclamos)" },
    { do: 'switch_tab', timeout_s: 30 },
    { do: 'wait_url', contains: 'mirequa', timeout_s: 30 },
    // NO verificado: con el CUIT propio no aparece eleccion de representado.
    { do: 'click', sel: 'text={{var:cuit}}', timeout_s: 8, optional: true, objetivo: 'Elegir el contribuyente {{var:cuit}} si ARCA pregunta a quién representar' },
    // El formulario cargado es la señal de que el servicio ya tiene la sesion (verificado en vivo).
    { do: 'wait_for', sel: '#selectImpuestos', timeout_s: 45, objetivo: "Esperar a que cargue el formulario 'Nueva Consulta' de Mis Retenciones" },
    // Los datos (verificado en vivo con la API; no todavia dentro de Fisherboy). Un periodo sin
    // nada devuelve la lista vacia: cada pedido baja su archivo aunque este vacio, asi que un
    // impuesto sin datos no corta la sesion ni deja afuera a los otros.
    pedido('IMP', 'mis-retenciones-impositivas.json', 'impositivas (IVA, Ganancias, SICORE y demás)'),
    pedido('SS', 'mis-retenciones-seguridad-social.json', 'de seguridad social'),
    pedido('ADU', 'mis-retenciones-aduaneras.json', 'aduaneras'),
  ],
};

const DOMINIOS = ['afip.gob.ar', 'arca.gob.ar'];

module.exports = { RECETA_RETENCIONES, DOMINIOS };
