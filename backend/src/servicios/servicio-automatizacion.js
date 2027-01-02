// Servicio de automatización — ejecuta scraping + evaluación periódicamente.
//
// ¿Qué es un cron job? Pensalo como una alarma programada:
// "Cada martes a las 20:00, soná y hacé esto". En nuestro caso, la alarma dispara:
// 1. Scrapear las plataformas activas definidas en el registry.
// 2. Guardar las ofertas nuevas en la BD.
// 3. Evaluar las pendientes con DeepSeek.
//
// Usamos `node-cron` que implementa la sintaxis cron de Linux:
// ┌───────────── minuto (0-59)
// │ ┌───────────── hora (0-23)
// │ │ ┌───────────── día del mes (1-31)
// │ │ │ ┌───────────── mes (1-12)
// │ │ │ │ ┌───────────── día de la semana (0-7, 0 y 7 = domingo)
// │ │ │ │ │
// * * * * *
//
// '0 0 */3 * *' = "A las 00:00, cada 3 días"
//
// ¿Por qué no usar setInterval? Porque cron es más expresivo y resistente:
// - setInterval mide "cada X milisegundos desde que arrancó".
// - cron mide "a estas horas exactas del reloj".
// Si el servidor se reinicia, setInterval pierde la cuenta, cron no.
//
// Cada ciclo usa las fuentes habilitadas al resolver su configuración desde el registro.
// Los scrapers se vinculan por id en el mapa local SCRAPERS.

const { randomUUID } = require('node:crypto');
const cron = require('node-cron');
const servicioScraping = require('./servicio-scraping');
const servicioEvaluacion = require('./servicio-evaluacion');
const bloqueo = require('../utils/bloqueo-concurrente');
const { hayGuardiaActiva } = require('../utils/guardia-tanda-acotada');
const resultadosFuente = require('./servicio-resultados-fuente');
const modeloCron = require('../modelos/configuracion-cron');
const historial = require('../modelos/ejecucion-busqueda');
const { resolverConfiguraciones, validarOpciones } = require('./servicio-configuracion-busqueda');
const { PLATAFORMAS, normalizarIdPlataforma } = require('../config/plataformas');

const servicioNotificacionEmail = require('./servicio-notificacion-email');

// ── Mapa local de scrapers: vincula cada id de plataforma con su función ──
// No está en config/plataformas.js porque eso crearía una dependencia circular
// entre config y servicios. Este mapa es la "pista de ejecución" del servicio.
const SCRAPERS = {
    getonbrd: 'ejecutarScrapingGetonbrd',
    linkedin: 'ejecutarScrapingLinkedin',
    computrabajo: 'ejecutarScrapingComputrabajo',
    indeed: 'ejecutarScrapingIndeed',
    bumeran: 'ejecutarScrapingBumeran',
    glassdoor: 'ejecutarScrapingGlassdoor',
    jooble: 'ejecutarScrapingJooble',
    remotive: 'ejecutarScrapingRemotive',
    remoteok: 'ejecutarScrapingRemoteOK',
    adzuna: 'ejecutarScrapingAdzuna',
};

// Expresión cron por defecto: todos los martes a las 20:00 (8 PM) hora Argentina (ART).
const EXPRESION_CRON_DEFECTO = '0 20 * * 2';
const TIMEZONE_CRON = 'America/Argentina/Buenos_Aires';

// ── Pesos fijos para pasos que no son scraping ──
// Evaluación consume más tiempo (llamadas a DeepSeek), por eso tiene peso mayor.
// Guardado es rápido (inserts en BD), peso mínimo.
const PESO_EVALUACION = 15;
const PESO_GUARDADO = 3;
// El porcentaje restante (100 - 15 - 3 = 82) se reparte entre las plataformas activas.
const PESO_SCRAPING_TOTAL = 100 - PESO_EVALUACION - PESO_GUARDADO;

// Estado interno del servicio — guardo el cron activo y los resultados.
// Esto es un "singleton": un único objeto compartido por todo el proceso.
let estado = {
    cronActivo: null,
    expresionCron: null,
    ultimaEjecucion: null,
    ultimoResultado: null,
};

