'use strict';

function rangosDeCitasHtml(texto) {
    const rangos = [];
    const abiertas = [];
    for (const etiqueta of texto.matchAll(/<(\/?)(blockquote|q)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
        const [, cierre, tag] = etiqueta;
        const nombre = tag.toLowerCase();
        if (!cierre) abiertas.push({ nombre, inicio: etiqueta.index });
        else if (abiertas.at(-1)?.nombre === nombre) {
            const { inicio } = abiertas.pop();
            if (!abiertas.length) rangos.push([inicio, etiqueta.index + etiqueta[0].length]);
        }
    }
    if (abiertas.length) rangos.push([abiertas[0].inicio, texto.length]);
    return rangos;
}

module.exports = { rangosDeCitasHtml };
