// Servicio de tanda acotada para el piloto de la issue #170.
// Camino mínimo autocontenido: extracción acotada en Computrabajo Argentina
// (1 término, página 1, peticiones y detalles acotados, HTTP directo sin Apify),
// hasta 5 altas nuevas sin mutar históricos, evaluación exclusiva de los IDs
// insertados en esta corrida y tope previo al envío de 5 solicitudes HTTP a
// DeepSeek, 10 minutos y USD 0,25.

const { randomUUID, createHash } = require('node:crypto');
const { PLATAFORMAS } = require('../config/plataformas');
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
const { extraerRequisitosAdicionales } = require('./evaluacion/entradas-evaluacion');
const { VERSION_CONTRATO_EVALUACION, crearFirmaCriterios } = require('./evaluacion/identidad-evaluacion');
const servicioAutomatizacion = require('./servicio-automatizacion');

const HOSTS_COMPUTRABAJO_PERMITIDOS = Object.freeze(['www.computrabajo.com.ar', 'ar.computrabajo.com']);
const CODIGOS_CORTE_PROVEEDOR_COMPUTRABAJO = Object.freeze([401, 403, 429]);
const AVISO_CIERRE_LOTE_NO_CONFIRMADO = 'No se confirmó el cierre persistente del lote de evaluación.';
const PATRON_TANDA_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const ID_INSTANCIA_PROCESO = randomUUID();

let tandaEnCurso = false;
let guardiaActivaTanda = null;
let escrituraEvaluacionEnCurso = false;
let progreso = crearEstadoInicial();
// Registro temporal en memoria para descarga ciega del piloto (#171): una tanda y sus <=5 intentos, nunca en polling.
let capturaCiega = null;