// Progreso del ciclo completo — lo usa el frontend para mostrar la barra de carga.
// Se reinicia al iniciar cada ciclo y queda disponible hasta el próximo.
let progreso = {
    activo: false,
    pasos: [],
    porcentaje: 0,
};
let lockScrapingCiclo = null;
let conciliacionPendiente = false;

async function conciliarHistorialSiPendiente(cliente) {
    if (!conciliacionPendiente) return;
    try {
        await historial.interrumpirPendientes(cliente);
        conciliacionPendiente = false;
    } catch {
        throw Object.assign(new Error('No pude conciliar el historial pendiente; no inicié el ciclo.'), { statusCode: 503 });
    }
}

async function liberarLockScraping() {
    const lock = lockScrapingCiclo;
    lockScrapingCiclo = null;
    if (lock?.ok) await bloqueo.liberarBloqueoSeguro(lock.client, bloqueo.CLAVES.OPERACION_SCRAPING);
}

function errorCiclo(mensaje, statusCode = 400) {
    return Object.assign(new Error(mensaje), { statusCode });
}

function validarOpcionesCiclo(opciones = {}, { permitirSeleccionManual = true } = {}) {
    if (!opciones || typeof opciones !== 'object' || Array.isArray(opciones)) {
        throw errorCiclo('Las opciones del ciclo deben ser un objeto.');
    }
    const { fuentes, incluirEvaluacion, ...opcionesBusqueda } = opciones;
    if (!permitirSeleccionManual && (fuentes !== undefined || incluirEvaluacion !== undefined)) {
        throw errorCiclo('La selección manual de fuentes o la omisión de evaluación no están permitidas en este contexto.');
    }
    if (incluirEvaluacion !== undefined && typeof incluirEvaluacion !== 'boolean') {
        throw errorCiclo('incluirEvaluacion debe ser un booleano.');
    }
    if (Object.keys(opcionesBusqueda).length > 0) {
        validarOpciones(opcionesBusqueda);
    }
    let fuentesSeleccionadas = null;
    if (fuentes !== undefined) {
        const maxFuentes = Object.keys(PLATAFORMAS).length;
        if (!Array.isArray(fuentes) || fuentes.length === 0 || fuentes.length > maxFuentes) {
            throw errorCiclo('fuentes debe ser una lista no vacía de plataformas habilitadas.');
        }
        fuentesSeleccionadas = new Set();
        for (const entrada of fuentes) {
            if (typeof entrada !== 'string' || !entrada.trim()) {
                throw errorCiclo('Cada fuente debe ser un identificador de plataforma no vacío.');
            }
            const id = normalizarIdPlataforma(entrada.trim());
            if (!id || !SCRAPERS[id]) {
                throw errorCiclo(`La fuente solicitada no existe o no es ejecutable: ${entrada.trim()}.`);
            }
            if (!PLATAFORMAS[id]?.activa) {
                throw errorCiclo(`La fuente solicitada no está habilitada: ${PLATAFORMAS[id]?.label || id}.`);
            }
            if (fuentesSeleccionadas.has(id)) {
                throw errorCiclo(`La fuente está duplicada en la selección: ${id}.`);
            }
            fuentesSeleccionadas.add(id);
        }
    }
    return {
        fuentesSeleccionadas,
        incluirEvaluacion: incluirEvaluacion ?? true,
        opcionesBusqueda,
    };
}

function armarPasosProgreso(fuentes, incluirEvaluacion = true) {
    const pasos = [
        ...fuentes.map(({ resumen }) => ({
            nombre: resumen.plataforma, label: resumen.nombre, estado: 'pendiente', extraidas: 0,
        })),
        { nombre: 'guardado', label: 'Guardando en BD', estado: 'pendiente', extraidas: 0 },
    ];
    if (incluirEvaluacion) {
        pasos.push({ nombre: 'evaluacion', label: 'Evaluación IA', estado: 'pendiente', extraidas: 0 });
    }
    return pasos;
}

/**
 * Retorna el progreso actual del ciclo en ejecución.
 * Si no hay ciclo activo, retorna el último estado conocido.
 *
 * @returns {Object} Estado del progreso.
 */
