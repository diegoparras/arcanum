'use strict';

// Carga el script real de public/index.html en un contexto aislado, con un DOM mínimo (cada
// selector es un objeto que recuerda lo que se le asigna) y un fetch que contesta lo que contestaría
// la API. Lo usan las pruebas de pantallas (generadorUi, emitirUi).

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function elemento(alEscribirHtml) {
  const datos = { innerHTML: '', textContent: '', value: '', className: '', hidden: false };
  const nulo = function () {};
  const proxy = new Proxy(nulo, {
    get(_t, k) {
      if (k in datos) return datos[k];
      if (k === 'then' || typeof k === 'symbol') return undefined;
      return proxy;
    },
    set(_t, k, v) { datos[k] = v; if (k === 'innerHTML' && alEscribirHtml) alEscribirHtml(); return true; },
    apply() { return proxy; },
  });
  return proxy;
}

/**
 * Carga la UI. `responder(url)` devuelve el cuerpo JSON, { status, json } para un error, o una
 * promesa (para controlar el orden de llegada). Sin respuesta definida queda pendiente.
 * Con { estricto: true }, buscar "#id" devuelve null si ese id no esta ni en index.html ni en lo
 * que la UI pinto con innerHTML (como el navegador): detecta escribir en un elemento que no existe.
 */
function cargarUi(responder = () => undefined, { estricto = false } = {}) {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const principal = scripts.sort((a, b) => b.length - a.length)[0];
  const elementos = new Map();
  const existe = (sel) => {
    const m = /^#([\w-]+)$/.exec(sel);
    if (!estricto || !m) return true;
    const marca = `id="${m[1]}"`;
    return html.includes(marca) || [...elementos.entries()].some(([k, e]) => k !== sel && String(e.innerHTML).includes(marca));
  };
  // Se revisa en cada busqueda: si la UI volvio a pintar sin ese id, ya no existe (como en el navegador).
  const el = (sel) => {
    if (!existe(sel)) return null;
    if (!elementos.has(sel)) elementos.set(sel, elemento());
    return elementos.get(sel);
  };
  const pedidos = [];
  const envios = []; // { url, body } de cada pedido, para revisar lo que se manda
  const pendiente = new Promise(() => {});
  const fetch = async (url, opts = {}) => {
    pedidos.push(String(url));
    envios.push({ url: String(url), body: opts && opts.body });
    let r = responder(String(url));
    if (r === undefined) return pendiente;
    r = await r;
    const status = r && r.status ? r.status : 200;
    const json = r && r.status ? r.json : r;
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => json };
  };
  const contexto = {
    document: { querySelector: el, getElementById: (id) => el('#' + id), querySelectorAll: () => [], addEventListener() {}, createElement: () => elemento(), documentElement: elemento(), body: elemento() },
    fetch, console, crypto: globalThis.crypto,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { hash: '', href: 'http://localhost/', origin: 'http://localhost', pathname: '/', reload() {} },
    navigator: { clipboard: { writeText() {} } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    addEventListener() {}, confirm: () => false, alert() {}, history: { replaceState() {} },
    URL, URLSearchParams, Date, JSON, Math, Intl, Promise, Number, String, Array, Object, Error, Map, Set,
    encodeURIComponent, TextDecoder: globalThis.TextDecoder, Uint8Array,
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  vm.createContext(contexto);
  vm.runInContext(principal, contexto, { filename: 'public/index.html (script)' });
  return { ui: contexto, $: el, pedidos, envios };
}

module.exports = { elemento, cargarUi };
