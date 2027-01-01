'use strict';

const { construirPerfilEfectivoCanonico, extraerRequisitosAdicionales, extraerGruposRequisitosAdicionales } = require('./entradas-evaluacion');

const CATEGORIAS_RECHAZO_CONTRATO = Object.freeze({
    FORMA: 'forma',
    MOTIVO: 'motivo',
    CITA_OFERTA: 'cita_oferta',
    CITA_PERFIL: 'cita_perfil',
    ALCANCE_SEMANTICA: 'alcance_semantica',
    NORMALIZACION_COHERENCIA: 'normalizacion_coherencia',
});

const FASES_RECHAZO_CONTRATO = Object.freeze({
    LECTURA_CONTRATO: 'lectura_contrato',
    VALIDACION_EVIDENCIA: 'validacion_evidencia',
    ALCANCE_SEMANTICA: 'alcance_semantica',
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
    MOTIVO_FORMATO: 'motivo_formato',
    MOTIVO_NO_EN_CITA: 'motivo_no_en_cita',
    MOTIVO_VACIO_NORMALIZADO: 'motivo_vacio_normalizado',
    CITA_OFERTA_FORMATO: 'cita_oferta_formato',
    CITA_OFERTA_NO_LOCALIZADA: 'cita_oferta_no_localizada',
    CITA_OFERTA_CRUZA_FUENTES: 'cita_oferta_cruza_fuentes',
    CITA_PERFIL_AUSENTE_EN_APROBACION: 'cita_perfil_ausente_en_aprobacion',
    CITA_PERFIL_FORMATO: 'cita_perfil_formato',
    CITA_PERFIL_CAMPO_INVALIDO: 'cita_perfil_campo_invalido',
    CITA_PERFIL_SIN_RESPALDO: 'cita_perfil_sin_respaldo',
    CITA_PERFIL_EXPERIENCIA_INVALIDA: 'cita_perfil_experiencia_invalida',
    CITA_PERFIL_EXPERIENCIA_NO_EXCLUYENTE: 'cita_perfil_experiencia_no_excluyente',
    CLAUSULA_NO_UBICADA: 'clausula_no_ubicada',
    APROBACION_CONTRADICE_PERFIL_O_AVISO: 'aprobacion_contradice_perfil_o_aviso',
    APROBACION_EXPERIENCIA_ESPECIFICA: 'aprobacion_experiencia_especifica',
    APROBACION_OBLIGACION_INCOMPATIBLE: 'aprobacion_obligacion_incompatible',
    APROBACION_PROSA_SIN_RESPALDO: 'aprobacion_prosa_sin_respaldo',
    RECHAZO_PERFIL_SIN_RESPALDO: 'rechazo_perfil_sin_respaldo',
    ALCANCE_O_POLITICA_SIN_RESPALDO: 'alcance_o_politica_sin_respaldo',
    NORMALIZACION_INCONSISTENTE: 'normalizacion_inconsistente',
    VEREDICTO_DIVERGENTE: 'veredicto_divergente',
});