function obtenerProgreso() {
    return {
        ...progreso,
        pasos: progreso.pasos.map(p => ({ ...p })),
        ...(progreso.evaluacion && { evaluacion: {
            ...progreso.evaluacion,
            ...(progreso.evaluacion.resultados && { resultados: { ...progreso.evaluacion.resultados } }),
        } }),
    };
}

/** Reservo el ciclo antes de leer preferencias para evitar dos aceptaciones simultáneas. */
async function prepararCiclo(opciones = {}, modo = {}) {
    if (cicloEnProgreso()) {
        throw Object.assign(new Error('Ya hay un ciclo de automatización en curso.'), {
            statusCode: 409, cicloId: progreso.cicloId,
        });
    }
    if (hayGuardiaActiva()) {
        throw Object.assign(new Error('Ya hay una tanda acotada en curso.'), {
            statusCode: 409,
        });
    }
    const { fuentesSeleccionadas, incluirEvaluacion, opcionesBusqueda } = validarOpcionesCiclo(opciones, modo);
    const progresoPrevio = progreso;
    progreso = {
        cicloId: randomUUID(),
        activo: true,
        pasos: [],
        porcentaje: 0,
        configuracion: [],
        evaluacion: null,
        ...(incluirEvaluacion === false ? { soloExtraccion: true } : {}),
    };
    try {
        const configuraciones = await resolverConfiguraciones(opcionesBusqueda, { omitirIncompatibles: true });
        const lock = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.OPERACION_SCRAPING);
        if (!lock.ok) {
            throw Object.assign(new Error('Ya hay una operación de scraping o tanda acotada en curso.'), {
                statusCode: 409,
            });
        }
        lockScrapingCiclo = lock;
        await conciliarHistorialSiPendiente(lock.client);
        const todasHabilitadas = Object.values(configuraciones).filter(({ resumen }) => resumen.habilitada);
        const fuentes = fuentesSeleccionadas
            ? todasHabilitadas.filter(({ resumen }) => fuentesSeleccionadas.has(resumen.plataforma))
            : todasHabilitadas;
        if (fuentesSeleccionadas) {
            if (fuentes.length !== fuentesSeleccionadas.size) {
                throw errorCiclo('Una o más fuentes seleccionadas ya no están habilitadas.');
            }
            const noEjecutables = fuentes
                .filter(({ resumen }) => !resumen.ejecutable || Boolean(resumen.motivoOmision))
                .map(({ resumen }) => resumen.nombre || resumen.plataforma);
            if (noEjecutables.length > 0) {
                throw errorCiclo(`Una o más fuentes seleccionadas no son ejecutables con la configuración actual: ${noEjecutables.join(', ')}.`);
            }
        }
        progreso.pasos = armarPasosProgreso(fuentes, incluirEvaluacion);
        progreso.configuracion = fuentes.map(({ resumen }) => resumen);
        return fuentes;
    } catch (error) {
        await liberarLockScraping();
        if (error.statusCode === 400) {
            progreso = progresoPrevio;
            throw error;
        }
        if (error.statusCode !== 409) {
            progreso.estado = 'error';
            progreso.error = 'No pude preparar el ciclo.';
        }
        progreso.activo = false;
        throw error;
    }
}

/**
 * Ejecuto un ciclo completo de scraping + guardado + evaluación.
 *
 * Este es el "corazón" de la automatización. Se llama cada vez que el cron
 * dispara, o manualmente desde la API.
 *
 * Diseño resiliente: si una plataforma falla, sigo con la otra.
 * Si la evaluación falla, el scraping ya se guardó igual.
 * Nunca un error parcial tira abajo todo el ciclo.
 *
 * @returns {Object} Resumen completo del ciclo ejecutado.
 */
