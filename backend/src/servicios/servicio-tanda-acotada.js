// Servicio de tanda acotada para el piloto de la issue #170.
// Camino mínimo autocontenido: 1 consulta a Jooble (API oficial), hasta 5 altas nuevas
// sin mutar históricos, evaluación exclusiva de los IDs insertados en esta corrida y
// tope previo al envío de 5 solicitudes HTTP a DeepSeek, 10 minutos y USD 0,25.

const { randomUUID, createHash } = require('node:crypto');
const { PLATAFORMAS } = require('../config/plataformas');
const apifyConfig = require('../config/apify');
const {
    DEEPSEEK_URL,
    DEEPSEEK_MODELO,
    CONFIGURACION_DECISION,
    normalizarModeloDeepSeek,
    claveDeepSeekConfigurada,
} = require('../config/deepseek');
const bloqueo = require('../utils/bloqueo-concurrente');
const {
    LIMITES_TANDA_ACOTADA,
    verificarLimitesEfectivos,
    crearGuardiaTandaAcotada,
    registrarGuardiaActiva,
    liberarGuardiaActiva,
    hayGuardiaActiva,
} = require('../utils/guardia-tanda-acotada');
const modeloPreferencia = require('../modelos/preferencia');
const modeloOferta = require('../modelos/oferta');
const { resolverConfiguracion } = require('./servicio-configuracion-busqueda');
const servicioScraping = require('./servicio-scraping');
const { filtrarOfertasPorIdioma, guardarLoteOfertasAislado } = require('./servicio-ingreso-ofertas');
const servicioEvaluacion = require('./servicio-evaluacion');
const servicioAutomatizacion = require('./servicio-automatizacion');

let tandaEnCurso = false;
let progreso = crearEstadoInicial();

function crearEstadoInicial() {
    return {
        tandaId: null,
        activo: false,
        estado: 'inactivo',
        porcentaje: 0,
        pasos: [],
        extraccion: null,
        guardado: null,
        evaluacion: null,
        limites: null,
        error: null,
    };
}

function huellaTexto(texto) {
    if (typeof texto !== 'string' || !texto.length) return null;
    return createHash('sha256').update(texto, 'utf8').digest('hex').slice(0, 16);
}

function validarOpcionesTanda(opciones = {}) {
    if (!opciones || typeof opciones !== 'object' || Array.isArray(opciones)) {
        throw Object.assign(new Error('Las opciones de la tanda acotada deben ser un objeto.'), { statusCode: 400 });
    }
    const claves = Object.keys(opciones);
    if (claves.some(clave => clave !== 'termino')) {
        throw Object.assign(
            new Error('La tanda acotada solo admite el campo opcional "termino"; los límites son fijos en servidor.'),
            { statusCode: 400 }
        );
    }
    if (opciones.termino !== undefined) {
        if (typeof opciones.termino !== 'string' || !opciones.termino.trim() || opciones.termino.trim().length > 200) {
            throw Object.assign(
                new Error('El término de búsqueda debe ser un texto no vacío de hasta 200 caracteres.'),
                { statusCode: 400 }
            );
        }
        return { termino: opciones.termino.trim() };
    }
    return {};
}

function obtenerProgresoTandaAcotada() {
    return structuredClone(progreso);
}

function tandaAcotadaEnProgreso() {
    return tandaEnCurso === true;
}

async function liberarLocks(lockEval, lockScraping) {
    if (lockEval?.ok) {
        await bloqueo.liberarBloqueoSeguro(lockEval.client, bloqueo.CLAVES.EVALUACION_OFERTAS);
    }
    if (lockScraping?.ok) {
        await bloqueo.liberarBloqueoSeguro(lockScraping.client, bloqueo.CLAVES.OPERACION_SCRAPING);
    }
}

/**
 * Valido precondiciones, adquiero exclusión total (scraping + evaluación) y
 * armo la guardia previa al envío. Si cualquier límite no es verificable, fallo cerrado.
 */
