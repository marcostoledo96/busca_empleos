// Controlador de automatización — maneja las requests de la API para el cron.
//
// Endpoints:
// - GET /api/automatizacion/estado → estado actual del cron
// - POST /api/automatizacion/iniciar → programar el cron
// - POST /api/automatizacion/detener → detener el cron
// - POST /api/automatizacion/ejecutar → ejecutar un ciclo manualmente

const servicioAutomatizacion = require('../servicios/servicio-automatizacion');
const servicioTandaAcotada = require('../servicios/servicio-tanda-acotada');

/**
 * Obtengo el estado actual del cron (activo/inactivo, última ejecución, etc.)
 */
async function obtenerEstado(req, res) {
    const estado = servicioAutomatizacion.obtenerEstado();
    res.json({ exito: true, datos: estado });
}

/**
 * Retorno el progreso en tiempo real del ciclo completo que está corriendo.
 * Si no hay ciclo activo, retorna el último estado conocido.
 */
async function obtenerProgreso(req, res) {
    const progresoActual = servicioAutomatizacion.obtenerProgreso();
    res.json({ exito: true, datos: progresoActual });
}

/**
 * Programo el cron para que se ejecute periódicamente.
 * El body puede incluir una expresión cron personalizada.
 *
 * Body opcional: { "expresionCron": "0 8 * * *" }
 */
async function iniciarCron(req, res) {
    const { expresionCron } = req.body || {};

    try {
        await servicioAutomatizacion.programarCron({ expresionCron });
        const estado = servicioAutomatizacion.obtenerEstado();
        res.json({
            exito: true,
            mensaje: `Cron programado: "${estado.expresionCron}"`,
            datos: estado,
        });
    } catch (error) {
        res.status(error.statusCode || 400).json({
            exito: false,
            error: error.message,
            datos: servicioAutomatizacion.obtenerEstado(),
        });
    }
}

/**
 * Detengo el cron activo.
 */
async function detenerCron(req, res) {
    try {
        await servicioAutomatizacion.detenerCron();
        res.json({ exito: true, mensaje: 'Cron detenido exitosamente.', datos: servicioAutomatizacion.obtenerEstado() });
    } catch (error) {
        res.status(error.statusCode || 503).json({ exito: false, error: error.message, datos: servicioAutomatizacion.obtenerEstado() });
    }
}

/**
 * Inicio un ciclo completo manual (scraping + evaluación) sin esperar el resultado.
 *
 * Patrones de respuesta:
 * - 202 Accepted: el ciclo fue aceptado y se ejecuta en background.
 *   El frontend debe usar GET /api/automatizacion/progreso para seguir el progreso.
 * - 409 Conflict: ya hay un ciclo en curso. El frontend puede rehidratarlo
 *   si /progreso todavía informa el mismo cicloId activo.
 *
 * ¿Por qué fire-and-forget? Railway corta requests largas (~30s) con 502/504,
 * y el navegador lo reporta como error CORS. Responder de inmediato y dejar
 * el ciclo corriendo en background evita ese timeout.
 */
async function ejecutarCiclo(req, res) {
    console.log('[API] Ejecución manual de ciclo completo solicitada.');

    // La reserva fija la identidad antes de leer preferencias o rechazar un competidor.
    const opciones = req.body === undefined ? {} : req.body;
    let configuraciones;
    try {
        configuraciones = await servicioAutomatizacion.prepararCiclo(opciones);
    } catch (error) {
        if (error.statusCode !== 409) throw error;
        return res.status(409).json({
            exito: false,
            error: error.message,
            ...(error.cicloId ? { cicloId: error.cicloId } : {}),
        });
    }
    const progresoActual = servicioAutomatizacion.obtenerProgreso();

    // Fire-and-forget: lanzo el ciclo sin await.
    // El frontend sigue el progreso vía polling a /progreso.
    servicioAutomatizacion.ejecutarCicloCompleto(opciones, configuraciones)
        .catch((error) => {
            // Logueo el error para que no quede como unhandled rejection.
            console.error(`[API] Error en ciclo en background: ${error.message}`);
        });

    // Respuesta inmediata: el ciclo empezó (o está por empezar).
    res.status(202).json({
        exito: true,
        mensaje: progresoActual.soloExtraccion ? 'Extracción múltiple iniciada.' : 'Ciclo completo iniciado.',
        datos: {
            cicloId: progresoActual.cicloId,
            activo: progresoActual.activo,
            ...(progresoActual.soloExtraccion ? { soloExtraccion: true } : {}),
            pasos: progresoActual.pasos,
            porcentaje: progresoActual.porcentaje,
            configuracion: progresoActual.configuracion,
        },
    });
}