async function ejecutarCicloCompleto(opciones = {}, fuentesPreparadas, tipo = 'ciclo_manual') {
    const permitirSeleccionManual = tipo !== 'cron';
    const incluirEvaluacion = permitirSeleccionManual ? opciones?.incluirEvaluacion !== false : true;
    const fuentes = fuentesPreparadas || await prepararCiclo(opciones, { permitirSeleccionManual });
    let resultado;
    try {
        resultado = await resultadosFuente.conHistorial(tipo, () => ejecutarCicloRegistrado(fuentes, { incluirEvaluacion }))
            .finally(liberarLockScraping);
        if (resultado.historial.guardado) {
            progreso.estado = resultado.estado;
            progreso.porcentaje = 100;
        } else {
            progreso.estado = 'error';
            progreso.error = resultado.historial.error;
            resultado.estado = 'error';
            resultado.exito = false;
        }
        estado.ultimaEjecucion = resultado.fechaEjecucion;
        estado.ultimoResultado = resultado;
    } catch (error) {
        progreso.estado = 'error';
        progreso.error = error.statusCode === 503 ? 'No pude registrar el historial; no inicié scraping.' : 'No pude completar el ciclo.';
        estado.ultimoResultado = { exito: false, estado: 'error', fuentes: [],
            ...(error.statusCode === 503 ? { errorHistorial: progreso.error } : { error: progreso.error }) };
        throw error;
    } finally {
        progreso.activo = false;
    }

    if (resultado.historial.guardado && incluirEvaluacion) {
        console.log(`[Automatización] Ciclo cerrado en ${resultado.duracionSegundos}s. Errores: ${resultado.errores.length}`);
        // La plantilla de correo usa cero si recibe null; distingo allí los totales sin confirmar.
        const { scraping } = resultado;
        const totalesCorreo = ['totalExtraidas', 'guardadas', 'descartadasPorIdioma'];
        const sinConfirmar = totalesCorreo.filter(clave => scraping[clave] === null);
        const resumenEmail = sinConfirmar.length ? { ...resultado, scraping: {
            ...scraping,
            ...Object.fromEntries(sinConfirmar.map(clave => [clave, 'sin confirmar'])),
        } } : resultado;
        servicioNotificacionEmail.enviarResumenCiclo(resumenEmail).catch((errorEmail) => {
            console.error(`[Automatización] Error en notificación por email: ${errorEmail.message}`);
        });
    } else if (resultado.historial.guardado) {
        console.log(`[Automatización] Extracción múltiple cerrada en ${resultado.duracionSegundos}s. Errores: ${resultado.errores.length}`);
    } else {
        console.warn(`[Automatización] ${resultado.historial.error}`);
    }
    return resultado;
}

function sumarConfirmados(acumulado, cantidad) {
    return Number.isFinite(acumulado) && Number.isFinite(cantidad) ? acumulado + cantidad : null;
}

