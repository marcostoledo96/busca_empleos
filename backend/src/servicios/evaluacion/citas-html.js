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

function marcarTextoCitado(texto, { conservarFinDeCitaAutonoma = false } = {}) {
    for (const [inicio, fin] of rangosDeCitasHtml(texto).reverse()) {
        texto = `${texto.slice(0, inicio)}[cita]${texto.slice(fin)}`;
    }
    const citas = /«[^»]*(?:»|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|(?:^|[\s:])'[^']*(?:'|$)|```[\s\S]*?(?:```|$)|`[^`]*(?:`|$)|&quot;[\s\S]*?(?:&quot;|$)|&laquo;[\s\S]*?(?:&raquo;|$)/gi;
    return texto.replace(citas, (cita, inicio, fuente) => {
        if (!conservarFinDeCitaAutonoma) return '[cita]';
        const final = cita.match(/([.!?])(?:[»”’"']|&quot;|&raquo;)$/i)?.[1];
        if (!final || !/^[^\S\r\n]+\p{Lu}/u.test(fuente.slice(inicio + cita.length))) return '[cita]';
        const [sangria] = cita.match(/^\s*/);
        const prefijo = fuente.slice(0, inicio + sangria.length);
        // El límite separa oraciones sin quitar la barrera de ámbito de la cita.
        return /(?:^|[\r\n]|[.!?]\s)\s*$/.test(prefijo) ? `${sangria}[cita]${final}` : '[cita]';
    }).replace(/^[ \t]*(?:>|&gt;).*$/gmi, '[cita]');
}

module.exports = { rangosDeCitasHtml, marcarTextoCitado };
