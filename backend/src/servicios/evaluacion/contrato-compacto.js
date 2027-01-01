'use strict';

const CATEGORIAS_RECHAZO_CONTRATO = Object.freeze({
    FORMA: 'forma',
    MOTIVO: 'motivo',
    EVIDENCIA: 'evidencia',
    NORMALIZACION_COHERENCIA: 'normalizacion_coherencia',
});

const FASES_RECHAZO_CONTRATO = Object.freeze({
    LECTURA_CONTRATO: 'lectura_contrato',
    VALIDACION_ESTRUCTURA: 'validacion_estructura',
    NORMALIZACION_FINAL: 'normalizacion_final',
});

const REGLAS_RECHAZO_CONTRATO = Object.freeze({
    JSON_NO_TEXTO: 'json_no_texto',
    JSON_INVALIDO: 'json_invalido',
    JSON_NO_OBJETO: 'json_no_objeto',
    CLAVES_DUPLICADAS: 'claves_duplicadas',
    CLAVES_AUSENTES: 'claves_ausentes',
    CLAVES_EXTRA: 'claves_extra',
    TIPO_O_RANGO_INVALIDO: 'tipo_o_rango_invalido',
    DIAGNOSTICO_INVALIDO: 'diagnostico_invalido',
    MOTIVO_INVALIDO: 'motivo_invalido',
    EVIDENCIA_OFERTA_INVALIDA: 'evidencia_oferta_invalida',
    EVIDENCIA_PERFIL_INVALIDA: 'evidencia_perfil_invalida',
    NORMALIZACION_INCONSISTENTE: 'normalizacion_inconsistente',
    VEREDICTO_DIVERGENTE: 'veredicto_divergente',
});

const CLAVES_PERMITIDAS = new Set(['m', 'p', 'r', 'o', 'c']);
const MAX_MOTIVO = 240;
const MAX_EVIDENCIA_OFERTA = 400;
const MAX_EVIDENCIA_PERFIL = 320;

function rechazoContrato(fase, categoria, regla) {
    return { ok: false, diagnostico: { fase, categoria, regla } };
}

function contarClavesNivelRaiz(texto) {
    let profundidad = 0;
    let enString = false;
    let escapado = false;
    let ultimoTokenFueString = false;
    let clavesRaiz = 0;
    for (let i = 0; i < texto.length; i++) {
        const ch = texto[i];
        if (enString) {
            if (escapado) escapado = false;
            else if (ch === '\\') escapado = true;
            else if (ch === '"') {
                enString = false;
                ultimoTokenFueString = true;
            }
            continue;
        }
        if (/\s/.test(ch)) continue;
        if (ch === '"') {
            enString = true;
            ultimoTokenFueString = false;
        } else if (ch === ':' && profundidad === 1 && ultimoTokenFueString) {
            clavesRaiz += 1;
            ultimoTokenFueString = false;
        } else {
            if (ch === '{' || ch === '[') profundidad += 1;
            else if (ch === '}' || ch === ']') profundidad -= 1;
            ultimoTokenFueString = false;
        }
    }
    return clavesRaiz;
}

function textoLegible(texto, maximo, conservarSaltos = false) {
    if (typeof texto !== 'string') return false;
    const limpio = texto.trim();
    return limpio.length > 0 && limpio.length <= maximo
        && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(conservarSaltos ? limpio.replace(/\r?\n/g, '') : limpio)
        && /[\p{L}\p{N}]/u.test(limpio);
}

function leerEvidenciaOfertaOpcional(valor) {
    if (valor === undefined || valor === null) return { ok: true, valor: '' };
    if (typeof valor !== 'string') return { ok: false };
    const limpio = valor.trim();
    if (!limpio) return { ok: true, valor: '' };
    return textoLegible(limpio, MAX_EVIDENCIA_OFERTA, true) ? { ok: true, valor: limpio } : { ok: false };
}