async function ejecutarCicloRegistrado(fuentes, { incluirEvaluacion = true } = {}) {
    console.log('[Automatización] Iniciando ciclo completo...');
    const inicio = new Date();
    const pesoScrapingTotal = incluirEvaluacion ? PESO_SCRAPING_TOTAL : (100 - PESO_GUARDADO);
    const pesoPorFuente = fuentes.length ? pesoScrapingTotal / fuentes.length : 0;
    const pesos = Object.fromEntries(fuentes.map(({ resumen }) => [resumen.plataforma, pesoPorFuente]));
    pesos.guardado = PESO_GUARDADO;
    if (incluirEvaluacion) pesos.evaluacion = PESO_EVALUACION;

    function actualizarPaso(nombre, estado, extraidas, motivo) {
        const paso = progreso.pasos.find(p => p.nombre === nombre);
        paso.estado = estado;
        if (extraidas !== undefined) paso.extraidas = extraidas;
        if (motivo !== undefined) paso.motivo = motivo;
        const completadas = progreso.pasos
            .filter(p => ['completada', 'error', 'omitida'].includes(p.estado))
            .reduce((total, p) => total + pesos[p.nombre], 0);
        progreso.porcentaje = Math.min(Math.round(completadas), 99);
    }

    const resultado = {
        exito: true,
        fuentes: [],
        scraping: {
            ...Object.fromEntries(fuentes.map(({ resumen }) => [resumen.plataforma, 0])),
            totalExtraidas: 0, guardadas: 0, actualizadas: 0, reapariciones: 0, duplicadas: 0, descartadasPorIdioma: 0,
        },
        configuracion: fuentes.map(({ resumen }) => resumen),
        evaluacion: null,
        errores: [],
        omisiones: [],
        erroresGuardado: 0,  // Contador de ofertas que fallaron al guardar en BD.
    };

    // Persisto cada fuente antes de continuar; un fallo no descarta datos útiles de otra.
    for (const { resumen, opciones } of fuentes) {
        const { plataforma: id, nombre: label, motivoOmision: motivo } = resumen;
        if (motivo) {
            resultado.omisiones.push({ plataforma: id, motivo });
            resultado.fuentes.push({ plataforma: id, estado: 'omitida', motivoFinalizacion: motivo });
            actualizarPaso(id, 'omitida', 0, motivo);
            continue;
        }
        actualizarPaso(id, 'procesando');
        let fuente;
        try {
            fuente = await resultadosFuente.ejecutarFuente(id, servicioScraping[SCRAPERS[id]], opciones);
        } catch {
            fuente = { plataforma: id, nombre: label, estado: 'error', motivoFinalizacion: 'interrupcion',
                totalExtraidas: null, nuevas: null, actualizadas: null, reapariciones: null,
                duplicadas: null, idiomaDescartadas: null, erroresGuardado: null,
                errores: [{ tipo: 'interno', mensaje: `No pude completar ${label} ni confirmar sus conteos.` }] };
        }
        resultado.fuentes.push(fuente);
        const balance = resultado.scraping;
        balance[id] = fuente.totalExtraidas;
        balance.totalExtraidas = sumarConfirmados(balance.totalExtraidas, fuente.totalExtraidas);
        balance.guardadas = sumarConfirmados(balance.guardadas, fuente.nuevas);
        balance.actualizadas = sumarConfirmados(balance.actualizadas, fuente.actualizadas);
        balance.reapariciones = sumarConfirmados(balance.reapariciones, fuente.reapariciones);
        balance.duplicadas = sumarConfirmados(balance.duplicadas, fuente.duplicadas);
        balance.descartadasPorIdioma = sumarConfirmados(balance.descartadasPorIdioma, fuente.idiomaDescartadas);
        resultado.erroresGuardado = sumarConfirmados(resultado.erroresGuardado, fuente.erroresGuardado);
        const deshabilitada = fuente.estado === 'deshabilitada';
        const fallo = !deshabilitada && !['completada', 'sin_resultados'].includes(fuente.estado);
        actualizarPaso(id, fallo ? 'error' : deshabilitada ? 'omitida' : 'completada',
            fuente.totalExtraidas, deshabilitada ? fuente.motivoFinalizacion : undefined);
        for (const error of fuente.errores) {
            resultado.errores.push(error.tipo === 'interno' ? error.mensaje : error.tipo === 'persistencia'
                ? `Error al guardar ofertas de ${label}: ${fuente.erroresGuardado ?? 'sin confirmar'} errores.`
                : `Error en scraping de ${label}: ${error.mensaje}`);
        }
    }
    resultado.estadoScraping = resultadosFuente.estadoGeneral(resultado.fuentes);
    const guardadoConfirmado = resultado.erroresGuardado === 0 && resultado.scraping.guardadas !== null;
    actualizarPaso('guardado', guardadoConfirmado ? 'completada' : 'error', resultado.scraping.guardadas);

    if (!incluirEvaluacion) {
        resultado.fechaEjecucion = inicio.toISOString();
        resultado.duracionSegundos = Math.round((Date.now() - inicio) / 1000);
        resultado.estadoEvaluacion = 'omitida';
        resultado.estado = resultado.estadoScraping;
        resultado.exito = ['completada', 'sin_resultados'].includes(resultado.estado);
        resultado.evaluacionAlcance = 'sin_evaluacion';
        return resultado;
    }

    // ── Paso 4: Evaluar ofertas pendientes ──
    actualizarPaso('evaluacion', 'procesando');
    const ciclo = progreso;
    try {
        // Comparto el mutex de selección y reset, tanto para cron como para ejecución manual.
        const lock = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.EVALUACION_OFERTAS);
        if (!lock.ok) throw new Error('Ya hay una evaluación en curso.');
        try {
            if (servicioEvaluacion.obtenerProgresoEvaluacion().activo) {
                throw new Error('Ya hay una evaluación en curso.');
            }
            resultado.evaluacion = await servicioEvaluacion.evaluarOfertasPendientes(undefined, snapshot => {
                ciclo.evaluacion = snapshot;
            });
        } finally {
            await bloqueo.liberarBloqueoSeguro(lock.client, bloqueo.CLAVES.EVALUACION_OFERTAS);
        }
        const evaluacion = resultado.evaluacion;
        const fallo = evaluacion.estado === 'error' || evaluacion.errores > 0;
        const cancelada = evaluacion.estado === 'cancelado';
        if (fallo || cancelada) {
            resultado.exito = false;
            resultado.errores.push(cancelada
                ? 'La evaluación fue cancelada. Conservo los resultados parciales.'
                : `Error en evaluación: ${evaluacion.errores || 0} error(es). Conservo los resultados parciales.`);
        }
        actualizarPaso('evaluacion', fallo || cancelada ? 'error' : 'completada', evaluacion.aprobadas);
        console.log(`[Automatización] Evaluación: ${resultado.evaluacion.aprobadas} aprobadas, ${resultado.evaluacion.rechazadas} rechazadas.`);
    } catch (error) {
        resultado.exito = false;
        actualizarPaso('evaluacion', 'error', 0);
        resultado.errores.push(`Error en evaluación: ${error.message}`);
        console.error(`[Automatización] Error en evaluación: ${error.message}`);
    }

    resultado.fechaEjecucion = inicio.toISOString();
    resultado.duracionSegundos = Math.round((Date.now() - inicio) / 1000);
    resultado.estadoEvaluacion = resultado.evaluacion?.estado === 'cancelado' ? 'cancelada'
        : resultado.exito ? 'completada' : 'error';
    resultado.estado = resultado.estadoScraping;
    if (!resultado.exito && ['completada', 'sin_resultados'].includes(resultado.estado)) resultado.estado = 'parcial';
    resultado.exito = resultado.exito && ['completada', 'sin_resultados'].includes(resultado.estado);
    resultado.evaluacionAlcance = 'global_pendientes_sin_atribucion_por_fuente';
    return resultado;
}