function crearEstadoInicial() {
    return {
        tandaId: null,
        solicitudId: null,
        iniciadaEn: null,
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
    const clavesPermitidas = new Set(['termino', 'solicitudId']);
    if (claves.some(clave => !clavesPermitidas.has(clave))) {
        throw Object.assign(
            new Error('La tanda acotada solo admite los campos opcionales "termino" y "solicitudId"; los límites son fijos en servidor.'),
            { statusCode: 400 }
        );
    }
    const resultado = {};
    if (opciones.termino !== undefined) {
        if (typeof opciones.termino !== 'string' || !opciones.termino.trim() || opciones.termino.trim().length > 200) {
            throw Object.assign(
                new Error('El término de búsqueda debe ser un texto no vacío de hasta 200 caracteres.'),
                { statusCode: 400 }
            );
        }
        resultado.termino = opciones.termino.trim();
    }
    if (opciones.solicitudId !== undefined) {
        if (typeof opciones.solicitudId !== 'string' || !PATRON_TANDA_ID.test(opciones.solicitudId)) {
            throw Object.assign(
                new Error('El identificador solicitudId tiene un formato inválido.'),
                { statusCode: 400, codigo: 'SOLICITUD_ID_INVALIDO' }
            );
        }
        resultado.solicitudId = opciones.solicitudId;
    }
    return resultado;
}

function obtenerProgresoTandaAcotada() {
    const copia = structuredClone(progreso);
    if (guardiaActivaTanda) {
        if (escrituraEvaluacionEnCurso && guardiaActivaTanda.tiempoAgotado()) {
            copia.estado = 'esperando_confirmacion_guardado';
        }
        const resumenVivo = guardiaActivaTanda.resumen();
        copia.limites = {
            ...resumenVivo,
            ...(copia.limites?.motivoCierre ? { motivoCierre: copia.limites.motivoCierre } : {}),
        };
    }
    return copia;
}

/**
 * Devuelvo la captura ciega temporal de los textos exactos entregados al transporte de DeepSeek
 * para la última tanda acotada de este proceso. Nunca incluye predicciones, razones ni credenciales,
 * y deja explícito cuando se perdió por reinicio o pertenece a otra tanda.
 */
function obtenerCapturaCiegaTandaAcotada(tandaIdSolicitada = null) {
    if (tandaIdSolicitada !== null) {
        if (typeof tandaIdSolicitada !== 'string' || !PATRON_TANDA_ID.test(tandaIdSolicitada)) {
            throw Object.assign(
                new Error('El identificador tandaId tiene un formato inválido.'),
                { statusCode: 400, codigo: 'TANDA_ID_INVALIDO' }
            );
        }
    }

    if (!capturaCiega) {
        return {
            disponible: false,
            statusCode: 404,
            codigo: tandaIdSolicitada ? 'CAPTURA_PERDIDA_O_REINICIO' : 'CAPTURA_NO_DISPONIBLE',
            error: 'No hay una captura ciega temporal en memoria para esta tanda (no se ejecutó en este proceso o se perdió por reinicio del servidor). Registrala como «no capturado» sin reconstruirla desde la ficha.',
            datos: {
                capturaDisponible: false,
                motivo: 'sin_tanda_o_reinicio',
                tandaIdSolicitada: tandaIdSolicitada || null,
                tandaIdDisponible: null,
                instanciaId: ID_INSTANCIA_PROCESO,
            },
        };
    }

    if (tandaIdSolicitada && capturaCiega.tandaId !== tandaIdSolicitada) {
        return {
            disponible: false,
            statusCode: 404,
            codigo: 'TANDA_NO_COINCIDE',
            error: 'La captura ciega temporal en memoria pertenece a otra tanda o la solicitada ya fue reemplazada. Registrala como «no capturado» sin reconstruirla desde la ficha.',
            datos: {
                capturaDisponible: false,
                motivo: 'tanda_reemplazada_o_distinta',
                tandaIdSolicitada,
                tandaIdDisponible: capturaCiega.tandaId,
                instanciaId: ID_INSTANCIA_PROCESO,
            },
        };
    }

    const activa = Boolean(tandaEnCurso && progreso.tandaId === capturaCiega.tandaId);
    if (activa || !capturaCiega.finalizadaEn) {
        return {
            disponible: false,
            statusCode: 409,
            codigo: 'TANDA_EN_CURSO',
            error: 'La tanda acotada sigue en curso; esperá a que finalice antes de descargar la captura ciega.',
            datos: {
                capturaDisponible: false,
                motivo: 'tanda_en_curso',
                tandaId: capturaCiega.tandaId,
                activa: true,
                instanciaId: capturaCiega.instanciaId,
            },
        };
    }

    const entradas = capturaCiega.entradas.map(item => ({ ...item }));
    const huellaInstruccionesSistema = entradas.find(item => item.huellaInstruccionesSistema)?.huellaInstruccionesSistema ?? null;
    const cantidadOfertasUnicas = new Set(
        entradas.map(item => item.ofertaId).filter(id => id !== null && id !== undefined)
    ).size;

    return {
        disponible: true,
        statusCode: 200,
        datos: {
            capturaDisponible: true,
            tandaId: capturaCiega.tandaId,
            activa: false,
            instanciaId: capturaCiega.instanciaId,
            iniciadaEn: capturaCiega.iniciadaEn,
            finalizadaEn: capturaCiega.finalizadaEn,
            versionContratoEvaluacion: capturaCiega.versionContratoEvaluacion,
            firmaCriteriosEvaluacion: capturaCiega.firmaCriteriosEvaluacion,
            huellaInstruccionesSistema,
            modeloSolicitado: capturaCiega.modeloSolicitado,
            maxEntradas: capturaCiega.maxEntradas,
            intentosHttpIaEsperados: capturaCiega.intentosHttpIaEsperados ?? entradas.length,
            cantidadCapturadas: entradas.length,
            cantidadOfertasUnicas,
            entradas,
        },
    };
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
            { statusCode: 409, ...(tandaEnCurso && progreso.tandaId ? { tandaId: progreso.tandaId } : {}) }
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

        if (!PLATAFORMAS.computrabajo?.activa) {
            throw Object.assign(new Error('Computrabajo no está habilitado en la configuración de plataformas.'), { statusCode: 503 });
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
            computrabajoActiva: Boolean(PLATAFORMAS.computrabajo?.activa),
            deepseekConfigurada: claveDeepSeekConfigurada(),
            limites: LIMITES_TANDA_ACOTADA,
        });

        const opcionesConfig = {
            ...(entrada.termino ? { terminos: [entrada.termino] } : {}),
            maxResultados: LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo,
            maxPeticiones: LIMITES_TANDA_ACOTADA.maxPeticionesComputrabajo,
            maxPaginasPorTermino: LIMITES_TANDA_ACOTADA.maxPaginasComputrabajo,
            maxDetallesPorTermino: LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo,
        };
        const configuracion = resolverConfiguracion('computrabajo', opcionesConfig, prefs, { omitirIncompatibles: true });
        const terminosResueltos = configuracion.opciones?.terminos || [];
        const terminoUnico = terminosResueltos.find(
            termino => typeof termino === 'string'
                && resolverConfiguracion('computrabajo', { terminos: [termino] }, {}, { previsualizacion: true }).resumen.ejecutable
        );
        if (!terminoUnico) {
            throw Object.assign(
                new Error('No se encontró un término válido para consultar Computrabajo sin alterar preferencias.'),
                { statusCode: 400 }
            );
        }

        const preferenciasFijadas = structuredClone(prefs);
        const firmaCriteriosEvaluacion = crearFirmaCriterios(preferenciasFijadas, { modelo: modeloEfectivo });

        guardia = crearGuardiaTandaAcotada({
            modelo: modeloEfectivo,
            maxTokens: CONFIGURACION_DECISION.max_tokens,
            urlPermitida: DEEPSEEK_URL,
            limites: LIMITES_TANDA_ACOTADA,
            ahoraMs: dependencias.ahoraMs,
        });
        registrarGuardiaActiva(guardia);
        guardiaActivaTanda = guardia;
        tandaEnCurso = true;
        reservadaPorEstaLlamada = true;

        const tandaId = randomUUID();
        const iniciadaEn = new Date().toISOString();
        progreso = {
            tandaId,
            solicitudId: entrada.solicitudId || null,
            iniciadaEn,
            activo: true,
            estado: 'en_curso',
            porcentaje: 0,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: {
                fuente: 'computrabajo',
                consulta: terminoUnico,
                ubicacion: 'Argentina',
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

        capturaCiega = {
            tandaId,
            instanciaId: ID_INSTANCIA_PROCESO,
            iniciadaEn,
            finalizadaEn: null,
            versionContratoEvaluacion: VERSION_CONTRATO_EVALUACION,
            firmaCriteriosEvaluacion,
            modeloSolicitado: modeloEfectivo,
            maxEntradas: LIMITES_TANDA_ACOTADA.maxSolicitudesHttpIa,
            intentosHttpIaEsperados: 0,
            entradas: [],
        };

        return {
            tandaId,
            terminoUnico,
            modeloEfectivo,
            preferenciasFijadas,
            timeoutEscrituraMs: dependencias.timeoutEscrituraMs,
            guardia,
            lockScraping,
            lockEval,
        };
    } catch (error) {
        if (guardia) {
            guardia.cerrar('error_preparacion');
            liberarGuardiaActiva(guardia);
            if (guardiaActivaTanda === guardia) guardiaActivaTanda = null;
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

function construirResumenEvaluacion({
    resumenEval,
    ofertasInsertadas,
    guardia,
    fueCancelada = false,
    errorExcepcion = null,
}) {
    const mapaInsertadas = new Map(ofertasInsertadas.map(o => [Number(o.id), o]));
    const intentosPorOferta = new Map();
    for (const intento of guardia.resumen().intentosHttp || []) {
        if (!Number.isSafeInteger(intento.ofertaId)) continue;
        if (!intentosPorOferta.has(intento.ofertaId)) intentosPorOferta.set(intento.ofertaId, []);
        intentosPorOferta.get(intento.ofertaId).push(intento);
    }

    const detalleProcesado = (resumenEval?.detalle || []).map(item => {
        const id = Number(item.id);
        const origen = mapaInsertadas.get(id);
        const supersedida = Boolean(item.supersedida || item.estado === 'supersedida_concurrencia');
        const situacion = supersedida
            ? 'supersedida_concurrencia'
            : (item.situacion || (item.error ? 'sin_evaluar' : item.estado));
        const intentos = intentosPorOferta.get(id) || [];
        return {
            id,
            titulo: item.titulo,
            estado: item.estado,
            situacion,
            supersedida,
            porcentaje_match: item.porcentaje_match ?? null,
            error: Boolean(item.error),
            codigo_error: item.codigo_error || null,
            razon: item.razon || null,
            ...(item.ultimo_intento_evaluacion === 'perfil_por_confirmar' ? { ultimo_intento_evaluacion: 'perfil_por_confirmar' } : {}),
            cantidad_intentos_http: intentos.length,
            intentos_http: intentos.map(i => i.intento),
            longitud_descripcion: typeof origen?.descripcion === 'string' ? origen.descripcion.length : 0,
            huella_descripcion: huellaTexto(origen?.descripcion || ''),
        };
    });

    const idsProcesadosSet = new Set(detalleProcesado.map(item => item.id));
    const noProcesadas = ofertasInsertadas.filter(o => !idsProcesadosSet.has(Number(o.id)));
    const detalleNoProcesadas = noProcesadas.map(origen => {
        const id = Number(origen.id);
        const intentos = intentosPorOferta.get(id) || [];
        return {
            id,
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
                    : errorExcepcion
                        ? (errorExcepcion.codigo || 'ERROR_EVALUACION')
                        : null,
            razon: guardia.motivoCorte
                ? 'No procesada tras alcanzar el tope de la tanda acotada; permanece pendiente.'
                : fueCancelada
                    ? 'No procesada porque la evaluación fue cancelada; permanece pendiente.'
                    : errorExcepcion
                        ? 'No procesada tras una interrupción técnica del lote; permanece pendiente.'
                        : 'No procesada durante la tanda acotada; permanece pendiente.',
            cantidad_intentos_http: intentos.length,
            intentos_http: intentos.map(i => i.intento),
            longitud_descripcion: typeof origen.descripcion === 'string' ? origen.descripcion.length : 0,
            huella_descripcion: huellaTexto(origen.descripcion || ''),
        };
    });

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
    const sinEvaluarPorOferta = detalleProcesado.filter(item => !item.error && !item.supersedida && item.situacion === 'sin_evaluar');
    const sinEvaluar = sinEvaluarPorOferta.length;
    const perfilesPorConfirmar = sinEvaluarPorOferta.filter(item => item.ultimo_intento_evaluacion === 'perfil_por_confirmar').length;
    const sinDescripcion = sinEvaluarPorOferta.filter(item => {
        const origen = mapaInsertadas.get(item.id);
        return item.ultimo_intento_evaluacion !== 'perfil_por_confirmar' && origen
            && item.cantidad_intentos_http === 0 && !origen.descripcion?.trim() && !extraerRequisitosAdicionales(origen);
    }).length;

    const idsProcesados = detalleProcesado.map(item => item.id);
    const idsEvaluados = detalleProcesado
        .filter(item => !item.error && !item.supersedida && item.situacion !== 'sin_evaluar')
        .map(item => item.id);

    const huboSupersedidas = supersedidas > 0;
    const huboSinEvaluar = sinEvaluar > 0;
    const huboPendientesParciales = huboSupersedidas || huboSinEvaluar;

    const estadoEval = errorExcepcion
        ? 'error'
        : guardia.motivoCorte
            ? 'cortada'
            : fueCancelada
                ? 'cancelado'
                : erroresTecnicos > 0
                    ? 'error'
                    : huboPendientesParciales || resumenEval?.cierreLoteConfirmado === false
                        ? 'parcial'
                        : 'completado';

    const noProcesadasPorCorte = guardia.motivoCorte ? noProcesadas.length : 0;
    const noProcesadasPorCancelacion = (!guardia.motivoCorte && fueCancelada) ? noProcesadas.length : 0;
    const noProcesadasPorError = (!guardia.motivoCorte && !fueCancelada) ? noProcesadas.length : 0;

    return {
        evaluacion: {
            loteId: resumenEval?.loteId ?? progreso.evaluacion?.loteId ?? null,
            ...(typeof resumenEval?.cierreLoteConfirmado === 'boolean' ? { cierreLoteConfirmado: resumenEval.cierreLoteConfirmado } : {}),
            estado: estadoEval,
            total: ofertasInsertadas.length,
            procesadas: detalleProcesado.length,
            evaluadas: aprobadas + rechazadas + porConfirmar,
            porcentaje: ofertasInsertadas.length > 0 ? Math.round((detalleProcesado.length / ofertasInsertadas.length) * 100) : 100,
            idsProcesados,
            idsEvaluados,
            aprobadas,
            rechazadas,
            por_confirmar: porConfirmar,
            errores_tecnicos: erroresTecnicos,
            supersedidas,
            sin_evaluar: sinEvaluar,
            ...(perfilesPorConfirmar > 0 ? { perfiles_por_confirmar: perfilesPorConfirmar } : {}),
            no_procesadas_por_corte: noProcesadasPorCorte,
            no_procesadas_por_cancelacion: noProcesadasPorCancelacion,
            no_procesadas_por_error: noProcesadasPorError,
            ...(resumenEval?.metricas_lote ? { metricas_lote: structuredClone(resumenEval.metricas_lote) } : {}),
            detalle: [...detalleProcesado, ...detalleNoProcesadas],
        },
        detalleProcesado,
        erroresTecnicos,
        supersedidas,
        sinEvaluar,
        sinDescripcion,
        perfilesPorConfirmar,
        huboSupersedidas,
        huboSinEvaluar,
        huboPendientesParciales,
    };
}

/**
 * Ejecuto la tanda acotada ya preparada y garantizo liberación de guardia y locks en finally.
 */
async function ejecutarTandaAcotada(preparada) {
    const { terminoUnico, modeloEfectivo, preferenciasFijadas, timeoutEscrituraMs, guardia, lockScraping, lockEval } = preparada;
    let motivoCierre = null;
    let ofertasInsertadasActivas = [];
    let escrituraPendienteGuardado = null;

    try {
        // ── Paso 1: Extracción acotada en Computrabajo Argentina (1 término, pág. 1, sin Apify) ──
        actualizarPaso('computrabajo', 'procesando', 0);
        progreso.porcentaje = 10;

        const datosComputrabajo = await servicioScraping.ejecutarScrapingComputrabajo({
            terminos: [terminoUnico],
            maxResultados: LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo,
            maxPeticiones: LIMITES_TANDA_ACOTADA.maxPeticionesComputrabajo,
            maxPaginasPorTermino: LIMITES_TANDA_ACOTADA.maxPaginasComputrabajo,
            maxDetallesPorTermino: LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo,
            controlRedireccion: {
                hostsPermitidos: HOSTS_COMPUTRABAJO_PERMITIDOS,
                maxPeticionesHttp: LIMITES_TANDA_ACOTADA.maxPeticionesComputrabajo,
                maxSaltosPorSolicitud: 3,
                codigosCorteProveedor: CODIGOS_CORTE_PROVEEDOR_COMPUTRABAJO,
            },
            signal: guardia.signal,
            timeoutMs: Math.min(60_000, Math.max(1000, guardia.tiempoRestanteMs())),
        });

        const ofertasCrudasElegibles = Array.isArray(datosComputrabajo) ? datosComputrabajo : [];
        const metricasComputrabajo = datosComputrabajo?.metricas || {};
        const ofertasFiltradas = filtrarOfertasPorIdioma(ofertasCrudasElegibles);
        const descartadasIdioma = (metricasComputrabajo.idiomaDescartadas || 0) + (ofertasCrudasElegibles.length - ofertasFiltradas.length);

        const erroresComputrabajo = (metricasComputrabajo.errores || []).map(err => ({ tipo: err.tipo, ...(err.codigoHttp ? { codigoHttp: err.codigoHttp } : {}) }));
        const corteProveedorExtraccion = metricasComputrabajo.corteProveedor
            || erroresComputrabajo.find(err => err.tipo === 'limite_solicitudes' || CODIGOS_CORTE_PROVEEDOR_COMPUTRABAJO.includes(err.codigoHttp))
            || null;
        const estadoBrutoComputrabajo = metricasComputrabajo.estado || (ofertasFiltradas.length ? 'completada' : 'sin_resultados');
        const soloTopeIntencional = erroresComputrabajo.length === 0
            && !corteProveedorExtraccion
            && ['limite_paginas', 'limite_peticiones', 'limite_resultados'].includes(metricasComputrabajo.motivoFinalizacion);
        const estadoExtraccion = corteProveedorExtraccion
            ? 'error'
            : soloTopeIntencional
                ? (ofertasFiltradas.length ? 'completada' : 'sin_resultados')
                : estadoBrutoComputrabajo;

        progreso.extraccion = {
            fuente: 'computrabajo',
            consulta: terminoUnico,
            ubicacion: 'Argentina',
            estado: estadoExtraccion,
            peticiones: metricasComputrabajo.peticionesRealizadas ?? 0,
            recibidasCrudas: metricasComputrabajo.totalCrudos ?? ofertasCrudasElegibles.length,
            elegibles: ofertasFiltradas.length,
            descartadasIdioma,
            duplicadasIntraRun: metricasComputrabajo.duplicadasDescartadas ?? 0,
            errores: erroresComputrabajo,
            ...(corteProveedorExtraccion ? { corteProveedor: corteProveedorExtraccion } : {}),
        };

        const falloExtraccion = Boolean(
            corteProveedorExtraccion
            || (['error', 'timeout', 'sin_credenciales'].includes(estadoExtraccion) && ofertasFiltradas.length === 0)
        );
        const extraccionParcial = Boolean(
            !corteProveedorExtraccion
            && !falloExtraccion
            && (['parcial', 'timeout'].includes(estadoExtraccion) || erroresComputrabajo.length > 0)
        );
        if (falloExtraccion && !guardia.estaDetenida()) {
            const codigoCorte = corteProveedorExtraccion?.codigoHttp;
            const motivoExtraccion = corteProveedorExtraccion
                ? `corte_proveedor_${codigoCorte || 'http'}`
                : (metricasComputrabajo.motivoFinalizacion || 'error_extraccion');
            actualizarPaso('computrabajo', 'error', ofertasFiltradas.length, motivoExtraccion);
            actualizarPaso(
                'guardado',
                'omitida',
                0,
                corteProveedorExtraccion
                    ? 'Detenido por corte de acceso o cuota del proveedor.'
                    : 'Sin ofertas elegibles tras error de extracción.'
            );
            actualizarPaso('evaluacion', 'omitida', 0, 'Sin altas para evaluar.');
            progreso.guardado = {
                modo: 'solo_nuevas',
                duplicadasOmitidas: 0,
                historicasActualizadas: 0,
                insertadas: 0,
                omitidasPorTope: 0,
                omitidasPorDetencion: corteProveedorExtraccion ? ofertasFiltradas.length : 0,
                erroresGuardado: 0,
                pendientesConciliar: [],
                idsInsertados: [],
            };
            progreso.evaluacion = {
                loteId: null,
                estado: 'omitida',
                total: 0,
                procesadas: 0,
                evaluadas: 0,
                porcentaje: 0,
                idsProcesados: [],
                idsEvaluados: [],
                aprobadas: 0,
                rechazadas: 0,
                por_confirmar: 0,
                errores_tecnicos: 0,
                supersedidas: 0,
                sin_evaluar: 0,
                no_procesadas_por_corte: 0,
                no_procesadas_por_cancelacion: 0,
                no_procesadas_por_error: 0,
                detalle: [],
            };
            motivoCierre = corteProveedorExtraccion
                ? `corte_proveedor_${codigoCorte || 'http'}`
                : 'error_extraccion';
            progreso.estado = 'error';
            progreso.error = corteProveedorExtraccion
                ? `Extracción detenida por respuesta HTTP ${codigoCorte || 'de corte'} del proveedor Computrabajo; no se guardaron ofertas ni se llamó a DeepSeek.`
                : 'No pude completar la consulta acotada a Computrabajo.';
            progreso.porcentaje = 100;
        } else if (guardia.estaDetenida()) {
            if (guardia.tiempoAgotado() && !guardia.motivoCorte) guardia.cerrar('tiempo_agotado');
            const estadoPasoExtraccion = falloExtraccion
                ? 'error'
                : (['parcial', 'timeout'].includes(estadoExtraccion) ? 'parcial' : 'completada');
            actualizarPaso('computrabajo', estadoPasoExtraccion, ofertasFiltradas.length, falloExtraccion ? (guardia.motivoCorte || 'tiempo_agotado') : undefined);
            actualizarPaso('guardado', 'omitida', 0, 'Tiempo agotado antes de iniciar el guardado.');
            actualizarPaso('evaluacion', 'omitida', 0, 'Sin altas para evaluar.');
            progreso.guardado = {
                modo: 'solo_nuevas',
                duplicadasOmitidas: 0,
                historicasActualizadas: 0,
                insertadas: 0,
                omitidasPorTope: 0,
                omitidasPorDetencion: ofertasFiltradas.length,
                erroresGuardado: 0,
                pendientesConciliar: [],
                idsInsertados: [],
            };
            progreso.evaluacion = {
                loteId: null,
                estado: 'omitida',
                total: 0,
                procesadas: 0,
                evaluadas: 0,
                porcentaje: 0,
                idsProcesados: [],
                idsEvaluados: [],
                aprobadas: 0,
                rechazadas: 0,
                por_confirmar: 0,
                errores_tecnicos: 0,
                supersedidas: 0,
                sin_evaluar: 0,
                no_procesadas_por_corte: 0,
                no_procesadas_por_cancelacion: 0,
                no_procesadas_por_error: 0,
                detalle: [],
            };
            motivoCierre = guardia.motivoCorte || 'tiempo_agotado';
            progreso.estado = 'cortada';
            progreso.porcentaje = 100;
        } else {
        actualizarPaso(
            'computrabajo',
            extraccionParcial ? 'parcial' : 'completada',
            ofertasFiltradas.length,
            extraccionParcial
                ? `${erroresComputrabajo.length > 0 ? erroresComputrabajo.length + ' error(es) parcial(es)' : 'Extracción parcial'} durante la consulta.`
                : undefined
        );
        progreso.porcentaje = 35;

        // ── Paso 2: Guardado estrictamente solo-nuevas (máx. 5), sin tocar históricos ni exceder plazo ──
        actualizarPaso('guardado', 'procesando', 0);
        const persistencia = await guardarLoteOfertasAislado(ofertasFiltradas, modeloOferta, {
            soloNuevas: true,
            maxNuevas: LIMITES_TANDA_ACOTADA.maxOfertasNuevas,
            guardia,
            ...(timeoutEscrituraMs !== undefined ? { timeoutEscrituraMs } : {}),
        });
        escrituraPendienteGuardado = persistencia.escrituraPendiente || null;

        let duplicadasFinal = persistencia.duplicadas;
        let insertadasFinal = persistencia.guardadas;
        let omitidasPorDetencionFinal = persistencia.omitidasPorDetencion || 0;
        let erroresGuardadoFinal = persistencia.errores;
        const pendientesConciliarFinal = [...(persistencia.pendientesConciliar || [])];
        const idsInsertadosFinal = [...persistencia.idsInsertados];
        const idsVistosFinal = new Set(idsInsertadosFinal);
        const ofertasInsertadasFinal = [...persistencia.ofertasInsertadas];

        progreso.guardado = {
            modo: 'solo_nuevas',
            duplicadasOmitidas: duplicadasFinal,
            historicasActualizadas: 0,
            insertadas: insertadasFinal,
            omitidasPorTope: persistencia.omitidasPorTope,
            omitidasPorDetencion: omitidasPorDetencionFinal,
            erroresGuardado: erroresGuardadoFinal,
            pendientesConciliar: [...pendientesConciliarFinal],
            idsInsertados: [...idsInsertadosFinal],
        };

        let errorPendienteFueGlobal = false;
        let registroPendienteEnVuelo = null;
        if (escrituraPendienteGuardado?.promesa) {
            // Mantengo la tanda activa y ambos bloqueos retenidos hasta confirmar el término de la operación en BD,
            // y reconcilio su resultado en el balance final antes de cerrar (sin iniciar IA).
            const pendienteEnVuelo = escrituraPendienteGuardado;
            escrituraPendienteGuardado = null;
            registroPendienteEnVuelo = pendienteEnVuelo.registro || null;
            progreso.estado = 'esperando_confirmacion_guardado';
            try {
                const resultadoTardio = await pendienteEnVuelo.promesa;
                const quitarRegistroPendiente = () => {
                    const pos = pendientesConciliarFinal.indexOf(pendienteEnVuelo.registro);
                    if (pos !== -1) pendientesConciliarFinal.splice(pos, 1);
                };
                if (resultadoTardio && resultadoTardio.es_nueva === true && resultadoTardio.resultado_persistencia === 'insertada') {
                    const idTardio = Number(resultadoTardio.id);
                    if (Number.isSafeInteger(idTardio) && idTardio > 0 && !idsVistosFinal.has(idTardio)) {
                        idsVistosFinal.add(idTardio);
                        idsInsertadosFinal.push(idTardio);
                        ofertasInsertadasFinal.push(resultadoTardio);
                        insertadasFinal += 1;
                        quitarRegistroPendiente();
                        erroresGuardadoFinal = Math.max(0, erroresGuardadoFinal - 1);
                    } else if (pendienteEnVuelo.registro) {
                        pendienteEnVuelo.registro.confirmacionPendiente = false;
                        pendienteEnVuelo.registro.resultadoTardio = 'id_invalido_o_duplicado';
                    }
                } else if (resultadoTardio && resultadoTardio.es_nueva === false && resultadoTardio.resultado_persistencia === 'omitida_duplicada') {
                    duplicadasFinal += 1;
                    quitarRegistroPendiente();
                    erroresGuardadoFinal = Math.max(0, erroresGuardadoFinal - 1);
                } else if (pendienteEnVuelo.registro) {
                    pendienteEnVuelo.registro.confirmacionPendiente = false;
                    pendienteEnVuelo.registro.resultadoTardio = 'resultado_no_verificable';
                }
            } catch (errEscritura) {
                if (errEscritura?.codigo === 'TIEMPO_TANDA_AGOTADO' || errEscritura?.esLimiteGlobal === true) {
                    errorPendienteFueGlobal = true;
                }
                if (errEscritura?.antesDeInsert === true) {
                    // Abandonada antes de emitir el INSERT: cero filas escritas, pasa a detenidas sin intentar.
                    const pos = pendientesConciliarFinal.indexOf(pendienteEnVuelo.registro);
                    if (pos !== -1) pendientesConciliarFinal.splice(pos, 1);
                    omitidasPorDetencionFinal += 1;
                    erroresGuardadoFinal = Math.max(0, erroresGuardadoFinal - 1);
                } else if (pendienteEnVuelo.registro) {
                    pendienteEnVuelo.registro.confirmacionPendiente = false;
                    pendienteEnVuelo.registro.resultadoTardio = 'rechazada_en_bd';
                }
            }
        }

        // Regla única de prioridad tras conciliar cualquier escritura pendiente y antes de armar balance/resumen:
        // si al confirmar ya venció el plazo global de 10 minutos, prevalece el corte global en estado, motivos, detalle y pendientes;
        // con margen global disponible, se preserva el timeout individual de escritura.
        const guardadoDetenidoPorTiempo = Boolean(
            persistencia.detenidoPorTiempo
            || errorPendienteFueGlobal
            || guardia.tiempoAgotado()
            || guardia.motivoCorte === 'tiempo_agotado'
        );
        const guardadoDetenidoPorTimeoutEscritura = Boolean(
            !guardadoDetenidoPorTiempo
            && persistencia.detenidoPorTimeoutEscritura
        );
        const guardadoDetenido = Boolean(
            persistencia.detenidoPorError
            || persistencia.errores > 0
            || erroresGuardadoFinal > 0
            || guardadoDetenidoPorTiempo
            || guardadoDetenidoPorTimeoutEscritura
            || guardia.estaDetenida()
        );

        if (guardadoDetenidoPorTiempo && registroPendienteEnVuelo && pendientesConciliarFinal.includes(registroPendienteEnVuelo)) {
            registroPendienteEnVuelo.motivo = 'escritura_incierta_tiempo_agotado';
        }

        progreso.guardado = {
            modo: 'solo_nuevas',
            duplicadasOmitidas: duplicadasFinal,
            historicasActualizadas: 0,
            insertadas: insertadasFinal,
            omitidasPorTope: persistencia.omitidasPorTope,
            omitidasPorDetencion: omitidasPorDetencionFinal,
            erroresGuardado: erroresGuardadoFinal,
            pendientesConciliar: pendientesConciliarFinal.map(r => ({ ...r })),
            idsInsertados: [...idsInsertadosFinal],
        };

        const motivoPasoGuardado = guardadoDetenidoPorTiempo
            ? 'Guardado detenido por vencimiento del plazo global de 10 minutos.'
            : guardadoDetenidoPorTimeoutEscritura
                ? 'Guardado detenido por timeout individual de escritura en BD; requiere conciliación.'
                : erroresGuardadoFinal > 0
                    ? `${erroresGuardadoFinal} error(es) de guardado; detenido para conciliar sin superar el tope.`
                    : undefined;
        actualizarPaso(
            'guardado',
            guardadoDetenido ? 'error' : 'completada',
            insertadasFinal,
            motivoPasoGuardado
        );
        progreso.porcentaje = 55;

        const ofertasInsertadas = ofertasInsertadasFinal;
        const idsInsertados = idsInsertadosFinal;
        ofertasInsertadasActivas = ofertasInsertadas;

        if (guardadoDetenido || ofertasInsertadas.length === 0) {
            const motivoOmisionEval = guardadoDetenidoPorTiempo
                ? 'Evaluación omitida: se agotó el plazo global de 10 minutos.'
                : guardadoDetenidoPorTimeoutEscritura
                    ? 'Evaluación omitida: timeout individual de escritura en BD; conciliá la operación antes de continuar.'
                    : guardadoDetenido
                        ? 'Evaluación omitida: se detuvo el guardado ante error o escritura incierta; conciliá las altas antes de continuar.'
                        : 'Cero ofertas nuevas insertadas.';
            actualizarPaso('evaluacion', 'omitida', 0, motivoOmisionEval);
            const detalleOmitidas = ofertasInsertadas.map(origen => ({
                id: Number(origen.id),
                titulo: origen.titulo,
                estado: 'pendiente',
                situacion: 'sin_evaluar',
                supersedida: false,
                porcentaje_match: null,
                error: false,
                codigo_error: guardadoDetenidoPorTiempo ? 'CORTADA_POR_TOPE' : 'OMITIDA_POR_DETENCION_GUARDADO',
                razon: motivoOmisionEval,
                cantidad_intentos_http: 0,
                intentos_http: [],
                longitud_descripcion: typeof origen.descripcion === 'string' ? origen.descripcion.length : 0,
                huella_descripcion: huellaTexto(origen.descripcion || ''),
            }));
            progreso.evaluacion = {
                loteId: null,
                estado: 'omitida',
                total: ofertasInsertadas.length,
                procesadas: 0,
                evaluadas: 0,
                porcentaje: ofertasInsertadas.length > 0 ? 0 : 100,
                idsProcesados: [],
                idsEvaluados: [],
                aprobadas: 0,
                rechazadas: 0,
                por_confirmar: 0,
                errores_tecnicos: 0,
                supersedidas: 0,
                sin_evaluar: 0,
                no_procesadas_por_corte: guardadoDetenidoPorTiempo ? ofertasInsertadas.length : 0,
                no_procesadas_por_cancelacion: 0,
                no_procesadas_por_error: (!guardadoDetenidoPorTiempo && guardadoDetenido) ? ofertasInsertadas.length : 0,
                detalle: detalleOmitidas,
            };
            motivoCierre = guardadoDetenidoPorTiempo
                ? 'tiempo_agotado'
                : guardadoDetenidoPorTimeoutEscritura
                    ? 'timeout_escritura'
                    : guardadoDetenido
                        ? 'error_guardado'
                        : extraccionParcial
                            ? 'sin_ofertas_nuevas_extraccion_parcial'
                            : 'sin_ofertas_nuevas';
            guardia.cerrar(motivoCierre);
            progreso.estado = guardadoDetenidoPorTiempo
                ? 'cortada'
                : guardadoDetenido
                    ? 'error'
                    : extraccionParcial
                        ? 'parcial'
                        : 'completada';
            if (guardadoDetenidoPorTimeoutEscritura) {
                progreso.error = 'El guardado se detuvo por timeout individual de escritura en BD; no se enviaron solicitudes a DeepSeek.';
            } else if (guardadoDetenido && !guardadoDetenidoPorTiempo) {
                progreso.error = 'El guardado se detuvo ante un error o escritura incierta; no se enviaron solicitudes a DeepSeek.';
            }
            progreso.porcentaje = 100;
        } else {
        // ── Paso 3: Evaluación exclusiva de los IDs insertados en esta misma corrida ──
        actualizarPaso('evaluacion', 'procesando', 0);
        const idsPermitidos = new Set(idsInsertados);

        const resumenEval = await servicioEvaluacion.evaluarOfertasPendientes(
            ofertasInsertadas,
            snapshot => {
                progreso.evaluacion = {
                    ...snapshot,
                    loteId: snapshot.loteId ?? progreso.evaluacion?.loteId ?? null,
                    idsProcesados: progreso.evaluacion?.idsProcesados || [],
                    idsEvaluados: progreso.evaluacion?.idsEvaluados || [],
                };
                progreso.limites = guardia.resumen();
                progreso.porcentaje = Math.min(95, 55 + Math.round((snapshot.porcentaje || 0) * 0.4));
            },
            {
                guardiaIa: guardia,
                idsPermitidos,
                soloLecturaPreferencias: true,
                preferenciasFijadas,
                modeloFijado: modeloEfectivo,
                alCambiarEscritura: enCurso => { escrituraEvaluacionEnCurso = enCurso; },
            }
        );
        const cierreNoConfirmado = resumenEval.cierreLoteConfirmado === false;
        if (cierreNoConfirmado) progreso.error = AVISO_CIERRE_LOTE_NO_CONFIRMADO;

        const fueCancelada = !guardia.motivoCorte && (resumenEval.estado === 'cancelado' || Boolean(resumenEval.cancelada) || guardia.cancelada);
        if (fueCancelada && !guardia.cerrada) {
            guardia.cerrar('cancelada');
        }

        const construido = construirResumenEvaluacion({
            resumenEval,
            ofertasInsertadas,
            guardia,
            fueCancelada,
        });
        progreso.evaluacion = construido.evaluacion;

        const huboErrores = construido.erroresTecnicos > 0;
        const motivoParcial = construido.huboSupersedidas && construido.huboSinEvaluar
            ? 'completada_con_pendientes'
            : construido.huboSupersedidas
                ? 'completada_con_supersedidas'
                : 'completada_con_sin_evaluar';
        motivoCierre = guardia.motivoCorte
            || (fueCancelada
                ? 'cancelada'
                : huboErrores
                    ? 'completada_con_errores'
                    : cierreNoConfirmado
                        ? 'cierre_lote_no_confirmado'
                        : construido.huboPendientesParciales
                            ? motivoParcial
                            : extraccionParcial
                                ? 'completada_con_extraccion_parcial'
                                : 'completada');
        const estadoPasoEval = guardia.motivoCorte
            ? 'error'
            : fueCancelada
                ? 'cancelada'
                : construido.erroresTecnicos > 0
                    ? 'error'
                    : construido.huboPendientesParciales || cierreNoConfirmado
                        ? 'parcial'
                        : 'completada';
        const motivosPendientes = [];
        if (construido.huboSupersedidas) motivosPendientes.push(`${construido.supersedidas} evaluación(es) supersedida(s) por edición concurrente.`);
        if (construido.sinDescripcion) motivosPendientes.push(`${construido.sinDescripcion} oferta(s) sin evaluar por falta de descripción.`);
        const conInformacionInsuficiente = construido.sinEvaluar - construido.sinDescripcion - construido.perfilesPorConfirmar;
        if (conInformacionInsuficiente) motivosPendientes.push(`${conInformacionInsuficiente} oferta(s) sin evaluar por información insuficiente.`);
        if (construido.perfilesPorConfirmar) motivosPendientes.push(`${construido.perfilesPorConfirmar} oferta(s) sin evaluar por perfil por confirmar.`);
        const motivoPasoEval = guardia.motivoCorte
            || (fueCancelada
                ? 'Evaluación cancelada por el usuario.'
                : motivosPendientes.length > 0
                    ? motivosPendientes.join(' ')
                    : undefined);
        actualizarPaso('evaluacion', estadoPasoEval, construido.detalleProcesado.length, motivoPasoEval);
        progreso.estado = guardia.motivoCorte
            ? 'cortada'
            : fueCancelada
                ? 'cancelada'
                : (huboErrores || construido.huboPendientesParciales || extraccionParcial || cierreNoConfirmado)
                    ? 'parcial'
                    : 'completada';
        progreso.porcentaje = 100;
        }
        }
    } catch (error) {
        const fueCancelada = !guardia.motivoCorte && Boolean(error?.resumenParcial?.cancelada || guardia.cancelada);
        if (ofertasInsertadasActivas.length > 0) {
            const parcial = construirResumenEvaluacion({
                resumenEval: error?.resumenParcial || { detalle: [], loteId: progreso.evaluacion?.loteId ?? null },
                ofertasInsertadas: ofertasInsertadasActivas,
                guardia,
                fueCancelada,
                errorExcepcion: error,
            });
            progreso.evaluacion = parcial.evaluacion;
            actualizarPaso('evaluacion', 'error', parcial.detalleProcesado.length, error.message || 'Error en evaluación.');
        }
        motivoCierre = guardia.motivoCorte || (fueCancelada
            ? 'cancelada' : error?.codigo === 'ERROR_REGISTRO_LOTE' ? 'error_registro_lote' : 'error_inesperado');
        progreso.estado = fueCancelada ? 'cancelada' : 'error';
        progreso.error = error.message || 'Error inesperado en la tanda acotada.';
        if (progreso.evaluacion?.cierreLoteConfirmado === false) {
            progreso.error += ` ${AVISO_CIERRE_LOTE_NO_CONFIRMADO}`;
        }
        progreso.porcentaje = 100;
        throw error;
    } finally {
        guardia.cerrar(motivoCierre || 'finalizada');
        if (escrituraPendienteGuardado?.promesa) {
            try { await escrituraPendienteGuardado.promesa; } catch (_err) { /* sin acción */ }
        }
        progreso.limites = {
            ...guardia.resumen(),
            motivoCierre: motivoCierre || guardia.motivoCorte || 'finalizada',
        };
        if (capturaCiega && capturaCiega.tandaId === progreso.tandaId) {
            capturaCiega.entradas = guardia.obtenerCapturasCiegas();
            capturaCiega.intentosHttpIaEsperados = progreso.limites?.solicitudesHttpUsadas ?? capturaCiega.entradas.length;
            capturaCiega.finalizadaEn = new Date().toISOString();
        }
        progreso.activo = false;
        if (guardiaActivaTanda === guardia) guardiaActivaTanda = null;
        liberarGuardiaActiva(guardia);
        tandaEnCurso = false;
        await liberarLocks(lockEval, lockScraping);
    }

    return obtenerProgresoTandaAcotada();
}

function _resetearEstado() {
    liberarGuardiaActiva();
    guardiaActivaTanda = null;
    tandaEnCurso = false;
    escrituraEvaluacionEnCurso = false;
    progreso = crearEstadoInicial();
    capturaCiega = null;
}

module.exports = {
    LIMITES_TANDA_ACOTADA,
    prepararTandaAcotada,
    ejecutarTandaAcotada,
    obtenerProgresoTandaAcotada,
    obtenerCapturaCiegaTandaAcotada,
    tandaAcotadaEnProgreso,
    _resetearEstado,
};
