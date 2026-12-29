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

function marcarTextoCitado(texto) {
    for (const [inicio, fin] of rangosDeCitasHtml(texto).reverse()) {
        texto = `${texto.slice(0, inicio)}[cita]${texto.slice(fin)}`;
    }
    const citas = /«[^»]*(?:»|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|(?:^|[\s:])'[^']*(?:'|$)|```[\s\S]*?(?:```|$)|`[^`]*(?:`|$)|&quot;[\s\S]*?(?:&quot;|$)|&laquo;[\s\S]*?(?:&raquo;|$)/gi;
    return texto.replace(citas, '[cita]').replace(/^[ \t]*(?:>|&gt;).*$/gmi, '[cita]');
}

module.exports = { rangosDeCitasHtml, marcarTextoCitado };