/**
 * Programo la ejecución periódica del ciclo completo.
 *
 * @param {Object} opciones - Opciones de configuración.
 * @param {string} [opciones.expresionCron='0 * /12 * * *'] - Expresión cron.
 * @returns {Object} Controlador con método detener().
 */
let colaCron = Promise.resolve();
let rehidratacion;
function serializarCron(operacion) {
    const actual = colaCron.then(operacion);
    colaCron = actual.catch(() => {});
    return actual;
}
function validarCron(expresion, zona = TIMEZONE_CRON) {
    if (typeof expresion !== 'string' || !cron.validate(expresion) || zona !== TIMEZONE_CRON) {
        throw Object.assign(new Error('Expresión cron inválida o zona horaria no permitida.'), { statusCode: 400 });
    }
}
async function detenerTarea() {
    const tarea = estado.cronActivo;
    if (tarea) {
        await tarea.stop();
        await tarea.destroy();
    }
    estado.cronActivo = null;
    estado.expresionCron = null;
}
async function aplicarCron(expresion) {
    const tarea = cron.createTask(expresion, async () => {
        if (cicloEnProgreso() || hayGuardiaActiva()) return;
        try { await ejecutarCicloCompleto({}, undefined, 'cron'); }
        catch { console.error('[Automatización] No pude completar el ciclo programado.'); }
    }, { timezone: TIMEZONE_CRON, noOverlap: true });
    try {
        await tarea.start();
        if (!['idle', 'running'].includes(tarea.getStatus())) throw new Error('El scheduler no quedó activo.');
        estado.cronActivo = tarea;
        estado.expresionCron = expresion;
    } catch (error) {
        await tarea.destroy();
        throw error;
    }
}
function programarCron(opciones = {}) {
    const expresion = opciones.expresionCron === undefined ? EXPRESION_CRON_DEFECTO : opciones.expresionCron;
    return serializarCron(async () => {
        validarCron(expresion);
        try {
            await detenerTarea();
            await modeloCron.guardar({ activo: true, expresionCron: expresion, zonaHoraria: TIMEZONE_CRON });
            await aplicarCron(expresion);
            estado.errorCron = null;
            return { detener: detenerCron };
        } catch {
            estado.errorCron = 'No pude activar el cron; verificá la persistencia antes de reiniciar.';
            try { await modeloCron.guardar({ activo: false, expresionCron: expresion, zonaHoraria: TIMEZONE_CRON }); }
            catch { estado.errorCron += ' Tampoco pude confirmar la desactivación persistida.'; }
            throw Object.assign(new Error(estado.errorCron), { statusCode: 503 });
        }
    });
}
function rehidratar() {
    if (!rehidratacion) rehidratacion = serializarCron(async () => {
        conciliacionPendiente = true;
        try {
            const clave = bloqueo.CLAVES.OPERACION_SCRAPING;
            const lock = await bloqueo.intentarAdquirirLock(clave);
            if (lock.ok) {
                try {
                    await conciliarHistorialSiPendiente(lock.client);
                } finally {
                    await bloqueo.liberarBloqueoSeguro(lock.client, clave);
                }
            }
            const configuracion = await modeloCron.obtener();
            if (!configuracion || configuracion.activo === false) return obtenerEstado();
            if (configuracion.activo !== true) throw new Error('Configuración no verificable.');
            validarCron(configuracion.expresion_cron, configuracion.zona_horaria);
            await aplicarCron(configuracion.expresion_cron);
            estado.errorCron = null;
        } catch {
            estado.errorCron = 'No pude verificar la configuración o el historial al iniciar; el cron permanece inactivo.';
            console.error(`[Automatización] ${estado.errorCron}`);
        }
        return obtenerEstado();
    });
    return rehidratacion;
}