async function obtenerHistorial(req, res) {
    try {
        res.json({ exito: true, datos: await servicioAutomatizacion.obtenerHistorial() });
    } catch {
        res.status(503).json({ exito: false, error: 'No pude consultar el historial de ejecuciones.' });
    }
}

/**
 * Inicio una tanda acotada de Computrabajo + evaluación IA (#170) con topes duros en servidor.
 * Responde 202 Accepted si el preflight y los bloqueos pasan; 409 si hay otra operación
 * activa; 400/503 si falta precondición o no se puede verificar un límite efectivo.
 */
async function ejecutarTandaAcotada(req, res) {
    const opciones = req.body === undefined ? {} : req.body;
    let preparada;
    try {
        preparada = await servicioTandaAcotada.prepararTandaAcotada(opciones);
    } catch (error) {
        const status = error.statusCode || 503;
        return res.status(status).json({
            exito: false,
            tandaIniciada: false,
            error: error.message,
            ...(error.codigo ? { codigo: error.codigo } : {}),
            ...(error.tandaId ? { tandaId: error.tandaId } : {}),
        });
    }

    const progresoActual = servicioTandaAcotada.obtenerProgresoTandaAcotada();
    servicioTandaAcotada.ejecutarTandaAcotada(preparada).catch(error => {
        console.error(`[API] Error en tanda acotada en background: ${error.message}`);
    });

    return res.status(202).json({
        exito: true,
        mensaje: 'Tanda acotada iniciada.',
        datos: progresoActual,
    });
}

function obtenerProgresoTandaAcotada(req, res) {
    return res.json({
        exito: true,
        datos: servicioTandaAcotada.obtenerProgresoTandaAcotada(),
    });
}

function obtenerCapturaCiegaTandaAcotada(req, res) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    const bruto = req.query?.tandaId;
    if (bruto !== undefined && typeof bruto !== 'string') {
        return res.status(400).json({
            exito: false,
            codigo: 'TANDA_ID_INVALIDO',
            error: 'El parámetro tandaId debe ser una cadena válida.',
        });
    }
    const tandaId = typeof bruto === 'string' ? bruto.trim() : null;
    if (bruto !== undefined && !tandaId) {
        return res.status(400).json({
            exito: false,
            codigo: 'TANDA_ID_INVALIDO',
            error: 'El parámetro tandaId no puede estar vacío.',
        });
    }

    try {
        const resultado = servicioTandaAcotada.obtenerCapturaCiegaTandaAcotada(tandaId);
        if (!resultado.disponible) {
            return res.status(resultado.statusCode || 404).json({
                exito: false,
                codigo: resultado.codigo,
                error: resultado.error,
                datos: resultado.datos,
            });
        }
        return res.status(200).json({
            exito: true,
            datos: resultado.datos,
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({
                exito: false,
                codigo: error.codigo || 'SOLICITUD_INVALIDA',
                error: error.message,
            });
        }
        return res.status(500).json({
            exito: false,
            codigo: 'ERROR_CAPTURA_CIEGA',
            error: 'No pude obtener la captura ciega temporal de la tanda acotada.',
        });
    }
}

module.exports = {
    obtenerHistorial,
    obtenerEstado,
    iniciarCron,
    detenerCron,
    ejecutarCiclo,
    obtenerProgreso,
    ejecutarTandaAcotada,
    obtenerProgresoTandaAcotada,
    obtenerCapturaCiegaTandaAcotada,
};
