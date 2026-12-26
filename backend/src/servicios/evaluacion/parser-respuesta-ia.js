// Parser estricto de respuesta IA — valida y normaliza lo que devuelve DeepSeek.
//
// Reglas del parser:
// 1. Limpio fences Markdown (```json ... ```) que DeepSeek suele agregar.
// 2. Parseo el JSON y rechazo primitivos, null y arrays.
// 3. Valido que `match` sea boolean real (no string como "true" o "false").
// 4. Normalizo `porcentaje` al rango estricto [0, 100]: acepta número o cadena numérica
//    y redondea decimales finitos al entero más cercano. String vacío, null o fuera de rango retornan null.
// 5. Normalizo y sanitizo el desglose estructurado `explicacion`.
// 6. El puntaje NO decide ni invalida `match`: sirve exclusivamente para ordenar ofertas.
//    Una aprobación al 25% y un rechazo al 90% (con o sin exclusiones) son ambos válidos.

'use strict';

/** Conservado exclusivamente para leer clasificaciones históricas en situacion-evaluacion.js. */
const UMBRAL_MATCH_MINIMO = 60;

const TIPOS_REQUISITO_VALIDOS = new Set(['obligatorio', 'deseable', 'desconocido']);
const PATRON_OPCIONAL_EVIDENCIA = /\b(?:deseables?|opcional(?:es)?|plus|preferibles?|preferentes?|preferentemente|valoramos|valorables?|nice[-\s]+to[-\s]+have|optional|preferred)\b|\bno[-\s]+(?:es[-\s]+)?(?:excluyente|obligatori[oa]|requerid[oa]|necesari[oa])\b/i;
const PATRON_NEGACION_EVIDENCIA = /\b(?:no[-\s]+(?:se[-\s]+)?(?:requiere\w*|exige\w*|necesita\w*|pedimos)|sin[-\s]+(?:necesidad|experiencia)|not[-\s]+required|do[-\s]+not[-\s]+require)\b/i;

const RAZON_FALLBACK_MATCH = 'La oferta matchea con el perfil.';
const RAZON_FALLBACK_NO_MATCH = 'La oferta no matchea con el perfil.';

/**
 * Limpia fences Markdown que DeepSeek suele agregar alrededor del JSON.
 */
function limpiarFencesMarkdown(texto) {
    if (typeof texto !== 'string') return '';
    return texto
        .replace(/```json\s*/gi, '')
        .replace(/```\s*/g, '')
        .trim();
}

/**
 * Valida y convierte un porcentaje asegurando que esté dentro del rango estricto [min, max].
 * Acepta números o cadenas numéricas y redondea decimales finitos al entero más cercano.
 * Sin clamp silencioso: vacío, null, no numérico o fuera de rango retornan defecto (null).
 */
function clampPorcentaje(valor, min = 0, max = 100, defecto = null) {
    let numero;
    if (typeof valor === 'number') {
        numero = valor;
    } else if (typeof valor === 'string') {
        const recortado = valor.trim();
        if (recortado === '') return defecto;
        numero = Number(recortado);
    } else {
        return defecto;
    }

    if (!Number.isFinite(numero)) return defecto;
    if (numero < min || numero > max) return defecto;

    return Math.round(numero);
}

