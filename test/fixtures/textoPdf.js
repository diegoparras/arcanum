'use strict';

// Texto de un PDF hecho con PDFKit (fuentes estándar): descomprime cada stream y junta lo que
// dibujan los operadores Tj/TJ (cadenas hexa en WinAnsi). Alcanza para preguntar "¿dice X?".

const zlib = require('zlib');

function textoPdf(buf) {
  const s = buf.toString('latin1');
  const partes = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const ini = m.index + m[0].length;
    const fin = s.indexOf('endstream', ini);
    if (fin < 0) break;
    const crudo = Buffer.from(s.slice(ini, fin), 'latin1');
    let plano;
    try { plano = zlib.inflateSync(crudo).toString('latin1'); } catch { plano = crudo.toString('latin1'); }
    for (const t of plano.matchAll(/\[([^\]]*)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj/g)) {
      const hexas = t[1] != null ? [...t[1].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => x[1]) : [t[2]];
      partes.push(hexas.map((h) => Buffer.from(h, 'hex').toString('latin1')).join(''));
    }
    re.lastIndex = fin;
  }
  return partes.join('\n');
}

module.exports = { textoPdf };
