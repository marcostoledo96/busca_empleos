// Tests del controlador de evaluación — verifico que el endpoint inicia
// la evaluación en segundo plano y que los endpoints de progreso y cancelación
// funcionan correctamente.
//
// El controlador ahora es fire-and-forget: POST /ejecutar responde de inmediato
// y el cliente hace polling a GET /progreso para conocer el avance.
//
// Mockeo el servicio de evaluación (no quiero llamar a DeepSeek en tests).
//
// También incluyo tests de regresión profundos con el rate limiter ACTIVO
// (cargando la app fuera del NODE_ENV=test) para verificar que:
// - /progreso y /cancelar NO quedan bajo el limitador.
// - /ejecutar SÍ queda protegido y devuelve 429 al exceder la cuota.

jest.mock('../../src/modelos/oferta');
jest.mock('../../src/servicios/servicio-scraping');
jest.mock('../../src/servicios/servicio-evaluacion');
jest.mock('../../src/utils/middleware-auth', () => ({
    verificarAuth: (req, res, next) => next(),
}));
// Mockeo el módulo de bloqueo concurrente para evitar que los tests abran
// una conexión real a PostgreSQL (advisory lock). Sin este mock, Jest queda
// con un handle abierto porque el pool de pg nunca se cierra.
jest.mock('../../src/utils/bloqueo-concurrente', () => ({
    CLAVES: { EVALUACION_OFERTAS: 10001 },
    intentarAdquirirLock: jest.fn(),
    liberarBloqueo: jest.fn(),
    liberarBloqueoSeguro: jest.fn(),
}));

const request = require('supertest');
const app = require('../../src/app');
const servicioEvaluacion = require('../../src/servicios/servicio-evaluacion');
const modeloOferta = require('../../src/modelos/oferta');
const bloqueo = require('../../src/utils/bloqueo-concurrente');

