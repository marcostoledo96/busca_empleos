jest.mock('../../src/config/base-datos', () => ({
    query: jest.fn(async () => ({ rows: [] })),
    connect: jest.fn(async () => ({
        query: jest.fn(async () => ({ rows: [{ ok: true }] })),
        release: jest.fn(),
    })),
}));
beforeEach(() => jest.clearAllMocks());
// Tests del controlador de scraping — verifico que los endpoints ejecutan
// el scraping, guardan las ofertas en BD, y retornan el resumen correcto.
//
// Mockeo el servicio de scraping (no quiero llamar a Apify, es pago)
// y el modelo de ofertas (no quiero tocar la BD en tests de controlador).

jest.mock('../../src/modelos/oferta');
jest.mock('../../src/modelos/ejecucion-busqueda', () => ({
    iniciar: jest.fn(async () => ({ id: 1 })), finalizar: jest.fn(async () => {}), listar: jest.fn(),
}));
jest.mock('../../src/modelos/configuracion-cron');
jest.mock('node-cron');
jest.mock('../../src/servicios/servicio-scraping');
jest.mock('../../src/servicios/servicio-evaluacion');
jest.mock('../../src/utils/middleware-auth', () => ({
    verificarAuth: (req, res, next) => next(),
}));

const request = require('supertest');
const app = require('../../src/app');
const servicioScraping = require('../../src/servicios/servicio-scraping');
const modeloOferta = require('../../src/modelos/oferta');

describe('GetOnBrd habilitado efectivamente', () => {
    test.each(['completada', 'parcial', 'cancelada'])('expongo estado %s sin sobreescribirlo como bloqueado', async estado => {
        const { PLATAFORMAS } = require('../../src/config/plataformas');
        const activa = jest.spyOn(PLATAFORMAS.getonbrd, 'activa', 'get').mockReturnValue(true);
        try {
            const ofertas = [{ titulo: 'Desarrollador junior', url: 'https://www.getonbrd.com/jobs/1', plataforma: 'getonbrd' }];
            Object.defineProperty(ofertas, 'metricas', { value: { estado, peticionesRealizadas: 1, checkpoint: { pagina_siguiente: 2 } } });
            servicioScraping.ejecutarScrapingGetonbrd.mockResolvedValue(ofertas);
            modeloOferta.crearOferta.mockResolvedValue({ resultado_persistencia: 'insertada' });
            const respuesta = await request(app).post('/api/scraping/getonbrd').send({ terminos: ['qa'] });
            expect(respuesta.status).toBe(200);
            expect(respuesta.body.datos).toMatchObject({ estado, fuente: { estado, nuevas: 1, checkpoint: { pagina_siguiente: 2 } } });
            expect(servicioScraping.ejecutarScrapingGetonbrd).toHaveBeenCalledWith(expect.objectContaining({ terminos: ['qa'], maxResultados: 40 }));
        } finally { activa.mockRestore(); }
    });
});

describe('Contrato compartido #20', () => {
    test.each([
        ['sin_resultados', 200, undefined], ['error', 502, 503], ['error', 502, 429],
        ['error', 502, 401], ['error', 502, 403], ['error', 502, 500], ['error', 502, 502], ['timeout', 504, undefined],
    ])('expongo %s HTTP %s sin esconder el fallo del proveedor %s', async (estado, status, codigoHttp) => {
        const ofertas = [];
        const errores = codigoHttp ? [{ tipo: codigoHttp === 429 ? 'limite_solicitudes' : 'http', codigoHttp, mensaje: 'Fallo sintético.' }] : [];
        Object.defineProperty(ofertas, 'metricas', { value: { estado, peticionesRealizadas: 1, consultasEjecutadas: 1, errores, resultadosConsultas: [] } });
        servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue(ofertas);
        const respuesta = await request(app).post('/api/scraping/linkedin').send({});
        expect(respuesta.status).toBe(status);
        expect(respuesta.body.exito).toBe(status === 200);
        expect(respuesta.body.datos.fuente).toMatchObject({ estado, nuevas: 0, peticionesRealizadas: 1, consultasEjecutadas: 1, errores });
        expect(respuesta.body.datos.historial).toEqual({ id: 1, guardado: true });
        expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
    });
    test('preservo ausencia explícita de límite configurable, no invento 50', async () => {
        const ofertas = [];
        Object.defineProperty(ofertas, 'metricas', { value: { estado: 'sin_resultados', maxResultados: null, peticionesRealizadas: null } });
        servicioScraping.ejecutarScrapingBumeran.mockResolvedValue(ofertas);
        const respuesta = await request(app).post('/api/scraping/bumeran').send({});
        expect(respuesta.status).toBe(200);
        expect(respuesta.body.datos.maxResultados).toBeNull();
        expect(respuesta.body.datos.fuente.peticionesRealizadas).toBeNull();
    });
});

