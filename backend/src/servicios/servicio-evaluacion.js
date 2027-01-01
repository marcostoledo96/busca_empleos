// Servicio de evaluación con IA — decide si una oferta hace match con el perfil.
//
// DeepSeek decide por evidencia; la app prepara, valida y conserva el historial.

'use strict';

const { randomBytes } = require('crypto');
const { consultarDeepSeek, DEEPSEEK_MODELO, normalizarModeloDeepSeek } = require('../config/deepseek');
const modeloOferta = require('../modelos/oferta');
const modeloPreferencia = require('../modelos/preferencia');
const evaluacionCache = require('../modelos/evaluacion-cache');
const evaluacionLote = require('../modelos/evaluacion-lote');
const {
    esInsuficienciaExplicita,
    PATRON_OPCIONAL_EVIDENCIA,
    PATRON_NEGACION_EVIDENCIA,
} = require('./evaluacion/parser-respuesta-ia');
const {
    CATEGORIAS_RECHAZO_CONTRATO,
    FASES_RECHAZO_CONTRATO,
    REGLAS_RECHAZO_CONTRATO,
    fijarFuentesContrato,
    diagnosticarContratoCompacto,
    ubicarCitaLiteral,
    validarVeredictoCompacto,
} = require('./evaluacion/contrato-compacto');
const { marcarTextoCitado } = require('./evaluacion/citas-html');
const reglasExclusion = require('./evaluacion/reglas-exclusion');
const { resolverModalidadOferta } = require('./servicio-normalizacion');
const { estaEnZonasPreferidas, detectarRestriccionRemotaIncompatible, detectarSedeContradictoria,
    extraerAsistenciasEnSede, corroboraSedeTextual, residenciaPropiaEnArgentina } = require('./evaluacion/criterio-ubicacion');
const { detectarPrioridadIa } = require('./evaluacion/detector-prioridad-ia');
const {
    construirPerfilDesdePreferencias,
    construirInstruccionesDesdePreferencias,
    construirPromptEvaluacion,
    extraerRequisitosAdicionales,
} = require('./evaluacion/entradas-evaluacion');
const {
    construirIdentidadEvaluacion,
    VERSION_COMPACTA_HISTORICA,
    VERSION_EVIDENCIA_HISTORICA,
    VERSION_CONTRATO_EVALUACION,
    crearHash,
    construirEntradaOferta,
} = require('./evaluacion/identidad-evaluacion');
const { evaluarReglasExclusion } = reglasExclusion;
const {
    REEVALUACION_SOLICITADA,
    AVISO_INSUFICIENTE,
    PERFIL_POR_CONFIRMAR,
    obtenerSituacionEvaluacion,
    obtenerUltimoIntentoEvaluacion,
    tieneVeredictoFirmadoSinDesglose,
} = require('./evaluacion/situacion-evaluacion');

const VERSION_HUELLA_PENDIENTE = 'evaluacion-v32';
const VERSIONES_HISTORICAS_ESTABLES = [VERSION_EVIDENCIA_HISTORICA, VERSION_COMPACTA_HISTORICA, VERSION_HUELLA_PENDIENTE, ...Array.from({ length: 19 }, (_, i) => `evaluacion-v${31 - i}`)];
const NOTA_USUARIO_HISTORICA = 'La evidencia del aviso no acredita cumplimiento del candidato: obligaciones de residencia, autorización laboral o titulación sin prueba en el perfil van a por_confirmar con tipo obligatorio, sin inventar equivalencia académica. Los deseables no bloquean. Si el texto es insuficiente, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio; el título y la longitud no prueban suficiencia.';

function coincideConCierreHistorico(entrada, hashAnterior) {
    if (hashAnterior === crearHash(entrada)) return true;
    const indiceSalto = entrada.mensaje_usuario.lastIndexOf('\n\n');
    if (indiceSalto >= 0) {
        const entradaHistorica = {
            ...entrada,
            mensaje_usuario: `${entrada.mensaje_usuario.slice(0, indiceSalto + 2)}${NOTA_USUARIO_HISTORICA}`,
        };
        if (hashAnterior === crearHash(entradaHistorica)) return true;
    }
    return false;
}

function coincideHashHistoricoOferta(oferta, hashAnterior, prefs) {
    if (hashAnterior == null || hashAnterior === crearHash(construirEntradaOferta(oferta))) return true;
    for (const version of VERSIONES_HISTORICAS_ESTABLES) {
        const observaciones = version === VERSION_EVIDENCIA_HISTORICA && prefs ? evaluarReglasExclusion(oferta, prefs) : undefined;
        const entrada = construirEntradaOferta(oferta, version, observaciones);
        if ([VERSION_EVIDENCIA_HISTORICA, VERSION_COMPACTA_HISTORICA, VERSION_HUELLA_PENDIENTE].includes(version)) {
            if (hashAnterior === crearHash(entrada)) return true;
            continue;
        }
        if (coincideConCierreHistorico(entrada, hashAnterior)) return true;
        // Compatibilidad con huellas v13..v31 creadas antes de incluir `requirements`/`requisitos` en el prompt.
        const mensajeSinRequisitos = construirPromptEvaluacion(oferta, { incluirRequisitosAdicionales: false });
        if (mensajeSinRequisitos !== entrada.mensaje_usuario) {
            const entradaSinRequisitos = { ...entrada, mensaje_usuario: mensajeSinRequisitos };
            if (coincideConCierreHistorico(entradaSinRequisitos, hashAnterior)) return true;
        }
    }
    return false;
}
const CODIGOS_ERROR_SEGUROS = /^(?:SALIDA_TRUNCADA|SALIDA_INCOMPLETA|CHOICES_AUSENTES|SALIDA_VACIA|JSON_INVALIDO|TIMEOUT|CANCELADA|ERROR_TRANSPORTE|CUOTA_AGOTADA|HTTP_[45]\d{2}|LIMITE_SOLICITUDES_IA|LIMITE_TIEMPO|LIMITE_PRESUPUESTO_IA|LIMITE_TANDA_CERRADA|LIMITE_TANDA_CONCURRENTE|PRESUPUESTO_NO_VERIFICABLE|MODELO_DIVERGENTE)$/;

function crearMetricasLote(correlacionLote = null, versionContrato = VERSION_CONTRATO_EVALUACION) {
    return {
        correlacion_lote: correlacionLote,
        version_contrato: versionContrato,
        ofertas_procesadas: 0,
        ofertas_consultadas: 0,
        consultas_iniciales: 0,
        intentos_http: 0,
        reintentos_http: 0,
        intentos_correctivos: 0,
        fallos_iniciales_por_causa: {},
        fallos_por_intento_por_causa: {},
        fallos_finales_por_causa: {},
        cortes_reintento_por_causa: {},
        rechazos_contrato_por_categoria: {},
        rechazos_contrato_por_regla: {},
        recuperados: 0,
        recuperados_correctivo: 0,
        decisiones_validas: 0,
        aprobadas: 0,
        rechazadas: 0,
        avisos_insuficientes: 0,
        perfiles_por_confirmar: 0,
        cache_hits: 0,
        excluidas_locales: 0,
        supersedidas: 0,
        no_procesadas: 0,
        latencia_total_ms: 0,
        uso_disponible: {
            tokens_entrada: 0,
            tokens_salida: 0,
            tokens_razonamiento: 0,
            intentos_con_uso: 0,
            intentos_sin_uso: 0,
        },
    };
}

function clonarMetricasLote(metricas) {
    if (!metricas) return null;
    return {
        ...metricas,
        fallos_iniciales_por_causa: { ...metricas.fallos_iniciales_por_causa },
        fallos_por_intento_por_causa: { ...metricas.fallos_por_intento_por_causa },
        fallos_finales_por_causa: { ...metricas.fallos_finales_por_causa },
        cortes_reintento_por_causa: { ...metricas.cortes_reintento_por_causa },
        rechazos_contrato_por_categoria: { ...metricas.rechazos_contrato_por_categoria },
        rechazos_contrato_por_regla: { ...metricas.rechazos_contrato_por_regla },
        uso_disponible: { ...metricas.uso_disponible },
    };
}

function incrementarCausa(mapa, causa) {
    if (!causa) return;
    mapa[causa] = (mapa[causa] || 0) + 1;
}

// Progreso efímero en memoria; el frontend consulta /api/evaluacion/progreso.
let progresoEvaluacion = {
    activo: false,
    total: 0,
    evaluadas: 0,
    aprobadas: 0,
    rechazadas: 0,
    errores: 0,
    supersedidas: 0,
    porcentaje: 0,
    estado: 'inactivo',
    mensaje_error: null,
    procesadas: 0,
    pendientes: 0,
};

let _cancelarEvaluacion = false;
let _workerActivo = false;
let _loteActivoId = null;
let _ultimoLoteInterrumpidoId = null;
let _guardiaActivaLote = null;
let _controladorEsperaLote = null;

function obtenerProgresoEvaluacion() {
    return {
        ...progresoEvaluacion,
        ...(progresoEvaluacion.metricas_lote ? { metricas_lote: clonarMetricasLote(progresoEvaluacion.metricas_lote) } : {}),
    };
}

/**
 * Cancela la evaluación pendiente o limpia un lote interrumpido/huérfano.
 */
async function cancelarEvaluacionPendiente() {
    if (_workerActivo) {
        _cancelarEvaluacion = true;
        if (_controladorEsperaLote && !_controladorEsperaLote.signal.aborted) {
            _controladorEsperaLote.abort();
        }
        if (_guardiaActivaLote && !_guardiaActivaLote.cerrada) {
            _guardiaActivaLote.cerrar('cancelada');
        }
        return {
            activa: true,
            cancelada: true,
            mensaje: 'Se solicitó la cancelación de la evaluación activa en curso.',
        };
    }

    _cancelarEvaluacion = false;
    const habiaEstadoActivo = progresoEvaluacion.activo;
    progresoEvaluacion.activo = false;
    progresoEvaluacion.estado = 'cancelado';
    progresoEvaluacion.mensaje_error = 'Evaluación cancelada.';

    let loteIdParaCerrar = _loteActivoId;
    try {
        if (!loteIdParaCerrar) {
            const ultimoLote = await evaluacionLote.obtenerUltimoLote();
            if (ultimoLote && ultimoLote.estado === 'activo') {
                loteIdParaCerrar = ultimoLote.id;
            }
        }
        if (loteIdParaCerrar) {
            await evaluacionLote.finalizarLote(loteIdParaCerrar, 'cancelado');
        }
    } catch (err) {
        console.warn('[Evaluación] Error al finalizar lote huérfano en cancelación:', err.message);
    }
    _loteActivoId = null;

    return {
        activa: false,
        cancelada: true,
        mensaje: habiaEstadoActivo || loteIdParaCerrar
            ? 'Se canceló y limpió el estado de evaluación interrumpido.'
            : 'No había evaluación activa; se restableció el estado a cancelado.',
    };
}

const PATRON_OBLIGATORIO_CLAUSULA = /\b(?:obligatori[oa]s?|excluyentes?|requerid[oa]s?|indispensables?|imprescindibles?|mandatory|required|must\s+have)\b/i;
const PREDICADO_OBLIGATORIO_COMPACTO = `(?:(?:es|son) (?:(?:un|una) )?(?:requisitos? )?|(?:is|are) )?${PATRON_OBLIGATORIO_CLAUSULA.source}`;

