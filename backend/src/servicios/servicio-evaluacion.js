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
} = require('./evaluacion/parser-respuesta-ia');
const {
    CATEGORIAS_RECHAZO_CONTRATO,
    FASES_RECHAZO_CONTRATO,
    REGLAS_RECHAZO_CONTRATO,
    diagnosticarContratoCompacto,
} = require('./evaluacion/contrato-compacto');
const reglasExclusion = require('./evaluacion/reglas-exclusion');
const { detectarPrioridadIa } = require('./evaluacion/detector-prioridad-ia');
const {
    construirPerfilDesdePreferencias,
    construirInstruccionesDesdePreferencias,
    construirPromptEvaluacion,
    construirInstruccionCorrectiva,
    extraerRequisitosAdicionales,
} = require('./evaluacion/entradas-evaluacion');
const {
    construirIdentidadEvaluacion,
    VERSION_COMPACTA_HISTORICA,
    VERSION_EVIDENCIA_HISTORICA,
    VERSION_COMPACTA_V35_HISTORICA,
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
const VERSIONES_HISTORICAS_ESTABLES = [VERSION_COMPACTA_V35_HISTORICA, VERSION_EVIDENCIA_HISTORICA, VERSION_COMPACTA_HISTORICA, VERSION_HUELLA_PENDIENTE, ...Array.from({ length: 19 }, (_, i) => `evaluacion-v${31 - i}`)];
const NOTAS_USUARIO_HISTORICAS = [
    'La evidencia del aviso no acredita cumplimiento del candidato: obligaciones de residencia, autorización laboral o titulación sin prueba en el perfil van a por_confirmar con tipo obligatorio, sin inventar equivalencia académica. Los deseables no bloquean. Si el texto es insuficiente, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio; el título y la longitud no prueban suficiencia.',
    'Decidí match (true = Aprobada, false = Rechazada) únicamente por la evidencia contrastada con el perfil; el porcentaje sólo ordena. Los requisitos deseables no bloquean. No inventes competencias ni ignores excluyentes reales. Si el texto es realmente insuficiente para evaluar requisitos, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio.',
    'Decidí por la evidencia contrastada con el perfil; el porcentaje sólo ordena. No inventes competencias ni requisitos. Si falta respaldo, devolvé el objeto sin veredicto.',
];

function coincideConCierreHistorico(entrada, hashAnterior) {
    if (hashAnterior === crearHash(entrada)) return true;
    const indiceSalto = entrada.mensaje_usuario.lastIndexOf('\n\n');
    if (indiceSalto >= 0) {
        const prefijo = entrada.mensaje_usuario.slice(0, indiceSalto + 2);
        for (const notaHistorica of NOTAS_USUARIO_HISTORICAS) {
            if (hashAnterior === crearHash({ ...entrada, mensaje_usuario: `${prefijo}${notaHistorica}` })) return true;
        }
    }
    return false;
}

function coincideHashHistoricoOferta(oferta, hashAnterior, prefs) {
    if (hashAnterior == null || hashAnterior === crearHash(construirEntradaOferta(oferta))) return true;
    for (const version of VERSIONES_HISTORICAS_ESTABLES) {
        const observaciones = [VERSION_COMPACTA_V35_HISTORICA, VERSION_EVIDENCIA_HISTORICA].includes(version) && prefs ? evaluarReglasExclusion(oferta, prefs) : undefined;
        const entrada = construirEntradaOferta(oferta, version, observaciones);
        if ([VERSION_COMPACTA_V35_HISTORICA, VERSION_EVIDENCIA_HISTORICA, VERSION_COMPACTA_HISTORICA, VERSION_HUELLA_PENDIENTE].includes(version)) {
            if (coincideConCierreHistorico(entrada, hashAnterior)) return true;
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
        rechazos_contrato_por_subcausa: {},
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
        rechazos_contrato_por_subcausa: { ...metricas.rechazos_contrato_por_subcausa },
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
    ejecucion_id: null,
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
    corte_global: false,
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
async function cancelarEvaluacionPendiente(opciones = {}) {
    const ejecucionIdEsperada = typeof opciones?.ejecucionId === 'string' && opciones.ejecucionId.trim()
        ? opciones.ejecucionId.trim()
        : null;
    if (ejecucionIdEsperada && (!_workerActivo || progresoEvaluacion.ejecucion_id !== ejecucionIdEsperada)) {
        return {
            activa: Boolean(_workerActivo || progresoEvaluacion.activo),
            cancelada: false,
            ignorada: true,
            mensaje: 'La evaluación indicada ya no está en curso.',
        };
    }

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
 * - Mantiene coherencia estructural entre aviso insuficiente, exclusiones obligatorias y match.
 */
function normalizarResultadoEvaluacion(resultado, firma, conflictos = []) {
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

    const desglose_disponible = Boolean(
        cumplidos.length > 0 || no_cumplidos.length > 0 || por_confirmar.length > 0 || exclusiones.length > 0
    );
    const explicacion = { cumplidos, no_cumplidos, por_confirmar, exclusiones, desglose_disponible };

    const tieneInsuficiencia = por_confirmar.some(esInsuficienciaExplicita);
    const tieneExclusionObligatoria = exclusiones.some(item => item?.tipo === 'obligatorio');

    if (tieneInsuficiencia && !tieneExclusionObligatoria) {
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

    if (resultado.match === true && tieneExclusionObligatoria) {
        return resultadoFalloInconsistente(
            resultado.match,
            'Inconsistencia detectada: la respuesta aprueba la oferta pese a registrar una exclusión obligatoria.',
            explicacion
        );
    }

    return {
        ...resultado,
        explicacion,
        desglose_disponible,
        firma_criterios_evaluacion: firma,
    };
}

function revalidarDecisionCacheada(resultado) {
    if (!resultado || typeof resultado !== 'object' || esVetoLocalCacheado(resultado)) return null;
    const { match, porcentaje, razon, explicacion } = resultado;
    if (typeof match !== 'boolean' || !Number.isInteger(porcentaje) || porcentaje < 0 || porcentaje > 100) return null;
    if (typeof razon !== 'string' || !razon.trim()) return null;
    if (!explicacion || typeof explicacion !== 'object' || Array.isArray(explicacion)) return null;
    const grupos = ['cumplidos', 'no_cumplidos', 'por_confirmar', 'exclusiones'];
    if (grupos.some(grupo => Object.hasOwn(explicacion, grupo) && !Array.isArray(explicacion[grupo]))) return null;
    if (match === true && (explicacion.exclusiones || []).some(item => item?.tipo === 'obligatorio')) return null;
    if ((explicacion.por_confirmar || []).some(esInsuficienciaExplicita)) return null;
    const decisivos = match
        ? (explicacion.cumplidos || [])
        : [...(explicacion.no_cumplidos || []), ...(explicacion.exclusiones || [])];
    if (!decisivos.length || decisivos.some(item => !item || typeof item !== 'object' || typeof item.requisito !== 'string' || !item.requisito.trim())) {
        return null;
    }
    return { ...resultado };
}

function adaptarRespuestaCompacta(respuesta, conflictos = [], diagnosticoLectura = null) {
    const explicacion = { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
    const invalida = diagnostico => ({
        ...resultadoFalloInconsistente(null,
            'DeepSeek devolvió una evaluación sin estructura válida.', explicacion),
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
        return {
            match: null,
            pendiente: true,
            ...(respuesta.falta === 'perfil' ? { perfil_por_confirmar: true } : { aviso_insuficiente: true }),
            porcentaje: null,
            razon: motivo,
            error: false,
            firma_criterios_evaluacion: null,
            explicacion,
            desglose_disponible: true,
        };
    }

    const { match, porcentaje, motivo, evidenciaOferta, evidenciaPerfil } = respuesta;
    const item = {
        requisito: motivo,
        tipo: 'obligatorio',
        evidencia_oferta: evidenciaOferta,
        evidencia_perfil: evidenciaPerfil,
        explicacion: motivo,
    };
    if (match) {
        explicacion.cumplidos.push(item);
    } else {
        explicacion.no_cumplidos.push(item);
    }
    return { match, porcentaje, razon: motivo, explicacion, desglose_disponible: true };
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
                ...(diagnosticoContrato.subcausa ? { subcausa_rechazo: diagnosticoContrato.subcausa } : {}),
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
            const firmado = normalizarResultadoEvaluacion(resultado, firma, conflictos);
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
                    'DeepSeek devolvió una evaluación sin estructura válida.', null);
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
                    const validado = revalidarDecisionCacheada(cacheado);
                    const normalizado = validado && normalizarResultadoEvaluacion({ ...validado,
                        prioridad_ia: validado.match ? detectarPrioridadIa(oferta) : null,
                    }, firma, conflictos);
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
        let divergenciaCorrectivo = false;
        const promptEvaluacion = identidad.oferta.mensaje_usuario;
        const respuestaTexto = await consultarDeepSeek(
            instruccionesFinal,
            promptEvaluacion,
            modeloFinal,
            {
                alRecibirMetadatos: datos => { metadatos = datos; },
                alRegistrarTelemetria: datos => { telemetriaConsulta = datos; },
                construirInstruccionCorrectiva: ({ codigo }) => construirInstruccionCorrectiva({ codigo }),
                validarContenido: (contenido, { esCorrectivo = false, veredictoBase = null } = {}) => {
                    const lecturaPrevia = diagnosticarContratoCompacto(contenido);
                    if (!lecturaPrevia.ok) {
                        if (!esCorrectivo && lecturaPrevia.diagnostico.regla === REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO) {
                            const parsed = JSON.parse(contenido);
                            const base = { match: parsed.m, porcentaje: parsed.p };
                            return {
                                ok: false,
                                codigo: 'RESPUESTA_INVALIDA',
                                permitirCorrectivo: true,
                                veredictoBase: base,
                                instruccionCorrectiva: construirInstruccionCorrectiva({
                                    codigo: 'RESPUESTA_INVALIDA',
                                    subcausa: lecturaPrevia.diagnostico.subcausa,
                                    veredictoBase: base,
                                }),
                            };
                        }
                        return { ok: false, codigo: 'RESPUESTA_INVALIDA', permitirCorrectivo: false };
                    }
                    if (esCorrectivo && veredictoBase && (
                        lecturaPrevia.valor.falta
                        || lecturaPrevia.valor.match !== veredictoBase.match
                        || lecturaPrevia.valor.porcentaje !== veredictoBase.porcentaje
                    )) {
                        divergenciaCorrectivo = true;
                        return { ok: false, codigo: 'RESPUESTA_INVALIDA', permitirCorrectivo: false };
                    }
                    return { ok: true };
                },
                ...(opciones.estaCancelada ? { estaCancelada: opciones.estaCancelada } : {}),
                ...(opciones.signalEspera ? { signalEspera: opciones.signalEspera } : {}),
                ...(opciones.guardiaIa ? { guardiaIa: opciones.guardiaIa, ofertaId: oferta?.id ?? null } : {}),
            }
        );
        if (opciones.estaCancelada?.() || opciones.signalEspera?.aborted) {
            throw Object.assign(new Error('Evaluación cancelada.'), { codigo: 'CANCELADA' });
        }
        opciones.alRegistrarEventoOferta?.({ via: 'deepseek', telemetria: telemetriaConsulta });

        const lectura = divergenciaCorrectivo
            ? {
                ok: false,
                diagnostico: {
                    fase: FASES_RECHAZO_CONTRATO.NORMALIZACION_FINAL,
                    categoria: CATEGORIAS_RECHAZO_CONTRATO.NORMALIZACION_COHERENCIA,
                    regla: REGLAS_RECHAZO_CONTRATO.VEREDICTO_DIVERGENTE,
                },
            }
            : diagnosticarContratoCompacto(respuestaTexto);
        const respuesta = adaptarRespuestaCompacta(
            lectura.ok ? lectura.valor : null,
            conflictos,
            lectura.ok ? null : lectura.diagnostico
        );
        if (respuesta.pendiente) return respuesta;

        if (respuesta.error || respuesta.invalido || respuesta.inconsistente) {
            const diagnosticoContrato = respuesta.diagnostico_contrato || {
                fase: FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA,
                categoria: CATEGORIAS_RECHAZO_CONTRATO.FORMA,
                regla: REGLAS_RECHAZO_CONTRATO.JSON_INVALIDO,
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
    const ejecucionId = typeof opcionesLote?.ejecucionId === 'string' && opcionesLote.ejecucionId.trim()
        ? opcionesLote.ejecucionId.trim()
        : correlacionLote;
    const metricasLote = crearMetricasLote(correlacionLote, VERSION_CONTRATO_EVALUACION);
    let loteId = null;
    _loteActivoId = null;
    let errorLote = null;
    let resumen;
    let totalConfirmado = null;
    progresoEvaluacion = {
        activo: true,
        ejecucion_id: ejecucionId,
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
        corte_global: false,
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
                        if (resultado.diagnostico_contrato.subcausa) {
                            incrementarCausa(metricasLote.rechazos_contrato_por_subcausa, resultado.diagnostico_contrato.subcausa);
                        }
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
                progresoEvaluacion.corte_global = true;
                break;
            }
        }

        console.log(`[Evaluación] Procesamiento finalizado. Aprobadas: ${resumen.aprobadas}, Rechazadas: ${resumen.rechazadas}, Errores: ${resumen.errores}`);
        return resumen;
    } catch (error) {
        errorLote = error;
        progresoEvaluacion.corte_global = true;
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
                ejecucion_id: null,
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
                corte_global: Boolean(mensajeError?.toLowerCase().includes('reinicio')),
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
        ejecucion_id: null,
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
        corte_global: false,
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