describe('Controlador de scraping', () => {
    afterEach(() => jest.clearAllMocks());

    // === POST /api/scraping/linkedin ===

    describe('POST /api/scraping/linkedin', () => {
        test('ejecuta el scraping, guarda ofertas, y retorna resumen', async () => {
            // El servicio "extrae" 2 ofertas.
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev React', url: 'https://linkedin.com/job/1' },
                { titulo: 'QA Tester', url: 'https://linkedin.com/job/2' },
            ]);

            // La primera se guarda, la segunda es duplicada (retorna null).
            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1 })
                .mockResolvedValueOnce(null);

            const res = await request(app)
                .post('/api/scraping/linkedin')
                .send({ maxResultados: 10 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('linkedin');
            expect(res.body.datos.total_extraidas).toBe(2);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.ofertas_actualizadas).toBe(0);
            expect(res.body.datos.ofertas_reapariciones).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(1);
            expect(res.body.datos.mensaje).toContain('LinkedIn');
        });

        test('discrimina ofertas nuevas, actualizadas y reapariciones en el resumen', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([
                { titulo: 'Dev React', url: 'https://linkedin.com/job/1' },
                { titulo: 'QA Tester', url: 'https://linkedin.com/job/2' },
                { titulo: 'Dev Node', url: 'https://linkedin.com/job/3' },
            ]);

            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1, es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 2, fue_actualizada: true, resultado_persistencia: 'actualizada' })
                .mockResolvedValueOnce({ id: 3, es_reaparicion: true, resultado_persistencia: 'reaparicion' });

            const res = await request(app)
                .post('/api/scraping/linkedin')
                .send({ maxResultados: 10 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.ofertas_actualizadas).toBe(1);
            expect(res.body.datos.ofertas_reapariciones).toBe(1);
            expect(res.body.datos.ofertas_duplicadas).toBe(2);
            expect(res.body.datos.mensaje).toBe('Scraping de LinkedIn completado: 1 ofertas nuevas, 1 actualizadas y 1 reapariciones.');
        });

        test('pasa las opciones correctas al servicio de scraping', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/linkedin')
                .send({
                    maxResultados: 50,
                    terminos: ['react junior'],
                    ubicacion: 'Buenos Aires',
                });

            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledWith(
                expect.objectContaining({
                    maxResultados: 50,
                    terminos: ['react junior'],
                    ubicacion: 'Buenos Aires',
                })
            );
        });

        test('retorna éxito aunque no haya resultados', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([]);

            const res = await request(app)
                .post('/api/scraping/linkedin')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.datos.total_extraidas).toBe(0);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(0);
        });

        test('usa maxResultados=100 por defecto si no se envía', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/linkedin')
                .send({});

            expect(servicioScraping.ejecutarScrapingLinkedin).toHaveBeenCalledWith(
                expect.objectContaining({ maxResultados: 100 })
            );
        });
    });

    // === POST /api/scraping/computrabajo ===

    describe('POST /api/scraping/computrabajo', () => {
        test('ejecuta el scraping, guarda ofertas, y retorna resumen', async () => {
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([
                { titulo: 'Dev Frontend', url: 'https://computrabajo.com/1' },
            ]);
            modeloOferta.crearOferta.mockResolvedValueOnce({ id: 1 });

            const res = await request(app)
                .post('/api/scraping/computrabajo')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('computrabajo');
            expect(res.body.datos.total_extraidas).toBe(1);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.mensaje).toContain('Computrabajo');
        });

        test('usa maxResultados=50 por defecto para Computrabajo', async () => {
            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/computrabajo')
                .send({});

            expect(servicioScraping.ejecutarScrapingComputrabajo).toHaveBeenCalledWith(
                expect.objectContaining({ maxResultados: 50 })
            );
        });
    });

    // === POST /api/scraping/indeed ===

    describe('POST /api/scraping/indeed', () => {
        test('ejecuta el scraping, guarda ofertas, y retorna resumen', async () => {
            servicioScraping.ejecutarScrapingIndeed.mockResolvedValue([
                { titulo: 'Dev React', url: 'https://ar.indeed.com/viewjob?jk=abc' },
            ]);
            modeloOferta.crearOferta.mockResolvedValueOnce({ id: 1 });

            const res = await request(app)
                .post('/api/scraping/indeed')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('indeed');
            expect(res.body.datos.total_extraidas).toBe(1);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.mensaje).toContain('Indeed');
        });

        test('usa maxResultados=100 por defecto para Indeed', async () => {
            servicioScraping.ejecutarScrapingIndeed.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/indeed')
                .send({});

            expect(servicioScraping.ejecutarScrapingIndeed).toHaveBeenCalledWith(
                expect.objectContaining({ maxResultados: 100 })
            );
        });
    });

    // === POST /api/scraping/bumeran ===

    describe('POST /api/scraping/bumeran', () => {
        test('ejecuta el scraping, guarda ofertas, y retorna resumen', async () => {
            servicioScraping.ejecutarScrapingBumeran.mockResolvedValue([
                { titulo: 'Dev Full-stack', url: 'https://www.bumeran.com.ar/empleos/dev-123.html' },
            ]);
            modeloOferta.crearOferta.mockResolvedValueOnce({ id: 1 });

            const res = await request(app)
                .post('/api/scraping/bumeran')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('bumeran');
            expect(res.body.datos.total_extraidas).toBe(1);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.mensaje).toContain('Bumeran');
        });

        test('pasa las opciones correctas al servicio', async () => {
            servicioScraping.ejecutarScrapingBumeran.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/bumeran')
                .send({ terminos: ['react junior'] });

            expect(servicioScraping.ejecutarScrapingBumeran).toHaveBeenCalledWith({
                maxResultados: 50,
                terminos: ['react junior'],
            });
        });

        test('informa correctamente cuando todas las ofertas son duplicadas', async () => {
            // Escenario real: Bumeran encontró 2 ofertas pero las dos ya estaban en BD.
            // crearOferta retorna null para las dos (ON CONFLICT DO NOTHING).
            servicioScraping.ejecutarScrapingBumeran.mockResolvedValue([
                { titulo: 'Dev 1', url: 'https://www.bumeran.com.ar/empleos/dev-1-123.html' },
                { titulo: 'Dev 2', url: 'https://www.bumeran.com.ar/empleos/dev-2-456.html' },
            ]);
            modeloOferta.crearOferta
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce(null);

            const res = await request(app)
                .post('/api/scraping/bumeran')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(2);
            expect(res.body.datos.total_extraidas).toBe(2);
        });
    });

    // === POST /api/scraping/glassdoor ===

    describe('POST /api/scraping/glassdoor', () => {
        test('ejecuta el scraping, guarda ofertas, y retorna resumen', async () => {
            servicioScraping.ejecutarScrapingGlassdoor.mockResolvedValue([
                { titulo: 'Frontend Developer', url: 'https://www.glassdoor.com.ar/job-listing/test.htm?jl=1' },
                { titulo: 'QA Engineer', url: 'https://www.glassdoor.com.ar/job-listing/test.htm?jl=2' },
            ]);
            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1 })
                .mockResolvedValueOnce(null);

            const res = await request(app)
                .post('/api/scraping/glassdoor')
                .send({ maxResultados: 30 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('glassdoor');
            expect(res.body.datos.total_extraidas).toBe(2);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.ofertas_duplicadas).toBe(1);
            expect(res.body.datos.mensaje).toContain('Glassdoor');
        });

        test('pasa maxResultados y terminos al servicio', async () => {
            servicioScraping.ejecutarScrapingGlassdoor.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/glassdoor')
                .send({ maxResultados: 25, terminos: ['qa tester junior'] });

            expect(servicioScraping.ejecutarScrapingGlassdoor).toHaveBeenCalledWith({
                maxResultados: 25,
                terminos: ['qa tester junior'],
            });
        });

        test('usa maxResultados=50 por defecto si no se envía', async () => {
            servicioScraping.ejecutarScrapingGlassdoor.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/glassdoor')
                .send({});

            expect(servicioScraping.ejecutarScrapingGlassdoor).toHaveBeenCalledWith({
                maxResultados: 50,
                terminos: require('../../src/config/apify').TERMINOS_BUSQUEDA_DEFECTO,
            });
        });
    });

    // === POST /api/scraping/infojobs (inactiva en registry) ===

    describe('POST /api/scraping/infojobs (inactiva en registry)', () => {
        test('responde desactivado con datos del registry sin llamar al servicio', async () => {
            const res = await request(app)
                .post('/api/scraping/infojobs')
                .send({ maxResultados: 50 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('infojobs');
            expect(res.body.datos.total_extraidas).toBe(0);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(0);
            expect(res.body.datos.mensaje).toContain('desactivado');
            expect(res.body.datos.codigo_resultado).toBe('PLATAFORMA_INACTIVA');
            expect(res.body.datos.advertencia).toBeDefined();
            // No debe llamar al servicio de scraping ni a la BD.
            expect(servicioScraping.ejecutarScrapingInfojobs).not.toHaveBeenCalled();
            expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
        });
    });

    // === POST /api/scraping/google-jobs ===

    describe('POST /api/scraping/google-jobs', () => {
        test('responde desactivado con datos del registry sin llamar al servicio ni guardar ofertas', async () => {
            const res = await request(app)
                .post('/api/scraping/google-jobs')
                .send({ maxResultados: 100 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('google_jobs');
            expect(res.body.datos.total_extraidas).toBe(0);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(0);
            expect(res.body.datos.mensaje).toContain('desactivado');
            expect(res.body.datos.codigo_resultado).toBe('PLATAFORMA_INACTIVA');
            expect(res.body.datos.advertencia).toBeDefined();
            expect(servicioScraping.ejecutarScrapingGoogleJobs).not.toHaveBeenCalled();
            expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
        });
    });

    // === POST /api/scraping/adzuna ===

    describe('POST /api/scraping/adzuna', () => {
        test('ejecuta el scraping, guarda ofertas, y retorna resumen', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([
                { titulo: 'Frontend Developer Junior', url: 'https://www.adzuna.com.ar/jobs/details/1' },
                { titulo: 'QA Tester Junior', url: 'https://www.adzuna.com.ar/jobs/details/2' },
            ]);
            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1 })
                .mockResolvedValueOnce(null);

            const res = await request(app)
                .post('/api/scraping/adzuna')
                .send({ maxResultados: 10 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('adzuna');
            expect(res.body.datos.total_extraidas).toBe(2);
            expect(res.body.datos.ofertas_nuevas).toBe(1);
            expect(res.body.datos.ofertas_duplicadas).toBe(1);
            expect(res.body.datos.mensaje).toContain('Adzuna');
        });

        test('pasa las opciones correctas al servicio de scraping', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/adzuna')
                .send({
                    maxResultados: 30,
                    terminos: ['react junior', 'node junior'],
                });

            expect(servicioScraping.ejecutarScrapingAdzuna).toHaveBeenCalledWith(
                expect.objectContaining({
                    maxResultados: 30,
                    terminos: ['react junior', 'node junior'],
                })
            );
        });

        test('usa maxResultados=50 por defecto si no se envía', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/adzuna')
                .send({});

            expect(servicioScraping.ejecutarScrapingAdzuna).toHaveBeenCalledWith(
                expect.objectContaining({ maxResultados: 50 })
            );
        });

        test('respeta el cap de 50 resultados aunque se pida más', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([]);

            await request(app)
                .post('/api/scraping/adzuna')
                .send({ maxResultados: 500 });

            // El controlador limita a 50 antes de llamar al servicio.
            expect(servicioScraping.ejecutarScrapingAdzuna).toHaveBeenCalledWith(
                expect.objectContaining({ maxResultados: 50 })
            );
        });

        test('retorna soft-disable con advertencia si las credenciales están ausentes', async () => {
            // El servicio retorna { deshabilitado: true, ... } cuando faltan APP_ID/APP_KEY.
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue({
                deshabilitado: true,
                codigo_resultado: 'ADZUNA_DESHABILITADO',
                advertencia: 'Adzuna está deshabilitado: faltan ADZUNA_APP_ID y ADZUNA_APP_KEY.',
                ofertas: [],
            });

            const res = await request(app)
                .post('/api/scraping/adzuna')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.plataforma).toBe('adzuna');
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.total_extraidas).toBe(0);
            expect(res.body.datos.codigo_resultado).toBe('ADZUNA_DESHABILITADO');
            expect(res.body.datos.advertencia).toContain('ADZUNA_APP_ID');
            // No se intentó guardar nada en la BD.
            expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
        });

        test('retorna éxito aunque no haya resultados', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([]);

            const res = await request(app)
                .post('/api/scraping/adzuna')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.datos.total_extraidas).toBe(0);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(0);
        });

        test('informa correctamente cuando todas las ofertas son duplicadas', async () => {
            servicioScraping.ejecutarScrapingAdzuna.mockResolvedValue([
                { titulo: 'Dev React', url: 'https://www.adzuna.com.ar/jobs/details/3' },
                { titulo: 'Dev Node', url: 'https://www.adzuna.com.ar/jobs/details/4' },
            ]);
            modeloOferta.crearOferta
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce(null);

            const res = await request(app)
                .post('/api/scraping/adzuna')
                .send({});

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
            expect(res.body.datos.ofertas_duplicadas).toBe(2);
            expect(res.body.datos.total_extraidas).toBe(2);
        });
    });

    // === POST /api/scraping/getonbrd ===

    describe('POST /api/scraping/getonbrd', () => {
        test('retorna Result Contract bloqueado sin invocar servicio ni BD', async () => {
            const res = await request(app).post('/api/scraping/getonbrd').send({});

            expect(res.status).toBe(200);
            expect(res.body.datos).toMatchObject({
                estado: 'bloqueado',
                motivo_terminacion: 'politica_destino',
                destino: 'bloqueado',
                ofertas: [],
            });
            expect(servicioScraping.ejecutarScrapingGetonbrd).not.toHaveBeenCalled();
            expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
        });
    });

    // === Aislamiento de persistencia y métricas extendidas (Issue #16 T1/T2) ===

    describe('Aislamiento de persistencia y métricas extendidas', () => {
        test('aísla errores individuales al persistir ofertas sin descartar el resto del lote', async () => {
            const ofertasMock = [
                { titulo: 'Oferta 1', url: 'https://ejemplo.com/1' },
                { titulo: 'Oferta 2 corrupta', url: 'https://ejemplo.com/2' },
                { titulo: 'Oferta 3', url: 'https://ejemplo.com/3' },
            ];

            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue(ofertasMock);

            modeloOferta.crearOferta
                .mockResolvedValueOnce({ id: 1 })
                .mockRejectedValueOnce(new Error('Violación de restricción o base de datos temporalmente inaccesible'))
                .mockResolvedValueOnce({ id: 3 });

            const res = await request(app)
                .post('/api/scraping/linkedin')
                .send({ maxResultados: 10 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos.ofertas_nuevas).toBe(2);
            expect(res.body.datos.ofertas_errores).toBe(1);
            expect(res.body.datos.total_extraidas).toBe(3);
        });

        test('propaga métricas extendidas de scraping en el payload datos', async () => {
            const ofertasMock = [
                { titulo: 'Dev React', url: 'https://ejemplo.com/1' },
            ];
            ofertasMock.maxResultados = 50;
            ofertasMock.ventanaDias = 30;
            ofertasMock.consultasEjecutadas = 2;
            ofertasMock.consultasOmitidas = 1;
            ofertasMock.totalCrudos = 15;
            ofertasMock.totalElegibles = 1;
            ofertasMock.duplicadasDescartadas = 4;
            ofertasMock.antiguasDescartadas = 8;
            ofertasMock.sinFechaConocida = 2;
            ofertasMock.motivoFinalizacion = 'limite_resultados';

            servicioScraping.ejecutarScrapingComputrabajo.mockResolvedValue(ofertasMock);
            modeloOferta.crearOferta.mockResolvedValueOnce({ id: 1 });

            const res = await request(app)
                .post('/api/scraping/computrabajo')
                .send({ maxResultados: 50 });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
            expect(res.body.datos).toMatchObject({
                maxResultados: 50,
                ventanaDias: 30,
                consultasEjecutadas: 2,
                consultasOmitidas: 1,
                totalCrudos: 15,
                totalElegibles: 1,
                duplicadasDescartadas: 4,
                antiguasDescartadas: 8,
                sinFechaConocida: 2,
                motivoFinalizacion: 'limite_resultados',
            });
        });

        test('retorna exito: false y status 500 cuando todas las inserciones fallan en base de datos', async () => {
            const ofertasMock = [
                { titulo: 'Dev React', url: 'https://ejemplo.com/1' },
                { titulo: 'Dev Angular', url: 'https://ejemplo.com/2' },
            ];

            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue(ofertasMock);
            modeloOferta.crearOferta.mockRejectedValue(new Error('Connection lost'));

            const res = await request(app)
                .post('/api/scraping/linkedin')
                .send({ maxResultados: 10 });

            expect(res.status).toBe(500);
            expect(res.body.exito).toBe(false);
            expect(res.body.datos.ofertas_errores).toBe(2);
            expect(res.body.datos.ofertas_nuevas).toBe(0);
        });
    });
});

    // === Validacion de opciones de entrada (H018) ===

    describe('validacion de opciones de scraping', () => {
        test.each([{ maxResultados: -50 }, { terminos: ['', 'react'] }])('rechazo opciones inválidas sin invocar scraper: %j', async (opciones) => {
            const res = await request(app).post('/api/scraping/linkedin').send(opciones);
            expect(res.status).toBe(400);
            expect(res.body.exito).toBe(false);
            expect(servicioScraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
        });

        test('opciones validas pasan sin error', async () => {
            servicioScraping.ejecutarScrapingLinkedin.mockResolvedValue([]);

            const res = await request(app)
                .post('/api/scraping/linkedin')
                .send({
                    maxResultados: 25,
                    terminos: ['react', 'angular'],
                    ubicacion: 'Buenos Aires',
                });

            expect(res.status).toBe(200);
            expect(res.body.exito).toBe(true);
        });
    });
