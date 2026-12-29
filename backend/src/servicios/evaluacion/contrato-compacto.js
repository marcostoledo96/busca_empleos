'use strict';

const { construirPerfilEfectivoCanonico, extraerRequisitosAdicionales, extraerGruposRequisitosAdicionales } = require('./entradas-evaluacion');

function tieneClaves(objeto, claves) {
    return Object.keys(objeto).length === claves.length && claves.every(clave => Object.hasOwn(objeto, clave));
}

function citaBreve(texto, maximo, conservarSaltos = false) {
    return typeof texto === 'string' && texto.length > 0 && texto.length <= maximo && texto === texto.trim()
        && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(conservarSaltos ? texto.replace(/\r?\n/g, '') : texto)
        && /[\p{L}\p{N}]/u.test(texto);
}

function patronCita(cita, banderas) {
    const literal = cita.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // No confundo C con C#, Java con JavaScript, ni Node con Node.js.
    return new RegExp(`(?<![\\p{L}\\p{N}_#+]|[\\p{L}\\p{N}]\\.)${literal}(?![\\p{L}\\p{N}_#+]|\\.[\\p{L}\\p{N}])`, banderas);
}

function contieneCita(texto, cita, compararTerminos = false) {
    return typeof texto === 'string' && patronCita(cita, compararTerminos ? 'iu' : 'u').test(texto);
}

function ubicarCitaLiteral(texto, cita) {
    if (typeof texto !== 'string') return [];
    return Array.from(texto.matchAll(patronCita(cita, 'gu')), coincidencia => ({
        inicio: coincidencia.index, fin: coincidencia.index + cita.length,
    }));
}

function evidenciaPerfil(candidato, campo, cita, requisito, aviso, match) {
    switch (campo) {
    case 'stack_tecnologico':
        return match && candidato.stack_tecnologico.includes(cita) && contieneCita(requisito, cita, true);
    case 'conocimientos_ausentes':
        return !match && candidato.conocimientos_ausentes.includes(cita) && contieneCita(requisito, cita, true);
    case 'tecnologias_detalle':
        return !match && candidato.tecnologias_detalle.some(tec => tec.nombre === cita && tec.nivel === 'ninguno')
            && contieneCita(requisito, cita, true);
    case 'perfil_profesional': {
        const ramas = requisito.split(/\s+(?:o\s+bien|o|or|alternativa(?:mente)?)\s+|\s*\/\s*/i);
        return contieneCita(candidato.perfil_profesional, cita)
            && (contieneCita(cita, requisito, true) || (match && ramas.length > 1 && ramas.some(rama => rama && contieneCita(cita, rama, true)))
                || (!match && /\s(?:o|or)\s/i.test(requisito)));
    }
    case 'limitaciones_explicitas':
        return !match && contieneCita(candidato.limitaciones_explicitas, cita) && contieneCita(cita, requisito, true);
    case 'nivel_real_seniority':
        return match && candidato.nivel_real_seniority === cita && contieneCita(requisito, cita, true);
    case 'anios_experiencia_reales': {
        if (!/\b(?:años?|experiencia|years?|experience)\b/i.test(requisito)) return false;
        const anios = candidato.anios_experiencia_reales;
        if (!Number.isFinite(anios) || String(anios) !== cita) return false;
        // Sólo compruebo la comparación declarada; la aptitud no depende de un umbral de años.
        const minimos = [...aviso.matchAll(/\b(?:al menos|m[ií]nimo(?: de)?|at least|minimum(?: of)?)\s+(\d+)\s+(?:años? de experiencia|years? of experience)\b|\b(\d+)\+\s*(?:años?(?: de experiencia)?|years?(?: of experience)?)\b|^(\d+)\s+años? de experiencia(?: laboral)?(?: formal)? excluyentes?\b|\b(\d+)\s+years? of experience(?:\s+(?:in|with)\s+[^.!?;\n]+?)?\s+(?:is|are)\s+(?:required|mandatory)\b/gi)];
        return minimos.length === 1 && (anios >= Number(minimos[0].slice(1).find(Boolean))) === match;
    }
    default:
        return false;
    }
}

function fijarFuentesContrato(oferta, preferencias) {
    const grupos = extraerGruposRequisitosAdicionales(oferta);
    return {
        oferta,
        titulo: typeof oferta.titulo === 'string' ? oferta.titulo.trim() : null,
        aviso: [oferta.descripcion, extraerRequisitosAdicionales(oferta)],
        ubicacion: typeof oferta.ubicacion === 'string' ? oferta.ubicacion : null,
        residencia: typeof oferta.datos_crudos?.candidate_required_location === 'string' ? oferta.datos_crudos.candidate_required_location.trim() : null,
        zonas: preferencias.zonas_preferidas || [],
        requisitos: Object.fromEntries(Object.entries(grupos).map(([campo, lineas]) => [campo, lineas.join('\n')])),
        candidato: structuredClone(construirPerfilEfectivoCanonico(preferencias).candidato),
    };
}

/** Valido exclusivamente el JSON recibido de DeepSeek; no reutilizo el parser histórico. */
function leerContratoCompacto(texto, fuentes) {
    if (typeof texto !== 'string') return null;
    let json;
    try { json = JSON.parse(texto); } catch { return null; }
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    // Después del parseo, cuento claves en el texto para no aceptar duplicados que JSON.parse pisa.
    const claves = [...texto.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/gs)].filter(coincidencia => coincidencia[1]);
    if (claves.length !== Object.keys(json).length) return null;
    const { m, p, r, o, c } = json;
    if (m === null && tieneClaves(json, ['m', 'r']) && ['aviso', 'perfil'].includes(r)) return { falta: r };
    if (!tieneClaves(json, ['m', 'p', 'r', 'o', 'c'])) return null;
    return validarVeredictoCompacto({ m, p, r, o, c }, fuentes);
}

function validarVeredictoCompacto({ m, p, r, o, c }, { aviso, requisitos, candidato, titulo, ubicacion, residencia }) {
    if (typeof m !== 'boolean' || !Number.isInteger(p) || p < 0 || p > 100
        || !citaBreve(r, 64) || !citaBreve(o, 180, true) || !contieneCita(o, r)) return null;

    const metadatoGeografico = !m && c === null && (o === ubicacion || o === residencia);
    const tituloDePolitica = !m && c === null && o === titulo;
    if (!metadatoGeografico && !tituloDePolitica && (!aviso.some(fuente => contieneCita(fuente, o))
        || ![aviso[0], ...Object.values(requisitos)].some(fuente => contieneCita(fuente, o)))) return null;
    if (c !== null) {
        if (!Array.isArray(c) || c.length !== 2 || !citaBreve(c[1], 180)) return null;
        if (!evidenciaPerfil(candidato, c[0], c[1], r, o, m)) return null;
    } else if (m) return null;

    return { match: m, porcentaje: p, requisito: r, oferta: o, perfil: c };
}

module.exports = { fijarFuentesContrato, leerContratoCompacto, ubicarCitaLiteral, validarVeredictoCompacto };
