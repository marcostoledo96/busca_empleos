jest.mock('../../src/config/base-datos', () => ({ query: jest.fn(async () => {
    const preferencias = await require('../../src/modelos/preferencia').obtenerPreferencias();
    return { rows: preferencias ? [preferencias] : [] };
}) }));
// Tests del servicio de automatización — TDD, escritos ANTES de la implementación.
//
// ¿Qué es un cron job? Es una tarea programada que se ejecuta automáticamente
// a intervalos regulares. Como una alarma que suena cada X horas y dispara
// una acción. En nuestro caso: scrapear ofertas y evaluarlas con IA.
//
// En estos tests mockeamos TODO lo externo:
// - node-cron: para no esperar horas a que se dispare el cron.
// - scraping: para no gastar créditos de Apify.
// - evaluación: para no gastar créditos de DeepSeek.
// - modelo de ofertas: para no tocar la BD real.
//
// Lo que testeamos es la LÓGICA de orquestación:
// ¿Se llama a scraping? ¿Se guardan las ofertas? ¿Se evalúan después?
// ¿Qué pasa si uno falla? ¿Se registra el error? ¿El cron se puede parar?
// ¿Solo se invocan plataformas activas? ¿Adzuna deshabilitado no rompe?

// Mockeo los módulos ANTES de importar el servicio.
// Jest reemplaza el módulo real con el mock para que nunca se llame a la API real.
jest.mock('node-cron');
jest.mock('../../src/modelos/ejecucion-busqueda', () => ({
    iniciar: jest.fn(async () => ({ id: 1 })), finalizar: jest.fn(async () => {}), listar: jest.fn(), interrumpirPendientes: jest.fn(),
}));
jest.mock('../../src/modelos/configuracion-cron', () => ({ obtener: jest.fn(), guardar: jest.fn(async () => {}) }));
jest.mock('../../src/utils/bloqueo-concurrente', () => ({
    CLAVES: { EVALUACION_OFERTAS: 10001, OPERACION_SCRAPING: 10002 },
    intentarAdquirirLock: jest.fn().mockResolvedValue({ ok: true, client: {} }),
    liberarBloqueoSeguro: jest.fn().mockResolvedValue(),
}));
jest.mock('../../src/servicios/servicio-scraping');
jest.mock('../../src/servicios/servicio-evaluacion');
jest.mock('../../src/modelos/oferta');
jest.mock('../../src/modelos/preferencia');
jest.mock('../../src/servicios/servicio-notificacion-email');
jest.mock('../../src/config/plataformas', () => {
    // Mockeo el registro con disponibilidad que puede cambiar entre ciclos.
    const PLATAFORMAS = {
        linkedin: { id: 'linkedin', slugHttp: 'linkedin', label: 'LinkedIn', activa: true },
        computrabajo: { id: 'computrabajo', slugHttp: 'computrabajo', label: 'Computrabajo', activa: true },
        indeed: { id: 'indeed', slugHttp: 'indeed', label: 'Indeed', activa: true },
        bumeran: { id: 'bumeran', slugHttp: 'bumeran', label: 'Bumeran', activa: true },
        glassdoor: { id: 'glassdoor', slugHttp: 'glassdoor', label: 'Glassdoor', activa: true },
        getonbrd: { id: 'getonbrd', slugHttp: 'getonbrd', label: 'GetOnBrd', activa: false, motivo: 'Piloto deshabilitado' },
        jooble: { id: 'jooble', slugHttp: 'jooble', label: 'Jooble', activa: false, motivo: 'Desactivado temporalmente: sin cobertura verificada para Argentina' },
        google_jobs: { id: 'google_jobs', slugHttp: 'google-jobs', label: 'Google Jobs', activa: false, motivo: 'Desactivado por costo y baja utilidad' },
        remotive: { id: 'remotive', slugHttp: 'remotive', label: 'Remotive', activa: true },
        remoteok: { id: 'remoteok', slugHttp: 'remoteok', label: 'RemoteOK', activa: true },
        infojobs: { id: 'infojobs', slugHttp: 'infojobs', label: 'InfoJobs', activa: false, motivo: 'Portal developers suspendido' },
        adzuna: { id: 'adzuna', slugHttp: 'adzuna', label: 'Adzuna', activa: true },
    };
    const PLATAFORMAS_ACTIVAS = Object.values(PLATAFORMAS).filter(p => p.activa);
    const IDS_PLATAFORMAS = new Set(Object.keys(PLATAFORMAS));
    const SLUG_HTTP_A_ID = Object.values(PLATAFORMAS).reduce((mapa, p) => {
        mapa[p.slugHttp] = p.id;
        return mapa;
    }, {});
    function obtenerPlataformasActivas() {
        return Object.values(PLATAFORMAS).filter(p => p.activa).map(p => ({ id: p.id, slugHttp: p.slugHttp, label: p.label }));
    }
    function esPlataformaActiva(idOSlug) {
        const id = SLUG_HTTP_A_ID[idOSlug] || idOSlug;
        const plataforma = PLATAFORMAS[id];
        return plataforma ? plataforma.activa : false;
    }
    function normalizarIdPlataforma(idOSlug) {
        return SLUG_HTTP_A_ID[idOSlug] || (PLATAFORMAS[idOSlug] ? idOSlug : null);
    }
    return {
        PLATAFORMAS,
        PLATAFORMAS_ACTIVAS,
        IDS_PLATAFORMAS,
        SLUG_HTTP_A_ID,
        obtenerPlataformasActivas,
        esPlataformaActiva,
        normalizarIdPlataforma,
    };
});

const cron = require('node-cron');
const servicioScraping = require('../../src/servicios/servicio-scraping');
const servicioEvaluacion = require('../../src/servicios/servicio-evaluacion');
const modeloOferta = require('../../src/modelos/oferta');
const modeloPreferencia = require('../../src/modelos/preferencia');
const servicioNotificacionEmail = require('../../src/servicios/servicio-notificacion-email');
const { PLATAFORMAS, obtenerPlataformasActivas } = require('../../src/config/plataformas');

// Importo el servicio que vamos a testear.
const servicioAutomatizacion = require('../../src/servicios/servicio-automatizacion');