async function prepararTandaAcotada(opciones = {}, dependencias = {}) {
    const entrada = validarOpcionesTanda(opciones);

    if (tandaEnCurso || hayGuardiaActiva() || servicioAutomatizacion.cicloEnProgreso()
        || servicioEvaluacion.obtenerProgresoEvaluacion().activo) {
        throw Object.assign(
            new Error('Ya hay una tanda acotada, ciclo o evaluación en curso.'),
            { statusCode: 409, tandaId: progreso.tandaId }
        );
    }

    // Orden determinista de locks (SCRAPING -> EVALUACION) para evitar deadlocks.
    let lockScraping = null;
    let lockEval = null;
    let guardia = null;
    let reservadaPorEstaLlamada = false;
    try {
        lockScraping = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.OPERACION_SCRAPING);
        if (!lockScraping.ok) {
            throw Object.assign(new Error('Ya hay una operación de scraping o tanda acotada en curso.'), { statusCode: 409 });
        }
        lockEval = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.EVALUACION_OFERTAS);
        if (!lockEval.ok) {
            throw Object.assign(new Error('Ya hay una evaluación en curso.'), { statusCode: 409 });
        }
        if (tandaEnCurso || hayGuardiaActiva() || servicioAutomatizacion.cicloEnProgreso()
            || servicioEvaluacion.obtenerProgresoEvaluacion().activo) {
            throw Object.assign(new Error('Ya hay un proceso operativo en curso.'), { statusCode: 409 });
        }

        if (!PLATAFORMAS.jooble?.activa) {
            throw Object.assign(new Error('Jooble no está habilitado en la configuración de plataformas.'), { statusCode: 503 });
        }

        const prefs = await modeloPreferencia.obtenerPreferencias({ soloLectura: true });
        if (!prefs || typeof prefs !== 'object') {
            throw Object.assign(
                new Error('No pude verificar el perfil guardado en modo solo lectura; la tanda acotada queda bloqueada.'),
                { statusCode: 503 }
            );
        }

        const modeloEfectivo = normalizarModeloDeepSeek(prefs.modelo_ia_evaluacion || prefs.modelo_ia || DEEPSEEK_MODELO);
        verificarLimitesEfectivos({
            modelo: modeloEfectivo,
            maxTokens: CONFIGURACION_DECISION.max_tokens,
            joobleConfigurada: Boolean(apifyConfig.JOOBLE_API_KEY),
            deepseekConfigurada: claveDeepSeekConfigurada(),
            limites: LIMITES_TANDA_ACOTADA,
        });

        const opcionesConfig = {
            ...(entrada.termino ? { terminos: [entrada.termino] } : {}),
            maxResultados: 50,
            maxPeticiones: LIMITES_TANDA_ACOTADA.maxConsultasJooble,
            maxPaginasPorTermino: LIMITES_TANDA_ACOTADA.maxPaginasJooble,
        };
        const configuracion = resolverConfiguracion('jooble', opcionesConfig, prefs);
        const consultasResueltas = configuracion.opciones?.consultasJooble || configuracion.opciones?.terminos || [];
        const terminoUnico = consultasResueltas[0];
        if (!terminoUnico || typeof terminoUnico !== 'string') {
            throw Object.assign(
                new Error('No se encontró un término válido para consultar Jooble sin alterar preferencias.'),
                { statusCode: 400 }
            );
        }

        guardia = crearGuardiaTandaAcotada({
            modelo: modeloEfectivo,
            maxTokens: CONFIGURACION_DECISION.max_tokens,
            urlPermitida: DEEPSEEK_URL,
            limites: LIMITES_TANDA_ACOTADA,
            ahoraMs: dependencias.ahoraMs,
        });
        registrarGuardiaActiva(guardia);
        tandaEnCurso = true;
        reservadaPorEstaLlamada = true;

        const tandaId = randomUUID();
        progreso = {
            tandaId,
            activo: true,
            estado: 'en_curso',
            porcentaje: 0,
            pasos: [
                { nombre: 'jooble', label: 'Jooble (1 consulta)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: {
                fuente: 'jooble',
                consulta: terminoUnico,
                ubicacion: 'Remote',
                peticiones: 0,
                recibidasCrudas: 0,
                elegibles: 0,
                descartadasIdioma: 0,
                duplicadasIntraRun: 0,
            },
            guardado: null,
            evaluacion: null,
            limites: guardia.resumen(),
            error: null,
        };

        return {
            tandaId,
            terminoUnico,
            modeloEfectivo,
            guardia,
            lockScraping,
            lockEval,
        };
    } catch (error) {
        if (guardia) {
            guardia.cerrar('error_preparacion');
            liberarGuardiaActiva(guardia);
        }
        if (reservadaPorEstaLlamada) tandaEnCurso = false;
        await liberarLocks(lockEval, lockScraping);
        throw error;
    }
}