/** Normalizo conservando símbolos técnicos significativos (#, +, .) para no confundir C# con C++ o C. */
function normalizarIdentidadTecnica(texto) {
    if (typeof texto !== 'string') return '';
    return texto
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9#+.]+/g, ' ')
        .replace(/\.+(?=\s|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function escaparRegex(texto) {
    return String(texto).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function coincideTermino(textoNorm, terminoNorm) {
    if (!textoNorm || !terminoNorm) return false;
    return new RegExp(`(?:^|\\s)${escaparRegex(terminoNorm)}(?:$|\\s)`).test(textoNorm);
}

function construirTextoOfertaAnalizable(oferta) {
    const requisitos = extraerRequisitosAdicionales(oferta);
    const cuerpo = [oferta?.descripcion, requisitos].filter(Boolean).join('\n');
    const crudo = [oferta?.titulo, cuerpo].filter(Boolean).join('\n');
    return { cuerpo, crudo, norm: normalizarIdentidadTecnica(crudo) };
}

const TECNOLOGIAS_RECONOCIDAS_PERFIL = [
    'javascript', 'typescript', 'angular', 'react native', 'react', 'next.js', 'nextjs',
    'node.js', 'nodejs', 'express', 'sql server', 'postgresql', 'mysql', 'mongodb', 'sql',
    'redis', 'docker', 'kubernetes', 'php', 'laravel', 'python', 'django', 'flask',
    'spring boot', 'spring', 'java', 'c#', 'c++', 'asp.net', '.net', 'html', 'css', 'git',
    'playwright', 'jest', 'cypress', 'selenium', 'graphql', 'aws', 'azure', 'gcp', 'linux',
    'active directory', 'power bi', 'tableau',
];

const VERBOS_USO_DIRECTO_PERFIL = 'conozco|manejo|domino|uso|use|utilice|emplee';
const VERBOS_PRACTICA_PERFIL = `desarrolle|implemente|programe|publique|realice|trabaje|trabajo|hice|${VERBOS_USO_DIRECTO_PERFIL}`;
const PATRON_NEGACION_CLAUSULA_PERFIL = new RegExp(String.raw`\b(?:(?:(?:todavia|aun)\s+)?no\s+(?:en|con|se|tengo|cuento\s+con|poseo|tuve|tuvo|dispongo|${VERBOS_PRACTICA_PERFIL})|todavia\s+no|aun\s+no|(?:tampoco|nunca|jamas)(?:\s+(?:${VERBOS_PRACTICA_PERFIL}))?|sin\s+(?:usar|utilizar|emplear|experiencia|portfolio|proyectos?|conocimientos?|manejo|dominio|practica)|ningun[oa]?|carezco|falto|falta|desconozco|pendiente\s+de\s+aprender|por\s+aprender)\b`, 'i');
const PATRON_INICIO_PRACTICA_PERFIL = new RegExp(String.raw`^(?:(?:yo|solo|en\s+(?:mi|un)\s+(?:portfolio|proyecto))\s+)?(?:${VERBOS_PRACTICA_PERFIL})\b`, 'i');
const PATRON_CORTE_COMPLEMENTO_PERFIL = /(,|\s+y\s+|\s+(?=(?:no\s+(?:en|con)|sin\s+(?:usar|utilizar|emplear))\b))/i;
const PATRON_MODIFICADOR_DERECHO_COMA = /^(?:no\s+(?:es\s+)?(?:excluyente|obligatori[oa]|requerid[oa])|deseables?|opcional(?:es)?|plus|preferibles?|valorables?|sin\s+experiencia(?:\s+previa)?)\b/i;
const PATRON_CUALIFICADOR_REQUISITO = /\b(?:obligatori[oa]s?|excluyentes?|requerid[oa]s?|indispensables?|imprescindibles?|deseables?|opcional(?:es)?|plus|no\s+se\s+requiere|sin\s+necesidad)\b/i;

// Los separadores capturados cuentan en las posiciones de la fuente, no en el texto de cada fragmento.
function fragmentosConUbicacion(texto, separador, inicio = 0) {
    return texto.split(separador).flatMap((fragmento, i, partes) => {
        const desde = inicio;
        inicio += fragmento.length;
        return i % 2 ? [] : [{ texto: fragmento, inicio: desde, fin: inicio, separador: partes[i - 1] }];
    });
}

function extraerProposicionesPerfilUbicadas(texto) {
    if (typeof texto !== 'string' || !texto.trim()) return [];
    const clausulas = fragmentosConUbicacion(texto, /([\r\n;•]+|(?<=[.!?])\s+|\b(?:pero|aunque|sin\s+embargo)\b)/i);
    return clausulas.flatMap(clausula => {
        const partes = [];
        for (const tramo of fragmentosConUbicacion(clausula.texto, PATRON_CORTE_COMPLEMENTO_PERFIL, clausula.inicio)) {
            const fragmento = normalizarIdentidadTecnica(tramo.texto);
            if (!fragmento) continue;
            const anterior = partes.at(-1);
            const negacion = anterior?.norm.match(PATRON_NEGACION_CLAUSULA_PERFIL);
            // Ni una lista ni «no desarrollé y publiqué» levantan por sí solas la negación.
            const inicioIndependiente = PATRON_INICIO_PRACTICA_PERFIL.test(fragmento)
                && (!negacion || negacion.index + negacion[0].length < anterior.norm.length);
            if (!anterior || inicioIndependiente
                || (PATRON_INICIO_PRACTICA_PERFIL.test(anterior.norm) && fragmento.search(PATRON_NEGACION_CLAUSULA_PERFIL) === 0)) {
                partes.push({ norm: fragmento, inicio: tramo.inicio, fin: tramo.fin });
            } else {
                const separador = tramo.separador?.trim().toLowerCase() === 'y' ? ' y ' : ' ';
                anterior.norm += separador + fragmento;
                anterior.fin = tramo.fin;
            }
        }
        return partes;
    });
}

function extraerProposicionesPerfil(texto) {
    return extraerProposicionesPerfilUbicadas(texto).map(p => p.norm);
}

function obtenerPerfilAcreditado(preferencias) {
    const prefs = preferencias && typeof preferencias === 'object' ? preferencias : {};
    const tecnologias = Array.isArray(prefs.tecnologias_detalle) ? prefs.tecnologias_detalle : null;
    const ausencias = [];
    const ausenciasVistas = new Set();
    const agregarAusencia = valor => {
        if (typeof valor !== 'string' || !valor.trim()) return;
        const norm = normalizarIdentidadTecnica(valor);
        if (!norm || ausenciasVistas.has(norm)) return;
        ausenciasVistas.add(norm);
        ausencias.push({ original: valor.trim(), norm });
    };
    for (const item of Array.isArray(prefs.conocimientos_ausentes) ? prefs.conocimientos_ausentes : []) {
        agregarAusencia(item);
    }
    if (tecnologias) {
        for (const tec of tecnologias) {
            if (tec?.nivel === 'ninguno') agregarAusencia(tec.nombre);
        }
    }

    const stackPositivo = new Set();
    const stackFuente = tecnologias === null
        ? (Array.isArray(prefs.stack_tecnologico) ? prefs.stack_tecnologico : [])
        : tecnologias.filter(tec => tec?.nivel !== 'ninguno').map(tec => tec?.nombre);
    for (const nombre of stackFuente) {
        if (typeof nombre !== 'string' || !nombre.trim()) continue;
        const norm = normalizarIdentidadTecnica(nombre);
        if (norm && !ausenciasVistas.has(norm)) stackPositivo.add(norm);
    }

    const afirmativas = [];
    const negadas = [];
    for (const proposicion of extraerProposicionesPerfil(prefs.perfil_profesional)) {
        (PATRON_NEGACION_CLAUSULA_PERFIL.test(proposicion) ? negadas : afirmativas).push(proposicion);
    }
    return { ausencias, stackPositivo, afirmativas, negadas };
}

function acreditaRamaEnPerfil(ramaNorm, perfilAcreditado, reqAusenciaNorm = '') {
    if (!ramaNorm) return false;
    if (reqAusenciaNorm && coincideTermino(ramaNorm, reqAusenciaNorm)) return false;
    for (const ausencia of perfilAcreditado.ausencias || []) {
        if (coincideTermino(ramaNorm, ausencia.norm)) return false;
    }
    for (const tech of perfilAcreditado.stackPositivo || []) {
        if (coincideTermino(ramaNorm, tech)) return true;
    }
    // Nombrar una tecnología, esté o no en el catálogo, no acredita haberla usado.
    const capacidad = capacidadSimpleEnRama(ramaNorm);
    if (!capacidad) return false;
    const uso = new RegExp(`\\b(?:en|con|usando|${VERBOS_USO_DIRECTO_PERFIL}) (?:[a-z][a-z0-9#+.]* y )*${escaparRegex(capacidad)}(?:$| )`);
    return perfilAcreditado.afirmativas.some(proposicion => PATRON_INICIO_PRACTICA_PERFIL.test(proposicion) && uso.test(proposicion));
}

function descomponerDisyuncion(requisito) {
    return String(requisito || '')
        .split(/\s+(?:o\s+bien|o|or|alternativa(?:mente)?)\s+|\s*\/\s*/i)
        .map(normalizarIdentidadTecnica)
        .filter(Boolean);
}

const PATRON_CAPACIDAD_SIMPLE_RAMA = new RegExp(
    `^(?:se (?:requiere|exige) )?(${TECNOLOGIAS_RECONOCIDAS_PERFIL.map(escaparRegex).join('|')}|[a-z][a-z0-9#+.]*)(?=$| (?:para|obligatori[oa]s?|excluyentes?)(?:$| ))`
);

function capacidadSimpleEnRama(rama) {
    return rama.match(PATRON_CAPACIDAD_SIMPLE_RAMA)?.[1];
}

function todasLasRamasEstanNegadas(ramas, perfil) {
    return ramas.every(rama => perfil.ausencias.some(falta => coincideTermino(rama, falta.norm))
        || perfil.negadas.some(proposicion => coincideTermino(proposicion, capacidadSimpleEnRama(rama) || rama)));
}

function acreditaRequisitoEnPerfil(requisito, perfilAcreditado) {
    const ramas = descomponerDisyuncion(requisito);
    if (!ramas.length) return false;
    if (ramas.length >= 2) {
        return ramas.some(rama => acreditaRamaEnPerfil(rama, perfilAcreditado));
    }
    return acreditaRamaEnPerfil(ramas[0], perfilAcreditado);
}

const LIMITE_CLAUSULA_OFERTA = /(?:[\r\n;•]+|(?<=[.!?])\s+)/;

function extraerClausulasConTermino(textoCrudo, terminoNorm) {
    if (!textoCrudo || !terminoNorm) return [];
    return String(textoCrudo).split(LIMITE_CLAUSULA_OFERTA).map(c => c.trim())
        .filter(c => c && coincideTermino(normalizarIdentidadTecnica(c), terminoNorm));
}

function dividirPorComasDeRequisitos(texto) {
    const crudos = String(texto || '').split(/,\s+/).map(p => p.trim()).filter(Boolean);
    if (crudos.length <= 1) return crudos;
    const resultado = [crudos[0]];
    for (let i = 1; i < crudos.length; i++) {
        const derecha = crudos[i];
        const izquierda = resultado[resultado.length - 1];
        const esModificador = PATRON_MODIFICADOR_DERECHO_COMA.test(derecha);
        const listaSinCualificador = !PATRON_CUALIFICADOR_REQUISITO.test(izquierda) && !PATRON_CUALIFICADOR_REQUISITO.test(derecha);
        if (esModificador || (listaSinCualificador && /\s+(?:o|or)\s+/i.test(derecha))) {
            resultado[resultado.length - 1] = `${izquierda}, ${derecha}`;
        } else {
            resultado.push(derecha);
        }
    }
    return resultado;
}

function extraerSegmentosRequisito(textoCrudo, terminoNorm, omitirClausula) {
    const clausulas = extraerClausulasConTermino(textoCrudo, terminoNorm);
    const segmentos = [];
    for (const clausula of clausulas) {
        if (omitirClausula?.(clausula)) continue;
        const porConjuncion = clausula
            .split(/\s+(?:y|and|pero|but|aunque|mientras\s+que)\s+/i)
            .map(s => s.trim())
            .filter(Boolean);
        for (const trozo of porConjuncion) {
            for (const sub of dividirPorComasDeRequisitos(trozo)) {
                if (coincideTermino(normalizarIdentidadTecnica(sub), terminoNorm)) {
                    segmentos.push(sub);
                }
            }
        }
    }
    return segmentos;
}

function respaldaItemEnOferta(textoOfertaNorm, item) {
    if (!textoOfertaNorm || !item || typeof item !== 'object') return false;
    const reqNorm = normalizarIdentidadTecnica(item.requisito || '');
    const evNorm = normalizarIdentidadTecnica(item.evidencia_oferta || '');
    if (reqNorm) {
        if (!coincideTermino(textoOfertaNorm, reqNorm)) return false;
        if (!evNorm) return true;
        if (textoOfertaNorm.includes(evNorm)) return true;
        const tokens = evNorm.split(' ').filter(t => t.length >= 3);
        if (tokens.length === 0) return false;
        const presentes = tokens.filter(t => coincideTermino(textoOfertaNorm, t)).length;
        return presentes / tokens.length >= 0.6;
    }
    if (evNorm) {
        if (textoOfertaNorm.includes(evNorm)) return true;
        const tokens = evNorm.split(' ').filter(t => t.length >= 3);
        if (tokens.length === 0) return false;
        const presentes = tokens.filter(t => coincideTermino(textoOfertaNorm, t)).length;
        return presentes / tokens.length >= 0.6;
    }
    return false;
}

function esNegacionDirectaDelRequisito(segmento, reqNorm) {
    if (!segmento || !PATRON_NEGACION_EVIDENCIA.test(segmento)) return false;
    // "PHP obligatorio sin experiencia previa" no niega la obligatoriedad de PHP.
    if (/\bsin\s+experiencia(?:\s+previa)?\b|\bno\s+se\s+requiere\s+experiencia(?:\s+previa)?\b/i.test(segmento)
        && PATRON_OBLIGATORIO_CLAUSULA.test(segmento)) {
        return false;
    }
    if (!reqNorm) return true;
    const segNorm = normalizarIdentidadTecnica(segmento);
    const reqEsc = escaparRegex(reqNorm);
    if (new RegExp(`\\b(?:no\\s+(?:se\\s+)?(?:requiere|exige|necesita|pedimos)|sin\\s+necesidad\\s+de|not\\s+required|do\\s+not\\s+require)\\b[^.;]*?(?:^|\\s)${reqEsc}(?:$|\\s)`).test(segNorm)) {
        return true;
    }
    if (new RegExp(`(?:^|\\s)${reqEsc}(?:$|\\s)[^.;]*?\\bno\\s+(?:es\\s+)?(?:obligatori[oa]|excluyente|requerid[oa]|necesari[oa])\\b`).test(segNorm)) {
        return true;
    }
    return !/\bexperiencia\b/i.test(segmento) && !PATRON_OBLIGATORIO_CLAUSULA.test(segmento);
}

function esNegacionPostpuestaJava(segmento) {
    const capacidades = reglasExclusion.extraerCapacidadesNegadasIngles(segmento, descomponerDisyuncion);
    return sonCapacidadesSimplesConJava(capacidades.map(reglasExclusion.identidadCapacidadInglesaSimple));
}

function esDeseableONegadoEnOferta(textoCrudo, item, perfil) {
    if (!item || typeof item !== 'object') return false;
    if (item.tipo === 'deseable') return true;
    const reqNorm = normalizarIdentidadTecnica(item.requisito || '');
    const ev = typeof item.evidencia_oferta === 'string' ? item.evidencia_oferta.trim() : '';
    const rotuloJava = identidadCapacidadTecnicaSimple(reqNorm) === 'java';
    // Compruebo la alternativa en la cláusula completa, antes de separar posibles condiciones.
    const omitirAlternativaSatisfecha = perfil && (c => esAlternativaJavaAcreditada(c, perfil, true));
    const segmentosJava = rotuloJava && esNegacionPostpuestaJava(ev)
        ? extraerSegmentosRequisito(textoCrudo, 'java', omitirAlternativaSatisfecha) : [];
    const cita = normalizarIdentidadTecnica(ev);
    const negacionPostpuestaJava = segmentosJava.some(c => normalizarIdentidadTecnica(c) === cita && esNegacionPostpuestaJava(c));
    // La cita puede negar una capacidad de Java sin negar otra obligación de Java del mismo aviso.
    const termino = negacionPostpuestaJava ? 'java' : reqNorm;
    const segmentos = negacionPostpuestaJava ? segmentosJava : extraerSegmentosRequisito(textoCrudo, termino);
    if (segmentos.length > 0) {
        const esOpcionalONegada = c => PATRON_OPCIONAL_EVIDENCIA.test(c)
            || (negacionPostpuestaJava && esNegacionPostpuestaJava(c))
            || esNegacionDirectaDelRequisito(c, termino);
        const hayObligatoriaNoNegada = segmentos.some(c => PATRON_OBLIGATORIO_CLAUSULA.test(c) && !esOpcionalONegada(c));
        return !hayObligatoriaNoNegada && segmentos.every(esOpcionalONegada);
    }
    return Boolean(ev && (PATRON_OPCIONAL_EVIDENCIA.test(ev) || esNegacionDirectaDelRequisito(ev, reqNorm)));
}

function respaldaVetoEnOferta(textoCrudo, textoNorm, item, ausencia, perfil, contratoCompacto = false) {
    const ramas = descomponerDisyuncion(item.requisito);
    // Una alternativa desconocida no acredita una exclusión ni convierte un cumplimiento contradictorio en rechazo.
    if (ausencia && ramas.length > 1 && !todasLasRamasEstanNegadas(ramas, perfil)) return false;
    const requisito = normalizarIdentidadTecnica(item.requisito);
    const capacidad = ausencia && `(?:(?:conocimientos?|manejo|dominio) (?:de|en) )?${escaparRegex(ausencia.norm)}`;
    if (!capacidad || !new RegExp(`^${capacidad}$`).test(requisito)) {
        return respaldaItemEnOferta(textoNorm, item) && !esDeseableONegadoEnOferta(textoCrudo, item);
    }

    // El nombre de la tecnología y su paráfrasis requieren la misma cita local.
    const cita = normalizarIdentidadTecnica(item.evidencia_oferta);
    if (!coincideTermino(cita, ausencia.norm) || !coincideTermino(textoNorm, cita)) return false;

    // La obligación debe recaer sobre la capacidad citada, no sobre otro requisito del mismo segmento.
    const obligatorio = PATRON_OBLIGATORIO_CLAUSULA.source;
    const objetivo = `(?:experiencia (?:en|con) )?${capacidad}`;
    const verbo = contratoCompacto ? '(?:(?:conocer|manejar|dominar) )?' : '(?:conocer|manejar|dominar) ';
    const predicado = contratoCompacto ? PREDICADO_OBLIGATORIO_COMPACTO : `(?:es )?${obligatorio}`;
    const exigencia = new RegExp(`^(?:(?:se requiere|se exige) ${objetivo}(?:$| )|(?:es )?${obligatorio} ${verbo}${capacidad}(?:$| )|${objetivo} ${predicado})`, 'i');
    const objetivoDirecto = new RegExp(`^${objetivo}(?:$| (?:para|o|or)(?:$| ))`, 'i');
    const alternativaDirecta = new RegExp(`(?:^| )${capacidad} (?:o|or|alternativamente) `, 'i');
    const omitirNegadaInglesa = contratoCompacto ? clausula => esNegacionInglesaCompacta(clausula, ausencia.norm) : undefined;
    return extraerSegmentosRequisito(textoCrudo, ausencia.norm, omitirNegadaInglesa).some(segmento => {
        const segmentoNorm = normalizarIdentidadTecnica(segmento);
        const encabezado = segmento.match(/^requisitos?(?:\s+(excluyentes?|obligatori[oa]s?))?\s*:\s*/i);
        const cuerpo = normalizarIdentidadTecnica(segmento.slice(encabezado?.[0].length || 0));
        const ramasIngles = contratoCompacto ? reglasExclusion.extraerRamasObligatorias(cuerpo, undefined, true) : [];
        const exigenciaIngles = ramasIngles.length === 1 && identidadCapacidadTecnicaSimple(ramasIngles[0], true) === ausencia.norm;
        return (coincideTermino(segmentoNorm, cita) || coincideTermino(cita, cuerpo))
            && (exigencia.test(cuerpo) || exigenciaIngles || (encabezado?.[1] && objetivoDirecto.test(cuerpo)))
            && (!alternativaDirecta.test(cuerpo) || todasLasRamasEstanNegadas(descomponerDisyuncion(cuerpo), perfil))
            && !PATRON_OPCIONAL_EVIDENCIA.test(segmento)
            && !esNegacionDirectaDelRequisito(segmento, ausencia.norm);
    });
}

function tieneAlternativaCompatibleEnTexto(texto, reqNorm, perfilAcreditado) {
    if (!texto || !reqNorm || !perfilAcreditado) return false;
    const ramas = descomponerDisyuncion(texto);
    if (ramas.length < 2) return false;
    const tieneRequisito = ramas.some(rama => coincideTermino(rama, reqNorm));
    if (!tieneRequisito) return false;
    return ramas.some(rama => acreditaRamaEnPerfil(rama, perfilAcreditado, reqNorm));
}

function tieneAlternativaCompatibleEnOferta(textoCrudo, requisito, perfilAcreditado) {
    if (!textoCrudo || !requisito || !perfilAcreditado) return false;
    const reqNorm = normalizarIdentidadTecnica(requisito);
    if (!reqNorm) return false;
    const segmentos = extraerSegmentosRequisito(textoCrudo, reqNorm);
    return segmentos.some(segmento => tieneAlternativaCompatibleEnTexto(segmento, reqNorm, perfilAcreditado));
}

const PREFIJO_CAPACIDAD_ESPANOLA = /^(?:experiencia(?: practica)? (?:en|con)|conocimientos? (?:en|de))\s+/;

function identidadCapacidadTecnicaSimple(rama, contratoCompacto = false) {
    const identidad = reglasExclusion.identidadCapacidadInglesaSimple(reglasExclusion.separarMarcoCapacidadInglesa(rama, contratoCompacto));
    return identidad === rama ? rama.replace(PREFIJO_CAPACIDAD_ESPANOLA, '') : identidad;
}

function sonCapacidadesSimplesConJava(ramas) {
    return ramas.includes('java') && ramas.every(rama => capacidadSimpleEnRama(rama) === rama);
}

function esAlternativaJavaAcreditada(clausula, perfil, clausulaCompleta = false) {
    const texto = clausula.replace(/\.$/, '');
    const lista = reglasExclusion.ramasListaTecnologicaInglesa(texto, clausulaCompleta).map(normalizarIdentidadTecnica);
    const ramas = lista.length ? lista
        : reglasExclusion.extraerRamasObligatorias(texto, descomponerDisyuncion).map(rama => identidadCapacidadTecnicaSimple(rama));
    return sonCapacidadesSimplesConJava(ramas)
        && ramas.some(rama => reglasExclusion.esTecnologiaAjenaAJava(rama) && acreditaRamaEnPerfil(rama, perfil));
}

function contradiceAlternativaJavaAcreditada(item, textoCrudo, perfil) {
    if (item?.tipo !== 'obligatorio'
        || identidadCapacidadTecnicaSimple(normalizarIdentidadTecnica(item.requisito)) !== 'java') return false;
    const cita = normalizarIdentidadTecnica(item.evidencia_oferta);
    if (!cita) return false;
    return extraerClausulasConTermino(textoCrudo, 'java').some(clausula =>
        normalizarIdentidadTecnica(clausula) === cita && esAlternativaJavaAcreditada(clausula, perfil));
}

function buscarAusenciaAcreditada(item, ausencias) {
    if (!item || !ausencias?.length) return null;
    const reqNorm = normalizarIdentidadTecnica(item.requisito || '');
    if (!reqNorm) return null;
    for (const ausencia of ausencias) {
        if (reqNorm === ausencia.norm || coincideTermino(reqNorm, ausencia.norm)) {
            return ausencia;
        }
    }
    return null;
}

function esVetoLocalCacheado(resultado) {
    return resultado.match === false && [
        ...(resultado.explicacion?.exclusiones || []), ...(resultado.explicacion?.no_cumplidos || []),
    ].some(reglasExclusion.esMarcaVetoLocalRecalculable);
}

function resultadoFalloInconsistente(match, razon, explicacion) {
    return {
        match,
        porcentaje: null,
        razon,
        error: true,
        invalido: true,
        inconsistente: true,
        prioridad_ia: null,
        firma_criterios_evaluacion: null,
        explicacion,
        desglose_disponible: Boolean(
            explicacion?.cumplidos?.length || explicacion?.no_cumplidos?.length
            || explicacion?.por_confirmar?.length || explicacion?.exclusiones?.length
        ),
    };
}

/**
 * Normaliza un resultado válido (nuevo o leído de caché) sin mutar la entrada:
 * - No aplica umbrales de porcentaje ni reescribe el veredicto coherente de DeepSeek.
 * - Reubica ítems deseables que lleguen en exclusiones hacia no_cumplidos.
 * - Anexa conflictos locales (seniority/modalidad) en por_confirmar.
 * - Exige respaldo real del veto antes de descartar un aviso insuficiente.
 * - Detecta incompatibilidades acreditadas y contradicciones inequívocas.
 */
function normalizarResultadoEvaluacion(resultado, firma, conflictos = [], contexto = {}) {
    if (resultado.error || resultado.invalido || resultado.inconsistente) {
        return { ...resultado, firma_criterios_evaluacion: null };
    }

    const base = resultado.explicacion || {};
    const cumplidos = Array.isArray(base.cumplidos) ? [...base.cumplidos] : [];
    const noCumplidosCrudos = Array.isArray(base.no_cumplidos) ? [...base.no_cumplidos] : [];
    const porConfirmarBase = Array.isArray(base.por_confirmar) ? [...base.por_confirmar] : [];
    const exclusionesCrudas = Array.isArray(base.exclusiones) ? [...base.exclusiones] : [];

    // Los requisitos deseables nunca son exclusiones.
    const deseablesEnExclusiones = exclusionesCrudas.filter(item => item?.tipo === 'deseable');
    const exclusiones = exclusionesCrudas.filter(item => item?.tipo !== 'deseable');
    const no_cumplidos = [...noCumplidosCrudos, ...deseablesEnExclusiones];

    const por_confirmar = conflictos.length
        ? [
            ...porConfirmarBase.filter(item => !conflictos.some(conflicto => conflicto.requisito === item?.requisito)),
            ...conflictos,
        ]
        : porConfirmarBase;

    const construirExplicacion = (c = cumplidos, nc = no_cumplidos, pc = por_confirmar, ex = exclusiones) => {
        const desglose = Boolean(c.length > 0 || nc.length > 0 || pc.length > 0 || ex.length > 0);
        return {
            explicacion: { cumplidos: c, no_cumplidos: nc, por_confirmar: pc, exclusiones: ex, desglose_disponible: desglose },
            desglose_disponible: desglose,
        };
    };

    const { crudo: textoCrudo, norm: textoNorm } = construirTextoOfertaAnalizable(contexto.oferta);
    const perfilAcreditado = obtenerPerfilAcreditado(contexto.preferencias);
    const hayContextoOferta = Boolean(contexto.oferta);

    // 1. Aviso insuficiente: exige un veto obligatorio respaldado y no contradicho por el perfil.
    const tieneInsuficiencia = por_confirmar.some(esInsuficienciaExplicita);
    const tieneExclusionRespaldada = exclusiones.some(item => {
        if (item?.tipo !== 'obligatorio') return false;
        const evidenciaOferta = typeof item.evidencia_oferta === 'string' ? item.evidencia_oferta.trim() : '';
        if (!evidenciaOferta) return false;
        const ausencia = buscarAusenciaAcreditada(item, perfilAcreditado.ausencias);
        if (hayContextoOferta) {
            if (!respaldaVetoEnOferta(textoCrudo, textoNorm, item, ausencia, perfilAcreditado)) return false;
            if (tieneAlternativaCompatibleEnOferta(textoCrudo, item.requisito, perfilAcreditado)) return false;
            if (ausencia && tieneAlternativaCompatibleEnOferta(textoCrudo, ausencia.original, perfilAcreditado)) return false;
        }
        if (ausencia && tieneAlternativaCompatibleEnTexto(item.requisito, ausencia.norm, perfilAcreditado)) return false;
        if (acreditaRequisitoEnPerfil(item.requisito, perfilAcreditado)) return false;
        return Boolean(ausencia) || Boolean(item.evidencia_perfil?.trim());
    });

    if (tieneInsuficiencia && !tieneExclusionRespaldada) {
        const { explicacion, desglose_disponible } = construirExplicacion();
        return {
            ...resultado,
            match: false,
            pendiente: true,
            aviso_insuficiente: true,
            porcentaje: null,
            prioridad_ia: null,
            razon: 'Aviso insuficiente para evaluar los requisitos de la oferta.',
            firma_criterios_evaluacion: null,
            explicacion,
            desglose_disponible,
        };
    }

    // 2. Contradicción en `cumplidos`: nunca publicar cumplimiento inventado de una ausencia declarada.
    if (perfilAcreditado.ausencias.length > 0 && cumplidos.length > 0) {
        const esCumplidoContradictorio = item => {
            const ausencia = buscarAusenciaAcreditada(item, perfilAcreditado.ausencias);
            if (!ausencia) return false;
            const disyuntivoCumplido = tieneAlternativaCompatibleEnTexto(item.requisito, ausencia.norm, perfilAcreditado)
                && (!hayContextoOferta || tieneAlternativaCompatibleEnOferta(textoCrudo, ausencia.original, perfilAcreditado));
            return !disyuntivoCumplido && !(hayContextoOferta && acreditaAlternativaEnProsaCompacta(item.requisito,
                item.evidencia_oferta, item.evidencia_perfil, contexto.preferencias?.perfil_profesional, perfilAcreditado));
        };
        const cumplidosContradictorios = cumplidos.filter(esCumplidoContradictorio);
        if (cumplidosContradictorios.length > 0) {
            const cumplidosLimpios = cumplidos.filter(item => !esCumplidoContradictorio(item));
            const { explicacion } = construirExplicacion(cumplidosLimpios, no_cumplidos, por_confirmar, exclusiones);
            return resultadoFalloInconsistente(
                null,
                'Inconsistencia detectada: la respuesta atribuye cumplimiento a una ausencia declarada en el perfil.',
                explicacion
            );
        }
    }

    // 3. Aprobación con incompatibilidad obligatoria acreditada o exclusión obligatoria auto-contradictoria.
    if (resultado.match === true) {
        const exclusionesObligatoriasReales = exclusiones.filter(
            item => item?.tipo === 'obligatorio' && !(hayContextoOferta && esDeseableONegadoEnOferta(textoCrudo, item))
        );
        if (exclusionesObligatoriasReales.length > 0) {
            const { explicacion } = construirExplicacion();
            return resultadoFalloInconsistente(
                resultado.match,
                'Inconsistencia detectada: la respuesta aprueba la oferta pese a registrar una exclusión obligatoria.',
                explicacion
            );
        }
        // Si DeepSeek etiquetó como obligatorio un ítem que el aviso marca como deseable o negado,
        // lo reubico fuera de `exclusiones` hacia `no_cumplidos` sin inventar un rechazo.
        const exclusionesMalEtiquetadas = hayContextoOferta
            ? exclusiones.filter(item => item?.tipo === 'obligatorio' && esDeseableONegadoEnOferta(textoCrudo, item))
            : [];
        if (exclusionesMalEtiquetadas.length > 0) {
            const exclusionesLimpias = exclusiones.filter(item => !exclusionesMalEtiquetadas.includes(item));
            const noCumplidosFinal = [...no_cumplidos, ...exclusionesMalEtiquetadas.map(item => ({ ...item, tipo: 'deseable' }))];
            const { explicacion, desglose_disponible } = construirExplicacion(cumplidos, noCumplidosFinal, por_confirmar, exclusionesLimpias);
            return {
                ...resultado,
                explicacion,
                desglose_disponible,
                firma_criterios_evaluacion: firma,
            };
        }
    }

    // 4. Rechazo cuyo único sustento explícito está contradicho por el aviso o el perfil.
    if (resultado.match === false && hayContextoOferta) {
        const negativosOriginales = [...exclusionesCrudas, ...noCumplidosCrudos];
        const esNoExcluyente = item => {
            const ausencia = buscarAusenciaCitadaCompacta(item?.requisito, item?.evidencia_perfil, perfilAcreditado);
            return esDeseableONegadoEnOferta(textoCrudo, ausencia ? { ...item, requisito: ausencia.original } : item, perfilAcreditado);
        };
        const tieneObligatorioPendiente = por_confirmar.some(
            item => item?.tipo === 'obligatorio' && !esInsuficienciaExplicita(item) && !esNoExcluyente(item)
        );
        if (negativosOriginales.length > 0 && !tieneObligatorioPendiente) {
            const negativosDecisivos = negativosOriginales.filter(item => !esNoExcluyente(item));
            const causa = negativosDecisivos.length === 0
                ? 'la oferta fue rechazada únicamente por requisitos deseables o negados en el aviso.'
                : negativosDecisivos.every(item => contradiceAlternativaJavaAcreditada(item, textoCrudo, perfilAcreditado))
                    ? 'la respuesta rechaza por Java pese a una alternativa acreditada.'
                    : null;
            if (causa) {
                const { explicacion } = construirExplicacion();
                return resultadoFalloInconsistente(false, `Inconsistencia detectada: ${causa}`, explicacion);
            }
        }
    }

    const { explicacion, desglose_disponible } = construirExplicacion();
    return {
        ...resultado,
        explicacion,
        desglose_disponible,
        firma_criterios_evaluacion: firma,
    };
}

function ramasDeCitaCompacta(clausula) {
    const texto = clausula.replace(/\.$/, '');
    // Un requisito explícito de una rama no califica a las demás opciones de la lista.
    const alcance = texto.match(/^(.+), and (?:an? )?(.+) is required for the (.+) branch$/i);
    if (alcance) {
        const opciones = reglasExclusion.ramasListaTecnologicaInglesa(alcance[1], true).map(normalizarIdentidadTecnica);
        const rama = normalizarIdentidadTecnica(alcance[3]);
        if (opciones.includes(rama)) return opciones.map(opcion => opcion === rama ? normalizarIdentidadTecnica(alcance[2]) : opcion);
    }
    const lista = reglasExclusion.ramasListaTecnologicaInglesa(texto, true).map(normalizarIdentidadTecnica);
    const ramas = lista.length ? lista : reglasExclusion.extraerRamasObligatorias(normalizarIdentidadTecnica(texto), descomponerDisyuncion, true);
    return ramas.length > 1 ? ramas.map(rama => identidadCapacidadTecnicaSimple(rama, true) || rama) : [];
}

const DECLARACION_DE_ROL_COMPACTA = /^(?:(?:el|este) (?:cargo|puesto|rol) es (?:de|para)|(?:la|esta) vacante es (?:de|para)|(?:estamos )?buscamos|estamos buscando|se busca|necesitamos|se necesita|solicitamos|se solicita|incorporamos|contratamos|seleccionamos) (?:un[ao]? )?/;
const DECLARACION_DE_ROL_INGLES_COMPACTA = /^(?:we (?:need|seek|are looking for|are hiring)|looking for|seeking|hiring|(?:the|this) (?:role|position|job|vacancy) is(?: for)?) (?:an? )?/;
const SUJETO_PROPIO_COMPACTO = '(?:(?:el|este) (?:cargo|puesto|rol)|(?:la|esta) vacante|(?:the|this) (?:role|position|job|vacancy))';
const SUJETO_DEL_PUESTO = new RegExp(`^${SUJETO_PROPIO_COMPACTO} `);
const TAREA_EXPLICITA_COMPACTA = /^(?!(?:trabajar|colaborar|sumarse|unirse|incorporarse|integrarse)\b)[a-z]{2,}(?:ar|er|ir) \S/;
const TAREA_EXPLICITA_INGLES_COMPACTA = /^(?!(?:work|collaborate|join|be|become|belong|participate|grow|learn|a|an|the|our|my|your|their|this|that|these|those|us|them)\b)[a-z]{2,} \S/;
const TAREA_NOMINAL_COMPACTA = /^(?:el|la|los|las) [a-z]{2,}(?:cion|sion|miento)s? (?:de|del) \S/;
const ACTIVIDAD_DE_ALCANCE = /^(soporte de hardware|(?:inspeccion|reparacion) fisica|(?:coordina|dirige) (?:las )?ventas|liquida impuestos|prepara balances)\b/;
const MODIFICADOR_NIVEL_ROL_TECH = String.raw`(?:junior|jr|trainee|entry ?level|mid(?: ?level)?|semi ?senior|ssr|senior|sr|lead|staff|principal)`;
const MODIFICADOR_ESPECIALIDAD_TECH = String.raw`(?:software|web|front ?end|back ?end|full ?stack|mobile|android|ios|app|application|applications|cloud|devops|data|ui|ux|systems|qa|test|automation|javascript|typescript|node(?: ?js)?|react(?: native)?|angular|next(?: ?js)?|python|java|php|ruby|go|golang|rust|c#|c\+\+|\.net|net|sql)`;
const MODIFICADOR_ROL_TECH = String.raw`(?:${MODIFICADOR_ESPECIALIDAD_TECH}|${MODIFICADOR_NIVEL_ROL_TECH})`;
const ROL_TECNOLOGICO_COMPACTO = new RegExp(
    `^(?:desarrollo|(?:${MODIFICADOR_ROL_TECH} )*(?:(?:manual )?analista qa|(?:manual )?qa(?! industrial\\b)(?: (?:analyst|engineer|tester|automation))?|quality assurance(?! industrial\\b)(?: (?:analyst|engineer|tester|automation))?|sdet|desarrollador(?:a)?(?! de negocios\\b)|programador(?:a)?|developer|ingenier[oa] (?:de )?(?:software|sistemas|qa))|(?:${MODIFICADOR_NIVEL_ROL_TECH} )*${MODIFICADOR_ESPECIALIDAD_TECH}(?: ${MODIFICADOR_ROL_TECH})* (?:engineer|tester))\\b`
);
const MODIFICADOR_NIVEL_SOPORTE = '(?:junior|jr|trainee|entry ?level|mid(?: ?level)?|semi ?senior|ssr|senior|sr|lead|level [123]|l[123]|n[123])';
const ROL_SOPORTE_IT_COMPACTO = new RegExp(`^(?:${MODIFICADOR_NIVEL_SOPORTE} )*(?:soporte (?:tecnico )?it|(?:technical )?it support)\\b`);
const ATRIBUCION_TAREA_SOPORTE_COMPACTA = /^(?:(?:ademas|tambien|also) )?(?:(?:el|este) (?:puesto|rol|cargo) incluye|(?:sus|las) funciones incluyen|debe(?:ra)?|(?:the|this) (?:role|position|job) includes|(?:its|the) (?:duties|responsibilities) include|must|will|should) (?:(?:el|la|los|las|the|a|an) )?/;
const ENCABEZADO_FUNCIONES_COMPACTA = /^(?:(?:funciones|responsabilidades)( (?:del|de este) (?:puesto|rol|cargo))?|(?:duties|responsibilities)( (?:of|for) (?:the|this) (?:role|position|job))?)$/;
const SUJETO_AJENO_COMPACTO = String.raw`(?:otr[oa]s? (?:rol(?:es)?|equipos?|puestos?|cargos?)|(?:other|another) (?:roles?|teams?|positions?)`
    + String.raw`|(?:(?:el|un) )?equipo(?: de (?![ye] )[a-z]+(?: (?![ye] )[a-z]+)*)? ajeno a (?:esta|la) vacante)`;
const ENCABEZADO_AJENO_COMPACTA = new RegExp(`^(?:(?:funciones|responsabilidades) (?:de|para) |(?:duties|responsibilities) (?:of|for) |para |for )?${SUJETO_AJENO_COMPACTO}$`);
const SUJETO_AJENO_SOPORTE = new RegExp(`^${SUJETO_AJENO_COMPACTO}\\b`);
const ADICION_TAREA_SOPORTE = /^(?:ademas|tambien|also) /;
const CAMBIO_SUJETO_SOPORTE = new RegExp(String.raw`(?:, *(?:(?:[ye]|and) )?| (?:[ye]|and) )(?=(?:(?:ademas|tambien|also) )?(?:${SUJETO_PROPIO_COMPACTO}|${SUJETO_AJENO_COMPACTO})\b)`);
const TAREA_FISICA_SOPORTE_COMPACTA = /^(?:reparar|(?:la )?reparacion (?:de|del)|(?:repair|fix)) (?:(?:el|la|los|las|the) )?(?:computadoras?|ordenadores?|equipos?|impresoras?|perifericos?|computers?|printers?|peripherals?|hardware)\b/;
const OBJETO_DIGITAL = String.raw`(?:(?:un|una|el|la|los|las|a|an|the) )?(?:software|aplicaci(?:on|ones)|applications?|apps?)\b`;
const OBJETO_DE_ATENCION_DIGITAL = String.raw`(?:(?:software|application|app) (?:tickets|issues|incidents|requests)\b|(?:consultas|incidentes|solicitudes|usuarios|tickets|users) `
    + String.raw`(?:(?:de|sobre|about|for) ${OBJETO_DIGITAL}|(?:por|via|mediante|by|via) (?:chat|correo(?: electronico)?|email)\b))`;
const NEGACION_TAREA_SOPORTE = /^(?:no|ni|sin|tampoco|not|without|never|nor|do not|does not|will not)\b/;
const TAREA_DIGITAL_COMPACTA = new RegExp(`^(?:(?:ademas|tambien|also) )?(?:${[
    String.raw`(?:(?:dar?|brindar?|prestar?) )?(?:soporte (?:de|a) (?:hardware y )?${OBJETO_DIGITAL}|atencion digital\b)`,
    String.raw`(?:provides?|gives?) (?:(?:hardware and )?(?:software|application) support|digital support)\b`,
    `(?:atiende|atender|responde|responder|resuelve|resolvera?|handles?|resolves?|answers?) (?:a )?${OBJETO_DE_ATENCION_DIGITAL}`,
    `(?:desarrollar?|crear?|prueba|probar|mantener|mantiene|instalar?|configurar?|develops?|builds?|creates?|tests?|maintains?|installs?|configures?|supports?|develop|build|create|test|maintain|install|configure|support) ${OBJETO_DIGITAL}`,
    String.raw`(?:execute|run|write|design|automate)s? (?:the )?(?:(?:manual )?(?:software|qa|automated|unit|integration|regression|e2e) test(?:s| cases?| plans?| scripts?)?|manual test(?:s| cases?| plans?| scripts?)? (?:on|for|of) (?:a |an |the )?(?:software|web|mobile|app|application|api|system))\b`,
    String.raw`(?:ejecutar?|escribir?|disenar?|automatizar?) (?:los |las )?(?:casos?(?: de pruebas?)?|planes?(?: de pruebas?)?|pruebas?|tests?) (?:de )?(?:software|qa|automatizad[oa]s?|unitari[oa]s?|integracion|regresion)\b`,
    String.raw`(?:implement|develop|build|create|design|maintain|write|test|debug|deploy)s? (?:the |a |an )?(?:(?:backend |frontend |full ?stack |web |mobile |rest(?:ful)? |graphql |cloud |software |data |ci ?cd |deployment )?(?:apis?|microservices?|databases?|endpoints?|features?|interfaces?|ui|ux|code|source code)|(?:backend |frontend |full ?stack |web |mobile |rest(?:ful)? |graphql |cloud |software |data |ci ?cd |deployment )+(?:systems?|pipelines?))\b`,
    String.raw`(?:implementar?|desarrollar?|crear?|disenar?|mantener|mantiene|escribir?|probar|depurar?|desplegar?) (?:las? |los? |un[ao]? )?(?:apis?|microservicios?|bases? de datos|endpoints?|funcionalidades?|interfaces?|codigo|sistemas? (?:de software|web|informaticos?)|pipelines? (?:de datos|ci ?cd|de despliegue))\b`,
].join('|')})`);
const FUTURO_TAREA_SOPORTE = /^(?:(?:ademas|tambien) )?(?:(desarrollar|crear|probar|instalar|configurar|atender|responder|resolver|dar|brindar|prestar)a|(mantendra)) /;
const TAREA_DIGITAL_NOMINAL_COMPACTA = new RegExp(`^(?:(?:desarrollo|creacion|pruebas?|mantenimiento|instalacion|configuracion) (?:de|del) ${OBJETO_DIGITAL}`
    + `|(?:atencion|resolucion) (?:de|a) ${OBJETO_DE_ATENCION_DIGITAL})`);

function leerAlcanceDeClausula(clausula, preservarComas = false) {
    const normalizar = preservarComas
        ? valor => valor.split(',').map(normalizarIdentidadTecnica).join(', ')
        : normalizarIdentidadTecnica;
    const soporteNominal = clausula.trim().match(/^(soporte (?:t[eé]cnico )?it|(?:technical )?it support)\s*:\s*(.+)/i);
    if (soporteNominal) return { alcance: normalizar(clausula),
        rol: normalizarIdentidadTecnica(soporteNominal[1]), tarea: normalizar(soporteNominal[2]), esIngles: /support/i.test(soporteNominal[1]) };
    const etiqueta = clausula.trim().match(/^(?:cargo|puesto|rol|vacante|role|position|job|vacancy):\s*(.+)/i);
    const texto = normalizar(etiqueta?.[1] || clausula);
    const declaracionEs = texto.match(DECLARACION_DE_ROL_COMPACTA);
    const declaracionEn = !declaracionEs && texto.match(DECLARACION_DE_ROL_INGLES_COMPACTA);
    const alcance = texto
        .replace(DECLARACION_DE_ROL_COMPACTA, '')
        .replace(DECLARACION_DE_ROL_INGLES_COMPACTA, '')
        .replace(SUJETO_DEL_PUESTO, '')
        .trim();
    const esIngles = Boolean(declaracionEn) || Boolean(etiqueta && /^(?:role|position|job|vacancy):/i.test(clausula.trim()));
    const [, rolCrudo, tareaCruda] = esIngles
        ? (alcance.match(/^(.+?) to (.+)$/) ?? [])
        : (alcance.match(/^(.+?) para (.+)$/) ?? []);
    const rol = (etiqueta || declaracionEs || declaracionEn ? rolCrudo || alcance : '').trim();
    const tarea = tareaCruda?.trim();
    return { alcance, rol, tarea, esIngles };
}

function hayFuncionesDigitalesPropias(clausula, esDigital, seccionAjena) {
    // El «sí» afirmativo abre una tarea nueva; el «si» condicional no la acredita.
    const contraste = clausula.match(/^\s*no incluye (?:(?! [ye] )[^,;])+ y sí incluye (.+)$/iu);
    if (!seccionAjena && contraste && esDigital(normalizarIdentidadTecnica(contraste[1]), true)) return true;
    const conComas = clausula.split(',').map(normalizarIdentidadTecnica).join(', ');
    // Un sujeto explícito cambia el alcance de su bloque, no el de la sección.
    return conComas.split(CAMBIO_SUJETO_SOPORTE).some(bloque => {
        const funcion = bloque.replace(ADICION_TAREA_SOPORTE, '');
        if ((seccionAjena && !SUJETO_DEL_PUESTO.test(funcion)) || SUJETO_AJENO_SOPORTE.test(funcion)) return false;
        const propia = funcion.replace(ATRIBUCION_TAREA_SOPORTE_COMPACTA, '').replace(SUJETO_DEL_PUESTO, '');
        const propiaLimpia = propia.trim().replace(ADICION_TAREA_SOPORTE, '').replace(/^(?:to |(?:el|la|los|las|the|a|an) )/, '');
        if (!NEGACION_TAREA_SOPORTE.test(propiaLimpia) && esDigital(propiaLimpia, true)) return true;
        let negado = false;
        for (const parte of propia.split(/, *(?:(?:[ye]|and|but|pero|as well as) )?| (?:[ye]|and|but|pero|as well as) /)) {
            const recortada = parte.trim();
            const esAdicionAfirmativa = ADICION_TAREA_SOPORTE.test(recortada);
            const tarea = recortada.replace(ADICION_TAREA_SOPORTE, '').replace(/^(?:to |(?:el|la|los|las|the|a|an) )/, '');
            if (NEGACION_TAREA_SOPORTE.test(tarea)) {
                negado = true;
                continue;
            }
            if (esAdicionAfirmativa) negado = false;
            if (!negado && esDigital(tarea, true)) return true;
        }
        return false;
    });
}

function respaldaAlcanceCompacto(termino, cita, clausulas, cuerpo) {
    const citaSoporteIT = clausulas.some(clausula => ROL_SOPORTE_IT_COMPACTO.test(leerAlcanceDeClausula(clausula).rol));
    const esDigital = (texto, nominal = false) => {
        const funcion = citaSoporteIT ? texto.replace(ATRIBUCION_TAREA_SOPORTE_COMPACTA, '')
            .replace(FUTURO_TAREA_SOPORTE, (_, verbo) => `${verbo ?? 'mantener'} `) : texto;
        return TAREA_DIGITAL_COMPACTA.test(funcion) || ((nominal || funcion !== texto) && TAREA_DIGITAL_NOMINAL_COMPACTA.test(funcion));
    };
    // Un encabezado genérico de funciones hereda el rol de la sección que lo contiene.
    let funciones = false;
    let seccionAjena = false;
    if (cuerpo.split(LIMITE_CLAUSULA_OFERTA).some(clausula => {
        if (citaSoporteIT) {
            clausula = clausula.trim().replace(/^(?:[-–—*]\s+|\d+[.)]\s+)/, '');
            const encabezado = clausula.match(/^([^:]+):\s*/);
            if (encabezado) {
                const etiqueta = normalizarIdentidadTecnica(encabezado[1]);
                const encabezadoFunciones = etiqueta.match(ENCABEZADO_FUNCIONES_COMPACTA);
                funciones = Boolean(encabezadoFunciones);
                if (ENCABEZADO_AJENO_COMPACTA.test(etiqueta)) seccionAjena = true;
                if (encabezadoFunciones?.[1] || encabezadoFunciones?.[2]) seccionAjena = false;
                if (funciones) clausula = clausula.slice(encabezado[0].length);
            }
        }
        const { alcance, rol, tarea } = leerAlcanceDeClausula(clausula);
        if (ROL_SOPORTE_IT_COMPACTO.test(rol)) seccionAjena = false;
        if (!seccionAjena && ROL_TECNOLOGICO_COMPACTO.test(rol)) return true;
        if (funciones) return hayFuncionesDigitalesPropias(clausula, esDigital, seccionAjena);
        if (seccionAjena) return false;
        if (!rol || !tarea) return TAREA_DIGITAL_COMPACTA.test(alcance)
            || (citaSoporteIT && esDigital(normalizarIdentidadTecnica(clausula)));
        const tareaLimpia = tarea.trim().replace(ADICION_TAREA_SOPORTE, '').replace(/^(?:to |(?:el|la|los|las|the|a|an) )/, '');
        if (!NEGACION_TAREA_SOPORTE.test(tareaLimpia) && esDigital(tareaLimpia, true)) return true;
        let negado = false;
        const tareaBase = citaSoporteIT ? (leerAlcanceDeClausula(clausula, true).tarea ?? tarea) : tarea;
        for (const parte of tareaBase.split(/, *(?:(?:[ye]|and|but|pero|as well as) )?| (?:[ye]|and|but|pero|as well as) /)) {
            const recortada = parte.trim();
            const esAdicionAfirmativa = ADICION_TAREA_SOPORTE.test(recortada);
            const limpia = recortada.replace(ADICION_TAREA_SOPORTE, '').replace(/^(?:to |(?:el|la|los|las|the|a|an) )/, '');
            if (NEGACION_TAREA_SOPORTE.test(limpia)) {
                negado = true;
                continue;
            }
            if (esAdicionAfirmativa) negado = false;
            if (!negado && esDigital(limpia, true)) return true;
        }
        return false;
    })) return false;

    return clausulas.some(clausula => {
        const { alcance, rol, tarea, esIngles } = leerAlcanceDeClausula(clausula);
        if (coincideTermino(rol, termino) && tarea && coincideTermino(cita, tarea)) {
            if (ROL_SOPORTE_IT_COMPACTO.test(rol)) return TAREA_FISICA_SOPORTE_COMPACTA.test(tarea);
            if (esIngles ? TAREA_EXPLICITA_INGLES_COMPACTA.test(tarea) : (TAREA_EXPLICITA_COMPACTA.test(tarea) || TAREA_NOMINAL_COMPACTA.test(tarea))) return true;
        }

        const industrial = clausula.match(/^qa industrial:\s*(.+)/i);
        const qaIndustrial = coincideTermino(termino, 'qa industrial') && (/^qa industrial\b/.test(rol)
            || (industrial && ACTIVIDAD_DE_ALCANCE.test(normalizarIdentidadTecnica(industrial[1]))));
        if (qaIndustrial) return true;

        const actividad = alcance.match(ACTIVIDAD_DE_ALCANCE);
        return Boolean(actividad && coincideTermino(termino, actividad[1])
            && !/^\s*(?:no|es|son|queda fuera)\b/.test(alcance.slice(actividad[0].length)));
    });
}

const INTENCION_COMPACTA_PERFIL = /\b(?:quiero|quisiera|deseo|planeo|pretendo|me\s+interesa|inter[eé]s\s+en|interesad[oa]\s+en|ganas\s+de|intenci[oó]n\s+de|objetivo\s+de|para\s+(?:aprender|estudiar))\b/i;
const HECHO_DECLARADO_COMPACTO = /^(?:soy|tengo|cuento con|poseo|resido en|vivo en|realizo|opero|hago|experiencia (?:en|practica|profesional)|proyectos practicos|analista qa|soporte (?:it|de aplicaciones))(?:$| )/;
const ROL_CON_TECNOLOGIA_COMPACTO = /^(?:desarrolladora?|programadora?|developer)(?: (?:web|frontend|backend|full stack|fullstack|de software|de aplicaciones|junior|jr|trainee))* con (?:(?:experiencia|practica|conocimientos?) (?:en|con|de) )?/;
const MARCADOR_ESPECIALIDAD_COMPACTA = '(?:especialistas?|expert[oa]s?|especializad[oa]s?)';
const ATRIBUCION_AJENA_COMPACTA = new RegExp(
    String.raw`\b(?:(?:para|con|de)\s+)?(?:(?:un[ao]s?|el|la|los|las)\s+)?(?:compa[ñn]er[oa]s?|colegas?|equipos?|empresas?|clientes?|mentor(?:es|as?)?|otra\s+persona)\s+`
    + String.raw`(?:que|${MARCADOR_ESPECIALIDAD_COMPACTA}|con\s+(?:experiencia|pr[aá]ctica|conocimientos?))\b`, 'i'
);
// La especialidad se predica del objeto de «tengo», incluso cuando es un grupo.
const POSESION_DE_ESPECIALISTAS_COMPACTA = new RegExp(
    String.raw`^(?:tengo|cuento con|poseo) (?!(?:(?:un[ao]s?|mi) )?(?:experiencia|formacion|practica|conocimientos?|capacitacion|certificaciones?)\b)`
    + String.raw`(?:(?!como |de )\w+ )*(?:(?:grupo|equipo|red|plantel) de )?${MARCADOR_ESPECIALIDAD_COMPACTA} (?:en|con|de) `
);
const FECHA_PRACTICA_COMPACTA = /^(?:en|durante) (?:19|20)\d{2} /;

function acreditaRolNominalCompacto(texto, termino) {
    const [primera, ...resto] = texto.split(/,|\s+[ye]\s+/i).map(normalizarIdentidadTecnica);
    const encabezado = primera.match(ROL_CON_TECNOLOGIA_COMPACTO);
    if (!encabezado) return false;
    for (const rama of [primera.slice(encabezado[0].length), ...resto]) {
        // La primera frase no técnica cierra la lista de capacidades propias.
        if (capacidadSimpleEnRama(rama) !== rama) return false;
        if (rama === termino) return true;
    }
    return false;
}

function acreditaProsaCompacta(termino, evidencia, prosaConfirmada, perfilAcreditado, esRama) {
    const ocurrencias = ubicarCitaLiteral(prosaConfirmada, evidencia);
    if (!ocurrencias.length) return false;
    const afirmativas = extraerProposicionesPerfilUbicadas(prosaConfirmada).flatMap(proposicion => {
        const { norm, inicio, fin } = proposicion;
        if (PATRON_NEGACION_CLAUSULA_PERFIL.test(norm)) return [];
        const texto = prosaConfirmada.slice(inicio, fin).split(INTENCION_COMPACTA_PERFIL, 1)[0].split(ATRIBUCION_AJENA_COMPACTA, 1)[0];
        const afirmativa = normalizarIdentidadTecnica(texto).replace(FECHA_PRACTICA_COMPACTA, '');
        if (POSESION_DE_ESPECIALISTAS_COMPACTA.test(afirmativa)) return [];
        // La cita puede continuar después de la práctica propia; el término que la acredita, no.
        return ocurrencias.some(cita => citaIntersecaTermino(prosaConfirmada, { inicio, fin: inicio + texto.length }, cita, termino))
            ? [{ afirmativa, texto }] : [];
    });
    const acreditaRol = ({ texto }) => acreditaRolNominalCompacto(texto, termino);
    if (esRama) return !perfilAcreditado.ausencias.some(ausencia => ausencia.norm === termino)
        && (afirmativas.some(acreditaRol) || acreditaRamaEnPerfil(termino, {
            ...perfilAcreditado, afirmativas: afirmativas.map(c => c.afirmativa), stackPositivo: [],
        }));
    return afirmativas.some(proposicion => PATRON_INICIO_PRACTICA_PERFIL.test(proposicion.afirmativa)
        || HECHO_DECLARADO_COMPACTO.test(proposicion.afirmativa) || acreditaRol(proposicion));
}

function opcionesDeAlternativaCompacta(texto) {
    const ramas = ramasDeCitaCompacta(texto);
    return ramas.length ? ramas : descomponerDisyuncion(texto).map(rama => rama.replace(/ (?:obligatori[oa]s?|excluyentes?)$/, ''));
}

function citaAcreditaAlternativaCompacta(ramasMotivo, citaOferta, ramaCitada) {
    if (ramasMotivo.length < 2 || !ramasMotivo.includes(ramaCitada)) return false;
    const acreditaOpciones = opciones => opciones.length === ramasMotivo.length && ramasMotivo.every(rama => opciones.includes(rama));
    const tramos = extraerClausulasConTermino(citaOferta, ramaCitada)
        .flatMap(texto => separarHermanoOpcionalCompacto({ texto, inicio: 0, fin: texto.length }));
    return tramos.some(({ texto }) => {
        const grupos = gruposDeObligacionCompartida(texto);
        return grupos.length ? grupos.some(acreditaOpciones)
            : extraerSegmentosRequisito(texto, ramaCitada).some(segmento => acreditaOpciones(opcionesDeAlternativaCompacta(segmento)));
    });
}

function acreditaAlternativaEnProsaCompacta(requisito, citaOferta, evidencia, prosa, perfil) {
    if (!evidencia || !citaOferta) return false;
    const ramas = descomponerDisyuncion(requisito);
    return ramas.some(rama => citaAcreditaAlternativaCompacta(ramas, citaOferta, rama)
        && acreditaProsaCompacta(rama, evidencia, prosa, perfil, true));
}

function acreditaProsaPositivaCompacta(requisito, citaOferta, evidencia, prosa, perfil, clausulas) {
    if (descomponerDisyuncion(requisito).length > 1) {
        return acreditaAlternativaEnProsaCompacta(requisito, citaOferta, evidencia, prosa, perfil);
    }
    const termino = normalizarIdentidadTecnica(requisito);
    const citaUnaRama = capacidadSimpleEnRama(termino) === termino && clausulas.some(c => descomponerDisyuncion(c).length > 1);
    return acreditaProsaCompacta(termino, evidencia, prosa, perfil, citaUnaRama);
}

const MARCO_CONJUNCION_OBLIGATORIA = new RegExp(
    `^(?:se (?:requieren?|exigen?) (.+)|(?:es|son) ${PREDICADO_OBLIGATORIO_COMPACTO} (.+)|(.+?) ${PREDICADO_OBLIGATORIO_COMPACTO})$`, 'i'
);
const PREDICADO_OBLIGATORIO_NEGADO_COMPACTO = new RegExp(
    `\\b(?:no (?:es|son)|(?:is|are) not) (?:(?:un|una) )?(?:requisitos? )?${PATRON_OBLIGATORIO_CLAUSULA.source}`, 'i'
);
const INICIO_FINALIDAD_DE_OBLIGACION = new RegExp(`(${PREDICADO_OBLIGATORIO_COMPACTO}) para `, 'i');

function esNegacionInglesaCompacta(clausula, termino) {
    const texto = normalizarIdentidadTecnica(clausula);
    if (!texto.startsWith('no ')) return false;
    const capacidades = reglasExclusion.extraerCapacidadesNegadasIngles(texto,
        objeto => descomponerDisyuncion(objeto).flatMap(rama => rama.split(' and ')), true);
    return capacidades.some(({ tecnologia, calificador }) => coincideTermino(termino,
        reglasExclusion.identidadCapacidadInglesaSimple({ tecnologia, calificador: calificador.replace(/^prior(?: |$)/, '') })));
}

function buscarAusenciaCitadaCompacta(requisito, evidencia, perfil) {
    const capacidad = normalizarIdentidadTecnica(evidencia);
    return coincideTermino(normalizarIdentidadTecnica(requisito), capacidad)
        ? perfil.ausencias.find(ausencia => ausencia.norm === capacidad) : null;
}

function separarConjuncionCompacta(objeto) {
    const grupos = [];
    let desde = 0;
    let profundidad = 0;
    // Las comas y «más» suman una condición sólo fuera del grupo de alternativas.
    for (const { 0: token, index } of objeto.matchAll(/[()]|,\s*(?:(?:and|y|e|mas|ademas de)\s+)?|\s+(?:y|e|and|mas|ademas de)\s+/g)) {
        if (token === '(') profundidad++;
        else if (token === ')') {
            if (--profundidad < 0) return [];
        } else if (!profundidad) {
            grupos.push(objeto.slice(desde, index));
            desde = index + token.length;
        }
    }
    if (profundidad) return [];
    grupos.push(objeto.slice(desde));
    return grupos;
}

function gruposDeObligacionCompartida(clausula, obligatoria = false) {
    if (PATRON_OPCIONAL_EVIDENCIA.test(clausula) || PATRON_NEGACION_EVIDENCIA.test(clausula)) return [];
    const texto = clausula.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^[-*]\s+|[.!?]$/g, '');
    const [, impersonal, antepuesto, pospuesto] = texto.match(MARCO_CONJUNCION_OBLIGATORIA) ?? [];
    const objeto = impersonal ?? antepuesto ?? pospuesto ?? (obligatoria ? texto : '');
    const ramas = separarConjuncionCompacta(objeto).map(grupo => descomponerDisyuncion(grupo.replace(/[()]/g, ' '))
        .map(rama => identidadCapacidadTecnicaSimple(rama, true)));
    if (ramas.length === 1 && ramas[0].length < 2) return [];
    return ramas.every(grupo => grupo.length && grupo.every(c => c && capacidadSimpleEnRama(c) === c)) ? ramas : [];
}

function prepararFuentesCompactas({ aviso, requisitos }) {
    return [
        [aviso[0] || '', { descripcion: aviso[0] }],
        ...Object.entries(requisitos).map(([campo, texto]) => [texto, { datos_crudos: { [campo]: texto } }]),
    ].map(([texto, oferta]) => {
        const clausulas = fragmentosConUbicacion(texto, /([\r\n;•]+|(?<=[.!?])\s+)/);
        return { texto, clausulas, tramos: tramosDeObligacionCompacta(clausulas),
            filas: reglasExclusion.extraerClausulas(oferta, false, { campoRequisitosComoLista: true }) };
    });
}

function citaIntersecaTermino(texto, { inicio, fin }, cita, termino) {
    const desde = Math.max(inicio, cita.inicio);
    const hasta = Math.min(fin, cita.fin);
    return desde < hasta && coincideTermino(normalizarIdentidadTecnica(texto.slice(desde, hasta)), termino);
}

function esFilaObligatoriaCompacta(fila) {
    return !fila.omitida && (fila.obligatorioHeredado || fila.campoRequisitos);
}

const PATRON_PREFERIDO_ADICIONAL = /\b(?:idealmente|ideally|preferid[oa]s?|desirable|se\s+valora|bonus)\b/i;

function leerObligacionCompacta(fuente, tramo, cita, termino) {
    const texto = tramo.texto.trim();
    const filas = fuente.filas.filter(fila => coincideTermino(normalizarIdentidadTecnica(fila.texto), termino)
        && citaIntersecaTermino(fuente.texto, fila.ubicacion, { inicio: Math.max(tramo.inicio, cita.inicio), fin: Math.min(tramo.fin, cita.fin) }, termino));
    const lista = filas.filter(esFilaObligatoriaCompacta);
    const negada = PATRON_OPCIONAL_EVIDENCIA.test(texto) || PATRON_PREFERIDO_ADICIONAL.test(texto) || PREDICADO_OBLIGATORIO_NEGADO_COMPACTO.test(texto)
        || esNegacionInglesaCompacta(texto, termino) || esNegacionDirectaDelRequisito(texto, termino);
    const grupos = tramo.ramasAcreditadas?.includes(termino) ? [tramo.ramasAcreditadas]
        : gruposDeObligacionCompartida(texto, lista.length > 0);
    return { texto, lista, grupos, negada: negada || filas.some(fila => fila.opcionalHeredado) };
}

function respaldaAusenciaCompacta({ texto, lista, grupos, negada }, ausencia, perfil) {
    if (negada) return false;
    if (grupos.length) return grupos.some(ramas => ramas.includes(ausencia.norm) && todasLasRamasEstanNegadas(ramas, perfil));
    const segmentos = [...extraerSegmentosRequisito(texto, ausencia.norm), ...lista.map(fila => `Requisitos obligatorios: ${fila.texto}`)];
    return segmentos.some(segmento => {
        // Una disyunción en la finalidad no ofrece una tecnología alternativa.
        const marca = segmento.match(INICIO_FINALIDAD_DE_OBLIGACION);
        const opciones = opcionesDeAlternativaCompacta(marca ? segmento.slice(0, marca.index + marca[1].length) : segmento);
        return (opciones.length < 2 || todasLasRamasEstanNegadas(opciones, perfil))
            && respaldaVetoEnOferta(segmento, normalizarIdentidadTecnica(segmento), {
                requisito: ausencia.original, evidencia_oferta: segmento,
            }, ausencia, perfil, true);
    });
}

function hayObligacionIncompatibleCompacta(fuentes, perfil) {
    return perfil.ausencias.some(ausencia => fuentes.some(fuente => fuente.tramos.some(tramo =>
        coincideTermino(normalizarIdentidadTecnica(tramo.texto), ausencia.norm)
        && respaldaAusenciaCompacta(leerObligacionCompacta(fuente, tramo, tramo, ausencia.norm), ausencia, perfil))));
}

function ramasDeRechazoCompacto(clausula, termino, grupos) {
    return grupos.length ? grupos.filter(ramas => ramas.length > 1 && ramas.some(rama => coincideTermino(termino, rama))).flat()
        : ramasDeCitaCompacta(clausula);
}

function respaldaRechazoDeAlternativasCompacto(ramas, ramasCitadas, evidencia, perfil) {
    const negadas = extraerProposicionesPerfil(evidencia).filter(p => perfil.negadas.some(c => coincideTermino(c, p)));
    return ramas.every(rama => ramasCitadas.includes(rama)) && !ramas.some(rama => {
        const capacidad = capacidadSimpleEnRama(rama);
        return capacidad ? acreditaRamaEnPerfil(capacidad, perfil) : perfil.afirmativas.some(c => coincideTermino(c, rama));
    }) && todasLasRamasEstanNegadas(ramas, { ausencias: [], negadas });
}

function clausulasDeCitaCompacta(fuentes, cita, termino) {
    if (typeof cita !== 'string' || !cita || !termino) return [];
    // Una oración parecida fuera de la cita no respalda lo que DeepSeek citó.
    return fuentes.flatMap(({ texto, clausulas }) => {
        const ocurrencias = ubicarCitaLiteral(texto, cita);
        if (!ocurrencias.length) return [];
        return clausulas.filter(clausula => ocurrencias.some(c => citaIntersecaTermino(texto, clausula, c, termino)))
            .map(clausula => clausula.texto.trim());
    });
}

const AMBITO_EXPERIENCIA_COMPACTA = /\b(\d+(?:\.\d+)?)\+? (?:a[nñ]os? de experiencia(?: (?:profesional|laboral|formal|previa|relevante|comprobable|pr[aá]ctica))*|years? of(?: (?:professional|relevant|commercial|work|hands-on|practical|proven|prior))* experience) (?:con|en|with|in) (.+?)(?: (?:(?:is|are) (?:required|mandatory)|required|mandatory|excluyentes?|obligatori[oa]s?|(?:para|en|in|for) .+))?$/i;
const NEGACION_COMPUESTA_EXPERIENCIA = /^(?:no|nunca|jamas|tampoco) he (?:usado|utilizado|empleado|trabajado)\b/;
const CANTIDAD_DURACION_COMPACTA = String.raw`(?<cantidad>\d+(?:\.\d+)?|[a-z]+) (?<unidad>a[nñ]os?|years?|mes(?:es)?|months?)`;
const CALIFICADOR_PROYECTO_DURACION = '(?:,? (?:en proyectos?|in projects?) .+)?';
const DURACION_PROPIA_COMPACTA = new RegExp(`^(?:(?:tengo|cuento con|i have) )?${CANTIDAD_DURACION_COMPACTA}`
    + ` (?:(?:de experiencia|of experience|trabajando|working) )?(?:con|en|with|in) (?<tecnologia>.+?)${CALIFICADOR_PROYECTO_DURACION}$`);
const DURACION_POSTPUESTA_COMPACTA = new RegExp('^(?:(?:trabajé|trabajo|desarrollé|programé) (?:con|en)|usé|utilicé|empleé|i (?:worked (?:with|in)|used)) '
    + `(?<tecnologia>.+?) (?:durante|por|for) ${CANTIDAD_DURACION_COMPACTA}${CALIFICADOR_PROYECTO_DURACION}$`);
const CANTIDADES_EN_PALABRAS_COMPACTAS = new Map([
    ['un', 1], ['uno', 1], ['dos', 2], ['tres', 3], ['cuatro', 4], ['cinco', 5], ['seis', 6], ['siete', 7], ['ocho', 8], ['nueve', 9], ['diez', 10], ['once', 11], ['doce', 12],
    ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['eleven', 11], ['twelve', 12],
]);

function faltaRespaldoDeExperienciaCompacta(clausulas, perfil, candidato) {
    const decimal = texto => String(texto ?? '').replace(/(\d),(?=\d)/g, '$1.');
    // Conservo los separadores para distinguir una conjunción de capacidades de una alternativa.
    const minimos = clausulas.map(clausula => decimal(clausula).replace(/\s+/g, ' ').trim().replace(/[.!?]$/, '')
        .match(AMBITO_EXPERIENCIA_COMPACTA)).filter(Boolean);
    if (!minimos.length) return false;
    const negadas = new Set(perfil.ausencias.map(({ norm }) => norm));
    for (const texto of [candidato.perfil_profesional, candidato.limitaciones_explicitas]) {
        for (const proposicion of extraerProposicionesPerfil(texto)) {
            const hecho = proposicion.replace(FECHA_PRACTICA_COMPACTA, '').replace(/^yo /, '');
            const negacion = hecho.match(NEGACION_COMPUESTA_EXPERIENCIA) ?? hecho.match(PATRON_NEGACION_CLAUSULA_PERFIL);
            if (negacion?.index !== 0) continue;
            const objeto = hecho.slice(negacion[0].length).trim()
                .replace(/^(?:(?:experiencia|practica|conocimientos?|manejo|dominio) )?(?:en|con|de) /, '');
            // «En producción» puede restringir toda la coordinación: no equivale a no haberla usado nunca.
            if (/ (?:en|con|para|durante|desde|hasta) /.test(objeto)) continue;
            for (const capacidad of objeto.split(' ni ')) negadas.add(capacidad);
        }
    }
    const prosa = decimal(candidato.perfil_profesional).replace(/^[\t ]*[-*+•][\t ]+/gm, '');
    const duraciones = extraerProposicionesPerfilUbicadas(prosa).flatMap(({ inicio, fin }) => {
        // La fuente conserva la persona verbal y los separadores de la lista.
        const literal = prosa.slice(inicio, fin).normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]$/, '');
        const hecho = literal.replace(/^(en|durante) ((?:19|20)\d{2}), /, '$1 $2 ')
            .replace(FECHA_PRACTICA_COMPACTA, '').replace(/^yo /, '');
        const postpuesta = hecho.match(DURACION_POSTPUESTA_COMPACTA);
        const duracion = postpuesta ?? hecho.match(DURACION_PROPIA_COMPACTA);
        if (!duracion) return [];
        const { cantidad, unidad, tecnologia } = duracion.groups;
        const identidades = separarConjuncionCompacta(tecnologia.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
            .map(normalizarIdentidadTecnica);
        if ((postpuesta || identidades.length > 1)
            && !identidades.every(identidad => TECNOLOGIAS_RECONOCIDAS_PERFIL.includes(identidad))) return [];
        const valor = CANTIDADES_EN_PALABRAS_COMPACTAS.get(cantidad) ?? Number(cantidad);
        const anios = /^(?:mes|month)/.test(unidad) ? valor / 12 : valor;
        return identidades.map(identidad => ({ tecnologia: identidad, anios }));
    });
    return minimos.some(([, minimo, ambito]) => {
        const grupos = gruposDeObligacionCompartida(ambito, true);
        return (grupos.length ? grupos : [[normalizarIdentidadTecnica(ambito)]]).some(ramas => {
            // Los años generales no acreditan una duración técnica, y no sumo períodos que podrían solaparse.
            const tecnico = ramas.some(rama => TECNOLOGIAS_RECONOCIDAS_PERFIL.includes(rama));
            return !ramas.some(rama => !negadas.has(rama) && (!tecnico || duraciones.some(duracion =>
                duracion.tecnologia === rama && duracion.anios >= Number(minimo))));
        });
    });
}

function evidenciaNegativaCompacta(texto, evidencia, termino) {
    const ocurrencias = ubicarCitaLiteral(texto, evidencia);
    return extraerProposicionesPerfilUbicadas(texto).some(proposicion => PATRON_NEGACION_CLAUSULA_PERFIL.test(proposicion.norm)
        && ocurrencias.some(c => citaIntersecaTermino(texto, proposicion, c, termino)));
}

const CAMPOS_NEGATIVOS_TEXTUALES = ['perfil_profesional', 'limitaciones_explicitas'];
const MARCO_REQUISITO_PROPIO_COMPACTO = new RegExp(
    `^(?:(?:se (?:requieren?|exigen?|necesitan?)|(?:el|este) (?:puesto|rol|cargo) requiere|(?:la|esta) vacante requiere|`
    + `(?:los )?candidatos deben|(?:solo|unicamente) (?:candidatos|postulantes) con|candidates must|(?:at least|al menos|minimum(?: of)?|minimo(?: de)?) \\d+|\\d+\\+? (?:a[nñ]os? de experiencia|years? of(?: [a-z-]+)* experience)|${PREDICADO_OBLIGATORIO_COMPACTO}) (.+)|`
    + `(.+?) ${PREDICADO_OBLIGATORIO_COMPACTO}(?:$| ))`, 'i'
);
const AMBITO_AJENO_REQUISITO_COMPACTO = /(?:(?:el|la|los|las|the) )?(?:otr[oa]s? (?:equipos?|puestos?|roles?|vacantes?|empresas?)|(?:other|another) (?:teams?|roles?|positions?|compan(?:y|ies)))\b/;
const DESTINO_AJENO_REQUISITO_COMPACTO = '(?:(?:(?:un|una|el|la|los|las|a|an|the) )?'
    + `(?:puestos?|roles?|cargos?|vacantes?|positions?) (?:en|in|para|for|de|del|of) )?${AMBITO_AJENO_REQUISITO_COMPACTO.source}`;
const INICIO_AMBITO_AJENO_COMPACTO = new RegExp('^(?:(?:solo|only) )?'
    + `(?:(?:para|for|en|in) ${DESTINO_AJENO_REQUISITO_COMPACTO}|${AMBITO_AJENO_REQUISITO_COMPACTO.source})`);
const ENCABEZADO_AJENO_COMPACTO = new RegExp('^(?:requisitos(?: obligatorios)?|requirements|funciones|responsabilidades|tareas|responsibilities|duties) '
    + `(?:de|del|para|of|for) ${AMBITO_AJENO_REQUISITO_COMPACTO.source}`);
const COMPLEMENTO_AMBITO_AJENO_COMPACTO = new RegExp(` (?:para|for) | (?:en|in) (?=${DESTINO_AJENO_REQUISITO_COMPACTO})`);
const SUJETO_NARRATIVO_REQUISITO_COMPACTO = /^(?:(?:el|la|los|las|nuestr[oa]s?|our|the) )?(?:clientes?|clients?|proveedores?|vendors?|productos?|products?)\b/;
const DESTINO_PROPIO_REQUISITO_COMPACTO = '(?:(?:este|el) (?:puesto|rol|cargo)|(?:esta|la) vacante|this (?:role|position))';
const ENCABEZADO_PROPIO_COMPACTO = new RegExp(`^(?:para )?${DESTINO_PROPIO_REQUISITO_COMPACTO}$`);
const DESTINATARIO_PROPIO_COMPACTO = new RegExp(`^(?:(?:para|for|en|in) )?${DESTINO_PROPIO_REQUISITO_COMPACTO}$`);
const DESTINATARIO_AJENO_COMPACTO = new RegExp(`^(?:(?:para|for|en|in) )?${DESTINO_AJENO_REQUISITO_COMPACTO}$`);
const DESTINATARIO_ALTERNATIVO_COMPACTO = new RegExp(`^(?:para|for|en|in) ${DESTINO_PROPIO_REQUISITO_COMPACTO}`
    + ` (?:o(?: bien)?|or) (?:(?:para|for|en|in) )?${DESTINO_AJENO_REQUISITO_COMPACTO}$`);

function esRequisitoAjenoCompacto(texto, literal = texto) {
    if (INICIO_AMBITO_AJENO_COMPACTO.test(texto)) return true;
    const complemento = texto.match(COMPLEMENTO_AMBITO_AJENO_COMPACTO);
    if (!complemento) return false;
    const alcance = texto.slice(complemento.index).trimStart();
    const alternativo = DESTINATARIO_ALTERNATIVO_COMPACTO.test(alcance);
    if (!alternativo && !INICIO_AMBITO_AJENO_COMPACTO.test(alcance)) return false;
    // El complemento debe seguir al requisito, no a una acción posterior como «colaborar» o «dar soporte».
    const prefijo = texto.slice(0, complemento.index);
    const requisito = prefijo.replace(/ (?:solo|solamente|unicamente|exclusivamente|only)$/, '');
    const [marco, antepuesto] = requisito.match(MARCO_REQUISITO_PROPIO_COMPACTO) ?? [];
    const objeto = antepuesto ?? requisito;
    const capacidad = identidadCapacidadTecnicaSimple(objeto, true);
    const directo = (marco === requisito && !antepuesto) || capacidadSimpleEnRama(capacidad) === capacidad
        || gruposDeObligacionCompartida(objeto, true).length > 0;
    if (!directo || alternativo) return directo;

    // «Solo» restringe la lista de destinatarios directos completa, no su primer elemento.
    const fuente = literal.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').replace(/[.!?]$/, '');
    const marca = fuente.match(COMPLEMENTO_AMBITO_AJENO_COMPACTO);
    if (!marca || normalizarIdentidadTecnica(fuente.slice(0, marca.index)) !== prefijo) return true;
    const destinatarios = separarConjuncionCompacta(fuente.slice(marca.index).trim())
        .map((destinatario, indice) => indice ? destinatario.replace(/^tambien (?=para )/, '') : destinatario);
    return !destinatarios.some(d => DESTINATARIO_PROPIO_COMPACTO.test(d))
        || !destinatarios.every(d => DESTINATARIO_PROPIO_COMPACTO.test(d) || DESTINATARIO_AJENO_COMPACTO.test(d));
}

const MARCA_NO_OBLIGATORIA_COMPACTA = new RegExp(
    `${PATRON_OPCIONAL_EVIDENCIA.source}|${PATRON_PREFERIDO_ADICIONAL.source}|${PREDICADO_OBLIGATORIO_NEGADO_COMPACTO.source}|${PATRON_NEGACION_EVIDENCIA.source}`, 'i'
);

// Un predicado opcional independiente no cambia el significado de la coordinación anterior.
function separarHermanoOpcionalCompacto(tramo) {
    let profundidad = 0;
    for (const { 0: token, index } of tramo.texto.matchAll(/[()]|,\s*(?:(?:y|e|and|m[aá]s|adem[aá]s de)\s+)?|\s+(?:y|e|and|m[aá]s|adem[aá]s de)\s+/gi)) {
        if (token === '(') profundidad++;
        else if (token === ')') profundidad--;
        else if (!profundidad) {
            const izquierda = tramo.texto.slice(0, index);
            const inicioDerecha = index + token.length;
            const derecha = tramo.texto.slice(inicioDerecha);
            const marcaIzq = izquierda.match(MARCA_NO_OBLIGATORIA_COMPACTA);
            if (marcaIzq && !PATRON_OBLIGATORIO_CLAUSULA.test(izquierda) && PATRON_OBLIGATORIO_CLAUSULA.test(derecha)) {
                const sujetoIzq = normalizarIdentidadTecnica(izquierda.slice(0, marcaIzq.index));
                const predicadoPropioIzq = / (?:es|son|is|are)(?: (?:un|una|a|an|muy|very|requisito))*$/.test(sujetoIzq)
                    || /^se\s+valora\b/i.test(marcaIzq[0])
                    || PREDICADO_OBLIGATORIO_NEGADO_COMPACTO.test(marcaIzq[0]);
                if (predicadoPropioIzq) {
                    return [{ ...tramo, texto: izquierda, fin: tramo.inicio + index },
                        ...separarHermanoOpcionalCompacto({ ...tramo, texto: derecha, inicio: tramo.inicio + inicioDerecha })];
                }
            }
            const marca = derecha.match(MARCA_NO_OBLIGATORIA_COMPACTA);
            if (!marca) continue;
            const prefijo = derecha.slice(0, marca.index);
            if (prefijo.includes(',') || PATRON_OBLIGATORIO_CLAUSULA.test(prefijo)) continue;
            const sujeto = normalizarIdentidadTecnica(prefijo);
            const predicadoPropio = / (?:es|son|is|are)(?: (?:un|una|a|an|muy|very|requisito))*$/.test(sujeto)
                || /^se\s+valora\b/i.test(marca[0])
                || PREDICADO_OBLIGATORIO_NEGADO_COMPACTO.test(marca[0]);
            const [, impersonal, antepuesto, pospuesto] = normalizarIdentidadTecnica(izquierda).match(MARCO_CONJUNCION_OBLIGATORIA) ?? [];
            const marcoCerrado = pospuesto || (token.startsWith(',') && (impersonal || antepuesto));
            if (predicadoPropio || (marcoCerrado && capacidadSimpleEnRama(sujeto) === sujeto)) {
                return [{ ...tramo, texto: izquierda, fin: tramo.inicio + index },
                    ...separarHermanoOpcionalCompacto({ ...tramo, texto: derecha, inicio: tramo.inicio + inicioDerecha })];
            }
        }
    }
    return [tramo];
}

function tramosDeObligacionCompacta(clausulas, encabezadoAjenoAdicional) {
    let seccionAjena = false;
    return clausulas.flatMap(clausula => {
        const encabezado = clausula.texto.match(/^\s*([^:]+):\s*/);
        let tramo = clausula;
        if (encabezado) {
            const nombre = normalizarIdentidadTecnica(encabezado[1]);
            const ajeno = ENCABEZADO_AJENO_COMPACTO.test(nombre) || esRequisitoAjenoCompacto(nombre)
                || Boolean(encabezadoAjenoAdicional?.(nombre));
            if (ajeno || ENCABEZADO_PROPIO_COMPACTO.test(nombre)) {
                seccionAjena = ajeno;
                tramo = { ...clausula, texto: clausula.texto.slice(encabezado[0].length), inicio: clausula.inicio + encabezado[0].length };
            }
        }
        if (seccionAjena) return [];
        return fragmentosConUbicacion(tramo.texto, /(,?\s+(?:mientras que|en cambio|pero|although|whereas|but)\s+|,\s+plus\s+)/i, tramo.inicio)
            .flatMap(parte => separarHermanoOpcionalCompacto(tramo.rotuloJava ? { ...parte, rotuloJava: true } : parte))
            .filter(parte => {
                const texto = normalizarIdentidadTecnica(parte.texto);
                return !esRequisitoAjenoCompacto(texto, parte.texto) && !SUJETO_NARRATIVO_REQUISITO_COMPACTO.test(texto);
            });
    });
}

function respaldoDeRechazoCompacto(fuentes, item, ausencia, perfil, candidato, camposTextuales, permiteAlternativas) {
    const { requisito, evidencia_oferta: cita, evidencia_perfil: evidencia } = item;
    const termino = ausencia?.norm ?? normalizarIdentidadTecnica(requisito);
    const verificaProsa = camposTextuales.length > 0;
    const citaNorm = normalizarIdentidadTecnica(cita);
    for (const [indice, fuente] of fuentes.entries()) {
        for (const ocurrencia of ubicarCitaLiteral(fuente.texto, cita)) {
            const tramos = fuente.tramos.filter(tramo => citaIntersecaTermino(fuente.texto, tramo, ocurrencia, termino))
                .map(tramo => ({ ...leerObligacionCompacta(fuente, tramo, ocurrencia, termino),
                    recorte: fuente.texto.slice(Math.max(tramo.inicio, ocurrencia.inicio), Math.min(tramo.fin, ocurrencia.fin)) }));
            // Una cita ambigua no acredita el rechazo; otro campo no presta ni quita obligatoriedad.
            if (!tramos.length || tramos.some(tramo => tramo.negada)) continue;
            const ramas = tramos.flatMap(({ texto, grupos }) => ramasDeRechazoCompacto(texto, termino, grupos));
            if (ramas.length) {
                const ramasCitadas = tramos.flatMap(({ recorte, lista }) =>
                    ramasDeRechazoCompacto(recorte, termino, gruposDeObligacionCompartida(recorte, lista.length > 0)));
                if (permiteAlternativas && respaldaRechazoDeAlternativasCompacto(ramas, ramasCitadas, evidencia, perfil)) return 'obligatorio';
                continue;
            }
            if (descomponerDisyuncion(requisito).length > 1 || acreditaRequisitoEnPerfil(requisito, perfil)) continue;
            for (const tramo of tramos) {
                const { texto, lista, grupos } = tramo;
                if ((!grupos.length && tieneAlternativaCompatibleEnOferta(texto, requisito, perfil))
                    || contradiceAlternativaJavaAcreditada(item, texto, perfil)) continue;
                if (ausencia) {
                    // Una cita que cruza a «Deseables» no acredita una obligación sólo inferida del encabezado.
                    const cruzaSeccionOpcional = cita.split(LIMITE_CLAUSULA_OFERTA).some(clausula =>
                        PATRON_OPCIONAL_EVIDENCIA.test(clausula.match(/^\s*([^:]+):/)?.[1] || '')
                        || /^(?:deseables|opcionales)$/i.test(clausula.trim()));
                    const respaldo = cruzaSeccionOpcional ? { ...tramo, lista: [] } : tramo;
                    if (respaldaAusenciaCompacta(respaldo, ausencia, perfil)) return 'obligatorio';
                    continue;
                }
                const marco = [texto, ...extraerSegmentosRequisito(texto, termino)].some(segmento => {
                    const [, impersonal, pospuesto] = normalizarIdentidadTecnica(segmento).match(MARCO_REQUISITO_PROPIO_COMPACTO) ?? [];
                    return coincideTermino(impersonal ?? pospuesto, termino);
                });
                const obligacion = lista.length > 0 || marco || grupos.some(grupo => grupo.includes(termino))
                    || reglasExclusion.extraerRamasObligatorias(normalizarIdentidadTecnica(texto), undefined, true).length > 0;
                if (verificaProsa && (!camposTextuales.some(campo => evidenciaNegativaCompacta(candidato[campo], evidencia, termino))
                    || (!obligacion && !(indice === 0 && respaldaAlcanceCompacto(termino, citaNorm, [texto], fuente.texto))))) continue;
                return obligacion ? 'obligatorio' : 'desconocido';
            }
        }
    }
    return null;
}

function soloRespaldoNegadoCompacto(clausulas, termino) {
    return clausulas.length > 0
        && clausulas.every(c => esNegacionInglesaCompacta(c, termino) || esNegacionDirectaDelRequisito(c, termino));
}

const MARCO_NIVEL_ES = /^(?:buscamos|se busca|(?:el|este) (?:puesto|rol|cargo) es|(?:la|esta) vacante es) (?:(?:para|de) )?(?:un[ao]? )?/;
const MARCO_NIVEL_EN = /^(?:(?:the|this) (?:position|role|job) is(?: for)?|we (?:seek|are looking for)) (?:an? )?/;
const NIVEL_COMPATIBLE = /^(?:exclusivamente )?(?:(?:nivel|at(?: the)?|perfil|desarrollador\w*|ingenier\w*) )?(?:junior|jr|trainee)(?: (?:level|developer|desarrollador\w*|engineer|role|position))?(?: (?:y )?(?:no|not|o|or) (?:es )?(?:senior|sr|lead))?$/;
const NIVEL_PROPIO_NEGADO = /^(?:no (?:buscamos|se buscan?|se requiere|se consideran?)|we (?:do not|don t) (?:seek|require)) (?:un[ao]? |an? )?(?:(?:perfiles?|candidatos?|desarrollador\w*|developers?) )?(?:senior|sr|lead)(?: para (?:esta|la) vacante)?$/;
const MARCO_HIPOTETICO_POLITICA = /^(?:si|if|en caso de|in case|hipotesis|hypothetical)\b/;
const ENCABEZADO_DE_TERCEROS = /\b(?:ejemplos?|examples?|clientes?|clients?|proveedores?|vendors?|para el equipo|for the team)\b/;
const ALTERNATIVA_DECLARADA = /^(?:como alternativa(?: a (java))? se (?:acepta|admite)|(?:as an alternative(?: to (java))?|alternatively) we accept) (.+)$/;
const ROTULO_REQUISITOS_POLITICA = /^\s*(?:requisitos?( obligatorios)?|requirements)\s*:\s*/i;
const ETIQUETA_ITEM_POLITICA = /<\/?li\b[^>]*>/gi;
const LIMITE_TRAMO_POLITICA = new RegExp(String.raw`((?:[\r\n;•]|${ETIQUETA_ITEM_POLITICA.source}|<(?:ul|ol)\b[^>]*>)+|(?<!^[\t\p{Zs}]*\d+\.)(?<=[.!?])\s+)`, 'imu');
const FINALIDAD_POLITICA_JAVA = new RegExp(
    `(?:${PREDICADO_OBLIGATORIO_COMPACTO}|${MARCA_NO_OBLIGATORIA_COMPACTA.source}) (?:para|for) (.+)$`, 'i'
);

function sinRotuloDeRequisitos(texto) {
    return texto.replace(ROTULO_REQUISITOS_POLITICA, '').trim();
}

function clausulasConRotuloJava(texto) {
    let rotuloJava = false;
    let listaConVinetas = false;
    let itemHtml = false;
    return fragmentosConUbicacion(texto, LIMITE_TRAMO_POLITICA).map(clausula => {
        const { separador = '' } = clausula;
        const etiquetaItem = separador.match(ETIQUETA_ITEM_POLITICA)?.at(-1);
        if (etiquetaItem) itemHtml = !etiquetaItem.startsWith('</');
        const literal = clausula.texto.trim();
        const encabezado = literal.replace(/^#{1,6}\s+/, '');
        const encabezadoNormalizado = normalizarIdentidadTecnica(encabezado);
        if (encabezado !== literal || /^[^:]+:/.test(literal) || literal.includes('[cita]')
            || reglasExclusion.esEncabezadoDeListaRequisitos(encabezadoNormalizado) || MARCO_HIPOTETICO_POLITICA.test(encabezadoNormalizado)) {
            rotuloJava = !literal.includes('[cita]') && Boolean(encabezado.match(ROTULO_REQUISITOS_POLITICA)?.[1]);
            listaConVinetas = false;
        } else if (literal && rotuloJava) {
            const vineta = itemHtml || separador.endsWith('•') || reglasExclusion.empiezaConVinetaJava(clausula.texto);
            const hereda = /[\r\n•<]/.test(separador) && (vineta || !listaConVinetas);
            // Una línea sin marca no une dos listas; sólo la primera entrada directa puede ir sin viñeta.
            rotuloJava = hereda && vineta;
            listaConVinetas = rotuloJava;
            return { ...clausula, rotuloJava: hereda };
        }
        return { ...clausula, rotuloJava };
    });
}

function textoParaDetectorJava({ rotuloJava, texto }, segmento = texto) {
    // Conservo la cita por separado: el detector recibe el rótulo de la sección, no evidencia inventada.
    return rotuloJava ? `Requisitos obligatorios:\n${segmento}` : segmento;
}

function prepararAmbitoDePoliticaCompacta(fuentes, perfil) {
    const secciones = fuentes.map(fuente => {
        const texto = marcarTextoCitado(fuente.texto, { conservarFinDeCitaAutonoma: true })
            .replace(/<\/?(?:p|div|br|h[1-6])\b[^>]*>/gi, etiqueta => /^<h/i.test(etiqueta) ? '\n## ' : '\n');
        const tramos = tramosDeObligacionCompacta(clausulasConRotuloJava(texto),
            nombre => ENCABEZADO_DE_TERCEROS.test(nombre) || MARCO_HIPOTETICO_POLITICA.test(nombre))
            .map(tramo => {
                const literal = tramo.texto.trim().replace(/^#{1,6}\s+/, '');
                const texto = sinRotuloDeRequisitos(literal);
                return { ...tramo, fuente, literal, texto, clausula: normalizarIdentidadTecnica(texto) };
            }).filter(({ texto, clausula }) => clausula && !texto.includes('[cita]') && !texto.endsWith('?')
                && !MARCO_HIPOTETICO_POLITICA.test(clausula) && !/\b(?:para el equipo|for the team)\b/.test(clausula));
        return { texto, tramos };
    });
    const propios = secciones.flatMap(({ tramos }) => tramos);
    const anclasJava = new Set(propios.filter(({ texto, clausula }) => {
        const [, impersonal, pospuesto] = clausula.match(MARCO_REQUISITO_PROPIO_COMPACTO) ?? [];
        return identidadCapacidadTecnicaSimple(impersonal ?? pospuesto ?? '', true) === 'java'
            && reglasExclusion.detectarJavaExcluyente({ descripcion: texto }).detectado;
    }));
    const anclasPoliticaJava = new Set([...anclasJava, ...propios.filter(tramo =>
        tramo.rotuloJava && identidadJavaDePolitica({ descripcion: textoParaDetectorJava(tramo) }, 'java') === 'java')]);
    const otraObligacion = propios.some(tramo => !anclasPoliticaJava.has(tramo)
        && (tramo.rotuloJava || PATRON_OBLIGATORIO_CLAUSULA.test(tramo.texto)));
    let alternativaJavaAcreditada = false;
    for (const { texto, tramos } of secciones) {
        for (const [i, { clausula, inicio }] of tramos.entries()) {
            const [, destinoEs, destinoEn, opcion] = clausula.match(ALTERNATIVA_DECLARADA) ?? [];
            if (!opcion || capacidadSimpleEnRama(opcion) !== opcion || !reglasExclusion.esTecnologiaAjenaAJava(opcion)
                || !acreditaRamaEnPerfil(opcion, perfil)) continue;
            const anterior = tramos[i - 1];
            // Un tramo omitido por cita o alcance ajeno no vuelve adyacentes dos cláusulas.
            const enlacePropio = texto.slice(anterior?.fin ?? 0, inicio).replace(ETIQUETA_ITEM_POLITICA, '\n').split(LIMITE_CLAUSULA_OFERTA)
                .every(entre => !sinRotuloDeRequisitos(entre) || (entre.trimEnd().endsWith(':')
                    && ENCABEZADO_PROPIO_COMPACTO.test(normalizarIdentidadTecnica(entre))));
            const vinculadaAlTramo = enlacePropio && anclasPoliticaJava.has(anterior);
            if (!vinculadaAlTramo && !destinoEs && !destinoEn && (!enlacePropio || anterior || otraObligacion)) continue;
            alternativaJavaAcreditada = true;
            const ancla = vinculadaAlTramo ? anterior : anclasPoliticaJava.size === 1 ? [...anclasPoliticaJava][0] : null;
            if (!ancla) {
                // Sin vínculo único, ninguna de las posibles anclas basta como evidencia de política.
                for (const posible of anclasPoliticaJava) posible.alternativaJavaAcreditada = true;
                continue;
            }
            ancla.alternativaJavaAcreditada = true;
            // Una lista rotulada no es una obligación simple intercambiable en su totalidad.
            if (!anclasJava.has(ancla)) continue;
            // No propago la alternativa a otra aparición literal que podría ser una obligación independiente.
            const candidatas = ancla.fuente.tramos.filter(tramo => sinRotuloDeRequisitos(tramo.texto) === ancla.texto);
            if (candidatas.length === 1) candidatas[0].ramasAcreditadas = ['java', opcion];
        }
    }
    return { propios, alternativaJavaAcreditada };
}

function contradicePoliticaCompacta({ propios, alternativaJavaAcreditada }, termino, detectar) {
    if (termino === 'java' && alternativaJavaAcreditada) return true;
    return propios.some(({ texto, clausula }) => {
        if (detectar === reglasExclusion.detectarSeniorityExcluyente) {
            const marco = clausula.match(MARCO_NIVEL_ES) ?? clausula.match(MARCO_NIVEL_EN);
            return (marco && NIVEL_COMPATIBLE.test(clausula.slice(marco[0].length)))
                || (coincideTermino(clausula, termino) && NIVEL_PROPIO_NEGADO.test(clausula));
        }
        if (!coincideTermino(clausula, termino)) return false;
        if (niegaObligacionDePolitica(texto, termino)) return true;
        const finalidad = texto.match(INICIO_FINALIDAD_DE_OBLIGACION);
        const predicado = finalidad ? texto.slice(0, finalidad.index + finalidad[1].length) : texto;
        return [...gruposDeObligacionCompartida(predicado), ramasDeCitaCompacta(predicado)]
            .some(ramas => ramas.includes(termino) && ramas.some(reglasExclusion.esTecnologiaAjenaAJava));
    });
}

function tareaDePoliticaJava(segmento) {
    const tarea = normalizarIdentidadTecnica(segmento).match(FINALIDAD_POLITICA_JAVA)?.[1];
    return tarea && !DESTINATARIO_PROPIO_COMPACTO.test(tarea) ? tarea.replace(/^(?:el|la|los|las) /, '') : null;
}

function niegaObligacionDePolitica(texto, termino, tarea) {
    return extraerSegmentosRequisito(texto, termino).some(segmento => {
        if (!MARCA_NO_OBLIGATORIA_COMPACTA.test(segmento) && !esNegacionInglesaCompacta(segmento, termino)) return false;
        const tareaNegada = tarea && tareaDePoliticaJava(segmento);
        return !tareaNegada || tareaNegada === tarea;
    });
}

function identidadJavaDePolitica(oferta, termino) {
    const deteccion = reglasExclusion.detectarJavaExcluyente(oferta);
    const identidad = normalizarIdentidadTecnica(deteccion.patron);
    return deteccion.detectado && (coincideTermino(termino, identidad) || coincideTermino(identidad, termino)) ? identidad : null;
}

function respaldaPoliticaJavaEnCita(fuentes, { propios }, cita, termino, ambitoAjeno) {
    let respaldada = false;
    for (const fuente of fuentes) {
        const ocurrencias = ubicarCitaLiteral(fuente.texto, cita);
        if (!ocurrencias.length) continue;
        if (!reglasExclusion.detectarJavaExcluyente({ descripcion: fuente.texto }).detectado) return false;
        const candidatos = new Map();
        for (const tramo of propios) {
            if (tramo.fuente !== fuente || !coincideTermino(tramo.clausula, termino)) continue;
            if (!candidatos.has(tramo.literal)) candidatos.set(tramo.literal, []);
            candidatos.get(tramo.literal).push(tramo);
        }
        const respaldos = [...candidatos].flatMap(([literal, tramos]) => {
            const respaldosDelLiteral = tramos.map(tramo => {
                if (!reglasExclusion.detectarJavaExcluyente({ descripcion: textoParaDetectorJava(tramo) }).detectado) return null;
                for (const segmento of extraerSegmentosRequisito(tramo.texto, termino)) {
                    const identidad = identidadJavaDePolitica({ descripcion: textoParaDetectorJava(tramo, segmento) }, termino);
                    if (!identidad) continue;
                    if (identidad === 'java' && tramo.alternativaJavaAcreditada) return false;
                    const tarea = tareaDePoliticaJava(segmento);
                    return !propios.some(({ texto, clausula }) => coincideTermino(clausula, identidad)
                        && niegaObligacionDePolitica(texto, identidad, tarea));
                }
                return null;
            });
            if (respaldosDelLiteral.every(respaldo => respaldo === null)) return [];
            const apariciones = ubicarCitaLiteral(fuente.texto, literal);
            // Una copia en otro ámbito, o una de las copias contradicha, no identifica una obligación decisiva.
            const valida = apariciones.length === tramos.length && respaldosDelLiteral.every(respaldo => respaldo === true);
            return apariciones.map(aparicion => ({ ...aparicion, valida }));
        });
        for (const ocurrencia of ocurrencias) {
            const citados = respaldos.filter(respaldo => citaIntersecaTermino(fuente.texto, respaldo, ocurrencia, termino));
            if (!citados.length || citados.some(({ valida }) => !valida) || fuente.clausulas.some(clausula =>
                ambitoAjeno.test(clausula.texto) && citaIntersecaTermino(fuente.texto, clausula, ocurrencia, termino))) return false;
            respaldada = true;
        }
    }
    return respaldada;
}

function evidenciaPoliticaCompacta(item, fuentesUbicadas, fuentes, ambitoPolitica) {
    const { requisito, evidencia_oferta: cita } = item;
    const termino = normalizarIdentidadTecnica(requisito);
    const avisoCompleto = { ...fuentes.oferta, descripcion: fuentes.aviso.filter(Boolean).join('\n') };
    const modalidad = resolverModalidadOferta(avisoCompleto);
    const fueraDeZona = sede => estaEnZonasPreferidas(sede, fuentes.zonas, { exigirUbicacionConocida: true }) === false;
    const asistencias = fuentesUbicadas.flatMap(({ texto }) => extraerAsistenciasEnSede(texto));
    const sedeTextualCorroborada = asistencias.some(asistencia => asistencia.cita === cita && asistencia.modalidad === modalidad.metadatos
        && corroboraSedeTextual(asistencia.sede, fuentes.ubicacion)
        && coincideTermino(normalizarIdentidadTecnica(asistencia.sede), termino));
    if ((cita === fuentes.ubicacion || sedeTextualCorroborada) && !modalidad.conflicto
        && !detectarSedeContradictoria(fuentes.ubicacion, asistencias)
        && ['presencial', 'hibrido'].includes(modalidad.modalidad)
        && asistencias.every(({ sede, modalidad: tipo }) => tipo === modalidad.modalidad && fueraDeZona(sede))
        && fueraDeZona(fuentes.ubicacion)) {
        return { evidencia: `Zonas preferidas: ${fuentes.zonas.join(', ')}`, geografica: true };
    }
    // El complemento puede describir a un mentor/equipo, no el nivel del puesto.
    const tituloCargo = fuentes.titulo?.split(/\s+(?:con|junto a|bajo|(?:working |collaborating )?with|under|supported by|mentored by|reporting to)\b/i, 1)[0];
    const detectores = [
        [reglasExclusion.detectarSeniorityExcluyente, /\b(?:senior|sr|lead|lider)\b/, 'Política: nivel Senior/SR/Lead exigido.', tituloCargo],
        [reglasExclusion.detectarInglesExcluyente, /\b(?:ingles|english)\b/, 'Política: inglés exigido.'],
    ];
    const ambitoAjeno = /\b(?:for (?:the )?other (?:positions?|roles?|jobs?)|para (?:l[oa]s )?otr[oa]s? (?:puestos?|roles?|vacantes?|posiciones?))\b/i;
    const citaTitulo = cita === fuentes.titulo && ubicarCitaLiteral(cita, requisito).length > 0
        && !ambitoAjeno.test(cita) && !/\b(?:other teams?|otr[oa]s? equipos?)\b/i.test(cita);
    if (/\b(?:java|spring|j2ee|jee|jakarta|hibernate)\b/.test(termino)) {
        const identidadTitulo = citaTitulo && identidadJavaDePolitica({ titulo: fuentes.titulo }, termino);
        const respaldoJava = cita === fuentes.titulo
            ? identidadTitulo && !contradicePoliticaCompacta(ambitoPolitica, identidadTitulo, reglasExclusion.detectarJavaExcluyente)
            : respaldaPoliticaJavaEnCita(fuentesUbicadas, ambitoPolitica, cita, termino, ambitoAjeno);
        if (respaldoJava) return { evidencia: 'Política: Java principal u obligatorio.' };
    }
    for (const [detectar, patron, politica, tramoTitulo] of detectores) {
        if (!patron.test(termino)) continue;
        if (detectar !== reglasExclusion.detectarInglesExcluyente
            && contradicePoliticaCompacta(ambitoPolitica, termino, detectar)) continue;
        if (citaTitulo && tramoTitulo && ubicarCitaLiteral(tramoTitulo, requisito).length > 0) {
            const deteccion = detectar({ titulo: tramoTitulo });
            const detectado = normalizarIdentidadTecnica(deteccion.patron);
            if (deteccion.detectado && (coincideTermino(termino, detectado) || coincideTermino(detectado, termino))) {
                return { evidencia: politica };
            }
        }
        for (const fuente of fuentesUbicadas) {
            // El ámbito completo y la cláusula citada deben respaldar el mismo requisito.
            if (!detectar({ descripcion: fuente.texto }).detectado) continue;
            const tramos = clausulasDeCitaCompacta([fuente], cita, termino);
            if (tramos.some(texto => !ambitoAjeno.test(texto) && detectar({ descripcion: texto }).detectado
                && extraerSegmentosRequisito(texto, termino).some(segmento => detectar({ descripcion: segmento }).detectado))) return { evidencia: politica };
        }
    }
    if (modalidad.conflicto || modalidad.modalidad !== 'remoto' || asistencias.length) return null;
    // Las preferencias de zona no prueban residencia.
    const residencia = residenciaPropiaEnArgentina(fuentes.candidato.perfil_profesional);
    if (!residencia) return null;
    const restriccion = detectarRestriccionRemotaIncompatible({
        modalidad: 'remoto', descripcion: fuentes.aviso.join('\n'),
        datos_crudos: { candidate_required_location: fuentes.residencia },
    });
    if (!restriccion.detectado) return null;
    const textoRestriccion = normalizarIdentidadTecnica(restriccion.evidencia);
    const respalda = cita === fuentes.residencia
        ? restriccion.evidencia === `candidate_required_location: ${fuentes.residencia}`
        : clausulasDeCitaCompacta(fuentesUbicadas, cita, termino).some(texto =>
            detectarRestriccionRemotaIncompatible({ modalidad: 'remoto', descripcion: texto }).detectado
            && coincideTermino(normalizarIdentidadTecnica(texto), textoRestriccion)
            && coincideTermino(textoRestriccion, termino));
    return respalda ? { evidencia: residencia, geografica: true } : null;
}

function revalidarDecisionCacheada(resultado, oferta, preferencias) {
    const { match: m, porcentaje: p, razon, explicacion, respaldo_geografico } = resultado;
    if (!explicacion || typeof explicacion !== 'object' || Array.isArray(explicacion)) return null;
    const grupos = ['cumplidos', 'exclusiones', 'no_cumplidos'];
    if (grupos.some(grupo => Object.hasOwn(explicacion, grupo) && !Array.isArray(explicacion[grupo]))) return null;
    const decisivos = grupos.flatMap(grupo => (explicacion[grupo] || []).map(item => ({ grupo, item })));
    if (decisivos.length !== 1 || !decisivos[0].item || esVetoLocalCacheado(resultado)) return null;
    const { grupo, item: { requisito: r, evidencia_oferta: o, evidencia_perfil: evidencia, tipo, explicacion: motivo } } = decisivos[0];
    if (motivo !== razon) return null;

    const fuentes = fijarFuentesContrato(oferta, preferencias);
    const perfil = obtenerPerfilAcreditado(preferencias);
    const textoOferta = construirTextoOfertaAnalizable(oferta);
    // La v34 guarda la cita, no el nombre del campo. Exijo que un origen permitido reproduzca el mismo resultado.
    const campos = m ? ['stack_tecnologico', 'nivel_real_seniority', 'anios_experiencia_reales', 'perfil_profesional']
        : ['conocimientos_ausentes', 'tecnologias_detalle', 'anios_experiencia_reales', ...CAMPOS_NEGATIVOS_TEXTUALES];
    const citas = campos.map(campo => [campo, evidencia]);
    if (!m) citas.push(null);
    for (const c of citas) {
        const veredicto = validarVeredictoCompacto({ m, p, r, o, c }, fuentes);
        if (!veredicto) continue;
        const validado = adaptarRespuestaCompacta(veredicto, textoOferta, perfil, fuentes, []);
        const respaldo = validado.explicacion[grupo][0];
        if (validado.match === m && validado.razon === razon && respaldo?.tipo === tipo && respaldo?.evidencia_perfil === evidencia
            && Boolean(validado.respaldo_geografico) === Boolean(respaldo_geografico)) return validado;
    }
    return null;
}

function adaptarRespuestaCompacta(respuesta, { cuerpo }, perfilAcreditado, fuentes, conflictos, diagnosticoLectura = null) {
    const explicacion = { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
    const invalida = diagnostico => ({
        ...resultadoFalloInconsistente(null,
            'DeepSeek devolvió una evaluación sin estructura o respaldo válido.', explicacion),
        diagnostico_contrato: diagnostico,
    });
    if (!respuesta) {
        return invalida(diagnosticoLectura || {
            fase: FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO,
            categoria: CATEGORIAS_RECHAZO_CONTRATO.FORMA,
            regla: REGLAS_RECHAZO_CONTRATO.JSON_INVALIDO,
        });
    }
    if (respuesta.falta) {
        const motivo = respuesta.falta === 'perfil'
            ? 'Faltan datos del perfil para confirmar los requisitos de la oferta.'
            : 'Aviso insuficiente para confirmar los requisitos de la oferta.';
        explicacion.por_confirmar.push({
            requisito: respuesta.falta === 'perfil' ? 'Información suficiente del perfil' : 'Información suficiente de la oferta',
            tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '', explicacion: motivo,
        });
        explicacion.por_confirmar.push(...conflictos);
        return { match: null, pendiente: true,
            ...(respuesta.falta === 'perfil' ? { perfil_por_confirmar: true } : { aviso_insuficiente: true }), porcentaje: null, razon: motivo,
            error: false, firma_criterios_evaluacion: null, explicacion, desglose_disponible: true };
    }

    const { match, porcentaje, requisito, oferta: citaOferta, perfil } = respuesta;
    const evidenciaPerfil = perfil?.[1] || '';
    const termino = normalizarIdentidadTecnica(requisito);
    const citaNorm = normalizarIdentidadTecnica(citaOferta);
    const fuentesUbicadas = prepararFuentesCompactas(fuentes);
    const clausulas = clausulasDeCitaCompacta(fuentesUbicadas, citaOferta, termino);
    if (!termino) {
        return invalida({
            fase: FASES_RECHAZO_CONTRATO.VALIDACION_EVIDENCIA,
            categoria: CATEGORIAS_RECHAZO_CONTRATO.MOTIVO,
            regla: REGLAS_RECHAZO_CONTRATO.MOTIVO_VACIO_NORMALIZADO,
        });
    }
    const ambitoPolitica = prepararAmbitoDePoliticaCompacta(fuentesUbicadas, perfilAcreditado);
    const ausencia = buscarAusenciaAcreditada({ requisito }, perfilAcreditado.ausencias);
    const obligacionExpresa = clausulas.some(c => PATRON_OBLIGATORIO_CLAUSULA.test(c)
        || reglasExclusion.extraerRamasObligatorias(normalizarIdentidadTecnica(c), undefined, true).length > 0);
    const item = { requisito, tipo: obligacionExpresa ? 'obligatorio' : 'desconocido',
        evidencia_oferta: citaOferta, evidencia_perfil: evidenciaPerfil, explicacion: '' };
    const evidenciaPolitica = !perfil && evidenciaPoliticaCompacta(item, fuentesUbicadas, fuentes, ambitoPolitica);
    if (evidenciaPolitica) {
        const razon = `Política obligatoria: «${requisito}».`;
        explicacion.exclusiones.push({ ...item, tipo: 'obligatorio', evidencia_perfil: evidenciaPolitica.evidencia, explicacion: razon });
        return { match, porcentaje, razon, explicacion, desglose_disponible: true,
            ...(evidenciaPolitica.geografica ? { respaldo_geografico: true } : {}) };
    }
    if (!clausulas.length) {
        return invalida({
            fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
            categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
            regla: REGLAS_RECHAZO_CONTRATO.CLAUSULA_NO_UBICADA,
        });
    }
    if (match) {
        const ramasMotivo = descomponerDisyuncion(requisito);
        const prosa = perfil[0] === 'perfil_profesional';
        const respaldaProsa = prosa && acreditaProsaPositivaCompacta(requisito, citaOferta, evidenciaPerfil,
            fuentes.candidato.perfil_profesional, perfilAcreditado, clausulas);
        const alternativaEnProsa = ramasMotivo.length > 1 && respaldaProsa;
        const ramaStack = perfil[0] === 'stack_tecnologico' ? normalizarIdentidadTecnica(evidenciaPerfil) : '';
        if ((ausencia && !alternativaEnProsa && !(citaAcreditaAlternativaCompacta(ramasMotivo, citaOferta, ramaStack)
                && acreditaRamaEnPerfil(ramaStack, perfilAcreditado)))
            || soloRespaldoNegadoCompacto(clausulas, termino)) {
            return invalida({
                fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                regla: REGLAS_RECHAZO_CONTRATO.APROBACION_CONTRADICE_PERFIL_O_AVISO,
            });
        }
        if (perfil[0] === 'anios_experiencia_reales' && faltaRespaldoDeExperienciaCompacta(clausulas, perfilAcreditado, fuentes.candidato)) {
            return invalida({
                fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                regla: REGLAS_RECHAZO_CONTRATO.APROBACION_EXPERIENCIA_ESPECIFICA,
            });
        }
        if (hayObligacionIncompatibleCompacta(fuentesUbicadas, perfilAcreditado)) {
            return invalida({
                fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                regla: REGLAS_RECHAZO_CONTRATO.APROBACION_OBLIGACION_INCOMPATIBLE,
            });
        }
        if (prosa && !respaldaProsa) {
            return invalida({
                fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                regla: REGLAS_RECHAZO_CONTRATO.APROBACION_PROSA_SIN_RESPALDO,
            });
        }
    } else if (perfil) {
        const campo = perfil[0];
        const camposTextuales = CAMPOS_NEGATIVOS_TEXTUALES.includes(campo) ? [campo] : [];
        const ausenciaCitada = ['conocimientos_ausentes', 'tecnologias_detalle'].includes(campo)
            ? buscarAusenciaCitadaCompacta(requisito, evidenciaPerfil, perfilAcreditado) : null;
        item.tipo = respaldoDeRechazoCompacto(fuentesUbicadas, item, ausenciaCitada, perfilAcreditado,
            fuentes.candidato, camposTextuales, campo === 'perfil_profesional');
        if (!item.tipo) {
            return invalida({
                fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                regla: REGLAS_RECHAZO_CONTRATO.RECHAZO_PERFIL_SIN_RESPALDO,
            });
        }
    } else if (ausencia || obligacionExpresa || acreditaRequisitoEnPerfil(requisito, perfilAcreditado)
        || !respaldaAlcanceCompacto(termino, citaNorm, clausulasDeCitaCompacta(fuentesUbicadas.slice(0, 1), citaOferta, termino), cuerpo)
        || !respaldoDeRechazoCompacto(fuentesUbicadas.slice(0, 1), item, null, perfilAcreditado, fuentes.candidato, [], false)) {
        return invalida({
            fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
            categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
            regla: REGLAS_RECHAZO_CONTRATO.ALCANCE_O_POLITICA_SIN_RESPALDO,
        });
    }
    const razon = `${match ? 'Compatibilidad' : perfil ? 'Incompatibilidad' : 'Alcance del rol'}: «${requisito}».`;
    item.explicacion = razon;
    const grupo = match ? explicacion.cumplidos : perfil && item.tipo === 'obligatorio' ? explicacion.exclusiones : explicacion.no_cumplidos;
    grupo.push(item);
    return { match, porcentaje, razon, explicacion, desglose_disponible: true };
}

/**
 * Evalúa una oferta individual con DeepSeek y valida su evidencia.
 */
async function evaluarOferta(oferta, instrucciones, modelo, preferencias, opciones = {}) {
    let metadatos = {};
    let telemetriaConsulta = null;
    let consultoProveedor = false;
    const correlacionOferta = randomBytes(8).toString('hex');
    const registrarFallo = (codigo, diagnosticoContrato = null) => {
        console.error('[Evaluación] Fallo técnico de IA', {
            ...(!diagnosticoContrato && Number.isSafeInteger(oferta.id) && oferta.id > 0 ? { oferta_id: oferta.id } : {}),
            ...metadatos,
            codigo,
            ...(diagnosticoContrato ? {
                version_contrato: VERSION_CONTRATO_EVALUACION,
                correlacion_id: correlacionOferta,
                ...(opciones.correlacionLote ? { correlacion_lote: opciones.correlacionLote } : {}),
                fase_rechazo: diagnosticoContrato.fase,
                categoria_rechazo: diagnosticoContrato.categoria,
                regla_rechazo: diagnosticoContrato.regla,
            } : {}),
        });
    };

    try {
        let preferenciasFinal = preferencias;
        if (!preferenciasFinal) {
            preferenciasFinal = await modeloPreferencia.obtenerPreferencias();
        }
        preferenciasFinal = preferenciasFinal || {};
        const identidad = construirIdentidadEvaluacion(oferta, preferenciasFinal, { instrucciones, modelo });
        const instruccionesFinal = identidad.criterios.mensaje_sistema;
        const modeloFinal = identidad.criterios.modelo;
        const firma = identidad.firma_criterios_evaluacion;
        const { conflictos } = identidad;

        async function guardarResultado(resultado) {
            const firmado = normalizarResultadoEvaluacion(resultado, firma, conflictos, {
                oferta,
                preferencias: preferenciasFinal,
            });
            if (firmado.error || firmado.invalido || firmado.inconsistente || firmado.match !== resultado.match) {
                const diagnosticoNormalizacion = {
                    fase: FASES_RECHAZO_CONTRATO.NORMALIZACION_FINAL,
                    categoria: CATEGORIAS_RECHAZO_CONTRATO.NORMALIZACION_COHERENCIA,
                    regla: (firmado.error || firmado.invalido || firmado.inconsistente)
                        ? REGLAS_RECHAZO_CONTRATO.NORMALIZACION_INCONSISTENTE
                        : REGLAS_RECHAZO_CONTRATO.VEREDICTO_DIVERGENTE,
                };
                registrarFallo('RESPUESTA_INVALIDA', diagnosticoNormalizacion);
                const invalido = firmado.error ? firmado : resultadoFalloInconsistente(null,
                    'DeepSeek devolvió una evaluación sin estructura o respaldo válido.', null);
                return {
                    ...invalido,
                    match: null,
                    codigo_error: 'RESPUESTA_INVALIDA',
                    diagnostico_contrato: {
                        version_contrato: VERSION_CONTRATO_EVALUACION,
                        correlacion_id: correlacionOferta,
                        ...diagnosticoNormalizacion,
                    },
                    firma_criterios_evaluacion: null,
                };
            }
            const confirmar = async () => {
                if (!firmado.firma_criterios_evaluacion) return;
                try {
                    await evaluacionCache.guardarCache(identidad.hash_oferta, firma, modeloFinal, firmado);
                } catch (errorCache) {
                    console.warn('[Evaluación] No se pudo guardar caché:', errorCache.message);
                }
            };
            // La consulta individual no persiste. Sólo el escritor del lote puede confirmar la caché.
            if (opciones.diferirCache) opciones.guardarCache = confirmar;
            return firmado;
        }

        // Los requisitos de la fuente son material evaluable aun sin descripción.
        if (!oferta.descripcion?.trim() && !extraerRequisitosAdicionales(oferta)) {
            opciones.alRegistrarEventoOferta?.({ via: 'sin_descripcion' });
            return {
                match: null,
                pendiente: true,
                aviso_insuficiente: true,
                porcentaje: null,
                error: false,
                razon: 'Sin evaluar: falta la descripción de la oferta.',
                firma_criterios_evaluacion: null,
                explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: conflictos },
                desglose_disponible: conflictos.length > 0,
            };
        }

        // ── Paso 2: Caché por identidad canónica ──
        if (!opciones.forzar) {
            try {
                const cacheado = await evaluacionCache.buscarCache(identidad.hash_oferta, firma, modeloFinal);
                const cacheCompatible = cacheado
                    && typeof cacheado === 'object'
                    && !cacheado.error
                    && !cacheado.invalido
                    && !cacheado.inconsistente
                    && cacheado.pendiente !== true
                    && cacheado.aviso_insuficiente !== true
                    && cacheado.perfil_por_confirmar !== true
                    && typeof cacheado.match === 'boolean'
                    && Number.isInteger(cacheado.porcentaje)
                    && cacheado.porcentaje >= 0
                    && cacheado.porcentaje <= 100
                    && cacheado.firma_criterios_evaluacion === firma;
                if (cacheCompatible) {
                    const validado = revalidarDecisionCacheada(cacheado, oferta, preferenciasFinal);
                    const normalizado = validado && normalizarResultadoEvaluacion({ ...validado,
                        prioridad_ia: validado.match ? detectarPrioridadIa(oferta) : null,
                    }, firma, conflictos, { oferta, preferencias: preferenciasFinal });
                    if (normalizado && !normalizado.error && !normalizado.invalido && !normalizado.inconsistente
                        && normalizado.match === cacheado.match && normalizado.pendiente !== true && normalizado.aviso_insuficiente !== true) {
                        opciones.alRegistrarEventoOferta?.({ via: 'cache_hit' });
                        return normalizado;
                    }
                    console.warn('[Evaluación] Entrada de caché descartada por inconsistencia; se consulta a DeepSeek.');
                } else if (cacheado) {
                    console.warn('[Evaluación] Entrada de caché descartada por estructura o firma incompatible; se consulta a DeepSeek.');
                }
            } catch (errorCache) {
                console.warn('[Evaluación] No se pudo leer caché:', errorCache.message);
            }
        }

        // ── Paso 3: Consulta a DeepSeek y parser estricto ──
        consultoProveedor = true;
        const promptEvaluacion = identidad.oferta.mensaje_usuario;
        const fuentes = fijarFuentesContrato(oferta, preferenciasFinal);
        const textoOferta = construirTextoOfertaAnalizable(oferta);
        const perfilAcreditado = obtenerPerfilAcreditado(preferenciasFinal);
        const respuestaTexto = await consultarDeepSeek(
            instruccionesFinal,
            promptEvaluacion,
            modeloFinal,
            {
                alRecibirMetadatos: datos => { metadatos = datos; },
                alRegistrarTelemetria: datos => { telemetriaConsulta = datos; },
                ...(opciones.estaCancelada ? { estaCancelada: opciones.estaCancelada } : {}),
                ...(opciones.signalEspera ? { signalEspera: opciones.signalEspera } : {}),
                ...(opciones.guardiaIa ? { guardiaIa: opciones.guardiaIa, ofertaId: oferta?.id ?? null } : {}),
            }
        );
        if (opciones.estaCancelada?.() || opciones.signalEspera?.aborted) {
            throw Object.assign(new Error('Evaluación cancelada.'), { codigo: 'CANCELADA' });
        }
        opciones.alRegistrarEventoOferta?.({ via: 'deepseek', telemetria: telemetriaConsulta });

        const lectura = diagnosticarContratoCompacto(respuestaTexto, fuentes);
        const respuesta = adaptarRespuestaCompacta(
            lectura.ok ? lectura.valor : null,
            textoOferta,
            perfilAcreditado,
            fuentes,
            conflictos,
            lectura.ok ? null : lectura.diagnostico
        );
        if (respuesta.pendiente) return respuesta;

        if (respuesta.error || respuesta.invalido || respuesta.inconsistente) {
            const diagnosticoContrato = respuesta.diagnostico_contrato || {
                fase: FASES_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.ALCANCE_SEMANTICA,
                regla: REGLAS_RECHAZO_CONTRATO.ALCANCE_O_POLITICA_SIN_RESPALDO,
            };
            registrarFallo('RESPUESTA_INVALIDA', diagnosticoContrato);
            return {
                match: respuesta.match,
                porcentaje: null,
                razon: respuesta.razon || 'No se pudo interpretar la respuesta de DeepSeek: respuesta inválida.',
                error: true,
                invalido: true,
                inconsistente: true,
                codigo_error: 'RESPUESTA_INVALIDA',
                diagnostico_contrato: {
                    version_contrato: VERSION_CONTRATO_EVALUACION,
                    correlacion_id: correlacionOferta,
                    ...diagnosticoContrato,
                },
                firma_criterios_evaluacion: null,
                explicacion: respuesta.explicacion,
                desglose_disponible: false,
            };
        }

        const prioridadIa = respuesta.match ? detectarPrioridadIa(oferta) : null;
        return await guardarResultado({
            match: respuesta.match,
            razon: respuesta.razon,
            porcentaje: respuesta.porcentaje,
            prioridad_ia: prioridadIa,
            explicacion: respuesta.explicacion,
            desglose_disponible: respuesta.desglose_disponible,
            ...(respuesta.respaldo_geografico ? { respaldo_geografico: true } : {}),
        });
    } catch (error) {
        if (consultoProveedor) {
            opciones.alRegistrarEventoOferta?.({ via: 'deepseek', telemetria: telemetriaConsulta });
        }
        // Si la guardia no dejó iniciar el primer HTTP, no hubo fallo de evaluación de esta oferta.
        if (opciones.guardiaIa?.motivoCorte && error?.detenerLote && telemetriaConsulta?.intentos_http === 0
            && ['LIMITE_SOLICITUDES_IA', 'LIMITE_PRESUPUESTO_IA', 'LIMITE_TIEMPO'].includes(error.codigo)) {
            return { cortada_antes_envio: true };
        }
        const codigoRecibido = error?.codigo === 'CANCELADA' ? error.codigo : metadatos.codigo || error?.codigo;
        const codigo = CODIGOS_ERROR_SEGUROS.test(codigoRecibido) ? codigoRecibido : 'ERROR_EVALUACION';
        const mensajes = {
            SALIDA_TRUNCADA: 'DeepSeek terminó la respuesta antes de completarla. No se obtuvo una evaluación nueva válida.',
            SALIDA_INCOMPLETA: 'DeepSeek devolvió una respuesta incompleta. Volvé a intentar.',
            CHOICES_AUSENTES: 'DeepSeek devolvió una respuesta sin opciones. Volvé a intentar.',
            SALIDA_VACIA: 'DeepSeek devolvió una respuesta vacía. Volvé a intentar.',
            JSON_INVALIDO: 'DeepSeek no devolvió un objeto JSON válido. Volvé a intentar.',
            CUOTA_AGOTADA: 'Se agotó la cuota o el saldo de DeepSeek. Revisá tu cuenta antes de reintentar.',
            LIMITE_SOLICITUDES_IA: 'Tope de solicitudes HTTP a DeepSeek alcanzado en la tanda acotada. No se envió la solicitud.',
            LIMITE_TIEMPO: 'Tope de 10 minutos alcanzado en la tanda acotada. No se envió la solicitud.',
            LIMITE_PRESUPUESTO_IA: 'Tope de presupuesto de USD 0,25 alcanzado en la tanda acotada. No se envió la solicitud.',
            LIMITE_TANDA_CERRADA: 'La tanda acotada fue cerrada antes de evaluar esta oferta.',
            LIMITE_TANDA_CONCURRENTE: 'Solicitud concurrente bloqueada durante la tanda acotada.',
            PRESUPUESTO_NO_VERIFICABLE: 'No se pudo verificar el presupuesto antes de enviar a DeepSeek.',
            MODELO_DIVERGENTE: 'DeepSeek respondió con un modelo distinto al validado para la tanda acotada; el resultado fue descartado.',
        };
        const razonError = `Error al evaluar con DeepSeek: ${mensajes[codigo] || `Error técnico (${codigo}). Volvé a intentar.`}`;
        if (codigo !== 'CANCELADA' || !(opciones.estaCancelada?.() || opciones.signalEspera?.aborted)) registrarFallo(codigo);

        return {
            match: null,
            porcentaje: null,
            razon: razonError,
            error: true,
            codigo_error: codigo,
            ...(error?.detenerLote ? { detener_lote: true } : {}),
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
            desglose_disponible: false,
        };
    }
}

/**
 * Evalúa pendientes recientes o el snapshot seleccionado por el controlador.
 */
async function evaluarOfertasPendientes(seleccionadas, informarProgreso, opcionesLote = {}) {
    const guardiaIa = opcionesLote?.guardiaIa || null;
    const idsPermitidos = opcionesLote?.idsPermitidos instanceof Set ? opcionesLote.idsPermitidos : null;
    const soloLecturaPreferencias = Boolean(opcionesLote?.soloLecturaPreferencias);
    const preferenciasFijadas = opcionesLote?.preferenciasFijadas || null;
    const modeloFijado = opcionesLote?.modeloFijado || null;
    const requerirLotePersistido = Boolean(guardiaIa || idsPermitidos);
    const alCambiarEscritura = guardiaIa && opcionesLote.alCambiarEscritura;
    const escribir = alCambiarEscritura ? async operacion => {
        alCambiarEscritura(true);
        try { return await operacion(); } finally { alCambiarEscritura(false); }
    } : operacion => operacion();

    function vencioPlazo() {
        if (!guardiaIa?.tiempoAgotado()) return false;
        guardiaIa.cerrar('tiempo_agotado');
        return true;
    }

    _cancelarEvaluacion = false;
    _workerActivo = true;
    _guardiaActivaLote = guardiaIa;
    _controladorEsperaLote = new AbortController();
    const inicioLoteMs = Date.now();
    const correlacionLote = randomBytes(8).toString('hex');
    const metricasLote = crearMetricasLote(correlacionLote, VERSION_CONTRATO_EVALUACION);
    let loteId = null;
    _loteActivoId = null;
    let errorLote = null;
    let resumen;
    let totalConfirmado = null;
    progresoEvaluacion = {
        activo: true,
        total: 0,
        evaluadas: 0,
        aprobadas: 0,
        rechazadas: 0,
        errores: 0,
        supersedidas: 0,
        porcentaje: 0,
        estado: 'activo',
        mensaje_error: null,
        procesadas: 0,
        pendientes: 0,
        por_confirmar: 0,
        bajo_umbral: 0,
        metricas_lote: clonarMetricasLote(metricasLote),
    };

    let avisosInsuficientes = 0;
    function publicarProgreso() {
        if (!informarProgreso) return;
        const { estado, procesadas, errores, porcentaje, aprobadas, rechazadas, supersedidas } = progresoEvaluacion;
        informarProgreso({
            estado,
            total: totalConfirmado,
            procesadas,
            errores,
            porcentaje,
            ...(requerirLotePersistido ? { loteId } : {
                resultados: { aprobadas, rechazadas, avisosInsuficientes, supersedidas },
            }),
        });
    }

    try {
        publicarProgreso();
        const preferenciasRaw = preferenciasFijadas
            ? preferenciasFijadas
            : soloLecturaPreferencias
                ? await modeloPreferencia.obtenerPreferencias({ soloLectura: true })
                : await modeloPreferencia.obtenerPreferencias();
        const prefs = structuredClone(preferenciasRaw || {});
        const modeloIA = normalizarModeloDeepSeek(prefs.modelo_ia_evaluacion || prefs.modelo_ia || DEEPSEEK_MODELO);
        if (modeloFijado && modeloIA !== modeloFijado) {
            if (guardiaIa && !guardiaIa.cerrada) guardiaIa.cerrar('modelo_divergente');
            throw Object.assign(
                new Error('El modelo de evaluación divergió de la configuración verificada al iniciar la tanda.'),
                { codigo: 'PRESUPUESTO_NO_VERIFICABLE' }
            );
        }

        let pendientes = seleccionadas;
        if (!pendientes) {
            // Un cambio de instrucciones o versión no reactiva históricos `por_confirmar` ni `legado` pendientes,
            // y los fallos técnicos previos no se reencolan indefinidamente en pasadas ordinarias.
            pendientes = (await modeloOferta.obtenerOfertasPendientes()).filter(oferta => {
                if (['fallo_tecnico', 'aviso_insuficiente', 'perfil_por_confirmar'].includes(obtenerUltimoIntentoEvaluacion(oferta))) return false;
                const situacion = obtenerSituacionEvaluacion(oferta);
                if (situacion !== 'por_confirmar' && situacion !== 'legado') return true;
                if (oferta.evaluacion_error_mensaje === REEVALUACION_SOLICITADA) return true;
                return !coincideHashHistoricoOferta(oferta, oferta.explicacion_evaluacion?.hash_oferta, prefs);
            });
        }

        if (idsPermitidos) {
            if (!Array.isArray(pendientes)) {
                throw new Error('idsPermitidos requiere una lista explícita de ofertas insertadas.');
            }
            for (const oferta of pendientes) {
                const idOferta = Number(oferta?.id);
                if (!Number.isSafeInteger(idOferta) || !idsPermitidos.has(idOferta)) {
                    throw new Error(`ID ajeno detectado (${oferta?.id}): la oferta no pertenece a los IDs insertados en esta tanda.`);
                }
            }
        }

        totalConfirmado = pendientes.length;
        metricasLote.no_procesadas = totalConfirmado;
        progresoEvaluacion.total = totalConfirmado;
        progresoEvaluacion.pendientes = totalConfirmado;
        progresoEvaluacion.metricas_lote = clonarMetricasLote(metricasLote);
        publicarProgreso();

        if (vencioPlazo()) return { detalle: [], loteId: null };
        try {
            const lote = await escribir(() => evaluacionLote.crearLote(pendientes.length, modeloIA));
            if (!lote || !Number.isSafeInteger(Number(lote.id))) {
                throw new Error('La creación del lote no devolvió un identificador válido.');
            }
            loteId = lote.id;
            _loteActivoId = loteId;
            if (requerirLotePersistido) publicarProgreso();
        } catch (err) {
            if (requerirLotePersistido) {
                throw Object.assign(
                    new Error(`No se pudo registrar el lote de evaluación en la base de datos: ${err.message}`),
                    { codigo: 'ERROR_REGISTRO_LOTE' }
                );
            }
            console.warn('[Evaluación] No se pudo crear lote en BD, el progreso solo estará en memoria:', err.message);
        }

        resumen = {
            total: pendientes.length,
            aprobadas: 0,
            rechazadas: 0,
            errores: 0,
            supersedidas: 0,
            detalle: [],
            ...(requerirLotePersistido ? { loteId } : {}),
        };

        if (pendientes.length === 0) {
            console.log('[Evaluación] No hay ofertas pendientes para evaluar.');
            return resumen;
        }

        console.log(`[Evaluación] Evaluando ${pendientes.length} ofertas pendientes...`);

        let indiceOferta = 0;
        for (const ofertaPendiente of pendientes) {
            if (_cancelarEvaluacion) {
                console.log('[Evaluación] Cancelada por el usuario.');
                if (guardiaIa && !guardiaIa.cerrada) guardiaIa.cerrar('cancelada');
                break;
            }
            if (vencioPlazo() || guardiaIa?.cerrada) break;

            indiceOferta += 1;
            // La consulta, sus validaciones y el CAS deben observar la misma entrada, aun después de esperar HTTP.
            const oferta = structuredClone(ofertaPendiente);
            console.log(`[Evaluación] Procesando oferta (${correlacionLote}, ${indiceOferta}/${pendientes.length})...`);

            const forzar = Boolean(seleccionadas) || oferta.evaluacion_error_mensaje === REEVALUACION_SOLICITADA;
            let eventoOferta = null;
            const opciones = {
                forzar,
                diferirCache: true,
                correlacionLote,
                estaCancelada: () => Boolean(_cancelarEvaluacion || guardiaIa?.cancelada),
                signalEspera: _controladorEsperaLote?.signal || null,
                alRegistrarEventoOferta: evento => { eventoOferta = evento; },
                ...(guardiaIa ? { guardiaIa } : {}),
            };
            const { descripcion: descripcionEsperada, descripcion_modificada_en: fechaEsperada, datos_crudos: datosCrudos,
                titulo, ubicacion, modalidad } = oferta;
            const nivelEsperado = oferta.plataforma === 'bumeran' ? oferta.nivel_requerido : undefined;
            const requisitos = { requirements: datosCrudos?.requirements, requisitos: datosCrudos?.requisitos };
            const geografia = { titulo, ubicacion, modalidad, residencia: datosCrudos?.candidate_required_location,
                metadatoModalidad: datosCrudos?.normalizacion_modalidad?.metadatos };
            const resultado = await evaluarOferta(oferta, undefined, modeloIA, prefs, opciones);
            if (resultado.cortada_antes_envio) break;
            // La decisión usa estos campos aunque la IA cite otra evidencia. Una fila completa siempre trae datos_crudos.
            if (datosCrudos !== undefined || resultado.respaldo_geografico) requisitos.geografia = geografia;
            const guardiaCampos = requisitos.geografia
                ? [fechaEsperada, nivelEsperado, requisitos]
                : (nivelEsperado !== undefined ? [fechaEsperada, nivelEsperado] : (fechaEsperada !== undefined ? [fechaEsperada] : []));
            const esInconsistente = Boolean(resultado.invalido || resultado.inconsistente);
            const tieneFallo = Boolean(resultado.error || esInconsistente);

            // Acumulo la telemetría real antes de descartes (cancelación/plazo/concurrencia) o escrituras en BD.
            if (eventoOferta?.via === 'deepseek') {
                const tel = eventoOferta.telemetria;
                if (tel && tel.intentos_http > 0) {
                    const correctivos = tel.intento_correctivo_usado ? 1 : 0;
                    const reintentos = Math.max(0, tel.intentos_http - 1 - correctivos);
                    metricasLote.ofertas_consultadas++;
                    metricasLote.consultas_iniciales++;
                    metricasLote.intentos_http += tel.intentos_http;
                    metricasLote.reintentos_http += reintentos;
                    metricasLote.intentos_correctivos += correctivos;
                    for (const causaIntento of tel.fallos_por_intento || []) {
                        incrementarCausa(metricasLote.fallos_por_intento_por_causa, causaIntento);
                    }
                    if (tel.corte_reintento) {
                        incrementarCausa(metricasLote.cortes_reintento_por_causa, tel.corte_reintento);
                    }
                    if (tel.fallo_inicial) {
                        incrementarCausa(metricasLote.fallos_iniciales_por_causa, tel.fallo_inicial);
                    } else if (tieneFallo && resultado.codigo_error) {
                        incrementarCausa(metricasLote.fallos_iniciales_por_causa, resultado.codigo_error);
                    }
                    if (tieneFallo && resultado.codigo_error === 'RESPUESTA_INVALIDA') {
                        incrementarCausa(metricasLote.fallos_por_intento_por_causa, 'RESPUESTA_INVALIDA');
                    }
                    if (tel.uso) {
                        metricasLote.uso_disponible.tokens_entrada += tel.uso.tokens_entrada || 0;
                        metricasLote.uso_disponible.tokens_salida += tel.uso.tokens_salida || 0;
                        metricasLote.uso_disponible.tokens_razonamiento += tel.uso.tokens_razonamiento || 0;
                        metricasLote.uso_disponible.intentos_con_uso += tel.uso.intentos_con_uso || 0;
                        metricasLote.uso_disponible.intentos_sin_uso += tel.uso.intentos_sin_uso || 0;
                    }
                }
            } else if (eventoOferta?.via === 'exclusion_local') {
                metricasLote.excluidas_locales++;
            } else if (eventoOferta?.via === 'cache_hit') {
                metricasLote.cache_hits++;
            }

            const canceladaEnVuelo = Boolean(_cancelarEvaluacion || guardiaIa?.cancelada);
            if (canceladaEnVuelo) {
                console.log('[Evaluación] Cancelada durante la evaluación; descarto resultado sin persistir.');
                break;
            }

            const sinEvaluar = !tieneFallo && !resultado.firma_criterios_evaluacion;
            const situacionAnterior = obtenerSituacionEvaluacion(oferta);
            const eraPorConfirmar = situacionAnterior === 'por_confirmar';
            const veredictoAnterior = forzar && ['aprobada', 'rechazada'].includes(oferta.estado_evaluacion)
                && Boolean(oferta.fecha_evaluacion)
                && (!oferta.evaluacion_error_mensaje || oferta.razon_evaluacion !== oferta.evaluacion_error_mensaje);
            const avisoInsuficiente = !tieneFallo && resultado.aviso_insuficiente === true;
            const perfilPorConfirmar = !tieneFallo && resultado.perfil_por_confirmar === true;
            const diagnostico = avisoInsuficiente || perfilPorConfirmar;
            const conservarAnterior = (tieneFallo && (eraPorConfirmar || veredictoAnterior))
                || (diagnostico && (eraPorConfirmar || (veredictoAnterior
                    && (perfilPorConfirmar || situacionAnterior !== 'legado' || tieneVeredictoFirmadoSinDesglose(oferta)))
                    || (situacionAnterior === 'sin_evaluar' && oferta.explicacion_evaluacion)));
            const estado = (tieneFallo || perfilPorConfirmar) && conservarAnterior ? oferta.estado_evaluacion
                : (tieneFallo || resultado.pendiente ? 'pendiente' : (resultado.match ? 'aprobada' : 'rechazada'));
            const razonIntento = resultado.razon;
            const errorMensaje = perfilPorConfirmar ? PERFIL_POR_CONFIRMAR
                : avisoInsuficiente ? AVISO_INSUFICIENTE : (tieneFallo ? resultado.razon : null);

            let explicacionParaGuardar = (
                resultado.explicacion && (
                    resultado.desglose_disponible ||
                    resultado.explicacion.cumplidos?.length ||
                    resultado.explicacion.no_cumplidos?.length ||
                    resultado.explicacion.exclusiones?.length ||
                    resultado.explicacion.por_confirmar?.length
                )
            ) ? resultado.explicacion : null;

            // Toda nueva decisión binaria válida se marca para proyectarse siempre como Aprobada o Rechazada,
            // independientemente de su porcentaje y sin afectar filas históricas.
            if (!tieneFallo && !sinEvaluar && ['aprobada', 'rechazada'].includes(estado)) {
                explicacionParaGuardar = { ...(explicacionParaGuardar || {}), decision_binaria: true };
            } else if (!tieneFallo && estado === 'pendiente' && explicacionParaGuardar) {
                // La huella de cola debe seguir siendo legible al volver al contrato anterior.
                explicacionParaGuardar = { ...explicacionParaGuardar, hash_oferta: crearHash(construirEntradaOferta(oferta, VERSION_HUELLA_PENDIENTE)) };
            }

            if (vencioPlazo()) break;
            let resActualizacion = null;

            if (!diagnostico && !conservarAnterior && sinEvaluar && (eraPorConfirmar || oferta.evaluacion_error_mensaje)) {
                resActualizacion = oferta;
            } else if (conservarAnterior) {
                resActualizacion = await escribir(() => modeloOferta.registrarErrorEvaluacion(
                    oferta.id,
                    errorMensaje,
                    descripcionEsperada,
                    ...guardiaCampos
                ));
            } else if (tieneFallo || diagnostico) {
                resActualizacion = await escribir(() => modeloOferta.actualizarEvaluacion(
                    oferta.id,
                    'pendiente',
                    razonIntento,
                    null,
                    errorMensaje,
                    null,
                    null,
                    explicacionParaGuardar,
                    descripcionEsperada,
                    ...guardiaCampos
                ));
            } else if (explicacionParaGuardar) {
                resActualizacion = await escribir(() => modeloOferta.actualizarEvaluacion(
                    oferta.id,
                    estado,
                    resultado.razon,
                    resultado.porcentaje,
                    errorMensaje,
                    resultado.prioridad_ia || null,
                    resultado.error ? null : resultado.firma_criterios_evaluacion,
                    explicacionParaGuardar,
                    descripcionEsperada,
                    ...guardiaCampos
                ));
            } else {
                resActualizacion = await escribir(() => modeloOferta.actualizarEvaluacion(
                    oferta.id,
                    estado,
                    resultado.razon,
                    resultado.porcentaje,
                    errorMensaje,
                    resultado.prioridad_ia || null,
                    resultado.error ? null : resultado.firma_criterios_evaluacion,
                    null,
                    descripcionEsperada,
                    ...guardiaCampos
                ));
            }

            if (resActualizacion === null) {
                progresoEvaluacion.procesadas++;
                progresoEvaluacion.supersedidas++;
                metricasLote.ofertas_procesadas++;
                metricasLote.supersedidas++;
                resumen.supersedidas = (resumen.supersedidas || 0) + 1;
                resumen.detalle.push({
                    id: oferta.id,
                    titulo: oferta.titulo,
                    estado: 'supersedida_concurrencia',
                    razon: oferta.plataforma === 'bumeran'
                        ? 'Evaluación descartada porque la oferta fue modificada concurrentemente; no se aplicó a los datos vigentes.'
                        : 'Evaluación descartada porque la oferta fue modificada concurrentemente; se conserva pendiente para el nuevo texto.',
                    error: false,
                    supersedida: true,
                });
            } else {
                if (resActualizacion && opciones.guardarCache && !_cancelarEvaluacion && !guardiaIa?.cerrada && !vencioPlazo()) {
                    await escribir(opciones.guardarCache);
                }

                progresoEvaluacion.procesadas++;
                metricasLote.ofertas_procesadas++;
                let situacionValidada = null;
                if (tieneFallo) {
                    resumen.errores++;
                    progresoEvaluacion.errores++;
                    progresoEvaluacion.mensaje_error = resultado.razon;
                    incrementarCausa(metricasLote.fallos_finales_por_causa, resultado.codigo_error || 'ERROR_EVALUACION');
                    if (resultado.codigo_error === 'RESPUESTA_INVALIDA' && resultado.diagnostico_contrato) {
                        incrementarCausa(metricasLote.rechazos_contrato_por_categoria, resultado.diagnostico_contrato.categoria);
                        incrementarCausa(metricasLote.rechazos_contrato_por_regla, resultado.diagnostico_contrato.regla);
                    }
                    situacionValidada = 'sin_evaluar';
                } else if (avisoInsuficiente) {
                    avisosInsuficientes++;
                    metricasLote.avisos_insuficientes++;
                    situacionValidada = 'sin_evaluar';
                } else if (perfilPorConfirmar) {
                    metricasLote.perfiles_por_confirmar++;
                    situacionValidada = 'sin_evaluar';
                } else if (!sinEvaluar) {
                    progresoEvaluacion.evaluadas++;
                    if (eventoOferta?.via === 'deepseek' && eventoOferta.telemetria?.recuperado) {
                        metricasLote.recuperados++;
                        if (eventoOferta.telemetria.recuperado_correctivo) {
                            metricasLote.recuperados_correctivo++;
                        }
                    }
                    situacionValidada = (estado === 'aprobada' || estado === 'rechazada')
                        ? estado
                        : (resActualizacion ? obtenerSituacionEvaluacion(resActualizacion) : 'sin_evaluar');
                    if (estado === 'aprobada') {
                        resumen.aprobadas++;
                        progresoEvaluacion.aprobadas++;
                        metricasLote.aprobadas++;
                        metricasLote.decisiones_validas++;
                    } else if (estado === 'rechazada') {
                        resumen.rechazadas++;
                        progresoEvaluacion.rechazadas++;
                        metricasLote.rechazadas++;
                        metricasLote.decisiones_validas++;
                    }
                }

                const detalleItem = {
                    id: oferta.id,
                    titulo: oferta.titulo,
                    estado,
                    razon: razonIntento,
                    error: tieneFallo,
                    ...(perfilPorConfirmar ? { ultimo_intento_evaluacion: 'perfil_por_confirmar' } : {}),
                };
                if (guardiaIa || idsPermitidos) {
                    detalleItem.situacion = situacionValidada || (resActualizacion ? obtenerSituacionEvaluacion(resActualizacion) : (tieneFallo ? 'sin_evaluar' : estado));
                    detalleItem.codigo_error = resultado.codigo_error || null;
                    detalleItem.porcentaje_match = diagnostico ? null : resActualizacion?.porcentaje_match ?? null;
                }
                resumen.detalle.push(detalleItem);
            }

            metricasLote.no_procesadas = Math.max(0, progresoEvaluacion.total - progresoEvaluacion.procesadas);
            metricasLote.latencia_total_ms = Math.max(0, Date.now() - inicioLoteMs);
            progresoEvaluacion.metricas_lote = clonarMetricasLote(metricasLote);
            progresoEvaluacion.pendientes = progresoEvaluacion.total - progresoEvaluacion.evaluadas;
            progresoEvaluacion.porcentaje = progresoEvaluacion.total > 0
                ? Math.round((progresoEvaluacion.procesadas / progresoEvaluacion.total) * 100)
                : 0;
            publicarProgreso();

            if (loteId && !vencioPlazo() && (progresoEvaluacion.procesadas % 5 === 0 || progresoEvaluacion.procesadas === progresoEvaluacion.total)) {
                await escribir(() => evaluacionLote.actualizarProgreso(loteId, progresoEvaluacion));
            }

            if (resultado.detener_lote) {
                break;
            }
        }

        console.log(`[Evaluación] Procesamiento finalizado. Aprobadas: ${resumen.aprobadas}, Rechazadas: ${resumen.rechazadas}, Errores: ${resumen.errores}`);
        return resumen;
    } catch (error) {
        errorLote = error;
        metricasLote.no_procesadas = Math.max(0, progresoEvaluacion.total - progresoEvaluacion.procesadas);
        metricasLote.latencia_total_ms = Math.max(0, Date.now() - inicioLoteMs);
        progresoEvaluacion.metricas_lote = clonarMetricasLote(metricasLote);
        progresoEvaluacion.mensaje_error = error.message;
        if (resumen && requerirLotePersistido) {
            error.resumenParcial = {
                ...resumen,
                ...progresoEvaluacion,
                loteId,
                cancelada: Boolean(_cancelarEvaluacion),
                detalle: [...(resumen.detalle || [])],
            };
        }
        throw error;
    } finally {
        progresoEvaluacion.supersedidas = resumen?.supersedidas || 0;
        progresoEvaluacion.estado = errorLote || progresoEvaluacion.errores > 0
            ? 'error' : _cancelarEvaluacion ? 'cancelado' : 'completado';
        let cierreLoteConfirmado = false;
        try {
            if (loteId && !vencioPlazo()) {
                await escribir(() => evaluacionLote.actualizarProgreso(loteId, progresoEvaluacion));
                if (!vencioPlazo()) {
                    cierreLoteConfirmado = Boolean(await escribir(() => evaluacionLote.finalizarLote(loteId, progresoEvaluacion.estado)));
                }
            }
        } catch (errorFinal) {
            progresoEvaluacion.estado = 'error';
            progresoEvaluacion.mensaje_error = errorLote?.message || errorFinal.message;
            if (loteId && !vencioPlazo()) {
                cierreLoteConfirmado = Boolean(await escribir(() => evaluacionLote.finalizarLote(loteId, 'error')).catch(
                    err => console.warn('[Evaluación] No se pudo persistir el error del lote:', err.message)
                ));
            }
            if (!errorLote) errorLote = errorFinal;
        }
        vencioPlazo();
        if (guardiaIa && loteId) progresoEvaluacion.cierreLoteConfirmado = cierreLoteConfirmado;
        metricasLote.no_procesadas = Math.max(0, progresoEvaluacion.total - progresoEvaluacion.procesadas);
        metricasLote.latencia_total_ms = Math.max(0, Date.now() - inicioLoteMs);
        progresoEvaluacion.metricas_lote = clonarMetricasLote(metricasLote);
        progresoEvaluacion.activo = false;
        _workerActivo = false;
        _loteActivoId = null;
        _guardiaActivaLote = null;
        _controladorEsperaLote = null;
        if (resumen) {
            Object.assign(resumen, progresoEvaluacion);
            if (guardiaIa || idsPermitidos) {
                resumen.loteId = loteId;
                resumen.cancelada = Boolean(_cancelarEvaluacion);
            }
        }
        publicarProgreso();
        if (errorLote) {
            if (resumen && requerirLotePersistido && !errorLote.resumenParcial) {
                errorLote.resumenParcial = {
                    ...resumen,
                    loteId,
                    cancelada: Boolean(_cancelarEvaluacion),
                    detalle: [...(resumen.detalle || [])],
                };
            }
            if (errorLote.resumenParcial && guardiaIa && loteId) {
                errorLote.resumenParcial.cierreLoteConfirmado = cierreLoteConfirmado;
            }
            throw errorLote;
        }
    }
}

/**
 * Rehidrata el progreso de evaluación desde el último lote persistido en BD.
 */
async function rehidratarProgreso() {
    if (_workerActivo) {
        return;
    }

    try {
        const lote = await evaluacionLote.obtenerUltimoLote();

        if (lote) {
            let estadoFinal = lote.estado;
            let mensajeError = null;

            if (lote.estado === 'activo') {
                if (_workerActivo) {
                    return;
                }

                if (_ultimoLoteInterrumpidoId !== lote.id) {
                    let loteFinalizado = null;
                    try {
                        loteFinalizado = await evaluacionLote.finalizarLote(lote.id, 'error');
                    } catch (errLote) {
                        console.warn('[Evaluación] No se pudo finalizar lote interrumpido en BD:', errLote.message);
                        return;
                    }

                    if (!loteFinalizado || loteFinalizado.estado !== 'error') {
                        console.warn(`[Evaluación] No se pudo finalizar lote #${lote.id} interrumpido en BD: actualización retornó vacío.`);
                        return;
                    }

                    _ultimoLoteInterrumpidoId = lote.id;
                    lote.estado = 'error';
                    estadoFinal = 'error';
                    mensajeError = 'La evaluación previa fue interrumpida por reinicio del servidor.';
                } else {
                    lote.estado = 'error';
                    estadoFinal = 'error';
                    mensajeError = 'La evaluación previa fue interrumpida por reinicio del servidor.';
                }
            } else if (lote.estado === 'error') {
                mensajeError = progresoEvaluacion.mensaje_error || 'El lote terminó con errores. Revisá los resultados y las ofertas pendientes.';
            }

            progresoEvaluacion = {
                activo: false,
                estado: estadoFinal,
                mensaje_error: mensajeError,
                procesadas: estadoFinal === 'completado' ? (lote.total || 0) : (lote.evaluadas || 0) + (lote.errores || 0),
                pendientes: Math.max(0, (lote.total || 0) - (lote.evaluadas || 0)),
                total: lote.total || 0,
                evaluadas: lote.evaluadas || 0,
                aprobadas: lote.aprobadas || 0,
                rechazadas: lote.rechazadas || 0,
                errores: lote.errores || 0,
                supersedidas: 0,
                porcentaje: lote.porcentaje || 0,
            };

            console.log(`[Evaluación] Progreso rehidratado: lote #${lote.id}, estado: ${estadoFinal}, ${lote.porcentaje}%`);
        }
    } catch (err) {
        console.warn('[Evaluación] No se pudo rehidratar el progreso:', err.message);
    }
}

/**
 * Reintenta evaluar las ofertas que tuvieron un error técnico en los últimos 30 días.
 */
async function reintentarErroresEvaluacion() {
    const ofertasConError = await modeloOferta.obtenerOfertasConErrores();

    if (!ofertasConError || ofertasConError.length === 0) {
        return {
            exito: true,
            total: 0,
            mensaje: 'No hay ofertas con errores de evaluación para reintentar.',
        };
    }

    evaluarOfertasPendientes(ofertasConError).catch((error) => {
        console.error('[Evaluación] Error en segundo plano al reintentar errores:', error.message);
    });

    return {
        exito: true,
        en_curso: true,
        total: ofertasConError.length,
        mensaje: `Reintento de evaluación iniciado para ${ofertasConError.length} oferta(s) con error.`,
    };
}

function _obtenerEstadoInterno() {
    return {
        cancelarEvaluacion: _cancelarEvaluacion,
        workerActivo: _workerActivo,
        loteActivoId: _loteActivoId,
        ultimoLoteInterrumpidoId: _ultimoLoteInterrumpidoId,
    };
}

function _establecerWorkerActivo(activo) {
    _workerActivo = Boolean(activo);
}

function _resetearEstadoInterno() {
    _cancelarEvaluacion = false;
    _workerActivo = false;
    _loteActivoId = null;
    _ultimoLoteInterrumpidoId = null;
    _guardiaActivaLote = null;
    _controladorEsperaLote = null;
    progresoEvaluacion = {
        activo: false,
        total: 0,
        evaluadas: 0,
        aprobadas: 0,
        rechazadas: 0,
        errores: 0,
        supersedidas: 0,
        porcentaje: 0,
        estado: 'inactivo',
        mensaje_error: null,
        procesadas: 0,
        pendientes: 0,
    };
}

module.exports = {
    construirPromptEvaluacion,
    construirPerfilDesdePreferencias,
    construirInstruccionesDesdePreferencias,
    evaluarOferta,
    evaluarOfertasPendientes,
    obtenerProgresoEvaluacion,
    cancelarEvaluacionPendiente,
    rehidratarProgreso,
    reintentarErroresEvaluacion,
    _obtenerEstadoInterno,
    _establecerWorkerActivo,
    _resetearEstadoInterno,
};