const CLAVES_VEREDICTO = ['m', 'p', 'r', 'o', 'c'];
const CLAVES_DIAGNOSTICO = ['m', 'r'];
const CAMPOS_PERFIL_PERMITIDOS = new Set([
    'stack_tecnologico', 'conocimientos_ausentes', 'tecnologias_detalle',
    'perfil_profesional', 'limitaciones_explicitas', 'nivel_real_seniority', 'anios_experiencia_reales',
]);
const CALIFICADORES_EXP_EN = '(?:professional|relevant|commercial|work|hands-on|practical|proven|prior)';
const CALIFICADORES_EXP_ES = '(?:profesional|laboral|formal|previa|relevante|comprobable|pr[aá]ctica)';
const PATRON_MINIMOS_EXPERIENCIA = new RegExp(
    `\\b(?:al menos|m[ií]nimo(?: de)?|at least|minimum(?: of)?)\\s+(\\d+(?:[.,]\\d+)?)\\+?\\s+(?:años? de experiencia(?:\\s+${CALIFICADORES_EXP_ES})*|years? of(?:\\s+${CALIFICADORES_EXP_EN})*\\s+experience)\\b`
    + `|(?<![\\d.,-])(\\d+(?:[.,]\\d+)?)\\+\\s*(?:años?(?:\\s+de experiencia(?:\\s+${CALIFICADORES_EXP_ES})*)?|years?(?:\\s+of(?:\\s+${CALIFICADORES_EXP_EN})*\\s+experience)?)\\b`
    + `|(?<![\\d.,-])(\\d+(?:[.,]\\d+)?)\\s+años? de experiencia(?:\\s+${CALIFICADORES_EXP_ES})*(?:\\s+(?:en|con)\\s+[^.!?;\\n]+?)?\\s+(?:(?:es|son)\\s+)?(?:excluyentes?|obligatori[oa]s?|requerid[oa]s?)\\b`
    + `|(?<![\\d.,-])(\\d+(?:[.,]\\d+)?)\\s+years? of(?:\\s+${CALIFICADORES_EXP_EN})*\\s+experience(?:\\s+(?:in|with)\\s+[^.!?;\\n]+?)?\\s+(?:(?:is|are)\\s+)?(?:required|mandatory)\\b`,
    'gi'
);
const PREFIJO_SUJETO_NARRATIVO_EXPERIENCIA = /(?:^|[\s,;:(])(?:(?:nuestr[oa]|la|una?|el|our|the|a|an)\s+)?(?:empresa|compa[ñn][ií]a|organizaci[oó]n|company|organization|team|equipo|mentor(?:es|as?)?)\s+(?:tiene|cuenta\s+con|posee|lleva|con|has|have|with)\s+(?:m[aá]s\s+de\s+|over\s+|more\s+than\s+)?$/i;
const PREFIJO_RANGO_EXPERIENCIA = /(?:(?:entre\s+\d+(?:[.,]\d+)?\s+y|between\s+\d+(?:[.,]\d+)?\s+and)|\d+(?:[.,]\d+)?\s*(?:[-–—~]|a|to))\s*$/i;
const SUFIJO_TRAYECTORIA_TERCERO = /^\s*(?:de\s+(?:trayectoria|historia)\s+(?:de\s+)?(?:la\s+|nuestra\s+)?(?:empresa|compa[ñn][ií]a|organizaci[oó]n)|of\s+(?:company|organization|team)\s+(?:history|experience))\b/i;
const COORDINADOR_IZQUIERDO_EXP = /(?:,\s*(?:and|y|e|but|pero)\s+|\s+(?:and|y|e|but|pero)\s+)/gi;
const SEPARADOR_DERECHO_EXP = /(?:,\s*(?:and|y|e|but|pero)\s+|\s+(?:and|y|e|but|pero)\s+|,\s+)/gi;
const MARCADOR_PREDICADO_NO_TRANSITIVO_EXP = /\b(?:is|are|es|son|would\s+be|ser[ií]a|preferred|desirable|deseable|opcional|optional|required|mandatory|obligatori[oa]|excluyente|valora|agradece|bonus|plus|advantageous|beneficial)\b/i;
const VERBO_PREFERENCIA_TRANSITIVO_EXP = /\b(?:prefer|preferimos|value|valoramos|appreciate|welcome|recommend(?:ed|s)?|suggest(?:ed|s)?|advise(?:d|s)?|recomendamos|recomiend[ao]n?|sugerimos|sugieren)\b/i;
const OBLIGACION_PROPIA_DERECHA_EXP = /\b(?:(?:is|are|es|son)\s+(?:(?:strictly|estrictamente)\s+)?(?:required|mandatory|essential|necessary|needed|obligatori[oa]s?|excluyentes?|requerid[oa]s?|necesari[oa]s?|indispensables?|imprescindibles?|a\s+must|a\s+requirement|un\s+requisito)|(?:se\s+)?(?:requiere|exige|necesita)|required|mandatory|excluyentes?|obligatori[oa]s?)\b/i;
const MARCADOR_PREDICADO_INDEPENDIENTE_EXP = /\b(?:is|are|es|son|would\s+be|ser[ií]a|preferred|desirable|deseable|opcional|optional|required|mandatory|obligatori[oa]|excluyente|valora|agradece|bonus|plus|advantageous|beneficial|prefer|preferimos|value|appreciate|recommend(?:ed|s)?|suggest(?:ed|s)?|advise(?:d|s)?|recomendamos|recomiend[ao]n?|sugerimos|sugieren)\b/i;
const INICIO_CLAUSULA_INDEPENDIENTE_EXP = /(?:^(?:no\s+(?:se\s+)?(?:requiere|exige|necesita)|se\s+valora|se\s+agradece|we\s+(?:prefer|value|appreciate|recommend|suggest)|preferimos|valoramos|recomendamos|sugerimos)\b|^[^,.;:!?]{1,100}?\b(?:is|are|es|son|would\s+be|ser[ií]a)\b)/i;
const CLAUSULA_PREFERIDO_INDEPENDIENTE_EXP = /^[^,.;:!?]{1,100}?\b(?:preferred|desirable|deseable|opcional|optional)\b/i;
const RELATIVA_MODIFICADORA_EXP = /^(?:which|that|who|whom|whose|que|cual|lo\s+cual|el\s+cual|la\s+cual)\b/i;
const PREFIJO_CONCESIVO_EXP = /^(?:although|though|even\s+though|aunque|si\s+bien)\s+/i;
const CONCESIVA_MODIFICADORA_EXP = /^(?:(?:it|this|that|they|eso|esto|ella|ellos?)\b|(?:no\s+(?:es|son|se\s+(?:requiere|exige|necesita))|isn'?t|aren'?t|is\s+not|are\s+not)\b)/i;
const COMPLEMENTO_PREPOSICIONAL_EXP = /\b(?:in|with|en|con)\s+\S/i;

function extraerPredicadoExperiencia(aviso, coincidencia) {
    const inicioMatch = coincidencia.index;
    const finMatch = coincidencia.index + coincidencia[0].length;
    let inicioClausula = 0;
    let finClausula = aviso.length;
    for (const sep of aviso.matchAll(/(?:[\r\n;•]+|(?<=[.!?])\s+)/g)) {
        if (sep.index + sep[0].length <= inicioMatch) {
            inicioClausula = sep.index + sep[0].length;
        } else if (sep.index >= finMatch) {
            finClausula = sep.index;
            break;
        }
    }
    const clausula = aviso.slice(inicioClausula, finClausula);
    const finLocal = finMatch - inicioClausula;
    const cola = clausula.slice(finLocal);
    const inicioLocal = inicioMatch - inicioClausula;
    const cabeza = clausula.slice(0, inicioLocal);
    const coordinadores = [...cabeza.matchAll(COORDINADOR_IZQUIERDO_EXP)];
    const ultimoCoordIzq = coordinadores.at(-1);
    const izquierdaDirecta = ultimoCoordIzq
        ? cabeza.slice(ultimoCoordIzq.index + ultimoCoordIzq[0].length)
        : cabeza;
    let derecha = cola;
    for (const sep of cola.matchAll(SEPARADOR_DERECHO_EXP)) {
        const tramoCola = cola.slice(0, sep.index);
        const antesSep = `${izquierdaDirecta}${coincidencia[0]}${tramoCola}`;
        const despuesSep = cola.slice(sep.index + sep[0].length);
        if (RELATIVA_MODIFICADORA_EXP.test(despuesSep)) continue;
        const esConcesiva = PREFIJO_CONCESIVO_EXP.test(despuesSep);
        const nucleoDerecho = esConcesiva ? despuesSep.replace(PREFIJO_CONCESIVO_EXP, '') : despuesSep;
        if (esConcesiva && CONCESIVA_MODIFICADORA_EXP.test(nucleoDerecho)) continue;
        const tienePredicadoPropio = MARCADOR_PREDICADO_INDEPENDIENTE_EXP.test(antesSep);
        const continuaListaPreposicional = !tienePredicadoPropio && COMPLEMENTO_PREPOSICIONAL_EXP.test(tramoCola);
        if (!continuaListaPreposicional && (INICIO_CLAUSULA_INDEPENDIENTE_EXP.test(nucleoDerecho)
            || (tienePredicadoPropio && CLAUSULA_PREFERIDO_INDEPENDIENTE_EXP.test(nucleoDerecho)))) {
            derecha = tramoCola;
            break;
        }
    }
    let izquierda = cabeza;
    if (coordinadores.length) {
        const ultimo = ultimoCoordIzq;
        const previo = cabeza.slice(0, ultimo.index);
        const soloVerboPreferencia = VERBO_PREFERENCIA_TRANSITIVO_EXP.test(previo)
            && !MARCADOR_PREDICADO_NO_TRANSITIVO_EXP.test(previo);
        const tieneObligacionDerecha = OBLIGACION_PROPIA_DERECHA_EXP.test(`${izquierdaDirecta}${coincidencia[0]}${derecha}`);
        if (MARCADOR_PREDICADO_NO_TRANSITIVO_EXP.test(previo)
            || (soloVerboPreferencia && tieneObligacionDerecha)) {
            izquierda = izquierdaDirecta;
        }
    }
    return `${izquierda}${coincidencia[0]}${derecha}`;
}
const PATRON_NEGACION_EXPERIENCIA = /\b(?:no\s+(?:se\s+)?(?:requiere|exige|necesita)|no\s+(?:es|son)\s+(?:estrictamente\s+)?(?:un\s+requisito|requisitos|(?:indispensable|imprescindible|excluyente|obligatori[oa]|necesari[oa])s?)|sin\s+experiencia|not\s+(?:strictly\s+)?(?:a\s+)?(?:required|mandatory|requirement|necessary|essential|needed)|(?:isn|aren)'?t\s+(?:strictly\s+)?(?:a\s+)?(?:required|mandatory|requirement|necessary|essential|needed)|no\s+(?:prior\s+)?experience\s+(?:is\s+)?required)\b/i;
const PATRON_AMBITO_AJENO_EXPERIENCIA = /\b(?:para|for)\s+(?:(?:el|la|los|las|the)\s+)?(?:otr[oa]s?\s+(?:equipos?|puestos?|roles?|vacantes?|empresas?)|(?:other|another)\s+(?:teams?|roles?|positions?|compan(?:y|ies)))\b/i;
const PATRON_PREFERIDO_EXPERIENCIA = /\b(?:deseables?|opcional(?:es)?|plus|preferibles?|preferentes?|preferentemente|preferid[oa]s?|preferimos|valoramos|valorables?|se\s+valora|se\s+agradece|recomendamos|recomiend[ao]n?|sugerimos|sugieren|idealmente|ventajos[oa]s?|beneficios[oa]s?|ser[ií]a\s+un[a]?\s+ventaja|es\s+un[a]?\s+ventaja|ideally|nice[-\s]+to[-\s]+have|optional|preferred|desirable|bonus|advantageous|beneficial|helpful|encouraged|appreciated|welcomed?|recommend(?:ed|s)?|suggest(?:ed|s)?|advise(?:d|s)?|we\s+(?:prefer|value|appreciate|welcome|recommend|suggest)|an?\s+asset)\b|\bno[-\s]+(?:es[-\s]+)?(?:excluyente|obligatori[oa]|requerid[oa]|necesari[oa])\b/i;
const PREDICADO_COPULATIVO_EXP = /^(?:\s+(?:in|with|en|con)\s+[^,.;:!?]+?)?\s+(?:(?:no\s+)?(?:es|son)|ser[ií]an?|is|are|isn'?t|aren'?t|(?:would|will|can|may|could)\s+be)\b/i;
const OBLIGACION_COPULATIVA_EXP = /^(?:\s+(?:in|with|en|con)\s+[^,.;:!?]+?)?\s+(?:is|are|es|son)\s+(?:(?:strictly|estrictamente)\s+)?(?:required|mandatory|essential|necessary|needed|obligatori[oa]s?|excluyentes?|requerid[oa]s?|necesari[oa]s?|indispensables?|imprescindibles?|a\s+must|a\s+requirement|un\s+requisito(?:\s+(?:obligatorio|excluyente))?)\b/i;

function rechazoContrato(fase, categoria, regla) {
    return { ok: false, diagnostico: { fase, categoria, regla } };
}

function tieneClaves(objeto, claves) {
    return Object.keys(objeto).length === claves.length && claves.every(clave => Object.hasOwn(objeto, clave));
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

function diagnosticarEvidenciaPerfil(candidato, campo, cita, requisito, aviso, match) {
    if (!CAMPOS_PERFIL_PERMITIDOS.has(campo)) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_CAMPO_INVALIDO);
    }
    let valido = false;
    switch (campo) {
    case 'stack_tecnologico':
        valido = match && candidato.stack_tecnologico.includes(cita) && contieneCita(requisito, cita, true);
        break;
    case 'conocimientos_ausentes':
        valido = !match && candidato.conocimientos_ausentes.includes(cita) && contieneCita(requisito, cita, true);
        break;
    case 'tecnologias_detalle':
        valido = !match && candidato.tecnologias_detalle.some(tec => tec.nombre === cita && tec.nivel === 'ninguno')
            && contieneCita(requisito, cita, true);
        break;
    case 'perfil_profesional': {
        const ramas = requisito.split(/\s+(?:o\s+bien|o|or|alternativa(?:mente)?)\s+|\s*\/\s*/i);
        valido = contieneCita(candidato.perfil_profesional, cita)
            && (contieneCita(cita, requisito, true) || (match && ramas.length > 1 && ramas.some(rama => rama && contieneCita(cita, rama, true)))
                || (!match && /\s(?:o|or)\s/i.test(requisito)));
        break;
    }
    case 'limitaciones_explicitas':
        valido = !match && contieneCita(candidato.limitaciones_explicitas, cita) && contieneCita(cita, requisito, true);
        break;
    case 'nivel_real_seniority':
        valido = match && candidato.nivel_real_seniority === cita && contieneCita(requisito, cita, true);
        break;
    case 'anios_experiencia_reales': {
        if (!/\b(?:años?|experiencia|years?|experience)\b/i.test(requisito)) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_EXPERIENCIA_INVALIDA);
        }
        const anios = candidato.anios_experiencia_reales;
        if (!Number.isFinite(anios) || String(anios) !== cita) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_SIN_RESPALDO);
        }
        // Sólo compruebo la comparación declarada; la aptitud no depende de un umbral de años.
        const minimos = [...aviso.matchAll(PATRON_MINIMOS_EXPERIENCIA)];
        if (minimos.length !== 1) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_EXPERIENCIA_INVALIDA);
        }
        const coincidencia = minimos[0];
        const prefijo = aviso.slice(0, coincidencia.index);
        if (PREFIJO_RANGO_EXPERIENCIA.test(prefijo)) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_EXPERIENCIA_INVALIDA);
        }
        const sufijo = aviso.slice(coincidencia.index + coincidencia[0].length);
        const predicado = extraerPredicadoExperiencia(aviso, coincidencia);
        const indiceMatchEnPredicado = predicado.indexOf(coincidencia[0]);
        const colaPredicado = indiceMatchEnPredicado >= 0
            ? predicado.slice(indiceMatchEnPredicado + coincidencia[0].length)
            : '';
        if (PREFIJO_SUJETO_NARRATIVO_EXPERIENCIA.test(prefijo)
            || SUFIJO_TRAYECTORIA_TERCERO.test(sufijo)
            || PATRON_NEGACION_EXPERIENCIA.test(predicado)
            || PATRON_AMBITO_AJENO_EXPERIENCIA.test(predicado)
            || (!match && PATRON_PREFERIDO_EXPERIENCIA.test(predicado))
            || (!match && PREDICADO_COPULATIVO_EXP.test(colaPredicado) && !OBLIGACION_COPULATIVA_EXP.test(colaPredicado))) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_EXPERIENCIA_NO_EXCLUYENTE);
        }
        const minimo = Number(coincidencia.slice(1).find(Boolean).replace(',', '.'));
        if (!Number.isFinite(minimo) || (anios >= minimo) !== match) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_EXPERIENCIA_INVALIDA);
        }
        return { ok: true };
    }
    default:
        valido = false;
    }
    return valido
        ? { ok: true }
        : rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_SIN_RESPALDO);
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