describe('Servicio de automatización', () => {
    // Antes de cada test, limpio todos los mocks.
    // Así cada test arranca en un estado limpio, sin "recuerdos" de tests anteriores.
    beforeEach(() => {
        jest.clearAllMocks();

        // Reseteo el estado interno del servicio para que cada test arranque limpio.
        servicioAutomatizacion._resetearEstado();

        // Mocks por defecto: todos los scrapers retornan vacío.
        // Cada test sobreescribe solo los que necesita con datos específicos.
        servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingIndeed.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingBumeran.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingGlassdoor.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingGetonbrd.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingJooble.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingGoogleJobs.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingRemotive.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingRemoteOK.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingInfojobs.mockResolvedValue([]);
        servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([]);
        servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
        servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({
            total: 0, aprobadas: 0, rechazadas: 0, errores: 0,
        });
        modeloOferta.crearOferta.mockResolvedValue({ id: 1 });

        // Configuro el mock de cron.schedule para simular la programación.
        cron.createTask.mockReturnValue({
            start: jest.fn(), stop: jest.fn(), destroy: jest.fn(), getStatus: jest.fn(() => 'idle'),
        });

        // Valido expresiones cron como válidas por defecto.
        cron.validate.mockReturnValue(true);

        // Mock de preferencias: sin términos de búsqueda por defecto.
        modeloPreferencia.obtenerPreferencias.mockResolvedValue(null);

        // Mock del servicio de notificación por email.
        servicioNotificacionEmail.enviarResumenCiclo.mockResolvedValue({
            enviado: true,
            messageId: '<test-message-id>',
        });
    });

    describe('ejecutarCicloCompleto()', () => {
        test('incluyo GetOnBrd una sola vez en ciclo manual sin crear cron ni otro ingreso', async () => {
            PLATAFORMAS.getonbrd.activa = true;
            try {
                const ofertas = [{ titulo: 'Desarrollador junior', plataforma: 'getonbrd', url: 'https://www.getonbrd.com/jobs/1' }];
                Object.defineProperty(ofertas, 'metricas', { value: { estado: 'parcial', peticionesRealizadas: 2, checkpoint: { pagina_siguiente: 2 } } });
                servicioScraping.ejecutarScrapingGetonbrd.mockResolvedValue(ofertas);
                modeloPreferencia.obtenerPreferencias.mockResolvedValue({ terminos_busqueda: ['qa junior'] });
                modeloOferta.crearOferta.mockResolvedValue({ resultado_persistencia: 'reaparicion' });
                const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();
                expect(servicioScraping.ejecutarScrapingGetonbrd).toHaveBeenCalledTimes(1);
                expect(servicioScraping.ejecutarScrapingGetonbrd).toHaveBeenCalledWith(expect.objectContaining({ terminos: ['qa junior'] }));
                expect(resultado.fuentes.find(f => f.plataforma === 'getonbrd')).toMatchObject({ estado: 'parcial', reapariciones: 1, checkpoint: { pagina_siguiente: 2 } });
                expect(modeloOferta.crearOferta).toHaveBeenCalledWith(ofertas[0]);
                expect(cron.createTask).not.toHaveBeenCalled();
            } finally { PLATAFORMAS.getonbrd.activa = false; }
        });
        test('identifico la reserva en el 409 y marco su fallo al leer preferencias sin iniciar trabajo', async () => {
            const pool = require('../../src/config/base-datos');
            let rechazarPreferencias;
            pool.query.mockImplementationOnce(() => new Promise((_, reject) => { rechazarPreferencias = reject; }));
            const preparando = servicioAutomatizacion.prepararCiclo();
            const reserva = servicioAutomatizacion.obtenerProgreso();
            const conflicto = servicioAutomatizacion.prepararCiclo().catch(error => error);
            rechazarPreferencias(new Error('Detalle interno sintético'));

            await expect(preparando).rejects.toMatchObject({ statusCode: 503 });
            expect(reserva).toMatchObject({ activo: true, cicloId: expect.any(String), pasos: [], porcentaje: 0 });
            expect(servicioAutomatizacion.obtenerProgreso()).toEqual({
                ...reserva, activo: false, estado: 'error', error: 'No pude preparar el ciclo.',
            });
            expect(await conflicto).toMatchObject({
                statusCode: 409, message: 'Ya hay un ciclo de automatización en curso.', cicloId: reserva.cicloId,
            });
            expect(pool.query).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });

        test('mantengo la reserva hasta finalizar el historial, sin aceptar otro ciclo', async () => {
            const historial = require('../../src/modelos/ejecucion-busqueda');
            let liberar;
            let avisar;
            const finalizando = new Promise(resolve => { avisar = resolve; });
            historial.finalizar.mockImplementationOnce(() => {
                avisar();
                return new Promise(resolve => { liberar = resolve; });
            });
            const ciclo = servicioAutomatizacion.ejecutarCicloCompleto();
            await finalizando;
            const activo = servicioAutomatizacion.cicloEnProgreso();
            let rechazo;
            try { await servicioAutomatizacion.prepararCiclo(); } catch (error) { rechazo = error; }
            liberar();
            await ciclo;
            expect(activo).toBe(true);
            expect(rechazo).toMatchObject({ statusCode: 409, message: 'Ya hay un ciclo de automatización en curso.' });
            expect(historial.iniciar).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(1);
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledTimes(1);
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
            let terminarScraper;
            let avisarScraper;
            const scrapeando = new Promise(resolve => { avisarScraper = resolve; });
            servicioScraping.ejecutarScrapingLinkedin.mockImplementationOnce(() => {
                avisarScraper();
                return new Promise(resolve => { terminarScraper = resolve; });
            });
            const siguiente = servicioAutomatizacion.ejecutarCicloCompleto();
            await scrapeando;
            const segundoActivo = servicioAutomatizacion.cicloEnProgreso();
            let tercerRechazo;
            try { await servicioAutomatizacion.prepararCiclo(); } catch (error) { tercerRechazo = error; }
            terminarScraper([]);
            await siguiente;
            expect(segundoActivo).toBe(true);
            expect(tercerRechazo).toMatchObject({ statusCode: 409 });
            expect(historial.iniciar).toHaveBeenCalledTimes(2);
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(2);
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });
        test('ejecuta scraping de las plataformas activas → guarda ofertas → evalúa', async () => {
            // Preparo datos simulados para las plataformas activas.
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/jobs/1' },
                { titulo: 'Dev React', url: 'https://linkedin.com/jobs/2' },
            ]);
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([
                { titulo: 'Frontend Jr', url: 'https://computrabajo.com/1' },
            ]);
            servicioScraping.ejecutarScrapingIndeed.mockResolvedValue([
                { titulo: 'Dev Node', url: 'https://ar.indeed.com/viewjob?jk=1' },
            ]);
            servicioScraping.ejecutarScrapingBumeran.mockResolvedValue([
                { titulo: 'Dev Full-stack', url: 'https://www.bumeran.com.ar/empleos/dev-1.html' },
            ]);
            servicioScraping.ejecutarScrapingGlassdoor.mockResolvedValue([
                { titulo: 'QA Engineer', url: 'https://www.glassdoor.com.ar/job-listing/qa.htm?jl=1' },
            ]);
            servicioScraping.ejecutarScrapingJooble.mockResolvedValue([
                { titulo: 'Dev TypeScript', url: 'https://jooble.org/desc/1234567890' },
            ]);
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({
                total: 6,
                aprobadas: 4,
                rechazadas: 2,
                errores: 0,
            });

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // Verifico que se llamó al scraping de las plataformas activas.
            // Las plataformas activas del registry deben ser invocadas.
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingComputrabajo).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingIndeed).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingBumeran).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingGlassdoor).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingGetonbrd).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingJooble).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingGoogleJobs).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingInfojobs).not.toHaveBeenCalled();

            // Verifico que se guardaron las 6 ofertas de plataformas activas.
            expect(modeloOferta.crearOferta).toHaveBeenCalledTimes(6);

            // Verifico la estructura del resultado.
            expect(resultado.exito).toBe(true);
            expect(resultado.fechaEjecucion).toBeDefined();
            expect(resultado.duracionSegundos).toBeDefined();
            expect(resultado.scraping.descartadasPorIdioma).toBeDefined();

            // El resumen conserva un contador por fuente habilitada.
            for (const { id } of obtenerPlataformasActivas()) {
                expect(resultado.scraping).toHaveProperty(id);
                expect(typeof resultado.scraping[id]).toBe('number');
            }
            // Verifico los totales.
            expect(resultado.scraping.totalExtraidas).toBe(6);
            expect(resultado.scraping.guardadas).toBe(6);
            expect(resultado.scraping.descartadasPorIdioma).toBe(0);

            expect(resultado.evaluacion).toEqual({
                total: 6,
                aprobadas: 4,
                rechazadas: 2,
                errores: 0,
            });
            expect(resultado.errores).toEqual([]);
        });

        test('el ciclo manual preparado no incluye ni llama fuentes inactivas; conserva omisión, fallo y cero resultados', async () => {
            const opciones = { terminos: ['secretario médico'] };
            const ids = obtenerPlataformasActivas().map(p => p.id);
            const motivo = 'Necesito términos de búsqueda utilizables para Remotive; no envío consultas vacías ni las sustituyo por defaults.';
            servicioScraping.ejecutarScrapingBumeran.mockRejectedValueOnce(new Error('403 sintético'));
            const configuraciones = await servicioAutomatizacion.prepararCiclo(opciones);
            const preparado = servicioAutomatizacion.obtenerProgreso();
            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto(opciones, configuraciones);
            const final = servicioAutomatizacion.obtenerProgreso();

            expect(preparado.pasos.map(p => p.nombre)).toEqual([...ids, 'guardado', 'evaluacion']);
            expect(preparado.configuracion.map(c => c.plataforma)).toEqual(ids);
            expect(final.pasos.map(p => p.nombre)).toEqual([...ids, 'guardado', 'evaluacion']);
            expect(final.configuracion).toEqual(preparado.configuracion);
            expect(resultado.configuracion).toEqual(preparado.configuracion);
            expect(resultado.fuentes.map(f => f.plataforma)).toEqual(ids);
            expect(resultado.estado).toBe('parcial');
            expect(resultado.omisiones).toContainEqual({ plataforma: 'remotive', motivo });
            expect(resultado.fuentes).toEqual(expect.arrayContaining([
                { plataforma: 'remotive', estado: 'omitida', motivoFinalizacion: motivo },
                expect.objectContaining({ plataforma: 'bumeran', estado: 'error', motivoFinalizacion: 'error_proveedor' }),
                expect.objectContaining({ plataforma: 'linkedin', estado: 'sin_resultados', totalExtraidas: 0 }),
            ]));
            expect(final.pasos).toEqual(expect.arrayContaining([
                { nombre: 'remotive', label: 'Remotive', estado: 'omitida', extraidas: 0, motivo },
                { nombre: 'bumeran', label: 'Bumeran', estado: 'error', extraidas: 0 },
                { nombre: 'linkedin', label: 'LinkedIn', estado: 'completada', extraidas: 0 },
            ]));
            expect(servicioScraping.ejecutarScrapingBumeran).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingRemotive).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingGoogleJobs).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingInfojobs).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingGetonbrd).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingJooble).not.toHaveBeenCalled();
            for (const id of ['google_jobs', 'infojobs', 'getonbrd', 'jooble']) {
                expect(resultado.scraping).not.toHaveProperty(id);
            }
            expect(resultado.scraping).toMatchObject({ bumeran: 0, linkedin: 0, remotive: 0, totalExtraidas: 0, guardadas: 0 });
        });

        test('la lista y los pesos quedan fijos; la guarda impide un despacho tras desactivación', async () => {
            PLATAFORMAS.getonbrd.activa = true;
            PLATAFORMAS.bumeran.activa = false;
            try {
                const opciones = { terminos: ['qa junior'] };
                const configuraciones = await servicioAutomatizacion.prepararCiclo(opciones);
                servicioScraping.ejecutarScrapingLinkedin.mockImplementationOnce(async () => {
                    PLATAFORMAS.getonbrd.activa = false;
                    PLATAFORMAS.bumeran.activa = true;
                    return [];
                });
                let progresoAntesDeEvaluar;
                servicioEvaluacion.evaluarOfertasPendientes.mockImplementationOnce(async () => {
                    progresoAntesDeEvaluar = servicioAutomatizacion.obtenerProgreso();
                    return { total: 0, aprobadas: 0, rechazadas: 0, errores: 0 };
                });
                const resultado = await servicioAutomatizacion.ejecutarCicloCompleto(opciones, configuraciones);

                const pasoOmitido = {
                    nombre: 'getonbrd', label: 'GetOnBrd', estado: 'omitida', extraidas: 0, motivo: 'Piloto deshabilitado',
                };
                expect(progresoAntesDeEvaluar.porcentaje).toBe(85);
                expect(progresoAntesDeEvaluar.pasos).toContainEqual(pasoOmitido);
                expect(servicioAutomatizacion.obtenerProgreso().pasos).toContainEqual(pasoOmitido);
                expect(progresoAntesDeEvaluar.pasos).not.toContainEqual(expect.objectContaining({ nombre: 'bumeran' }));
                expect(resultado.configuracion).toContainEqual(expect.objectContaining({ plataforma: 'getonbrd', habilitada: true }));
                expect(resultado.configuracion).not.toContainEqual(expect.objectContaining({ plataforma: 'bumeran' }));
                expect(resultado.fuentes).toContainEqual(expect.objectContaining({
                    plataforma: 'getonbrd', estado: 'deshabilitada', motivoFinalizacion: 'Piloto deshabilitado', peticionesRealizadas: 0,
                }));
                expect(resultado.fuentes).not.toContainEqual(expect.objectContaining({ plataforma: 'bumeran' }));
                expect(resultado.scraping.getonbrd).toBe(0);
                expect(resultado.scraping).not.toHaveProperty('bumeran');
                expect(servicioScraping.ejecutarScrapingGetonbrd).not.toHaveBeenCalled();
                expect(servicioScraping.ejecutarScrapingBumeran).not.toHaveBeenCalled();

                const siguiente = await servicioAutomatizacion.ejecutarCicloCompleto(opciones);
                expect(siguiente.fuentes).toContainEqual(expect.objectContaining({ plataforma: 'bumeran', estado: 'sin_resultados' }));
                expect(siguiente.fuentes).not.toContainEqual(expect.objectContaining({ plataforma: 'getonbrd' }));
                expect(servicioScraping.ejecutarScrapingBumeran).toHaveBeenCalledTimes(1);
            } finally {
                PLATAFORMAS.getonbrd.activa = false;
                PLATAFORMAS.bumeran.activa = true;
            }
        });

        test('un ciclo sin fuentes habilitadas valida la entrada, no inventa filas y finaliza', async () => {
            const activas = obtenerPlataformasActivas();
            for (const { id } of activas) PLATAFORMAS[id].activa = false;
            const historial = require('../../src/modelos/ejecucion-busqueda');
            try {
                await expect(servicioAutomatizacion.prepararCiclo({ terminos: [] })).rejects.toMatchObject({
                    statusCode: 400, message: 'Necesito términos de búsqueda no vacíos; no los sustituyo por defaults.',
                });
                expect(historial.iniciar).not.toHaveBeenCalled();
                expect(historial.finalizar).not.toHaveBeenCalled();
                expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
                expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);

                const resultado = await servicioAutomatizacion.ejecutarCicloCompleto({ terminos: ['QA'] });
                expect(resultado).toMatchObject({
                    estado: 'omitida', estadoScraping: 'omitida', exito: false, fuentes: [], configuracion: [],
                    errores: [], omisiones: [], historial: { id: 1, guardado: true },
                });
                expect(resultado.scraping).toEqual({
                    totalExtraidas: 0, guardadas: 0, actualizadas: 0, reapariciones: 0, duplicadas: 0, descartadasPorIdioma: 0,
                });
                expect(servicioAutomatizacion.obtenerProgreso()).toEqual({
                    activo: false, estado: 'omitida', porcentaje: 100, configuracion: [], cicloId: expect.any(String), evaluacion: null,
                    pasos: [
                        { nombre: 'guardado', label: 'Guardando en BD', estado: 'completada', extraidas: 0 },
                        { nombre: 'evaluacion', label: 'Evaluación IA', estado: 'completada', extraidas: 0 },
                    ],
                });
                for (const [nombre, scraper] of Object.entries(servicioScraping)) {
                    if (nombre.startsWith('ejecutarScraping')) expect(scraper).not.toHaveBeenCalled();
                }
                expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
                expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledTimes(1);
                expect(historial.iniciar).toHaveBeenCalledWith('ciclo_manual');
                expect(historial.finalizar).toHaveBeenCalledWith(1, resultado);
            } finally {
                for (const { id } of activas) PLATAFORMAS[id].activa = true;
            }
        });

        test('publica el estado terminal y aísla los resultados de IA del ciclo', async () => {
            const resultados = { aprobadas: 2, rechazadas: 1, avisosInsuficientes: 0, supersedidas: 1 };
            const snapshot = { estado: 'completado', total: 4, procesadas: 4, errores: 0, porcentaje: 100, resultados };
            servicioEvaluacion.evaluarOfertasPendientes.mockImplementationOnce(async (_, informar) => {
                informar(snapshot);
                return { estado: 'completado', total: 4, aprobadas: 2, rechazadas: 1, errores: 0 };
            });

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();
            const progreso = servicioAutomatizacion.obtenerProgreso();
            expect(progreso).toMatchObject({ estado: resultado.estado, porcentaje: 100, activo: false, evaluacion: snapshot });
            progreso.evaluacion.resultados.aprobadas = 99;
            expect(servicioAutomatizacion.obtenerProgreso().evaluacion.resultados.aprobadas).toBe(2);
        });

        test('el progreso conserva shape { nombre, label, estado, extraidas }', async () => {
            await servicioAutomatizacion.ejecutarCicloCompleto();

            const progreso = servicioAutomatizacion.obtenerProgreso();

            // Todos los pasos deben tener las propiedades esperadas.
            for (const paso of progreso.pasos) {
                expect(paso).toHaveProperty('nombre');
                expect(paso).toHaveProperty('label');
                expect(paso).toHaveProperty('estado');
                expect(paso).toHaveProperty('extraidas');
            }

            expect(progreso.pasos.map(p => p.nombre)).toEqual([
                ...obtenerPlataformasActivas().map(p => p.id), 'guardado', 'evaluacion',
            ]);
        });

        test('si LinkedIn falla, sigue con las demás plataformas y reporta el error', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockRejectedValue(
                new Error('Apify timeout')
            );
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([
                { titulo: 'Dev Jr', url: 'https://computrabajo.com/1' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.exito).toBe(false);
            expect(resultado.estado).toBe('parcial');
            expect(servicioAutomatizacion.obtenerProgreso()).toMatchObject({ activo: false, estado: 'parcial' });
            expect(resultado.scraping.linkedin).toBe(0);
            expect(resultado.scraping.computrabajo).toBe(1);
            expect(resultado.errores).toHaveLength(1);
            expect(resultado.errores[0]).toContain('LinkedIn');
        });

        test('error de un scraper no aborta el ciclo; las demás plataformas ejecutan', async () => {
            // Hago fallar 3 scrapers activos.
            servicioScraping.ejecutarScrapingLinkedin.mockRejectedValue(new Error('LinkedIn error'));
            servicioScraping.ejecutarScrapingGlassdoor.mockRejectedValue(new Error('Glassdoor error'));
            servicioScraping.ejecutarScrapingRemotive.mockRejectedValue(new Error('Remotive error'));

            // Las demás retornan datos.
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([
                { titulo: 'Dev Jr', url: 'https://computrabajo.com/1' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // El ciclo no se abortó, pero no oculto sus fallos parciales.
            expect(resultado.exito).toBe(false);
            expect(resultado.estado).toBe('parcial');
            // Los que fallaron tienen 0.
            expect(resultado.scraping.linkedin).toBe(0);
            expect(resultado.scraping.glassdoor).toBe(0);
            expect(resultado.scraping.remotive).toBe(0);
            // Los que no fallaron siguen funcionando.
            expect(resultado.scraping.computrabajo).toBe(1);
            // Se reportan los errores.
            expect(resultado.errores.length).toBeGreaterThanOrEqual(3);
        });

        test('Adzuna deshabilitado retorna { deshabilitado: true } → adzuna: 0, sin error', async () => {
            // Adzuna retorna el objeto especial de deshabilitado.
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue({
                deshabilitado: true,
                codigo_resultado: 'adzuna_deshabilitado_sin_credenciales',
                advertencia: 'Adzuna está deshabilitado: faltan ADZUNA_APP_ID y ADZUNA_APP_KEY en el .env.',
                ofertas: [],
            });

            // Otras plataformas retornan datos normales.
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.scraping.adzuna).toBe(0);
            expect(servicioScraping.ejecutarScrapingAdzuna).toHaveBeenCalledTimes(1);
            expect(resultado.fuentes).toContainEqual(expect.objectContaining({ plataforma: 'adzuna', estado: 'sin_credenciales' }));
            expect(servicioAutomatizacion.obtenerProgreso().pasos).toContainEqual({ nombre: 'adzuna', label: 'Adzuna', estado: 'error', extraidas: 0 });
            // No se debe agregar un error por Adzuna deshabilitado.
            const erroresAdzuna = resultado.errores.filter(e => e.includes('Adzuna'));
            expect(erroresAdzuna).toHaveLength(0);
            // LinkedIn funciona normal.
            expect(resultado.scraping.linkedin).toBe(1);
        });

        test('Adzuna deshabilitado no guarda objeto como oferta', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue({
                deshabilitado: true,
                codigo_resultado: 'adzuna_deshabilitado_sin_credenciales',
                advertencia: 'Adzuna está deshabilitado.',
                ofertas: [],
            });

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // totalExtraidas debe reflejar solo ofertas reales (no el objeto deshabilitado).
            expect(resultado.scraping.totalExtraidas).toBe(0);
            expect(resultado.scraping.adzuna).toBe(0);
        });

        test('si todos los scrapings activos fallan, no guarda ofertas y reporta errores', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockRejectedValue(new Error('LinkedIn error'));
            servicioScraping.ejecutarScrapingComputrabajo.mockRejectedValue(new Error('Computrabajo error'));
            servicioScraping.ejecutarScrapingIndeed.mockRejectedValue(new Error('Indeed error'));
            servicioScraping.ejecutarScrapingBumeran.mockRejectedValue(new Error('Bumeran error'));
            servicioScraping.ejecutarScrapingGlassdoor.mockRejectedValue(new Error('Glassdoor error'));
            servicioScraping.ejecutarScrapingJooble.mockRejectedValue(new Error('Jooble error'));
            servicioScraping.ejecutarScrapingRemotive.mockRejectedValue(new Error('Remotive error'));
            servicioScraping.ejecutarScrapingRemoteOK.mockRejectedValue(new Error('RemoteOK error'));

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
            expect(resultado.scraping.totalExtraidas).toBe(0);
            // 7 plataformas activas fallan; GetOnBrd, Jooble, Google Jobs e InfoJobs son inactivas.
            expect(resultado.errores).toHaveLength(7);
            // Sin ofertas, no hay errores de guardado.
            expect(resultado.erroresGuardado).toBe(0);
        });

        test.each([
            { estado: 'error', errores: 1 },
            { estado: 'error', errores: 0 },
            { estado: 'completado', errores: 1 },
            { estado: 'cancelado', errores: 0 },
        ])('conservo el resumen parcial sin éxito con evaluación $estado y $errores errores', async ({ estado, errores }) => {
            const resumen = {
                total: 2, evaluadas: 1, aprobadas: 1, rechazadas: 0,
                errores, pendientes: 1, estado,
            };
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue(resumen);
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev', url: 'https://linkedin.com/1' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.exito).toBe(false);
            expect(resultado.evaluacion).toEqual(resumen);
            expect(resultado.scraping.guardadas).toBe(1);
            expect(resultado.errores).toEqual([expect.stringContaining('evaluación')]);
            expect(servicioAutomatizacion.obtenerProgreso()).toMatchObject({
                activo: false, porcentaje: 100,
                pasos: expect.arrayContaining([
                    expect.objectContaining({ nombre: 'evaluacion', estado: 'error', extraidas: 1 }),
                ]),
            });
            expect(servicioAutomatizacion.obtenerEstado().ultimoResultado).toEqual(resultado);
            expect(resultado.fechaEjecucion).toBeDefined();
            expect(resultado.duracionSegundos).toBeDefined();
            expect(servicioNotificacionEmail.enviarResumenCiclo).toHaveBeenCalledWith(resultado);
            const bloqueo = require('../../src/utils/bloqueo-concurrente');
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(expect.anything(), bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(expect.anything(), bloqueo.CLAVES.OPERACION_SCRAPING);
        });

        test('conservo el éxito de una evaluación resuelta sin errores', async () => {
            const resumen = {
                total: 2, evaluadas: 2, aprobadas: 1, rechazadas: 1,
                errores: 0, pendientes: 0, estado: 'completado',
            };
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue(resumen);
            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();
            expect(resultado.exito).toBe(true);
            expect(resultado.errores).toEqual([]);
            expect(resultado.evaluacion).toEqual(resumen);
            expect(servicioAutomatizacion.obtenerProgreso().pasos).toContainEqual(
                expect.objectContaining({ nombre: 'evaluacion', estado: 'completada', extraidas: 1 })
            );
        });

        test('si la evaluación falla, reporta el error pero no crashea', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev', url: 'https://linkedin.com/1' },
            ]);
            servicioEvaluacion.evaluarOfertasPendientes.mockRejectedValue(
                new Error('DeepSeek API down')
            );

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.scraping.linkedin).toBe(1);
            expect(resultado.evaluacion).toBeNull();
            expect(resultado.errores).toHaveLength(1);
            expect(resultado.errores[0]).toContain('evaluación');
            expect(resultado.exito).toBe(false);
            expect(servicioAutomatizacion.obtenerProgreso().activo).toBe(false);
            const bloqueo = require('../../src/utils/bloqueo-concurrente');
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(expect.anything(), bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(expect.anything(), bloqueo.CLAVES.OPERACION_SCRAPING);
        });

        test('ofertas duplicadas se cuentan correctamente (crearOferta retorna null)', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
                { titulo: 'Dev React', url: 'https://linkedin.com/2' },
            ]);
            // Simulo que la primera es nueva y la segunda es duplicada.
            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1 })  // Nueva
                .mockResolvedValueOnce(null);        // Duplicada (retorna null)

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.scraping.totalExtraidas).toBe(2);
            expect(resultado.scraping.guardadas).toBe(1); // Solo 1 nueva.
            expect(resultado.scraping.duplicadas).toBe(1);
        });

        test('discrimina ofertas nuevas, actualizadas y reapariciones en el ciclo de automatización', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
                { titulo: 'Dev React', url: 'https://linkedin.com/2' },
                { titulo: 'Dev Node', url: 'https://linkedin.com/3' },
            ]);
            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1, es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 2, fue_actualizada: true, resultado_persistencia: 'actualizada' })
                .mockResolvedValueOnce({ id: 3, es_reaparicion: true, resultado_persistencia: 'reaparicion' });

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.scraping.totalExtraidas).toBe(3);
            expect(resultado.scraping.guardadas).toBe(1);
            expect(resultado.scraping.actualizadas).toBe(1);
            expect(resultado.scraping.reapariciones).toBe(1);
            expect(resultado.scraping.duplicadas).toBe(2);
            expect(resultado.erroresGuardado).toBe(0);
        });

        // === erroresGuardado — Spec: errores-guardado ===

        test('erroresGuardado es 0 cuando no hay errores al guardar', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.erroresGuardado).toBe(0);
            expect(resultado.errores).toHaveLength(0);
        });

        test('erroresGuardado incrementa cuando crearOferta falla', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);
            // crearOferta lanza un error — la oferta no se guarda.
            modeloOferta.crearOferta.mockRejectedValue(new Error('Constraint violation'));

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // La oferta falló al guardar: erroresGuardado = 1.
            expect(resultado.erroresGuardado).toBe(1);
            expect(resultado.scraping.guardadas).toBe(0);
            // El error también se agrega al array de errores.
            expect(resultado.errores.length).toBeGreaterThanOrEqual(1);
            expect(resultado.errores[0]).toContain('Error al guardar oferta');
        });

        test('erroresGuardado acumula múltiples errores de guardado', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
                { titulo: 'Dev React', url: 'https://linkedin.com/2' },
                { titulo: 'Dev Node', url: 'https://linkedin.com/3' },
            ]);
            // Todas las ofertas fallan al guardar.
            modeloOferta.crearOferta.mockRejectedValue(new Error('DB error'));

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            expect(resultado.erroresGuardado).toBe(3);
            expect(resultado.scraping.guardadas).toBe(0);
            expect(resultado.errores).toEqual(['Error al guardar ofertas de LinkedIn: 3 errores.']);
        });

        test('erroresGuardado se pasa al servicio de email en el resumen', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);
            modeloOferta.crearOferta.mockRejectedValue(new Error('DB error'));

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // Espero a que se procese el fire-and-forget del email.
            await new Promise(resolve => setImmediate(resolve));

            // Verifico que el resultado pasado al email incluye erroresGuardado.
            const llamadoCon = servicioNotificacionEmail.enviarResumenCiclo.mock.calls[0][0];
            expect(typeof llamadoCon.erroresGuardado).toBe('number');
            expect(llamadoCon.erroresGuardado).toBe(1);
        });

        test('pasa términos de búsqueda de preferencias a los scrapers', async () => {
            const terminosPersonalizados = ['Angular developer', 'React junior'];
            modeloPreferencia.obtenerPreferencias.mockResolvedValue({
                terminos_busqueda: terminosPersonalizados,
            });

            await servicioAutomatizacion.ejecutarCicloCompleto();

            const opcionesEsperadas = expect.objectContaining({ terminos: terminosPersonalizados });
            // Solo las activas reciben opciones; las inactivas no se invocan.
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledWith(opcionesEsperadas);
            expect(servicioScraping.ejecutarScrapingComputrabajo).toHaveBeenCalledWith(opcionesEsperadas);
            expect(servicioScraping.ejecutarScrapingIndeed).toHaveBeenCalledWith(opcionesEsperadas);
            expect(servicioScraping.ejecutarScrapingBumeran).toHaveBeenCalledWith(opcionesEsperadas);
            expect(servicioScraping.ejecutarScrapingGlassdoor).toHaveBeenCalledWith(opcionesEsperadas);
            expect(servicioScraping.ejecutarScrapingGetonbrd).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingJooble).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingAdzuna).toHaveBeenCalledWith(opcionesEsperadas);
            // Las inactivas no deben recibir opciones ni llamarse.
            expect(servicioScraping.ejecutarScrapingGoogleJobs).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingInfojobs).not.toHaveBeenCalled();
        });

        test('usa defaults solo si faltan las preferencias', async () => {
            modeloPreferencia.obtenerPreferencias.mockResolvedValue(null);
            await servicioAutomatizacion.ejecutarCicloCompleto();
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledWith(expect.objectContaining({
                terminos: require('../../src/config/apify').TERMINOS_BUSQUEDA_DEFECTO,
            }));
        });

        test('preferencias vacías detienen el ciclo sin invocar proveedores', async () => {
            modeloPreferencia.obtenerPreferencias.mockResolvedValue({ terminos_busqueda: [] });
            await expect(servicioAutomatizacion.ejecutarCicloCompleto()).rejects.toMatchObject({ statusCode: 400 });
            expect(servicioScraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });

        test('falla de lectura detiene el ciclo sin defaults silenciosos', async () => {
            modeloPreferencia.obtenerPreferencias.mockRejectedValue(new Error('BD no disponible'));
            await expect(servicioAutomatizacion.ejecutarCicloCompleto()).rejects.toMatchObject({ statusCode: 503 });
            expect(servicioScraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });
    });

    describe('programarCron()', () => {
        test('programa un cron job con la expresión por defecto (todos los martes a las 20:00 ART)', async () => {
            await servicioAutomatizacion.programarCron();

            expect(cron.createTask).toHaveBeenCalledTimes(1);
            const expresionCron = cron.createTask.mock.calls[0][0];
            expect(expresionCron).toBe('0 20 * * 2');
        });

        test('acepta una expresión cron personalizada', async () => {
            await servicioAutomatizacion.programarCron({ expresionCron: '0 8 * * *' });

            const expresionUsada = cron.createTask.mock.calls[0][0];
            expect(expresionUsada).toBe('0 8 * * *');
        });

        test('rechaza una expresión cron inválida', async () => {
            cron.validate.mockReturnValue(false);
            await expect(servicioAutomatizacion.programarCron({ expresionCron: 'invalida' })).rejects.toThrow('Expresión cron inválida');
        });

        test('retorna métodos para controlar el cron', async () => {
            const control = await servicioAutomatizacion.programarCron();

            expect(control).toHaveProperty('detener');
            expect(typeof control.detener).toBe('function');
        });
    });

    describe('detener()', () => {
        test('detiene el cron programado', async () => {
            const mockStop = jest.fn();
            cron.createTask.mockReturnValue({
                start: jest.fn(), stop: mockStop, destroy: jest.fn(), getStatus: jest.fn(() => 'idle'),
            });

            const control = await servicioAutomatizacion.programarCron();
            await control.detener();

            expect(mockStop).toHaveBeenCalledTimes(1);
        });
    });

    describe('cicloEnProgreso()', () => {
        test('retorna false cuando no hay ciclo en progreso', () => {
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });

        test('retorna true durante la ejecución de un ciclo', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockImplementation(async () => {
                // Mientras el ciclo está corriendo, cicloEnProgreso() debe ser true.
                expect(servicioAutomatizacion.cicloEnProgreso()).toBe(true);
                return [];
            });

            await servicioAutomatizacion.ejecutarCicloCompleto();

            // Después de terminar, debe volver a false.
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });
    });

    describe('obtenerEstado()', () => {
        test('retorna estado inactivo si no hay cron programado', () => {
            const estado = servicioAutomatizacion.obtenerEstado();

            expect(estado).toEqual({
                activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null,
                zonaHoraria: 'America/Argentina/Buenos_Aires', errorCron: null,
            });
        });

        test('retorna estado activo después de programar el cron', async () => {
            await servicioAutomatizacion.programarCron();
            const estado = servicioAutomatizacion.obtenerEstado();

            expect(estado.activo).toBe(true);
            expect(estado.expresionCron).toBe('0 20 * * 2');
        });
    });

    // === Notificación por email ===

    describe('Notificación por email post-ciclo', () => {
        test('invoca enviarResumenCiclo con el resultado al final del ciclo', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // Espero a que se procese el fire-and-forget del email.
            await new Promise(resolve => setImmediate(resolve));

            expect(servicioNotificacionEmail.enviarResumenCiclo).toHaveBeenCalledTimes(1);

            // Verifico que se pasó el resultado completo del ciclo.
            const llamadoCon = servicioNotificacionEmail.enviarResumenCiclo.mock.calls[0][0];
            expect(llamadoCon.exito).toBe(true);
            expect(llamadoCon.scraping).toBeDefined();
            expect(llamadoCon.fechaEjecucion).toBeDefined();
            expect(llamadoCon.duracionSegundos).toBeDefined();
            expect(llamadoCon.scraping.descartadasPorIdioma).toBeDefined();
        });

        test('el resultado incluye descartadasPorIdioma y métricas de duración', async () => {
            // Simulo ofertas en inglés que son descartadas por el filtro de idioma.
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1', descripcion: 'Puesto en español' },
                { titulo: 'Java Developer', url: 'https://linkedin.com/2', descripcion: 'English job posting requiring Java' },
            ]);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // El resultado debe incluir los campos nuevos para el email.
            expect(resultado.fechaEjecucion).toBeDefined();
            expect(typeof resultado.fechaEjecucion).toBe('string');
            expect(resultado.duracionSegundos).toBeDefined();
            expect(typeof resultado.duracionSegundos).toBe('number');
            expect(resultado.scraping.descartadasPorIdioma).toBeDefined();
            expect(typeof resultado.scraping.descartadasPorIdioma).toBe('number');
        });

        test('si enviarResumenCiclo falla, el ciclo no se rompe', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);
            // Simulo que el email falla con un error.
            servicioNotificacionEmail.enviarResumenCiclo.mockRejectedValue(
                new Error('SMTP connection refused')
            );

            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            // Espero a que se procese el error del fire-and-forget.
            await new Promise(resolve => setImmediate(resolve));

            // El ciclo debe completarse exitosamente a pesar del error de email.
            expect(resultado.exito).toBe(true);
            expect(resultado.scraping.linkedin).toBe(1);

            // Se debe haber logueado el error de email.
            expect(errorSpy).toHaveBeenCalledWith(
                expect.stringContaining('Error en notificación por email')
            );
            errorSpy.mockRestore();
        });

        test('si enviarResumenCiclo retorna deshabilitado, el ciclo no se rompe', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev Angular', url: 'https://linkedin.com/1' },
            ]);
            // Simulo que el email está deshabilitado por falta de SMTP config.
            servicioNotificacionEmail.enviarResumenCiclo.mockResolvedValue({
                enviado: false,
                deshabilitado: true,
            });

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();

            await new Promise(resolve => setImmediate(resolve));

            // El ciclo debe completarse exitosamente.
            expect(resultado.exito).toBe(true);
        });
    });

    test('#194: POST /ejecutar consulta pendientes globales reales y no atribuye decisiones a las fuentes del ciclo', async () => {
        jest.dontMock('../../src/servicios/servicio-evaluacion');
        try {
            await jest.isolateModulesAsync(async () => {
                const express = require('express');
                const request = require('supertest');
                jest.replaceProperty(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'clave-sintetica' });
                const cache = require('../../src/modelos/evaluacion-cache');
                const lotes = require('../../src/modelos/evaluacion-lote');
                const pendiente = { estado_evaluacion: 'pendiente', modalidad: 'remoto' };
                const nueva = { ...pendiente, id: 194, plataforma: 'linkedin', titulo: 'Desarrollo Junior',
                    descripcion: 'TypeScript obligatorio. Java deseable.', url: 'https://example.test/nueva' };
                const anterior = { ...pendiente, id: 193, plataforma: 'computrabajo', titulo: 'Desarrollo Java Junior',
                    descripcion: 'Java obligatorio como lenguaje principal del puesto.' };
                const respuestas = [
                    { m: true, p: 25, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['stack_tecnologico', 'TypeScript'] },
                    { m: false, p: 90, r: 'Java', o: anterior.descripcion, c: null },
                ];
                const avisos = [];
                const transporte = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
                    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
                    avisos.push(JSON.parse(init.body).messages[1].content);
                    const decision = respuestas[avisos.length - 1];
                    if (!decision) throw new Error('Intento HTTP inesperado');
                    return { ok: true, status: 200, json: async () => ({ model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(decision) } }],
                        usage: { prompt_tokens: 100, completion_tokens: 30 },
                    }) };
                });
                jest.spyOn(cache, 'buscarCache').mockResolvedValue(null);
                jest.spyOn(cache, 'guardarCache').mockResolvedValue();
                jest.spyOn(lotes, 'crearLote').mockResolvedValue({ id: 20 });
                jest.spyOn(lotes, 'actualizarProgreso').mockResolvedValue();
                jest.spyOn(lotes, 'finalizarLote').mockResolvedValue({ id: 20 });
                modeloPreferencia.obtenerPreferencias.mockResolvedValue({ terminos_busqueda: ['desarrollador junior'], stack_tecnologico: ['TypeScript'] });
                servicioScraping.ejecutarScrapingLinkedin.mockResolvedValueOnce([nueva]);
                modeloOferta.crearOferta.mockResolvedValueOnce(nueva);
                modeloOferta.obtenerOfertasPendientes.mockResolvedValueOnce([nueva, anterior]);
                const filaEvaluada = async (id, estado, razon, porcentaje) => ({
                    id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
                });
                modeloOferta.actualizarEvaluacion.mockImplementationOnce(filaEvaluada).mockImplementationOnce(filaEvaluada);

                const automatizacion = require('../../src/servicios/servicio-automatizacion');
                const ciclo = jest.spyOn(automatizacion, 'ejecutarCicloCompleto');
                const app = express().use('/api/automatizacion', require('../../src/rutas/automatizacion'));
                const inicio = await request(app).post('/api/automatizacion/ejecutar').expect(202);
                expect(inicio.body).toMatchObject({ exito: true, datos: { cicloId: expect.any(String), activo: true } });
                expect(ciclo).toHaveBeenCalledTimes(1);
                await ciclo.mock.results[0].value;
                const respuesta = await request(app).get('/api/automatizacion/estado').expect(200);
                const resultado = respuesta.body.datos.ultimoResultado;
                expect(transporte).toHaveBeenCalledTimes(2);
                expect(avisos).toEqual([expect.stringContaining(nueva.descripcion), expect.stringContaining(anterior.descripcion)]);
                expect(modeloOferta.obtenerOfertasPendientes).toHaveBeenCalledTimes(1);
                expect(modeloOferta.actualizarEvaluacion.mock.calls.map(([id, estado, , porcentaje]) => [id, estado, porcentaje]))
                    .toEqual([[194, 'aprobada', 25], [193, 'rechazada', 90]]);
                expect(resultado).toMatchObject({ exito: true, evaluacionAlcance: 'global_pendientes_sin_atribucion_por_fuente',
                    evaluacion: { total: 2, procesadas: 2, aprobadas: 1, rechazadas: 1, errores: 0,
                        metricas_lote: { ofertas_consultadas: 2, intentos_http: 2, excluidas_locales: 0, cache_hits: 0 } },
                    fuentes: expect.arrayContaining([
                        expect.objectContaining({ plataforma: 'linkedin', totalCrudos: 1, totalElegibles: 1, nuevas: 1 }),
                        expect.objectContaining({ plataforma: 'computrabajo', totalCrudos: 0, totalElegibles: 0, nuevas: 0 }),
                    ]),
                });
                for (const fuente of resultado.fuentes) {
                    for (const clave of ['evaluacion', 'aprobadas', 'rechazadas', 'evaluadas', 'metricas_lote']) {
                        expect(fuente).not.toHaveProperty(clave);
                    }
                }
            });
        } finally {
            jest.restoreAllMocks();
            jest.doMock('../../src/servicios/servicio-evaluacion', () => servicioEvaluacion);
        }
    });

    describe('Resultados compartidos e historial #20', () => {
        test('A: conservo ofertas parciales y consulta fallida, guardo por fuente y no atribuyo aprobadas previas', async () => {
            const lote = [{ titulo: 'Desarrollador junior', url: 'https://example.test/parcial' }];
            Object.defineProperty(lote, 'metricas', { value: { estado: 'parcial', consultasEjecutadas: 2, peticionesRealizadas: null,
                totalCrudos: 1, totalElegibles: 1, duracionMs: 20, motivoFinalizacion: 'http',
                errores: [{ tipo: 'http', codigoHttp: 503, mensaje: 'El proveedor rechazó la petición.' }],
                resultadosConsultas: [{ consulta: 'junior', estado: 'completada' }, { consulta: 'soporte', estado: 'error' }] } });
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue(lote);
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({ total: 9, aprobadas: 9, rechazadas: 0, errores: 0 });
            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();
            expect(resultado).toMatchObject({ estado: 'parcial', exito: false, scraping: { guardadas: 1 }, historial: { guardado: true } });
            expect(resultado.fuentes.find(f => f.plataforma === 'linkedin')).toMatchObject({ estado: 'parcial', nuevas: 1, consultasEjecutadas: 2 });
            expect(resultado.fuentes.some(f => 'aprobadas' in f)).toBe(false);
            expect(resultado.evaluacionAlcance).toBe('global_pendientes_sin_atribucion_por_fuente');
            expect(require('../../src/modelos/ejecucion-busqueda').finalizar).toHaveBeenCalledWith(1, resultado);
        });
        test('B: espero timeout controlado y sigo con la segunda fuente sin perder sus ofertas', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockImplementation(async () => {
                const datos = [];
                Object.defineProperty(datos, 'metricas', { value: { estado: 'timeout', duracionMs: 50,
                    consultasEjecutadas: 1, peticionesRealizadas: 1, motivoFinalizacion: 'timeout', errores: [{ tipo: 'timeout', mensaje: 'Tiempo agotado.' }] } });
                return datos;
            });
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([{ titulo: 'Soporte junior', url: 'https://example.test/siguiente' }]);
            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto();
            expect(resultado).toMatchObject({ estado: 'parcial', scraping: { guardadas: 1 } });
            expect(resultado.fuentes[0]).toMatchObject({ estado: 'timeout', nuevas: 0, duracionScrapingMs: 50 });
            expect(resultado.fuentes[1]).toMatchObject({ estado: 'completada', nuevas: 1 });
        });
        test('fallo inicial del historial libera reserva e informa BD sin invocar proveedores', async () => {
            require('../../src/modelos/ejecucion-busqueda').iniciar.mockRejectedValueOnce(new Error('BD sintética'));
            await expect(servicioAutomatizacion.ejecutarCicloCompleto()).rejects.toThrow('historial');
            expect(servicioScraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
            expect(servicioAutomatizacion.obtenerProgreso()).toMatchObject({ activo: false, error: expect.any(String) });
            expect(servicioAutomatizacion.obtenerEstado().ultimoResultado).toMatchObject({ exito: false, errorHistorial: expect.any(String) });
        });
    });

    // === Cron default martes 20:00 ART ===

    describe('Cron default — martes 20:00 ART', () => {
        test('la expresión cron por defecto es martes 20:00 (0 20 * * 2)', async () => {
            await servicioAutomatizacion.programarCron();

            const expresionUsada = cron.createTask.mock.calls[0][0];
            expect(expresionUsada).toBe('0 20 * * 2');
        });
    });

    describe('Subconjunto manual de fuentes y solo extracción (#213)', () => {
        let apifyTokenPrevio;

        beforeEach(() => {
            apifyTokenPrevio = process.env.APIFY_TOKEN;
            process.env.APIFY_TOKEN = 'token-sintetico-test';
        });

        afterEach(() => {
            if (apifyTokenPrevio === undefined) {
                delete process.env.APIFY_TOKEN;
            } else {
                process.env.APIFY_TOKEN = apifyTokenPrevio;
            }
        });

        test('fuentes: ["computrabajo"] ejecuta solo Computrabajo en el ciclo y mantiene evaluación global', async () => {
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([
                { titulo: 'QA Jr', url: 'https://computrabajo.com/qa-1' },
            ]);
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({
                total: 2, aprobadas: 1, rechazadas: 1, errores: 0,
            });
            const opciones = { fuentes: ['computrabajo'] };
            const preparadas = await servicioAutomatizacion.prepararCiclo(opciones);
            const progresoInicial = servicioAutomatizacion.obtenerProgreso();
            expect(progresoInicial.pasos.map(p => p.nombre)).toEqual(['computrabajo', 'guardado', 'evaluacion']);
            expect(progresoInicial.configuracion.map(c => c.plataforma)).toEqual(['computrabajo']);
            expect(progresoInicial).not.toHaveProperty('soloExtraccion');

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto(opciones, preparadas);
            expect(servicioScraping.ejecutarScrapingComputrabajo).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingIndeed).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingBumeran).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingGlassdoor).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingRemotive).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingRemoteOK).not.toHaveBeenCalled();
            expect(servicioScraping.ejecutarScrapingAdzuna).not.toHaveBeenCalled();
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledTimes(1);
            expect(resultado.fuentes.map(f => f.plataforma)).toEqual(['computrabajo']);
            expect(resultado.evaluacionAlcance).toBe('global_pendientes_sin_atribucion_por_fuente');
            expect(resultado.estadoEvaluacion).toBe('completada');
            expect(resultado.exito).toBe(true);
        });

        test('fuentes: ["computrabajo", "linkedin"] respeta el orden del registro', async () => {
            const orden = [];
            servicioScraping.ejecutarScrapingLinkedin.mockImplementation(async () => { orden.push('linkedin'); return []; });
            servicioScraping.ejecutarScrapingComputrabajo.mockImplementation(async () => { orden.push('computrabajo'); return []; });

            const opciones = { fuentes: ['computrabajo', 'linkedin'] };
            const preparadas = await servicioAutomatizacion.prepararCiclo(opciones);
            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto(opciones, preparadas);

            expect(orden).toEqual(['linkedin', 'computrabajo']);
            expect(servicioAutomatizacion.obtenerProgreso().pasos.map(p => p.nombre))
                .toEqual(['linkedin', 'computrabajo', 'guardado', 'evaluacion']);
            expect(resultado.fuentes.map(f => f.plataforma)).toEqual(['linkedin', 'computrabajo']);
        });

        test('incluirEvaluacion: false ejecuta solo extracción y guardado sin evaluar ni enviar correo', async () => {
            const bloqueo = require('../../src/utils/bloqueo-concurrente');
            const historial = require('../../src/modelos/ejecucion-busqueda');
            const { sanitizarResumen } = jest.requireActual('../../src/modelos/ejecucion-busqueda');
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Frontend Jr', url: 'https://linkedin.com/jobs/213' },
            ]);
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([
                { titulo: 'QA Manual Jr', url: 'https://computrabajo.com/qa-213' },
            ]);

            const opciones = { fuentes: ['linkedin', 'computrabajo'], incluirEvaluacion: false };
            const preparadas = await servicioAutomatizacion.prepararCiclo(opciones);
            const progresoInicial = servicioAutomatizacion.obtenerProgreso();
            expect(progresoInicial.soloExtraccion).toBe(true);
            expect(progresoInicial.pasos.map(p => p.nombre)).toEqual(['linkedin', 'computrabajo', 'guardado']);

            const resultado = await servicioAutomatizacion.ejecutarCicloCompleto(opciones, preparadas);
            await new Promise(resolve => setImmediate(resolve));

            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingComputrabajo).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingIndeed).not.toHaveBeenCalled();
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
            expect(bloqueo.intentarAdquirirLock).not.toHaveBeenCalledWith(bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(servicioNotificacionEmail.enviarResumenCiclo).not.toHaveBeenCalled();
            expect(modeloOferta.crearOferta).toHaveBeenCalledTimes(2);
            expect(resultado).toMatchObject({
                exito: true,
                estado: 'completada',
                estadoScraping: 'completada',
                estadoEvaluacion: 'omitida',
                evaluacion: null,
                evaluacionAlcance: 'sin_evaluacion',
            });
            expect(historial.iniciar).toHaveBeenCalledWith('ciclo_manual');
            expect(sanitizarResumen(resultado)).toMatchObject({
                estadoEvaluacion: 'omitida',
                evaluacionGlobal: false,
            });
            expect(servicioAutomatizacion.obtenerProgreso()).toMatchObject({
                activo: false,
                soloExtraccion: true,
                porcentaje: 100,
                estado: 'completada',
            });
        });

        test.each([
            ['fuentes vacío', { fuentes: [] }],
            ['fuentes no es array', { fuentes: 'linkedin' }],
            ['fuentes con duplicados', { fuentes: ['linkedin', 'linkedin'] }],
            ['fuentes con fuente desconocida', { fuentes: ['desconocida'] }],
            ['fuentes con texto vacío', { fuentes: ['  '] }],
            ['fuentes con fuente deshabilitada jooble', { fuentes: ['jooble'] }],
            ['fuentes con fuente deshabilitada google_jobs', { fuentes: ['google_jobs'] }],
            ['fuentes con fuente deshabilitada infojobs', { fuentes: ['infojobs'] }],
            ['fuentes con getonbrd deshabilitada', { fuentes: ['getonbrd'] }],
            ['incluirEvaluacion no booleano', { incluirEvaluacion: 'false' }],
            ['campo desconocido', { foo: 'bar' }],
        ])('rechaza con 400 antes de tomar lock o pisar progreso: %s', async (_nombre, opciones) => {
            const bloqueo = require('../../src/utils/bloqueo-concurrente');
            const historial = require('../../src/modelos/ejecucion-busqueda');
            const progresoAntes = servicioAutomatizacion.obtenerProgreso();

            await expect(servicioAutomatizacion.prepararCiclo(opciones)).rejects.toMatchObject({ statusCode: 400 });
            expect(bloqueo.intentarAdquirirLock).not.toHaveBeenCalled();
            expect(historial.iniciar).not.toHaveBeenCalled();
            expect(servicioAutomatizacion.obtenerProgreso()).toEqual(progresoAntes);
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });

        test.each([
            ['habilitada: false', { habilitada: false, ejecutable: false }],
            ['habilitada: true pero ejecutable: false', { habilitada: true, ejecutable: false }],
            ['con motivoOmision', { habilitada: true, ejecutable: true, motivoOmision: 'Ubicación incompatible' }],
        ])('rechaza con 400 sin pisar progreso ni iniciar ciclo si la fuente seleccionada queda %s', async (_caso, estadoResumen) => {
            await jest.isolateModulesAsync(async () => {
                const configuracion = require('../../src/servicios/servicio-configuracion-busqueda');
                jest.spyOn(configuracion, 'resolverConfiguraciones').mockResolvedValueOnce({
                    linkedin: {
                        resumen: { plataforma: 'linkedin', nombre: 'LinkedIn', ...estadoResumen },
                        opciones: {},
                    },
                });
                const bloqueo = require('../../src/utils/bloqueo-concurrente');
                const historial = require('../../src/modelos/ejecucion-busqueda');
                const automatizacionAislada = require('../../src/servicios/servicio-automatizacion');
                automatizacionAislada._resetearEstado();
                const progresoAntes = automatizacionAislada.obtenerProgreso();
                bloqueo.intentarAdquirirLock.mockClear();
                bloqueo.liberarBloqueoSeguro.mockClear();
                historial.iniciar.mockClear();

                await expect(automatizacionAislada.prepararCiclo({ fuentes: ['linkedin'] }))
                    .rejects.toMatchObject({ statusCode: 400 });
                expect(bloqueo.intentarAdquirirLock).toHaveBeenCalledTimes(1);
                expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledTimes(1);
                expect(historial.iniciar).not.toHaveBeenCalled();
                expect(automatizacionAislada.obtenerProgreso()).toEqual(progresoAntes);
                expect(automatizacionAislada.cicloEnProgreso()).toBe(false);
            });
            jest.restoreAllMocks();
        });

        test('rechaza con 400 sin pisar progreso si una fuente Apify seleccionada carece de APIFY_TOKEN', async () => {
            delete process.env.APIFY_TOKEN;
            const bloqueo = require('../../src/utils/bloqueo-concurrente');
            const historial = require('../../src/modelos/ejecucion-busqueda');
            const progresoAntes = servicioAutomatizacion.obtenerProgreso();
            bloqueo.intentarAdquirirLock.mockClear();
            bloqueo.liberarBloqueoSeguro.mockClear();
            historial.iniciar.mockClear();

            await expect(servicioAutomatizacion.prepararCiclo({ fuentes: ['linkedin'] }))
                .rejects.toMatchObject({ statusCode: 400 });
            expect(bloqueo.intentarAdquirirLock).toHaveBeenCalledTimes(1);
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledTimes(1);
            expect(historial.iniciar).not.toHaveBeenCalled();
            expect(servicioAutomatizacion.obtenerProgreso()).toEqual(progresoAntes);
            expect(servicioAutomatizacion.cicloEnProgreso()).toBe(false);
        });

        test('cron mantiene ejecución completa de todas las fuentes e incluye evaluación', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([]);
            await servicioAutomatizacion.programarCron();
            const callbackCron = cron.createTask.mock.calls[0][1];
            await callbackCron();
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(1);
            expect(servicioScraping.ejecutarScrapingComputrabajo).toHaveBeenCalledTimes(1);
        });
    });
});