function normalizarTextoComparacion(texto) {
    if (typeof texto !== 'string') return '';
    return texto
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Sanitiza un item individual de la explicación estructurada.
 */
function sanitizarItemExplicacion(item) {
    if (!item || typeof item !== 'object') return null;

    let tipo = 'desconocido';
    if (typeof item.tipo === 'string') {
        const tipoLimpio = item.tipo.toLowerCase().trim();
        if (TIPOS_REQUISITO_VALIDOS.has(tipoLimpio)) {
            tipo = tipoLimpio;
        } else if (['excluyente', 'mandatory', 'requerido', 'obligatoria'].includes(tipoLimpio)) {
            tipo = 'obligatorio';
        } else if (['opcional', 'preferible', 'plus', 'deseada'].includes(tipoLimpio)) {
            tipo = 'deseable';
        }
    }

    const requisito = typeof item.requisito === 'string' ? item.requisito.trim() : '';
    const evidenciaOferta = typeof item.evidencia_oferta === 'string' ? item.evidencia_oferta.trim() : '';
    const evidenciaPerfil = typeof item.evidencia_perfil === 'string' ? item.evidencia_perfil.trim() : '';
    const explicacion = typeof item.explicacion === 'string' ? item.explicacion.trim() : '';

    return {
        requisito,
        tipo,
        evidencia_oferta: evidenciaOferta,
        evidencia_perfil: evidenciaPerfil,
        explicacion,
    };
}

/**
 * Normaliza y garantiza los cuatro arrays de la explicación estructurada.
 */
function normalizarExplicacion(explicacionCruda) {
    const estructuraVacia = {
        cumplidos: [],
        no_cumplidos: [],
        por_confirmar: [],
        exclusiones: [],
    };

    if (!explicacionCruda || typeof explicacionCruda !== 'object' || Array.isArray(explicacionCruda)) {
        return {
            explicacion: {
                ...estructuraVacia,
                desglose_disponible: false,
            },
            desglose_disponible: false,
        };
    }

    const limpiarLista = (arr) => {
        if (!Array.isArray(arr)) return [];
        return arr
            .map(item => sanitizarItemExplicacion(item))
            .filter(item => item !== null && (item.requisito || item.evidencia_oferta || item.explicacion));
    };

    const cumplidos = limpiarLista(explicacionCruda.cumplidos);
    const noCumplidos = limpiarLista(explicacionCruda.no_cumplidos);
    const porConfirmar = limpiarLista(explicacionCruda.por_confirmar);
    const exclusiones = limpiarLista(explicacionCruda.exclusiones);

    const desgloseDisponible = cumplidos.length > 0 || noCumplidos.length > 0 || porConfirmar.length > 0 || exclusiones.length > 0;

    return {
        explicacion: {
            cumplidos,
            no_cumplidos: noCumplidos,
            por_confirmar: porConfirmar,
            exclusiones,
            desglose_disponible: desgloseDisponible,
        },
        desglose_disponible: desgloseDisponible,
    };
}

/**
 * Valida la coherencia estructural de la respuesta.
 * El puntaje no invalida `match`: exige un `porcentaje` entero válido en [0, 100]
 * (tras convertir cadenas numéricas y redondear decimales finitos en `clampPorcentaje`).
 */
function validarCoherenciaRespuesta(_match, porcentaje) {
    if (porcentaje === null || porcentaje === undefined || !Number.isInteger(porcentaje) || porcentaje < 0 || porcentaje > 100) {
        return {
            inconsistente: true,
            invalido: true,
            motivo: 'El porcentaje es ausente, vacío, no numérico o fuera de rango [0, 100].',
        };
    }

    return {
        inconsistente: false,
        invalido: false,
        motivo: null,
    };
}

const esInsuficienciaExplicita = item => item?.requisito === 'Información suficiente de la oferta' && item.tipo !== 'deseable';

function respuestaTecnicaInvalida(razon) {
    return {
        match: false,
        porcentaje: null,
        razon,
        error: true,
        invalido: true,
        inconsistente: true,
        prioridad_ia: false,
        evidencias_prioridad_ia: [],
        explicacion: {
            cumplidos: [],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: [],
        },
        desglose_disponible: false,
    };
}

/**
 * Parsea y valida la respuesta textual de DeepSeek.
 */
function parsearRespuestaEvaluacionIa(respuestaTexto) {
    const textoLimpio = limpiarFencesMarkdown(respuestaTexto);

    let respuesta;
    try {
        respuesta = JSON.parse(textoLimpio);
    } catch {
        return respuestaTecnicaInvalida('No se pudo parsear la respuesta de DeepSeek: JSON inválido.');
    }

    if (!respuesta || typeof respuesta !== 'object' || Array.isArray(respuesta)) {
        return respuestaTecnicaInvalida('La respuesta de DeepSeek no es un objeto JSON válido.');
    }

    if (typeof respuesta.match !== 'boolean') {
        return respuestaTecnicaInvalida('El campo "match" debe ser boolean.');
    }

    const porcentaje = clampPorcentaje(respuesta.porcentaje);
    const { explicacion, desglose_disponible } = normalizarExplicacion(respuesta.explicacion);

    let razon = typeof respuesta.razon === 'string' ? respuesta.razon.trim() : '';
    if (razon.length === 0) {
        razon = respuesta.match ? RAZON_FALLBACK_MATCH : RAZON_FALLBACK_NO_MATCH;
    }

    const prioridadValida = typeof respuesta.prioridad_ia === 'boolean';
    const evidenciasValidas = Array.isArray(respuesta.evidencias_prioridad_ia)
        && respuesta.evidencias_prioridad_ia.length <= 3
        && respuesta.evidencias_prioridad_ia.every((evidencia) => typeof evidencia === 'string');

    const coherencia = validarCoherenciaRespuesta(respuesta.match, porcentaje);
    if (coherencia.inconsistente) {
        razon = `${razon} [Inconsistencia detectada: ${coherencia.motivo}]`;
    }

    const resultado = {
        match: respuesta.match,
        porcentaje,
        razon,
        prioridad_ia: prioridadValida ? respuesta.prioridad_ia : false,
        evidencias_prioridad_ia: evidenciasValidas
            ? respuesta.evidencias_prioridad_ia.map((evidencia) => evidencia.slice(0, 120))
            : [],
        explicacion,
        desglose_disponible,
    };

    if (coherencia.inconsistente) {
        resultado.inconsistente = true;
        resultado.invalido = true;
        resultado.error = true;
    }

    return resultado;
}

module.exports = {
    parsearRespuestaEvaluacionIa,
    esInsuficienciaExplicita,
    sanitizarItemExplicacion,
    normalizarExplicacion,
    validarCoherenciaRespuesta,
    UMBRAL_MATCH_MINIMO,
    PATRON_OPCIONAL_EVIDENCIA,
    PATRON_NEGACION_EVIDENCIA,
    normalizarTextoComparacion,
    _internas: {
        limpiarFencesMarkdown,
        clampPorcentaje,
        sanitizarItemExplicacion,
        normalizarExplicacion,
        validarCoherenciaRespuesta,
        normalizarTextoComparacion,
        PATRON_OPCIONAL_EVIDENCIA,
        PATRON_NEGACION_EVIDENCIA,
        UMBRAL_MATCH_MINIMO,
        RAZON_FALLBACK_MATCH,
        RAZON_FALLBACK_NO_MATCH,
    },
};