function actualizarPaso(nombre, estado, cantidad, motivo) {
    const paso = progreso.pasos.find(item => item.nombre === nombre);
    if (!paso) return;
    paso.estado = estado;
    if (cantidad !== undefined) paso.cantidad = cantidad;
    if (motivo !== undefined) paso.motivo = motivo;
}

/**
 * Ejecuto la tanda acotada ya preparada y garantizo liberación de guardia y locks en finally.
 */
async function ejecutarTandaAcotada(preparada) {
    const { terminoUnico, guardia, lockScraping, lockEval } = preparada;
    let motivoCierre = null;

    try {
        // ── Paso 1: Una única consulta a la API oficial de Jooble ──
        actualizarPaso('jooble', 'procesando', 0);
        progreso.porcentaje = 10;

        const datosJooble = await servicioScraping.ejecutarScrapingJooble({
            terminos: [terminoUnico],
            consultasJooble: [terminoUnico],
            maxPeticiones: LIMITES_TANDA_ACOTADA.maxConsultasJooble,
            maxPaginasPorTermino: LIMITES_TANDA_ACOTADA.maxPaginasJooble,
            maxResultados: 50,
            signal: guardia.signal,
            timeoutMs: Math.min(60_000, Math.max(1000, guardia.tiempoRestanteMs())),
        });

        const ofertasCrudasElegibles = Array.isArray(datosJooble) ? datosJooble : [];
        const metricasJooble = datosJooble?.metricas || {};
        const ofertasFiltradas = filtrarOfertasPorIdioma(ofertasCrudasElegibles);
        const descartadasIdioma = (metricasJooble.idiomaDescartadas || 0) + (ofertasCrudasElegibles.length - ofertasFiltradas.length);

        const erroresJooble = (metricasJooble.errores || []).map(err => ({ tipo: err.tipo, ...(err.codigoHttp ? { codigoHttp: err.codigoHttp } : {}) }));
        const estadoBrutoJooble = metricasJooble.estado || (ofertasFiltradas.length ? 'completada' : 'sin_resultados');
        const soloTopeIntencional = erroresJooble.length === 0
            && ['limite_paginas', 'limite_peticiones', 'limite_resultados'].includes(metricasJooble.motivoFinalizacion);
        const estadoExtraccion = soloTopeIntencional
            ? (ofertasFiltradas.length ? 'completada' : 'sin_resultados')
            : estadoBrutoJooble;

        progreso.extraccion = {
            fuente: 'jooble',
            consulta: terminoUnico,
            ubicacion: 'Remote',
            estado: estadoExtraccion,
            peticiones: metricasJooble.peticionesRealizadas ?? 1,
            recibidasCrudas: metricasJooble.totalCrudos ?? ofertasCrudasElegibles.length,
            elegibles: ofertasFiltradas.length,
            descartadasIdioma,
            duplicadasIntraRun: metricasJooble.duplicadasDescartadas ?? 0,
            errores: erroresJooble,
        };

        const falloExtraccion = ['error', 'timeout', 'sin_credenciales'].includes(estadoExtraccion)
            && ofertasFiltradas.length === 0;
        if (falloExtraccion) {
            actualizarPaso('jooble', 'error', 0, metricasJooble.motivoFinalizacion || 'error_extraccion');
            actualizarPaso('guardado', 'omitida', 0, 'Sin ofertas elegibles tras error de extracción.');
            actualizarPaso('evaluacion', 'omitida', 0, 'Sin altas para evaluar.');
            progreso.guardado = {
                modo: 'solo_nuevas',
                duplicadasOmitidas: 0,
                historicasActualizadas: 0,
                insertadas: 0,
                omitidasPorTope: 0,
                erroresGuardado: 0,
                idsInsertados: [],
            };
            progreso.evaluacion = {
                estado: 'omitida',
                total: 0,
                procesadas: 0,
                evaluadas: 0,
                porcentaje: 0,
                idsEvaluados: [],
                aprobadas: 0,
                rechazadas: 0,
                por_confirmar: 0,
                errores_tecnicos: 0,
                no_procesadas_por_corte: 0,
                detalle: [],
            };
            motivoCierre = 'error_extraccion';
            progreso.estado = 'error';
            progreso.error = 'No pude completar la consulta acotada a Jooble.';
            progreso.porcentaje = 100;
        } else {
        actualizarPaso('jooble', 'completada', ofertasFiltradas.length);
        progreso.porcentaje = 35;

        // ── Paso 2: Guardado estrictamente solo-nuevas (máx. 5), sin tocar históricos ──
        actualizarPaso('guardado', 'procesando', 0);
        const persistencia = await guardarLoteOfertasAislado(ofertasFiltradas, modeloOferta, {
            soloNuevas: true,
            maxNuevas: LIMITES_TANDA_ACOTADA.maxOfertasNuevas,
        });

        progreso.guardado = {
            modo: 'solo_nuevas',
            duplicadasOmitidas: persistencia.duplicadas,
            historicasActualizadas: 0,
            insertadas: persistencia.guardadas,
            omitidasPorTope: persistencia.omitidasPorTope,
            erroresGuardado: persistencia.errores,
            idsInsertados: [...persistencia.idsInsertados],
        };
        actualizarPaso(
            'guardado',
            persistencia.errores > 0 ? 'error' : 'completada',
            persistencia.guardadas,
            persistencia.errores > 0 ? `${persistencia.errores} error(es) de guardado.` : undefined
        );
        progreso.porcentaje = 55;

        const ofertasInsertadas = persistencia.ofertasInsertadas;
        const idsInsertados = persistencia.idsInsertados;

        if (ofertasInsertadas.length === 0) {
            actualizarPaso('evaluacion', 'omitida', 0, 'Cero ofertas nuevas insertadas.');
            progreso.evaluacion = {
                estado: 'omitida',
                total: 0,
                procesadas: 0,
                evaluadas: 0,
                porcentaje: 100,
                idsEvaluados: [],
                aprobadas: 0,
                rechazadas: 0,
                por_confirmar: 0,
                errores_tecnicos: 0,
                no_procesadas_por_corte: 0,
                detalle: [],
            };
            motivoCierre = persistencia.errores > 0 ? 'error_guardado' : 'sin_ofertas_nuevas';
            progreso.estado = persistencia.errores > 0 ? 'error' : 'completada';
            progreso.porcentaje = 100;
        } else {
        // ── Paso 3: Evaluación exclusiva de los IDs insertados en esta misma corrida ──
        actualizarPaso('evaluacion', 'procesando', 0);
        const idsPermitidos = new Set(idsInsertados);
        const mapaInsertadas = new Map(ofertasInsertadas.map(o => [Number(o.id), o]));

        const resumenEval = await servicioEvaluacion.evaluarOfertasPendientes(
            ofertasInsertadas,
            snapshot => {
                progreso.evaluacion = {
                    ...snapshot,
                    idsEvaluados: [...idsInsertados],
                };
                progreso.limites = guardia.resumen();
                progreso.porcentaje = Math.min(95, 55 + Math.round((snapshot.porcentaje || 0) * 0.4));
            },
            {
                guardiaIa: guardia,
                idsPermitidos,
                soloLecturaPreferencias: true,
            }
        );

        const fueCancelada = !guardia.motivoCorte && (resumenEval.estado === 'cancelado' || Boolean(resumenEval.cancelada));
        if (fueCancelada && !guardia.cerrada) {
            guardia.cerrar('cancelada');
        }

        const detalleProcesado = (resumenEval.detalle || []).map(item => {
            const origen = mapaInsertadas.get(Number(item.id));
            const supersedida = Boolean(item.supersedida || item.estado === 'supersedida_concurrencia');
            const situacion = supersedida
                ? 'supersedida_concurrencia'
                : (item.situacion || (item.error ? 'sin_evaluar' : item.estado));
            return {
                id: Number(item.id),
                titulo: item.titulo,
                estado: item.estado,
                situacion,
                supersedida,
                porcentaje_match: item.porcentaje_match ?? null,
                error: Boolean(item.error),
                codigo_error: item.codigo_error || null,
                razon: item.razon || null,
                longitud_descripcion: typeof origen?.descripcion === 'string' ? origen.descripcion.length : 0,
                huella_descripcion: huellaTexto(origen?.descripcion || ''),
            };
        });

        const idsProcesados = new Set(detalleProcesado.map(item => item.id));
        const noProcesadas = ofertasInsertadas.filter(o => !idsProcesados.has(Number(o.id)));
        const detalleNoProcesadas = noProcesadas.map(origen => ({
            id: Number(origen.id),
            titulo: origen.titulo,
            estado: 'pendiente',
            situacion: 'sin_evaluar',
            supersedida: false,
            porcentaje_match: null,
            error: false,
            codigo_error: guardia.motivoCorte
                ? 'CORTADA_POR_TOPE'
                : fueCancelada
                    ? 'EVALUACION_CANCELADA'
                    : null,
            razon: guardia.motivoCorte
                ? 'No procesada tras alcanzar el tope de la tanda acotada; permanece pendiente.'
                : fueCancelada
                    ? 'No procesada porque la evaluación fue cancelada; permanece pendiente.'
                    : 'No procesada durante la tanda acotada; permanece pendiente.',
            longitud_descripcion: typeof origen.descripcion === 'string' ? origen.descripcion.length : 0,
            huella_descripcion: huellaTexto(origen.descripcion || ''),
        }));

        const aprobadas = detalleProcesado.filter(item =>
            !item.error && !item.supersedida && (item.situacion === 'aprobada' || (item.situacion === 'legado' && item.estado === 'aprobada'))
        ).length;
        const rechazadas = detalleProcesado.filter(item =>
            !item.error && !item.supersedida && (
                item.situacion === 'rechazada'
                || item.situacion === 'bajo_umbral'
                || (item.situacion === 'legado' && item.estado === 'rechazada')
            )
        ).length;
        const porConfirmar = detalleProcesado.filter(item => !item.error && !item.supersedida && item.situacion === 'por_confirmar').length;
        const erroresTecnicos = detalleProcesado.filter(item => item.error).length;
        const supersedidas = detalleProcesado.filter(item => item.supersedida).length;
        const sinEvaluar = detalleProcesado.filter(item => !item.error && !item.supersedida && item.situacion === 'sin_evaluar').length;

        const huboSupersedidas = supersedidas > 0;
        const huboSinEvaluar = sinEvaluar > 0;
        const huboPendientesParciales = huboSupersedidas || huboSinEvaluar;

        progreso.evaluacion = {
            estado: guardia.motivoCorte
                ? 'cortada'
                : fueCancelada
                    ? 'cancelado'
                    : erroresTecnicos > 0
                        ? 'error'
                        : huboPendientesParciales
                            ? 'parcial'
                            : 'completado',
            total: ofertasInsertadas.length,
            procesadas: detalleProcesado.length,
            evaluadas: aprobadas + rechazadas + porConfirmar,
            porcentaje: ofertasInsertadas.length > 0 ? Math.round((detalleProcesado.length / ofertasInsertadas.length) * 100) : 100,
            idsEvaluados: [...idsInsertados],
            aprobadas,
            rechazadas,
            por_confirmar: porConfirmar,
            errores_tecnicos: erroresTecnicos,
            supersedidas,
            sin_evaluar: sinEvaluar,
            no_procesadas_por_corte: guardia.motivoCorte ? noProcesadas.length : 0,
            no_procesadas_por_cancelacion: fueCancelada ? noProcesadas.length : 0,
            detalle: [...detalleProcesado, ...detalleNoProcesadas],
        };

        const huboErroresGuardado = persistencia.errores > 0;
        const huboErrores = erroresTecnicos > 0 || huboErroresGuardado;
        const motivoParcial = huboSupersedidas && huboSinEvaluar
            ? 'completada_con_pendientes'
            : huboSupersedidas
                ? 'completada_con_supersedidas'
                : 'completada_con_sin_evaluar';
        motivoCierre = guardia.motivoCorte
            || (fueCancelada
                ? 'cancelada'
                : huboErrores
                    ? 'completada_con_errores'
                    : huboPendientesParciales
                        ? motivoParcial
                        : 'completada');
        const estadoPasoEval = guardia.motivoCorte
            ? 'error'
            : fueCancelada
                ? 'cancelada'
                : erroresTecnicos > 0
                    ? 'error'
                    : huboPendientesParciales
                        ? 'parcial'
                        : 'completada';
        const motivosPendientes = [];
        if (huboSupersedidas) motivosPendientes.push(`${supersedidas} evaluación(es) supersedida(s) por edición concurrente.`);
        if (huboSinEvaluar) motivosPendientes.push(`${sinEvaluar} oferta(s) sin evaluar por falta de descripción.`);
        const motivoPasoEval = guardia.motivoCorte
            || (fueCancelada
                ? 'Evaluación cancelada por el usuario.'
                : motivosPendientes.length > 0
                    ? motivosPendientes.join(' ')
                    : undefined);
        actualizarPaso('evaluacion', estadoPasoEval, detalleProcesado.length, motivoPasoEval);
        progreso.estado = guardia.motivoCorte
            ? 'cortada'
            : fueCancelada
                ? 'cancelada'
                : (huboErrores || huboPendientesParciales)
                    ? 'parcial'
                    : 'completada';
        progreso.porcentaje = 100;
        }
        }
    } catch (error) {
        motivoCierre = guardia.motivoCorte || 'error_inesperado';
        progreso.estado = 'error';
        progreso.error = error.message || 'Error inesperado en la tanda acotada.';
        progreso.porcentaje = 100;
        throw error;
    } finally {
        guardia.cerrar(motivoCierre || 'finalizada');
        progreso.limites = {
            ...guardia.resumen(),
            motivoCierre: motivoCierre || guardia.motivoCorte || 'finalizada',
        };
        progreso.activo = false;
        liberarGuardiaActiva(guardia);
        tandaEnCurso = false;
        await liberarLocks(lockEval, lockScraping);
    }

    return obtenerProgresoTandaAcotada();
}

function _resetearEstado() {
    liberarGuardiaActiva();
    tandaEnCurso = false;
    progreso = crearEstadoInicial();
}

module.exports = {
    LIMITES_TANDA_ACOTADA,
    prepararTandaAcotada,
    ejecutarTandaAcotada,
    obtenerProgresoTandaAcotada,
    tandaAcotadaEnProgreso,
    _resetearEstado,
};
