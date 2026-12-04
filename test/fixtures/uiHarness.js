'use strict';

// Carga el script real de public/index.html en un contexto aislado, con un DOM mínimo (cada
// selector es un objeto que recuerda lo que se le asigna) y un fetch que contesta lo que contestaría
// la API. Lo usan las pruebas de pantallas (generadorUi, emitirUi).

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function elemento() {
  const datos = { innerHTML: '', textContent: '', value: '', className: '', hidden: false };
  const nulo = function () {};
  const proxy = new Proxy(nulo, {
    get(_t, k) {
      if (k in datos) return datos[k];
      if (k === 'then' || typeof k === 'symbol') return undefined;
      return proxy;
    },
    set(_t, k, v) { datos[k] = v; return true; },
    apply() { return proxy; },
  });
  return proxy;
}

/**
 * Carga la UI. `responder(url)` devuelve el cuerpo JSON, { status, json } para un error, o una
 * promesa (para controlar el orden de llegada). Sin respuesta definida queda pendiente.
 */
function cargarUi(responder = () => undefined) {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const principal = scripts.sort((a, b) => b.length - a.length)[0];
  const elementos = new Map();
  const el = (sel) => { if (!elementos.has(sel)) elementos.set(sel, elemento()); return elementos.get(sel); };
  const pedidos = [];
  const pendiente = new Promise(() => {});
  const fetch = async (url) => {
    pedidos.push(String(url));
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
  return { ui: contexto, $: el, pedidos };
}

module.exports = { elemento, cargarUi };