function leerEvidenciaPerfilOpcional(valor) {
    if (valor === undefined || valor === null) return { ok: true, valor: '' };
    if (typeof valor === 'string') {
        const limpio = valor.trim();
        if (!limpio) return { ok: true, valor: '' };
        return textoLegible(limpio, MAX_EVIDENCIA_PERFIL) ? { ok: true, valor: limpio } : { ok: false };
    }
    if (Array.isArray(valor) && valor.length === 2
        && textoLegible(valor[0], 64)
        && textoLegible(valor[1], MAX_EVIDENCIA_PERFIL)) {
        return { ok: true, valor: valor[1].trim() };
    }
    return { ok: false };
}

/**
 * Valida únicamente la estructura del JSON recibido de DeepSeek y devuelve la primera causa cerrada.
 * Las citas `o` y `c` son contexto explicativo opcional; no actúan como barrera literal ni gramatical.
 */
function diagnosticarContratoCompacto(texto) {
    if (typeof texto !== 'string') {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_TEXTO);
    }
    let json;
    try { json = JSON.parse(texto); } catch {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_INVALIDO);
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_OBJETO);
    }
    // Cuento únicamente las claves en nivel raíz para no confundir objetos anidados con duplicados.
    if (contarClavesNivelRaiz(texto) !== Object.keys(json).length) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_DUPLICADAS);
    }
    if (!Object.hasOwn(json, 'm') || !Object.hasOwn(json, 'r')) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES);
    }
    if (Object.keys(json).some(clave => !CLAVES_PERMITIDAS.has(clave))) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_EXTRA);
    }
    const { m, p, r, o, c } = json;
    if (m === null) {
        const falta = typeof r === 'string' ? r.trim().toLowerCase() : '';
        if (!['aviso', 'perfil'].includes(falta) || (Object.hasOwn(json, 'p') && p !== null)) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.DIAGNOSTICO_INVALIDO);
        }
        if (Object.hasOwn(json, 'o') && !leerEvidenciaOfertaOpcional(o).ok) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.EVIDENCIA, REGLAS_RECHAZO_CONTRATO.EVIDENCIA_OFERTA_INVALIDA);
        }
        if (Object.hasOwn(json, 'c') && !leerEvidenciaPerfilOpcional(c).ok) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.EVIDENCIA, REGLAS_RECHAZO_CONTRATO.EVIDENCIA_PERFIL_INVALIDA);
        }
        return { ok: true, valor: { falta } };
    }
    if (!Object.hasOwn(json, 'p')) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES);
    }
    return diagnosticarVeredictoCompacto({ m, p, r, o, c });
}

function diagnosticarVeredictoCompacto({ m, p, r, o, c }) {
    if (typeof m !== 'boolean' || !Number.isInteger(p) || p < 0 || p > 100) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO);
    }
    if (!textoLegible(r, MAX_MOTIVO)) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO);
    }
    const ofertaLeida = leerEvidenciaOfertaOpcional(o);
    if (!ofertaLeida.ok) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.EVIDENCIA, REGLAS_RECHAZO_CONTRATO.EVIDENCIA_OFERTA_INVALIDA);
    }
    const perfilLeido = leerEvidenciaPerfilOpcional(c);
    if (!perfilLeido.ok) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.EVIDENCIA, REGLAS_RECHAZO_CONTRATO.EVIDENCIA_PERFIL_INVALIDA);
    }

    return {
        ok: true,
        valor: {
            match: m,
            porcentaje: p,
            motivo: r.trim(),
            evidenciaOferta: ofertaLeida.valor,
            evidenciaPerfil: perfilLeido.valor,
        },
    };
}

function leerContratoCompacto(texto) {
    const resultado = diagnosticarContratoCompacto(texto);
    return resultado.ok ? resultado.valor : null;
}

function validarVeredictoCompacto(veredicto) {
    const resultado = diagnosticarVeredictoCompacto(veredicto);
    return resultado.ok ? resultado.valor : null;
}

module.exports = {
    CATEGORIAS_RECHAZO_CONTRATO,
    FASES_RECHAZO_CONTRATO,
    REGLAS_RECHAZO_CONTRATO,
    diagnosticarContratoCompacto,
    diagnosticarVeredictoCompacto,
    leerContratoCompacto,
    validarVeredictoCompacto,
};