/**
 * Obtengo el estado actual del servicio de automatización.
 *
 * Útil para el frontend: mostrar si el cron está activo,
 * cuándo fue la última ejecución, y qué resultado dio.
 *
 * @returns {Object} Estado actual.
 */
function obtenerEstado() {
    return {
        activo: estado.cronActivo !== null && ['idle', 'running'].includes(estado.cronActivo.getStatus()),
        expresionCron: estado.expresionCron,
        zonaHoraria: TIMEZONE_CRON,
        errorCron: estado.errorCron || null,
        ultimaEjecucion: estado.ultimaEjecucion,
        ultimoResultado: estado.ultimoResultado,
    };
}

/**
 * Detengo el cron activo desde fuera del controlador de programarCron().
 * Necesario para que la API pueda detener el cron sin tener la referencia
 * devuelta por programarCron().
 */
function detenerCron() {
    return serializarCron(async () => {
        const expresion = estado.expresionCron || EXPRESION_CRON_DEFECTO;
        try {
            await detenerTarea();
            await modeloCron.guardar({ activo: false, expresionCron: expresion, zonaHoraria: TIMEZONE_CRON });
            estado.errorCron = null;
            return obtenerEstado();
        } catch {
            estado.errorCron = 'No pude confirmar la desactivación persistida del cron.';
            throw Object.assign(new Error(estado.errorCron), { statusCode: 503 });
        }
    });
}

/**
 * Reseteo el estado interno — SOLO para tests.
 * En producción no se usa, pero los tests necesitan arrancar de cero.
 * El guión bajo al inicio (_) es una convención que indica "uso interno".
 */
function _resetearEstado() {
    if (estado.cronActivo) {
        estado.cronActivo.stop();
        estado.cronActivo.destroy();
    }
    colaCron = Promise.resolve();
    rehidratacion = undefined;
    estado = {
        cronActivo: null,
        expresionCron: null,
        ultimaEjecucion: null,
        ultimoResultado: null,
    };
    progreso = {
        activo: false,
        pasos: [],
        porcentaje: 0,
    };
    lockScrapingCiclo = null;
    conciliacionPendiente = false;
}

/**
 * Retorno true si hay un ciclo de automatización en progreso.
 * Útil para el controlador y para el cron: evita ejecutar ciclos superpuestos.
 *
 * En Node.js (single-threaded), el check + set de progreso.activo es atómico
 * dentro del mismo event loop, así que no hay race condition.
 */
function cicloEnProgreso() {
    return progreso.activo === true;
}

module.exports = {
    ejecutarCicloCompleto,
    prepararCiclo,
    rehidratar,
    obtenerHistorial: historial.listar,
    programarCron,
    detenerCron,
    obtenerEstado,
    obtenerProgreso,
    cicloEnProgreso,
    _resetearEstado,
};