describe('Controlador de evaluación', () => {
    afterEach(() => jest.clearAllMocks());

    // === POST /api/evaluacion/ejecutar ===

    describe('POST /api/evaluacion/ejecutar', () => {
        test('inicia la evaluación en segundo plano y responde de inmediato', async () => {
            // Simulo que el advisory lock se adquiere correctamente.
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            // Simulo que no hay evaluación en curso.
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
            // La evaluación corre en background — resuelve, pero el test no la espera.
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({
                total: 3,
                aprobadas: 2,
                rechazadas: 1,
                errores: 0,
                detalle: [],
            });

            const res = await request(app)
                .post('/api/evaluacion/ejecutar');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.en_curso).toBe(true);
            expect(res.body.mensaje).toContain('iniciada');
            // El servicio fue llamado (sin await desde el controlador).
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledTimes(1);
        });

        test('reutiliza /ejecutar con IDs y responde cantidad y período', async () => {
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
            const seleccion = [{ id: 1, estado_postulacion: 'descartada' }];
            modeloOferta.obtenerOfertasSeleccionadas.mockResolvedValue(seleccion);
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({});
            const res = await request(app).post('/api/evaluacion/ejecutar').send({ ids: [1], forzar: false });
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ exito: true, en_curso: true, cantidad: 1, periodo_dias: 30 });
            expect(modeloOferta.obtenerOfertasSeleccionadas).toHaveBeenCalledWith([1]);
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledWith(seleccion);
        });

        test('acepta alcance completo explícito y responde alcance completo', async () => {
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
            const seleccion = [{ id: 1, estado_postulacion: 'no_postulado' }];
            modeloOferta.obtenerOfertasSeleccionadas.mockResolvedValue(seleccion);
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({});
            const res = await request(app).post('/api/evaluacion/ejecutar').send({ ids: [1], alcance: 'completo' });
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ exito: true, en_curso: true, cantidad: 1, alcance: 'completo' });
            expect(res.body.periodo_dias).toBeUndefined();
            expect(modeloOferta.obtenerOfertasSeleccionadas).toHaveBeenCalledWith([1], { alcance: 'completo' });
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledWith(seleccion);
        });

        test('rechaza con 400 un alcance inválido sin iniciar worker', async () => {
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
            const res = await request(app).post('/api/evaluacion/ejecutar').send({ ids: [1], alcance: 'todo' });
            expect(res.status).toBe(400);
            expect(res.body.exito).toBe(false);
            expect(modeloOferta.obtenerOfertasSeleccionadas).not.toHaveBeenCalled();
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledTimes(1);
        });

        test('retorna 409 si ya hay una evaluación en curso', async () => {
            // Simulo que el advisory lock ya está tomado (otra evaluación en curso).
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: false });

            const res = await request(app)
                .post('/api/evaluacion/ejecutar');

            expect(res.status).toBe(409);
            expect(res.body.exito).toBe(false);
            expect(res.body.mensaje).toContain('en curso');
            // No dispara otra evaluación.
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });
    });

    // === GET /api/evaluacion/progreso ===

    describe('GET /api/evaluacion/progreso', () => {
        test('devuelve el progreso actual de la evaluación', async () => {
            const progresoMock = {
                activo: true,
                total: 5,
                evaluadas: 2,
                aprobadas: 1,
                rechazadas: 1,
                errores: 0,
                porcentaje: 40,
            };
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue(progresoMock);

            const res = await request(app)
                .get('/api/evaluacion/progreso');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.activo).toBe(true);
            expect(res.body.datos.total).toBe(5);
            expect(res.body.datos.evaluadas).toBe(2);
            expect(res.body.datos.porcentaje).toBe(40);
        });

        test('devuelve progreso inactivo cuando no hay evaluación corriendo', async () => {
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({
                activo: false, total: 0, evaluadas: 0, aprobadas: 0,
                rechazadas: 0, errores: 0, porcentaje: 0,
            });

            const res = await request(app)
                .get('/api/evaluacion/progreso');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.activo).toBe(false);
        });
    });

    // === GET /api/evaluacion/progreso — Regresión 429 ===

    describe('GET /api/evaluacion/progreso — sin rate limit', () => {
        test('responde 200 aunque se llame muchas veces seguidas', async () => {
            // Simulo el progreso que devuelve el servicio.
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({
                activo: true, total: 10, evaluadas: 3, aprobadas: 2,
                rechazadas: 1, errores: 0, porcentaje: 30,
            });

            // Hago 10 requests al hilo — reproduce el patrón de polling del frontend.
            // Si el endpoint estuviera bajo el rate limiter (max 5), alguna debería dar 429.
            // Con el fix (montado directamente sin limiter), todas deben ser 200.
            const requests = Array.from({ length: 10 }, () =>
                request(app).get('/api/evaluacion/progreso')
            );
            const respuestas = await Promise.all(requests);

            for (const res of respuestas) {
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        test('el endpoint de progreso NO bloquea al ejecutar (mantienen cuotas separadas)', async () => {
            // El lock debe adquirir para que /ejecutar no devuelva 409 por bloqueo.
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            // Simulo estado: no hay evaluación en curso para que ejecutar funcione.
            servicioEvaluacion.obtenerProgresoEvaluacion
                // Primeras 6 llamadas: para los GETs de progreso (activo: false para no bloquear ejecutar).
                .mockReturnValue({ activo: false, total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 });
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({});

            // Hago 6 GETs de progreso seguidos (simula ~12 segundos de polling).
            for (let i = 0; i < 6; i++) {
                const res = await request(app).get('/api/evaluacion/progreso');
                expect(res.status).toBe(200);
            }

            // Después del polling, el POST a ejecutar todavía debe poder pasar
            // porque ejecutar NO comparte cuota con progreso.
            // En test, el rate limiter está desactivado (NODE_ENV=test),
            // pero el test verifica que el endpoint es alcanzable — no da 404 ni error de routing.
            const resEjecutar = await request(app).post('/api/evaluacion/ejecutar');
            expect(resEjecutar.status).toBe(200);
            expect(resEjecutar.body.exito).toBe(true);
        });
    });

    describe('POST /api/evaluacion/cancelar', () => {
        test('activa la bandera de cancelación y confirma', async () => {
            servicioEvaluacion.cancelarEvaluacionPendiente.mockImplementation(() => {});

            const res = await request(app)
                .post('/api/evaluacion/cancelar');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.mensaje).toContain('cancelación');
            expect(servicioEvaluacion.cancelarEvaluacionPendiente).toHaveBeenCalledTimes(1);
        });

        test('informa si se canceló una ejecución activa', async () => {
            servicioEvaluacion.cancelarEvaluacionPendiente.mockResolvedValue({
                activa: true,
                cancelada: true,
                mensaje: 'Se solicitó la cancelación de la evaluación activa en curso.',
            });

            const res = await request(app)
                .post('/api/evaluacion/cancelar');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.activa).toBe(true);
            expect(res.body.mensaje).toContain('cancelación');
        });

        test('informa si se limpió un estado de evaluación interrumpido o inactivo', async () => {
            servicioEvaluacion.cancelarEvaluacionPendiente.mockResolvedValue({
                activa: false,
                cancelada: true,
                mensaje: 'Se canceló y limpió el estado de evaluación interrumpido.',
            });

            const res = await request(app)
                .post('/api/evaluacion/cancelar');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.activa).toBe(false);
            expect(res.body.mensaje).toContain('canceló');
        });
    });

    // ========================================================
    // Regresión profunda: rate limiter ACTIVO (fuera de test)
    // ========================================================
    //
    // ¿Por qué un describe separado con resetModules?
    // Porque en NODE_ENV=test la app deshabilita el rate limiter para no
    // interferir con los tests normales. Para probar el comportamiento real
    // del limiter necesito cargar la app con otro NODE_ENV.
    //
    // Uso jest.resetModules() + require() manual para obtener una instancia
    // de app con el limiter activo, sin afectar el resto de la suite.
    //
    // El rate limiter está configurado con max=5 por ventana de 1 minuto.
    // No esperamos un minuto real: como cada require() crea un módulo nuevo,
    // el store del limiter también es nuevo y empieza en 0.

    describe('Rate limit ACTIVO — regresión de routing', () => {
        let appConLimiter;
        let servicioEvaluacionAislado;
        let bloqueoAislado;

        beforeAll(() => {
            // Aíslo el registro de módulos de Node para cargar la app de nuevo
            // con NODE_ENV distinto. Así no piso los mocks del describe padre.
            jest.resetModules();

            // Re-registro los mocks necesarios en el contexto aislado.
            jest.mock('../../src/modelos/oferta');
            jest.mock('../../src/servicios/servicio-scraping');
            jest.mock('../../src/servicios/servicio-evaluacion');
            jest.mock('../../src/utils/middleware-auth', () => ({
                verificarAuth: (req, res, next) => next(),
            }));
            jest.mock('../../src/utils/bloqueo-concurrente', () => ({
                CLAVES: { EVALUACION_OFERTAS: 10001 },
                intentarAdquirirLock: jest.fn(),
                liberarBloqueo: jest.fn(),
                liberarBloqueoSeguro: jest.fn(),
            }));

            // Sobreescribo NODE_ENV para que la app cargue el rate limiter real.
            process.env.NODE_ENV = 'production_test';

            appConLimiter = require('../../src/app');
            servicioEvaluacionAislado = require('../../src/servicios/servicio-evaluacion');
            bloqueoAislado = require('../../src/utils/bloqueo-concurrente');
        });

        afterAll(() => {
            // Restauro el entorno de test para no afectar otras suites.
            process.env.NODE_ENV = 'test';
        });

        // --- /progreso NO debe quedar bajo el rate limiter ---

        test('/progreso responde 200 aunque se llame más de 5 veces (limiter activo)', async () => {
            // Configuro el mock en el contexto aislado.
            servicioEvaluacionAislado.obtenerProgresoEvaluacion.mockReturnValue({
                activo: false, total: 0, evaluadas: 0, aprobadas: 0,
                rechazadas: 0, errores: 0, porcentaje: 0,
            });

            // Hago 8 requests: con max=5, si /progreso estuviera bajo el limiter,
            // la 6.ª daría 429. Deben dar 200 todas.
            for (let i = 0; i < 8; i++) {
                const res = await request(appConLimiter).get('/api/evaluacion/progreso');
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        // --- /cancelar tampoco debe quedar bajo el rate limiter ---

        test('/cancelar responde 200 aunque se llame más de 5 veces (limiter activo)', async () => {
            servicioEvaluacionAislado.cancelarEvaluacionPendiente.mockImplementation(() => {});

            for (let i = 0; i < 8; i++) {
                const res = await request(appConLimiter).post('/api/evaluacion/cancelar');
                expect(res.status).toBe(200);
                expect(res.body.exito).toBe(true);
            }
        });

        // --- /ejecutar SÍ debe quedar protegido por el rate limiter ---

        test('/ejecutar devuelve 429 al superar la cuota del rate limiter', async () => {
            // El lock debe adquirir para que la request llegue al rate limiter.
            bloqueoAislado.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            servicioEvaluacionAislado.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
            servicioEvaluacionAislado.evaluarOfertasPendientes.mockResolvedValue({});

            // Las primeras 5 requests deben pasar (max=5 en la ventana).
            for (let i = 0; i < 5; i++) {
                const res = await request(appConLimiter).post('/api/evaluacion/ejecutar');
                // 200 o 409 (ya en curso) — ambos son respuestas legítimas, no 429.
                expect(res.status).not.toBe(429);
            }

            // La 6.ª request debe ser rechazada por el rate limiter.
            const resExcedida = await request(appConLimiter).post('/api/evaluacion/ejecutar');
            expect(resExcedida.status).toBe(429);
            expect(resExcedida.body.exito).toBe(false);
            expect(resExcedida.body.error).toContain('Demasiadas solicitudes');
        });

        // --- Verifico que /progreso NO comparte cuota con /ejecutar ---
        //
        // Este es el caso raíz del bug original: si /progreso y /ejecutar
        // compartieran el mismo limitador, el polling (que llama a /progreso
        // cada 2s) agoaría la cuota e impediría llamar a /ejecutar.
        //
        // Con el fix correcto, /progreso está montado SIN limitador,
        // por lo que sus calls no consumen cuota de /ejecutar.

        test('/progreso no consume cuota de /ejecutar — ambos operan independientes', async () => {
            // Cargo una app fresca para este test (store del limiter en 0).
            jest.resetModules();
            jest.mock('../../src/modelos/oferta');
            jest.mock('../../src/servicios/servicio-scraping');
            jest.mock('../../src/servicios/servicio-evaluacion');
            jest.mock('../../src/utils/middleware-auth', () => ({
                verificarAuth: (req, res, next) => next(),
            }));
            jest.mock('../../src/utils/bloqueo-concurrente', () => ({
                CLAVES: { EVALUACION_OFERTAS: 10001 },
                intentarAdquirirLock: jest.fn(),
                liberarBloqueo: jest.fn(),
                liberarBloqueoSeguro: jest.fn(),
            }));

            process.env.NODE_ENV = 'production_test';
            const appFresca = require('../../src/app');
            const servicioAislado = require('../../src/servicios/servicio-evaluacion');
            const bloqueoFresco = require('../../src/utils/bloqueo-concurrente');
            process.env.NODE_ENV = 'test';

            // El lock debe adquirir para que /ejecutar no devuelva 409 por bloqueo.
            bloqueoFresco.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });

            servicioAislado.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
            servicioAislado.cancelarEvaluacionPendiente.mockImplementation(() => {});
            servicioAislado.evaluarOfertasPendientes.mockResolvedValue({});

            // Simulo ~10 segundos de polling: 5 calls a /progreso.
            // Esto NO debe consumir cuota del limitador costoso.
            for (let i = 0; i < 5; i++) {
                const res = await request(appFresca).get('/api/evaluacion/progreso');
                expect(res.status).toBe(200);
            }

            // Ahora hago la primera call real a /ejecutar.
            // Como /progreso no compartió cuota, debe pasar sin problema.
            const resEjecutar = await request(appFresca).post('/api/evaluacion/ejecutar');
            expect(resEjecutar.status).not.toBe(429);
            // El controlador responde 200 (inicia en background).
            expect([200, 409]).toContain(resEjecutar.status);
        });
    });

    // === POST /api/evaluacion/resetear ===

    describe('POST /api/evaluacion/resetear', () => {
        beforeEach(() => {
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
        });
        test('resetea las ofertas de los últimos N días y retorna el conteo', async () => {
            modeloOferta.resetearEvaluacionesPorDias.mockResolvedValue([
                { id: 1, titulo: 'Dev Junior React' },
                { id: 2, titulo: 'QA Tester' },
            ]);

            const res = await request(app)
                .post('/api/evaluacion/resetear')
                .send({ dias: 7 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.reseteadas).toBe(2);
            expect(res.body.datos.ofertas).toHaveLength(2);
            expect(res.body.mensaje).toContain('pendiente');
            expect(modeloOferta.resetearEvaluacionesPorDias).toHaveBeenCalledWith(7);
        });

        test('retorna vacío si no hay ofertas en ese rango de días', async () => {
            modeloOferta.resetearEvaluacionesPorDias.mockResolvedValue([]);

            const res = await request(app)
                .post('/api/evaluacion/resetear')
                .send({ dias: 1 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.reseteadas).toBe(0);
        });

        test('retorna 400 si dias no es un número', async () => {
            const res = await request(app)
                .post('/api/evaluacion/resetear')
                .send({ dias: 'una semana' });

            expect(res.status).toBe(400);
            expect(res.body.exito).toBe(false);
            expect(res.body.error).toContain('dias');
        });

        test('retorna 400 si dias es menor a 1', async () => {
            const res = await request(app)
                .post('/api/evaluacion/resetear')
                .send({ dias: 0 });

            expect(res.status).toBe(400);
            expect(res.body.exito).toBe(false);
        });

        test('retorna 400 si dias supera 365', async () => {
            const res = await request(app)
                .post('/api/evaluacion/resetear')
                .send({ dias: 400 });

            expect(res.status).toBe(400);
            expect(res.body.exito).toBe(false);
        });

        test('usa 30 días de extracción si falta el campo dias', async () => {
            modeloOferta.resetearEvaluacionesPorDias.mockResolvedValue([]);
            const res = await request(app)
                .post('/api/evaluacion/resetear')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(modeloOferta.resetearEvaluacionesPorDias).toHaveBeenCalledWith(30);
        });
    });

    describe('GET /api/evaluacion/reintentar-errores — preview', () => {
        test.each([[[]], [[{ id: 8, descripcion: 'PRIVADO', evaluacion_error_mensaje: 'PRIVADO', nota_postulacion: 'PRIVADO' }]]])('proyecta solo total e IDs sin efectos: %j', async filas => {
            modeloOferta.obtenerOfertasConErrores.mockResolvedValue(filas);
            const res = await request(app).get('/api/evaluacion/reintentar-errores');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ exito: true, total: filas.length, ids: filas.map(fila => fila.id) });
            expect(modeloOferta.obtenerOfertasConErrores).toHaveBeenCalledTimes(1);
            expect(bloqueo.intentarAdquirirLock).not.toHaveBeenCalled();
            expect(bloqueo.liberarBloqueoSeguro).not.toHaveBeenCalled();
            for (const funcion of Object.values(servicioEvaluacion)) {
                if (jest.isMockFunction(funcion)) expect(funcion).not.toHaveBeenCalled();
            }
            for (const funcion of Object.values(modeloOferta)) {
                if (funcion !== modeloOferta.obtenerOfertasConErrores && jest.isMockFunction(funcion)) expect(funcion).not.toHaveBeenCalled();
            }
        });

        test('falla cerrado sin filtrar mensajes privados de PostgreSQL', async () => {
            modeloOferta.obtenerOfertasConErrores.mockRejectedValue(new Error('PRIVADO credencial consulta perfil'));
            const res = await request(app).get('/api/evaluacion/reintentar-errores');
            expect(res.status).toBe(503);
            expect(res.body).toEqual({ exito: false, error: 'No pude consultar los candidatos a reintento.' });
            expect(bloqueo.intentarAdquirirLock).not.toHaveBeenCalled();
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });

        test('la autenticación real rechaza sin token antes del selector', async () => {
            jest.doMock('../../src/config/firebase-admin', () => ({ verifyIdToken: jest.fn() }));
            const express = require('express');
            const { verificarAuth } = jest.requireActual('../../src/utils/middleware-auth');
            const protegida = express();
            protegida.use('/api', verificarAuth);
            protegida.use('/api/evaluacion', require('../../src/rutas/evaluacion'));
            const res = await request(protegida).get('/api/evaluacion/reintentar-errores');
            expect(res.status).toBe(401);
            expect(res.body).toEqual({ exito: false, error: 'No autorizado. Se requiere un token de autenticación.' });
            expect(modeloOferta.obtenerOfertasConErrores).not.toHaveBeenCalled();
        });
    });

    // === POST /api/evaluacion/reintentar-errores ===

    describe('POST /api/evaluacion/reintentar-errores', () => {
        let mockClient;

        beforeEach(() => {
            mockClient = { id: 'cliente_pg_mock' };
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: mockClient });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
        });

        test('retiene el advisory lock durante la ejecución en segundo plano y solo lo libera en el finally al completar', async () => {
            const ofertasConError = [
                { id: 1, titulo: 'Desarrollador Node.js Junior' },
                { id: 2, titulo: 'Backend Express' },
            ];
            modeloOferta.obtenerOfertasConErrores.mockResolvedValue(ofertasConError);

            let resolverWorker;
            const promesaWorker = new Promise((resolve) => {
                resolverWorker = resolve;
            });
            servicioEvaluacion.evaluarOfertasPendientes.mockReturnValue(promesaWorker);

            const res = await request(app).post('/api/evaluacion/reintentar-errores');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.en_curso).toBe(true);
            expect(res.body.total).toBe(2);
            expect(modeloOferta.obtenerOfertasConErrores).toHaveBeenCalledTimes(1);
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledWith(ofertasConError);

            // Verifico que el lock NO fue liberado síncronamente mientras el worker está corriendo
            expect(bloqueo.liberarBloqueoSeguro).not.toHaveBeenCalled();

            // Resuelvo el worker en background y doy paso al event loop
            resolverWorker({ total: 2, aprobadas: 2, rechazadas: 0, errores: 0 });
            await promesaWorker;
            await new Promise((resolve) => setImmediate(resolve));

            // Verifico que el lock se liberó en el finally con la conexión del cliente
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(mockClient, bloqueo.CLAVES.EVALUACION_OFERTAS);
        });

        test('retiene el advisory lock durante la ejecución y lo libera en el finally si el worker falla', async () => {
            const ofertasConError = [{ id: 3, titulo: 'QA Automation' }];
            modeloOferta.obtenerOfertasConErrores.mockResolvedValue(ofertasConError);

            let rechazarWorker;
            const promesaWorker = new Promise((_, reject) => {
                rechazarWorker = reject;
            });
            servicioEvaluacion.evaluarOfertasPendientes.mockReturnValue(promesaWorker);

            const res = await request(app).post('/api/evaluacion/reintentar-errores');

            expect(res.status).toBe(200);
            expect(bloqueo.liberarBloqueoSeguro).not.toHaveBeenCalled();

            // Simulo fallo en background
            rechazarWorker(new Error('Fallo crítico de worker'));
            await promesaWorker.catch(() => {});
            await new Promise((resolve) => setImmediate(resolve));

            // Verifico que aun en caso de fallo el lock fue liberado de forma segura
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(mockClient, bloqueo.CLAVES.EVALUACION_OFERTAS);
        });

        test('rechaza con 409 una petición concurrente mientras el worker está corriendo y permite adquirir tras finalizar', async () => {
            const ofertasConError = [{ id: 4, titulo: 'Fullstack Dev' }];
            modeloOferta.obtenerOfertasConErrores.mockResolvedValue(ofertasConError);

            let resolverWorker;
            const promesaWorker = new Promise((resolve) => {
                resolverWorker = resolve;
            });
            servicioEvaluacion.evaluarOfertasPendientes.mockReturnValue(promesaWorker);

            // Primera petición: adquiere el lock y arranca el worker
            const res1 = await request(app).post('/api/evaluacion/reintentar-errores');
            expect(res1.status).toBe(200);

            // Segunda petición concurrente: el lock no está disponible porque el worker lo retiene
            bloqueo.intentarAdquirirLock.mockResolvedValueOnce({ ok: false });
            const res2 = await request(app).post('/api/evaluacion/reintentar-errores');
            expect(res2.status).toBe(409);
            expect(res2.body.exito).toBe(false);
            expect(res2.body.mensaje).toContain('en curso');

            // Segunda variante concurrente: progreso.activo es true
            bloqueo.intentarAdquirirLock.mockResolvedValueOnce({ ok: true, client: { id: 'otro_cliente' } });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValueOnce({ activo: true });
            const res3 = await request(app).post('/api/evaluacion/reintentar-errores');
            expect(res3.status).toBe(409);
            expect(res3.body.mensaje).toContain('en curso');

            // Concluye el primer worker
            resolverWorker({ total: 1 });
            await promesaWorker;
            await new Promise((resolve) => setImmediate(resolve));

            // Tercera petición posterior: ahora sí puede adquirir el lock
            bloqueo.intentarAdquirirLock.mockResolvedValueOnce({ ok: true, client: { id: 'cliente_nuevo' } });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValueOnce({ activo: false });
            modeloOferta.obtenerOfertasConErrores.mockResolvedValueOnce([]);

            const res4 = await request(app).post('/api/evaluacion/reintentar-errores');
            expect(res4.status).toBe(200);
            expect(res4.body.total).toBe(0);
        });

        test('responde 200 con total 0 y libera el lock de inmediato si no hay ofertas con error', async () => {
            modeloOferta.obtenerOfertasConErrores.mockResolvedValue([]);

            const res = await request(app).post('/api/evaluacion/reintentar-errores');

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.total).toBe(0);
            expect(res.body.mensaje).toContain('No hay ofertas con errores');
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(mockClient, bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });

        test('libera el lock inmediatamente si falla obtenerOfertasConErrores', async () => {
            modeloOferta.obtenerOfertasConErrores.mockRejectedValue(new Error('Fallo de conexión a PostgreSQL'));

            await expect(request(app).post('/api/evaluacion/reintentar-errores')).resolves.toHaveProperty('status', 500);

            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(mockClient, bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });

        test('retorna 409 si el advisory lock ya está ocupado', async () => {
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: false });

            const res = await request(app).post('/api/evaluacion/reintentar-errores');

            expect(res.status).toBe(409);
            expect(res.body.exito).toBe(false);
            expect(res.body.mensaje).toContain('en curso');
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });

        test('retorna 409 si el progreso ya está activo en memoria', async () => {
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: true });

            const res = await request(app).post('/api/evaluacion/reintentar-errores');

            expect(res.status).toBe(409);
            expect(res.body.exito).toBe(false);
            expect(res.body.mensaje).toContain('en curso');
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(mockClient, bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });
    });

    describe('identidad de grupo (ejecucion_id) #207', () => {
        const mockClientLocal = { query: jest.fn() };
        beforeEach(() => {
            bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: mockClientLocal });
            servicioEvaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
        });

        test('acepta ejecucion_id válido, lo pasa al servicio y lo devuelve en la respuesta', async () => {
            modeloOferta.obtenerOfertasSeleccionadas.mockResolvedValue([{ id: 1 }]);
            servicioEvaluacion.evaluarOfertasPendientes.mockResolvedValue({});

            const res = await request(app)
                .post('/api/evaluacion/ejecutar')
                .send({ ids: [1], ejecucion_id: 'lote-abc12345-0' });

            expect(res.status).toBe(200);
            expect(res.body.ejecucion_id).toBe('lote-abc12345-0');
            expect(servicioEvaluacion.evaluarOfertasPendientes).toHaveBeenCalledWith(
                [{ id: 1 }],
                undefined,
                { ejecucionId: 'lote-abc12345-0' }
            );
        });

        test('rechaza ejecucion_id inválido con 400 y libera el advisory lock', async () => {
            const res = await request(app)
                .post('/api/evaluacion/ejecutar')
                .send({ ids: [1], ejecucion_id: 'bad id!' });

            expect(res.status).toBe(400);
            expect(res.body.exito).toBe(false);
            expect(bloqueo.liberarBloqueoSeguro).toHaveBeenCalledWith(mockClientLocal, bloqueo.CLAVES.EVALUACION_OFERTAS);
            expect(servicioEvaluacion.evaluarOfertasPendientes).not.toHaveBeenCalled();
        });

        test('POST /cancelar valida ejecucion_id, ignora con 409 otra identidad y preserva llamada sin argumentos', async () => {
            const invalida = await request(app)
                .post('/api/evaluacion/cancelar')
                .send({ ejecucion_id: 'mal id!' });
            expect(invalida.status).toBe(400);
            expect(servicioEvaluacion.cancelarEvaluacionPendiente).not.toHaveBeenCalled();

            servicioEvaluacion.cancelarEvaluacionPendiente.mockResolvedValueOnce({
                activa: true,
                cancelada: false,
                ignorada: true,
                mensaje: 'La evaluación indicada ya no está en curso.',
            });
            const ajena = await request(app)
                .post('/api/evaluacion/cancelar')
                .send({ ejecucion_id: 'lote-A-0001' });
            expect(ajena.status).toBe(409);
            expect(ajena.body).toEqual({
                exito: false,
                activa: true,
                ignorada: true,
                mensaje: 'La evaluación indicada ya no está en curso.',
            });
            expect(servicioEvaluacion.cancelarEvaluacionPendiente).toHaveBeenCalledWith({ ejecucionId: 'lote-A-0001' });

            servicioEvaluacion.cancelarEvaluacionPendiente.mockClear();
            servicioEvaluacion.cancelarEvaluacionPendiente.mockResolvedValueOnce({ activa: false, mensaje: 'Cancelada.' });
            const legacy = await request(app).post('/api/evaluacion/cancelar').send({});
            expect(legacy.status).toBe(200);
            expect(servicioEvaluacion.cancelarEvaluacionPendiente).toHaveBeenCalledWith();
        });
    });
});
