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

const SUBCAUSAS_MOTIVO_INVALIDO = Object.freeze({
    NO_TEXTUAL: 'motivo_no_textual',
    VACIO: 'motivo_vacio',
    CARACTERES_CONTROL: 'motivo_caracteres_control',
    SIN_CONTENIDO_LEGIBLE: 'motivo_sin_contenido_legible',
    DEMASIADO_LARGO: 'motivo_demasiado_largo',
});

const CLAVES_PERMITIDAS = new Set(['m', 'p', 'r', 'o', 'c']);
const MAX_MOTIVO = 500;
const MAX_EVIDENCIA_OFERTA = 400;
const MAX_EVIDENCIA_PERFIL = 320;

function rechazoContrato(fase, categoria, regla, subcausa = null) {
    return {
        ok: false,
        diagnostico: {
            fase,
            categoria,
            regla,
            ...(subcausa ? { subcausa } : {}),
        },
    };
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
    if (typeof valor !== 'string') return '';
    const limpio = valor.trim();
    if (!limpio) return '';
    return textoLegible(limpio, MAX_EVIDENCIA_OFERTA, true) ? limpio : '';
}

function leerEvidenciaPerfilOpcional(valor) {
    if (typeof valor === 'string') {
        const limpio = valor.trim();
        if (!limpio) return '';
        return textoLegible(limpio, MAX_EVIDENCIA_PERFIL) ? limpio : '';
    }
    if (Array.isArray(valor) && valor.length === 2
        && textoLegible(valor[0], 64)
        && textoLegible(valor[1], MAX_EVIDENCIA_PERFIL)) {
        return valor[1].trim();
    }
    return '';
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
        return { ok: true, valor: { falta } };
    }
    if (!Object.hasOwn(json, 'p')) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES);
    }
    return diagnosticarVeredictoCompacto({ m, p, r, o, c });
}

function normalizarMotivoCompacto(valor) {
    if (typeof valor !== 'string') {
        return { ok: false, subcausa: SUBCAUSAS_MOTIVO_INVALIDO.NO_TEXTUAL };
    }
    // U+200B es separador de ancho cero: convertirlo a espacio preserva la separación entre palabras.
    // U+FEFF sólo se retira en bordes o adyacente a whitespace real ([^\S\uFEFF]); secuencias embebidas se rechazan.
    const conEspacios = valor
        .replace(/[\t\r\n\u200B\u2028\u2029]/g, ' ')
        .replace(/(?:^|(?<=[^\S\uFEFF]))\uFEFF+|\uFEFF+(?=[^\S\uFEFF]|$)/gu, '')
        .replace(/\u00AD/g, '');
    if (/[\p{Cc}\p{Cf}]/u.test(conEspacios)) {
        return { ok: false, subcausa: SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL };
    }
    const limpio = conEspacios.replace(/\s+/gu, ' ').trim();
    if (limpio.length === 0) {
        return { ok: false, subcausa: SUBCAUSAS_MOTIVO_INVALIDO.VACIO };
    }
    if (!/[\p{L}\p{N}]/u.test(limpio)) {
        return { ok: false, subcausa: SUBCAUSAS_MOTIVO_INVALIDO.SIN_CONTENIDO_LEGIBLE };
    }
    if (limpio.length > MAX_MOTIVO) {
        return { ok: false, subcausa: SUBCAUSAS_MOTIVO_INVALIDO.DEMASIADO_LARGO };
    }
    return { ok: true, motivo: limpio };
}

function diagnosticarVeredictoCompacto({ m, p, r, o, c }) {
    if (typeof m !== 'boolean' || !Number.isInteger(p) || p < 0 || p > 100) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO);
    }
    const motivoNormalizado = normalizarMotivoCompacto(r);
    if (!motivoNormalizado.ok) {
        return rechazoContrato(
            FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA,
            CATEGORIAS_RECHAZO_CONTRATO.MOTIVO,
            REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO,
            motivoNormalizado.subcausa,
        );
    }
    return {
        ok: true,
        valor: {
            match: m,
            porcentaje: p,
            motivo: motivoNormalizado.motivo,
            evidenciaOferta: leerEvidenciaOfertaOpcional(o),
            evidenciaPerfil: leerEvidenciaPerfilOpcional(c),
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
    SUBCAUSAS_MOTIVO_INVALIDO,
    MAX_MOTIVO,
    normalizarMotivoCompacto,
    diagnosticarContratoCompacto,
    diagnosticarVeredictoCompacto,
    leerContratoCompacto,
    validarVeredictoCompacto,
};