/** Valido exclusivamente el JSON recibido de DeepSeek y devuelvo la primera causa cerrada. */
function diagnosticarContratoCompacto(texto, fuentes) {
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
    const { m, p, r, o, c } = json;
    if (m === null) {
        if (tieneClaves(json, CLAVES_DIAGNOSTICO) && ['aviso', 'perfil'].includes(r)) {
            return { ok: true, valor: { falta: r } };
        }
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.DIAGNOSTICO_INVALIDO);
    }
    if (!tieneClaves(json, CLAVES_VEREDICTO)) {
        const faltan = CLAVES_VEREDICTO.some(clave => !Object.hasOwn(json, clave));
        return rechazoContrato(
            FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO,
            CATEGORIAS_RECHAZO_CONTRATO.FORMA,
            faltan ? REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES : REGLAS_RECHAZO_CONTRATO.CLAVES_EXTRA
        );
    }
    return diagnosticarVeredictoCompacto({ m, p, r, o, c }, fuentes);
}

function diagnosticarVeredictoCompacto({ m, p, r, o, c }, { aviso, requisitos, candidato, titulo, ubicacion, residencia }) {
    if (typeof m !== 'boolean' || !Number.isInteger(p) || p < 0 || p > 100) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO);
    }
    if (!citaBreve(r, 64)) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_FORMATO);
    }
    if (!citaBreve(o, 180, true)) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_OFERTA, REGLAS_RECHAZO_CONTRATO.CITA_OFERTA_FORMATO);
    }
    if (!contieneCita(o, r)) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_NO_EN_CITA);
    }

    const metadatoGeografico = !m && c === null && (o === ubicacion || o === residencia);
    const tituloDePolitica = !m && c === null && o === titulo;
    if (!metadatoGeografico && !tituloDePolitica) {
        if (!aviso.some(fuente => contieneCita(fuente, o))) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_OFERTA, REGLAS_RECHAZO_CONTRATO.CITA_OFERTA_NO_LOCALIZADA);
        }
        if (![aviso[0], ...Object.values(requisitos)].some(fuente => contieneCita(fuente, o))) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_OFERTA, REGLAS_RECHAZO_CONTRATO.CITA_OFERTA_CRUZA_FUENTES);
        }
    }
    if (c !== null) {
        if (!Array.isArray(c) || c.length !== 2 || !citaBreve(c[1], 180)) {
            return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_FORMATO);
        }
        const perfilCheck = diagnosticarEvidenciaPerfil(candidato, c[0], c[1], r, o, m);
        if (!perfilCheck.ok) return perfilCheck;
    } else if (m) {
        return rechazoContrato(FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA, CATEGORIAS_RECHAZO_CONTRATO.CITA_PERFIL, REGLAS_RECHAZO_CONTRATO.CITA_PERFIL_AUSENTE_EN_APROBACION);
    }

    return { ok: true, valor: { match: m, porcentaje: p, requisito: r, oferta: o, perfil: c } };
}

function leerContratoCompacto(texto, fuentes) {
    const resultado = diagnosticarContratoCompacto(texto, fuentes);
    return resultado.ok ? resultado.valor : null;
}

function validarVeredictoCompacto(veredicto, fuentes) {
    const resultado = diagnosticarVeredictoCompacto(veredicto, fuentes);
    return resultado.ok ? resultado.valor : null;
}

module.exports = {
    CATEGORIAS_RECHAZO_CONTRATO,
    FASES_RECHAZO_CONTRATO,
    REGLAS_RECHAZO_CONTRATO,
    fijarFuentesContrato,
    diagnosticarContratoCompacto,
    diagnosticarVeredictoCompacto,
    leerContratoCompacto,
    ubicarCitaLiteral,
    validarVeredictoCompacto,
};
