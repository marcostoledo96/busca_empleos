// Tests del controlador de automatización — verifico endpoints HTTP con supertest.
//
// Mockeo el servicio de automatización completo para que los tests
// no toquen Apify, DeepSeek ni la BD. Solo testeo que:
// - Los endpoints responden con el status code correcto.
// - El body tiene la estructura esperada.
// - Se llama a las funciones del servicio con los parámetros correctos.
//
// También incluyo tests de regresión profundos con el rate limiter ACTIVO
// para verificar que /progreso y /estado NO dan 429 aunque se llamen muchas veces,
// y que /iniciar y /ejecutar SÍ quedan protegidos.

jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('node-cron');
jest.mock('../../src/modelos/ejecucion-busqueda');
jest.mock('../../src/modelos/configuracion-cron');
jest.mock('../../src/servicios/servicio-automatizacion');
jest.mock('../../src/utils/middleware-auth', () => ({
    verificarAuth: (req, res, next) => next(),
}));

const request = require('supertest');
const app = require('../../src/app');
const servicioAutomatizacion = require('../../src/servicios/servicio-automatizacion');

describe('Controlador de automatización', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        // Inicializo cicloEnProgreso en false por defecto (sin ciclo activo).
        servicioAutomatizacion.cicloEnProgreso.mockReturnValue(false);
    });

    describe('GET /api/automatizacion/estado', () => {
        test('retorna el estado actual del cron', async () => {
            servicioAutomatizacion.obtenerEstado.mockReturnValue({
                activo: false,
                expresionCron: null,
                ultimaEjecucion: null,
                ultimoResultado: null,
            });

            const respuesta = await request(app)
                .get('/api/automatizacion/estado')
                .expect(200);

            expect(respuesta.body.exito).toBe(true);
            expect(respuesta.body.datos).toEqual({
                activo: false,
                expresionCron: null,
                ultimaEjecucion: null,
                ultimoResultado: null,
            });
            expect(servicioAutomatizacion.obtenerEstado).toHaveBeenCalledTimes(1);
        });

        test('retorna estado activo cuando el cron está corriendo', async () => {
            servicioAutomatizacion.obtenerEstado.mockReturnValue({
                activo: true,
                expresionCron: '0 */12 * * *',
                ultimaEjecucion: '2026-03-31T12:00:00.000Z',
                ultimoResultado: { exito: true },
            });

            const respuesta = await request(app)
                .get('/api/automatizacion/estado')
                .expect(200);

            expect(respuesta.body.datos.activo).toBe(true);
            expect(respuesta.body.datos.expresionCron).toBe('0 */12 * * *');
        });
    });

    describe('POST /api/automatizacion/iniciar', () => {
        test('inicia el cron con la expresión por defecto', async () => {
            servicioAutomatizacion.programarCron.mockReturnValue({ detener: jest.fn() });
            servicioAutomatizacion.obtenerEstado.mockReturnValue({
                activo: true,
                expresionCron: '0 */12 * * *',
                ultimaEjecucion: null,
                ultimoResultado: null,
            });

            const respuesta = await request(app)
                .post('/api/automatizacion/iniciar')
                .expect(200);

            expect(respuesta.body.exito).toBe(true);
            expect(respuesta.body.mensaje).toContain('Cron programado');
            expect(servicioAutomatizacion.programarCron).toHaveBeenCalledWith({
                expresionCron: undefined,
            });
        });

        test('acepta una expresión cron personalizada', async () => {
            servicioAutomatizacion.programarCron.mockReturnValue({ detener: jest.fn() });
            servicioAutomatizacion.obtenerEstado.mockReturnValue({
                activo: true,
                expresionCron: '0 8 * * *',
                ultimaEjecucion: null,
                ultimoResultado: null,
            });

            const respuesta = await request(app)
                .post('/api/automatizacion/iniciar')
                .send({ expresionCron: '0 8 * * *' })
                .expect(200);

            expect(servicioAutomatizacion.programarCron).toHaveBeenCalledWith({
                expresionCron: '0 8 * * *',
            });
        });

        test('retorna 400 si la expresión cron es inválida', async () => {
            servicioAutomatizacion.programarCron.mockImplementation(() => {
                throw new Error('Expresión cron inválida: "basura"');
            });

            const respuesta = await request(app)
                .post('/api/automatizacion/iniciar')
                .send({ expresionCron: 'basura' })
                .expect(400);

            expect(respuesta.body.exito).toBe(false);
            expect(respuesta.body.error).toContain('inválida');
        });
    });

    describe('POST /api/automatizacion/detener', () => {
        test('detiene el cron activo', async () => {
            servicioAutomatizacion.obtenerEstado.mockReturnValue({ activo: false, expresionCron: null });
            servicioAutomatizacion.detenerCron.mockReturnValue(undefined);

            const respuesta = await request(app)
                .post('/api/automatizacion/detener')
                .expect(200);

            expect(respuesta.body.exito).toBe(true);
            expect(respuesta.body.mensaje).toContain('detenido');
            expect(servicioAutomatizacion.detenerCron).toHaveBeenCalledTimes(1);
        });

        test('confirma desactivación persistida aunque no haya cron activo', async () => {
            servicioAutomatizacion.obtenerEstado.mockReturnValue({
                activo: false,
                expresionCron: null,
            });

            const respuesta = await request(app)
                .post('/api/automatizacion/detener')
                .expect(200);

            expect(respuesta.body.exito).toBe(true);
            expect(servicioAutomatizacion.detenerCron).toHaveBeenCalled();
        });
    });

    describe('GET /api/automatizacion/progreso', () => {
        test('retorna el progreso actual del ciclo', async () => {
            servicioAutomatizacion.obtenerProgreso.mockReturnValue({
                activo: true,
                porcentaje: 50,
                cicloId: 'ciclo-sintetico',
                evaluacion: { estado: 'activo', total: 40, procesadas: 8, errores: 0, porcentaje: 20 },
                pasos: [],
            });

            const respuesta = await request(app)
                .get('/api/automatizacion/progreso')
                .expect(200);

            expect(respuesta.body.exito).toBe(true);
            expect(respuesta.body.datos.activo).toBe(true);
            expect(respuesta.body.datos).toEqual({ activo: true, porcentaje: 50, pasos: [], cicloId: 'ciclo-sintetico',
                evaluacion: { estado: 'activo', total: 40, procesadas: 8, errores: 0, porcentaje: 20 } });
            expect(servicioAutomatizacion.obtenerProgreso).toHaveBeenCalledTimes(1);
        });

        test('retorna progreso inactivo cuando no hay ciclo corriendo', async () => {
            servicioAutomatizacion.obtenerProgreso.mockReturnValue({
                activo: false,
                porcentaje: 0,
                pasoActual: null,
                pasos: [],
            });

            const respuesta = await request(app)
                .get('/api/automatizacion/progreso')
                .expect(200);

            expect(respuesta.body.datos.activo).toBe(false);
        });
    });

    // === Regresión 429 — endpoints de polling sin rate limit ===

    describe('GET /api/automatizacion/progreso y /estado — sin rate limit', () => {
        test('responde 200 en /progreso aunque se llame muchas veces seguidas', async () => {
            servicioAutomatizacion.obtenerProgreso.mockReturnValue({
                activo: true, porcentaje: 25, pasoActual: 'Scrapeando', pasos: [],
            });

            // 10 requests consecutivas — reproduce el patrón de polling del frontend.
            // Con el fix (montado sin limiter), todas deben ser 200.
            const requests = Array.from({ length: 10 }, () =>
                request(app).get('/api/automatizacion/progreso')
            );
            const respuestas = await Promise.all(requests);

            for (const res of respuestas) {
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        test('responde 200 en /estado aunque se llame muchas veces seguidas', async () => {
            servicioAutomatizacion.obtenerEstado.mockReturnValue({
                activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null,
            });

            const requests = Array.from({ length: 10 }, () =>
                request(app).get('/api/automatizacion/estado')
            );
            const respuestas = await Promise.all(requests);

            for (const res of respuestas) {
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });
    });

    describe('POST /api/automatizacion/ejecutar', () => {
        test('responde 202 e inicia ciclo en background sin esperar resolución', async () => {
            // Mock: ciclo no está en progreso y se ejecuta correctamente.
            servicioAutomatizacion.cicloEnProgreso.mockReturnValue(false);
            servicioAutomatizacion.ejecutarCicloCompleto.mockResolvedValue({
                exito: true,
                scraping: { linkedin: 5, computrabajo: 3, totalExtraidas: 8, guardadas: 6 },
                evaluacion: { total: 6, aprobadas: 4, rechazadas: 2, errores: 0 },
                errores: [],
            });
            servicioAutomatizacion.obtenerProgreso.mockReturnValue({
                cicloId: 'ciclo-sintetico',
                activo: true,
                porcentaje: 0,
                pasos: [],
            });

            const respuesta = await request(app)
                .post('/api/automatizacion/ejecutar')
                .expect(202);

            expect(respuesta.body.exito).toBe(true);
            expect(respuesta.body.mensaje).toContain('iniciado');
            expect(respuesta.body.datos).toEqual({ cicloId: 'ciclo-sintetico', activo: true, porcentaje: 0, pasos: [] });
            expect(servicioAutomatizacion.ejecutarCicloCompleto).toHaveBeenCalledTimes(1);
        });

        test('responde 409 con la identidad capturada al rechazar la reserva', async () => {
            servicioAutomatizacion.cicloEnProgreso.mockReturnValue(true);
            servicioAutomatizacion.prepararCiclo.mockRejectedValueOnce(Object.assign(
                new Error('Ya hay un ciclo de automatización en curso.'),
                { statusCode: 409, cicloId: 'ciclo-en-conflicto' },
            ));
            servicioAutomatizacion.obtenerProgreso.mockReturnValue({ cicloId: 'ciclo-distinto' });

            const respuesta = await request(app)
                .post('/api/automatizacion/ejecutar')
                .expect(409);
            servicioAutomatizacion.prepararCiclo.mockReset();

            expect(respuesta.body).toEqual({
                exito: false, error: 'Ya hay un ciclo de automatización en curso.', cicloId: 'ciclo-en-conflicto',
            });
            expect(servicioAutomatizacion.obtenerProgreso).not.toHaveBeenCalled();
            expect(servicioAutomatizacion.ejecutarCicloCompleto).not.toHaveBeenCalled();
        });

        test('promesa rechazada queda logueada sin crashear el servidor', async () => {
            servicioAutomatizacion.cicloEnProgreso.mockReturnValue(false);
            servicioAutomatizacion.ejecutarCicloCompleto.mockRejectedValue(
                new Error('Error simulado en ciclo')
            );
            servicioAutomatizacion.obtenerProgreso.mockReturnValue({
                activo: true,
                porcentaje: 0,
                pasos: [],
            });

            // Espío console.error para verificar que se loguea.
            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

            const respuesta = await request(app)
                .post('/api/automatizacion/ejecutar')
                .expect(202);

            expect(respuesta.body.exito).toBe(true);

            // Espero a que la promesa rechazada se procese.
            await new Promise(resolve => setImmediate(resolve));

            expect(errorSpy).toHaveBeenCalledWith(
                expect.stringContaining('Error en ciclo en background')
            );
            errorSpy.mockRestore();
        });

        test('propaga fuentes e incluirEvaluacion: false y responde soloExtraccion: true', async () => {
            servicioAutomatizacion.prepararCiclo.mockResolvedValueOnce([]);
            servicioAutomatizacion.ejecutarCicloCompleto.mockResolvedValueOnce({ exito: true });
            servicioAutomatizacion.obtenerProgreso.mockReturnValueOnce({
                cicloId: 'ciclo-extraccion-213',
                activo: true,
                soloExtraccion: true,
                porcentaje: 0,
                pasos: [{ nombre: 'linkedin', label: 'LinkedIn', estado: 'pendiente', extraidas: 0 }],
            });

            const body = { fuentes: ['linkedin', 'computrabajo'], incluirEvaluacion: false };
            const respuesta = await request(app)
                .post('/api/automatizacion/ejecutar')
                .send(body)
                .expect(202);

            expect(servicioAutomatizacion.prepararCiclo).toHaveBeenCalledWith(body);
            expect(servicioAutomatizacion.ejecutarCicloCompleto).toHaveBeenCalledWith(body, []);
            expect(respuesta.body.datos).toEqual({
                cicloId: 'ciclo-extraccion-213',
                activo: true,
                soloExtraccion: true,
                porcentaje: 0,
                pasos: [{ nombre: 'linkedin', label: 'LinkedIn', estado: 'pendiente', extraidas: 0 }],
            });
        });

        test('devuelve 400 cuando prepararCiclo rechaza opciones inválidas sin iniciar ejecución', async () => {
            servicioAutomatizacion.prepararCiclo.mockRejectedValueOnce(Object.assign(
                new Error('fuentes debe ser una lista no vacía de plataformas habilitadas.'),
                { statusCode: 400 },
            ));

            const respuesta = await request(app)
                .post('/api/automatizacion/ejecutar')
                .send({ fuentes: [] })
                .expect(400);

            expect(respuesta.body.exito).toBe(false);
            expect(servicioAutomatizacion.ejecutarCicloCompleto).not.toHaveBeenCalled();
        });
    });

    // ========================================================
    // Regresión profunda: rate limiter ACTIVO (fuera de test)
    // ========================================================
    //
    // Igual que en el test de evaluación: cargamos la app con NODE_ENV distinto
    // para activar el rate limiter real (max=5 por minuto).
    // Verificamos que /progreso y /estado (endpoints de polling liviano) NO
    // quedan bajo el limitador, mientras que /iniciar y /ejecutar SÍ.

    describe('Rate limit ACTIVO — regresión de routing', () => {
        let appConLimiter;
        let servicioAuto;

        beforeAll(() => {
            jest.resetModules();

            jest.mock('../../src/servicios/servicio-automatizacion');
            jest.mock('../../src/utils/middleware-auth', () => ({
                verificarAuth: (req, res, next) => next(),
            }));

            process.env.NODE_ENV = 'production_test';
            appConLimiter = require('../../src/app');
            servicioAuto = require('../../src/servicios/servicio-automatizacion');
        });

        afterAll(() => {
            process.env.NODE_ENV = 'test';
        });

        // --- /progreso NO debe quedar bajo el rate limiter ---

        test('/progreso responde 200 aunque se llame más de 5 veces (limiter activo)', async () => {
            servicioAuto.obtenerProgreso.mockReturnValue({
                activo: false, porcentaje: 0, pasoActual: null, pasos: [],
            });

            for (let i = 0; i < 8; i++) {
                const res = await request(appConLimiter).get('/api/automatizacion/progreso');
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        // --- /tanda-acotada GET NO debe quedar bajo el rate limiter ---

        test('GET /tanda-acotada responde 200 aunque se llame más de 5 veces (limiter activo)', async () => {
            for (let i = 0; i < 8; i++) {
                const res = await request(appConLimiter).get('/api/automatizacion/tanda-acotada');
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        // --- /estado NO debe quedar bajo el rate limiter ---

        test('/estado responde 200 aunque se llame más de 5 veces (limiter activo)', async () => {
            servicioAuto.obtenerEstado.mockReturnValue({
                activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null,
            });

            for (let i = 0; i < 8; i++) {
                const res = await request(appConLimiter).get('/api/automatizacion/estado');
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        // --- /iniciar SÍ debe quedar protegido por el rate limiter ---

        test('/iniciar devuelve 429 al superar la cuota del rate limiter', async () => {
            servicioAuto.programarCron.mockReturnValue({ detener: jest.fn() });
            servicioAuto.obtenerEstado.mockReturnValue({
                activo: true, expresionCron: '0 */12 * * *',
                ultimaEjecucion: null, ultimoResultado: null,
            });

            // Las primeras 5 requests deben pasar.
            for (let i = 0; i < 5; i++) {
                const res = await request(appConLimiter).post('/api/automatizacion/iniciar');
                expect(res.status).not.toBe(429);
            }

            // La 6.ª debe ser rechazada.
            const resExcedida = await request(appConLimiter).post('/api/automatizacion/iniciar');
            expect(resExcedida.status).toBe(429);
            expect(resExcedida.body.exito).toBe(false);
            expect(resExcedida.body.error).toContain('Demasiadas solicitudes');
        });

        // --- /progreso y /estado no comparten cuota con los endpoints costosos ---
        //
        // Reproduce el escenario real: el frontend pollea /progreso y /estado
        // mientras el usuario espera que el ciclo termine. Con el fix correcto,
        // esas calls de polling no deben quemar la cuota de /iniciar ni /ejecutar.

        test('/progreso y /estado no consumen cuota de /iniciar — operan independientes', async () => {
            // App fresca para que el store del limiter empiece en 0.
            jest.resetModules();
            jest.mock('../../src/servicios/servicio-automatizacion');
            jest.mock('../../src/utils/middleware-auth', () => ({
                verificarAuth: (req, res, next) => next(),
            }));

            process.env.NODE_ENV = 'production_test';
            const appFresca = require('../../src/app');
            const servicioFresco = require('../../src/servicios/servicio-automatizacion');
            process.env.NODE_ENV = 'test';

            servicioFresco.obtenerProgreso.mockReturnValue({
                activo: false, porcentaje: 0, pasoActual: null, pasos: [],
            });
            servicioFresco.obtenerEstado.mockReturnValue({
                activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null,
            });
            servicioFresco.programarCron.mockReturnValue({ detener: jest.fn() });
            servicioFresco.cicloEnProgreso.mockReturnValue(false);

            // 5 calls a /progreso + 5 calls a /estado = 10 calls de polling.
            // Ninguna de ellas debe consumir cuota del limitador costoso.
            for (let i = 0; i < 5; i++) {
                const r1 = await request(appFresca).get('/api/automatizacion/progreso');
                expect(r1.status).toBe(200);
                const r2 = await request(appFresca).get('/api/automatizacion/estado');
                expect(r2.status).toBe(200);
            }

            // Después del polling, /iniciar debe poder ejecutarse sin dar 429.
            const resIniciar = await request(appFresca).post('/api/automatizacion/iniciar');
            expect(resIniciar.status).not.toBe(429);
            expect([200, 400]).toContain(resIniciar.status);
        });
    });
});
