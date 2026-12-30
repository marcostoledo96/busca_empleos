// Pruebas integrales de backend para la tanda acotada (#170).
// Acredito garantías que el navegador no puede probar:
// - Extracción acotada en Computrabajo Argentina (1 término, pág. 1, peticiones y detalles acotados,
//   sin Apify ni JOOBLE_API_KEY) y tope de 5 altas nuevas sin mutar históricos.
// - Evaluación exclusiva de IDs insertados en esta corrida (nunca IDs ajenos ni pendientes globales).
// - Tope previo al envío: 5 solicitudes HTTP a DeepSeek (incluidos fallos, reintentos y llamadas secundarias),
//   10 minutos monotónicos y USD 0,25 sin transformar fallos ni cortes en rechazos.
// - Exclusión de concurrencia ante segunda tanda, scraping individual, ciclo global, cron, evaluación e importación de CV.

const { createHash } = require('node:crypto');

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('apify-client', () => ({
    ApifyClient: jest.fn(() => ({
        actor: jest.fn(() => { throw new Error('Prohibido invocar Apify en tanda acotada'); }),
        dataset: jest.fn(() => { throw new Error('Prohibido invocar Apify en tanda acotada'); }),
    })),
}));
jest.mock('node-cron', () => ({
    validate: jest.fn(() => true),
    createTask: jest.fn((_expr, cb) => ({
        _cb: cb,
        start: jest.fn(),
        stop: jest.fn(),
        destroy: jest.fn(),
        getStatus: jest.fn(() => 'idle'),
    })),
}));
jest.mock('nodemailer', () => ({
    createTransport: jest.fn(() => { throw new Error('Prohibido enviar correo en tanda acotada'); }),
}));
jest.mock('../../src/utils/middleware-auth', () => ({
    verificarAuth: (req, res, next) => next(),
}));

delete process.env.JOOBLE_API_KEY;
process.env.DEEPSEEK_API_KEY = 'clave-deepseek-sintetica';

// Adaptador SQL en memoria con soporte real de advisory locks y solo-nuevas.
function mockCrearBdSintetica() {
    const ofertas = [];
    const locksActivos = new Set();
    const lotes = [];
    let nextId = 100;
    let preferencias = {
        id: 1,
        terminos_busqueda: ['desarrollador junior', 'qa tester junior'],
        stack_tecnologico: ['TypeScript', 'Node.js', 'Angular'],
        nivel_experiencia: 'junior',
        perfil_profesional: 'Desarrollador web junior con TypeScript, Node.js y Angular.',
        zonas_preferidas: [],
        reglas_exclusion: ['Java'],
        modelo_ia_evaluacion: 'deepseek-flash',
    };
    const queries = [];

    const query = jest.fn(async (sql, params = []) => {
        queries.push({ sql, params });

        if (/^(?:BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) {
            return { rows: [] };
        }
        if (/SELECT set_config\('statement_timeout'/i.test(sql)) {
            return { rows: [{ set_config: params[0] }] };
        }
        if (/SELECT pg_try_advisory_lock\(\$1\)/i.test(sql)) {
            const clave = params[0];
            if (locksActivos.has(clave)) return { rows: [{ ok: false }] };
            locksActivos.add(clave);
            return { rows: [{ ok: true }] };
        }
        if (/SELECT pg_advisory_unlock\(\$1\)/i.test(sql)) {
            locksActivos.delete(params[0]);
            return { rows: [{ pg_advisory_unlock: true }] };
        }
        if (/SELECT \* FROM preferencias/i.test(sql)) {
            return { rows: preferencias ? [{ ...preferencias }] : [] };
        }
        if (/INSERT INTO preferencias|UPDATE preferencias/i.test(sql)) {
            throw new Error('La tanda acotada no debe modificar preferencias.');
        }
        if (/INSERT INTO configuracion_cron|UPDATE configuracion_cron/i.test(sql)) {
            throw new Error('La tanda acotada no debe modificar cron.');
        }
        if (/INSERT INTO ofertas[\s\S]*ON CONFLICT DO NOTHING[\s\S]*RETURNING \*/i.test(sql)) {
            const urlCanonica = params[5];
            const identidad = params[15];
            const urlCruda = params[16];
            const existe = ofertas.some(o =>
                o.identidad_canonica === identidad
                || o.url === urlCanonica
                || (urlCruda && o.url === urlCruda)
            );
            if (existe) return { rows: [] };
            const fila = {
                id: nextId++,
                titulo: params[0],
                empresa: params[1],
                ubicacion: params[2],
                modalidad: params[3],
                descripcion: params[4],
                url: urlCanonica,
                plataforma: params[6],
                nivel_requerido: params[7],
                salario_min: params[8],
                salario_max: params[9],
                moneda: params[10],
                fecha_publicacion: params[11],
                datos_crudos: params[12] ? JSON.parse(params[12]) : null,
                origen_descripcion: params[13],
                descripcion_completitud: params[14],
                identidad_canonica: identidad,
                estado_evaluacion: 'pendiente',
                estado_postulacion: 'no_postulado',
                razon_evaluacion: null,
                porcentaje_match: null,
                evaluacion_error_mensaje: null,
                firma_criterios_evaluacion: null,
                explicacion_evaluacion: null,
                fecha_extraccion: new Date().toISOString(),
                fecha_ultima_extraccion: new Date().toISOString(),
                descripcion_modificada_en: null,
            };
            ofertas.push(fila);
            return { rows: [{ ...fila }] };
        }
        if (/INSERT INTO evaluacion_lotes/i.test(sql)) {
            const lote = { id: lotes.length + 1, total: params[0], modelo_ia: params[1], estado: 'activo' };
            lotes.push(lote);
            return { rows: [lote] };
        }
        if (/UPDATE evaluacion_lotes/i.test(sql)) {
            const lote = /RETURNING \*/i.test(sql) && lotes.find(l => l.id === params[1]);
            if (!lote) return { rows: [] };
            lote.estado = params[0];
            return { rows: [{ ...lote }] };
        }
        if (/SELECT resultado FROM evaluaciones_cache/i.test(sql)) {
            return { rows: [] };
        }
        if (/INSERT INTO evaluaciones_cache/i.test(sql)) {
            return { rows: [] };
        }
        if (/UPDATE ofertas\s+SET estado_evaluacion/i.test(sql)) {
            const id = params[3];
            const fila = ofertas.find(o => o.id === id);
            if (!fila) return { rows: [] };
            Object.assign(fila, {
                estado_evaluacion: params[0],
                razon_evaluacion: params[1],
                porcentaje_match: params[2],
                evaluacion_error_mensaje: params[4],
                prioridad_ia: params[5],
                puntaje_prioridad_ia: params[6],
                evidencias_prioridad_ia: params[7] ? JSON.parse(params[7]) : null,
                version_prioridad_ia: params[8],
                firma_criterios_evaluacion: params[9],
                explicacion_evaluacion: params[10] ? JSON.parse(params[10]) : null,
                fecha_evaluacion: new Date().toISOString(),
            });
            return { rows: [{ ...fila }] };
        }
        if (/UPDATE ofertas SET evaluacion_error_mensaje/i.test(sql)) {
            const fila = ofertas.find(o => o.id === params[1]);
            if (!fila) return { rows: [] };
            fila.evaluacion_error_mensaje = params[0];
            return { rows: [{ ...fila }] };
        }
        if (/SELECT \* FROM ofertas WHERE estado_evaluacion = 'pendiente'/i.test(sql)) {
            throw new Error('Prohibido consultar pendientes globales durante tanda acotada');
        }
        throw new Error(`SQL no contemplado en test #170: ${sql}`);
    });

    return {
        ofertas,
        locksActivos,
        lotes,
        queries,
        setPreferencias: p => { preferencias = p; },
        reset: () => {
            ofertas.length = 0;
            locksActivos.clear();
            lotes.length = 0;
            queries.length = 0;
            nextId = 100;
            preferencias = {
                id: 1,
                terminos_busqueda: ['desarrollador junior', 'qa tester junior'],
                stack_tecnologico: ['TypeScript', 'Node.js', 'Angular'],
                nivel_experiencia: 'junior',
                perfil_profesional: 'Desarrollador web junior con TypeScript, Node.js y Angular.',
                zonas_preferidas: [],
                reglas_exclusion: ['Java'],
                modelo_ia_evaluacion: 'deepseek-flash',
            };
            query.mockClear();
        },
        query,
        connect: jest.fn(async () => ({ query, release: jest.fn() })),
    };
}

jest.mock('../../src/config/base-datos', () => mockCrearBdSintetica());
const bd = require('../../src/config/base-datos');

const request = require('supertest');
const app = require('../../src/app');
const { consultarDeepSeek } = require('../../src/config/deepseek');
const servicioEvaluacion = require('../../src/servicios/servicio-evaluacion');
const servicioTanda = require('../../src/servicios/servicio-tanda-acotada');
const guardiaMod = require('../../src/utils/guardia-tanda-acotada');
const servicioScraping = require('../../src/servicios/servicio-scraping');
const evaluacionCache = require('../../src/modelos/evaluacion-cache');

function respuestaDeepSeekValida(contenidoObj, usage = { prompt_tokens: 400, completion_tokens: 120 }, model = 'deepseek-flash') {
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
            model,
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(contenidoObj) } }],
            usage,
        }),
    };
}

function hashIdComputrabajo(id) {
    return createHash('sha256').update(String(id)).digest('hex').slice(0, 32);
}

function identidadComputrabajoDeId(id) {
    return `computrabajo:${hashIdComputrabajo(id)}`;
}

function rutaComputrabajoDeId(id) {
    return `/ofertas-de-trabajo/oferta-de-trabajo-de-puesto-${hashIdComputrabajo(id)}`;
}

function urlComputrabajoDeId(id) {
    return `https://ar.computrabajo.com${rutaComputrabajoDeId(id)}`;
}

function esUrlListadoComputrabajo(url) {
    return String(url).startsWith('https://www.computrabajo.com.ar/trabajo-de-');
}

function esUrlComputrabajo(url) {
    const s = String(url);
    return esUrlListadoComputrabajo(s)
        || s.startsWith('https://ar.computrabajo.com/ofertas-de-trabajo/');
}

function responderComputrabajo(url, jobs) {
    const s = String(url);
    const items = jobs.map((job, idx) => {
        const href = job.href || rutaComputrabajoDeId(job.id ?? `item-${idx}`);
        const urlAbs = `https://ar.computrabajo.com${href}`;
        return { ...job, href, urlAbs };
    });
    if (esUrlListadoComputrabajo(s)) {
        const htmlListado = `<html><body>${items.map(item => `
            <article class="box_offer">
                <h2><a class="js-o-link" href="${item.href}">${item.title}</a></h2>
                <p class="fs16 fc_base mt5">${item.company || 'Empresa'} <span class="mr10">${item.location || 'Buenos Aires'}</span></p>
                <p class="fs13 fc_aux mt15">Hace 1 día</p>
            </article>
        `).join('')}</body></html>`;
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => htmlListado };
    }
    const item = items.find(i => i.urlAbs === s);
    if (!item) {
        return { ok: false, status: 404, headers: { get: () => null }, text: async () => '' };
    }
    const descHtml = item.snippet ? `<p class="mbB">${item.snippet}</p>` : '';
    const modHtml = item.type ? `<div class="mbB"><span class="tag base mb10">${item.type}</span></div>` : '';
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => `<html><body>${descHtml}${modHtml}</body></html>`,
    };
}

beforeEach(() => {
    bd.reset();
    servicioTanda._resetearEstado();
    jest.restoreAllMocks();
});

describe('Issue #170 — Tanda acotada de extremo a extremo (backend)', () => {
    test('S1+S6 / #194 TAN-01: cobertura de altas elegibles sin corte de IA, histórico intacto y clases separadas', async () => {
        // Sembramos 2 históricas (>30 días y reciente) y 1 pendiente ajena que NUNCA debe evaluarse.
        const historicaPorId = {
            id: 10,
            titulo: 'Histórica por identidad',
            empresa: 'Vieja SA',
            ubicacion: 'Buenos Aires',
            modalidad: 'remoto',
            descripcion: 'Descripción histórica original intacta.',
            url: urlComputrabajoDeId('hist-10'),
            plataforma: 'computrabajo',
            identidad_canonica: identidadComputrabajoDeId('hist-10'),
            estado_evaluacion: 'rechazada',
            razon_evaluacion: 'Decisión previa histórica.',
            porcentaje_match: 20,
            fecha_extraccion: '2025-01-01T00:00:00.000Z',
            fecha_ultima_extraccion: '2025-01-01T00:00:00.000Z',
            datos_crudos: { origen: 'viejo' },
        };
        const historicaPorUrl = {
            id: 11,
            titulo: 'Histórica por URL',
            empresa: 'Otra SA',
            ubicacion: 'Buenos Aires',
            modalidad: 'remoto',
            descripcion: 'Descripción por URL intacta.',
            url: 'https://ar.computrabajo.com/ofertas-de-trabajo/oferta-de-trabajo-de-url-11',
            plataforma: 'computrabajo',
            identidad_canonica: 'computrabajo:otra-identidad',
            estado_evaluacion: 'aprobada',
            razon_evaluacion: 'Aprobada anteriormente.',
            porcentaje_match: 85,
            fecha_extraccion: '2025-02-01T00:00:00.000Z',
            fecha_ultima_extraccion: '2025-02-01T00:00:00.000Z',
            datos_crudos: { origen: 'url' },
        };
        const pendienteAjena = {
            id: 50,
            titulo: 'Pendiente histórica ajena a esta tanda',
            empresa: 'Ajena SRL',
            ubicacion: 'Buenos Aires',
            modalidad: 'remoto',
            descripcion: 'Desarrollo web TypeScript junior de una corrida pasada.',
            url: 'https://example.invalid/ajena-50',
            plataforma: 'linkedin',
            identidad_canonica: 'linkedin:ajena-50',
            estado_evaluacion: 'pendiente',
            fecha_extraccion: new Date().toISOString(),
            fecha_ultima_extraccion: new Date().toISOString(),
        };
        bd.ofertas.push(structuredClone(historicaPorId), structuredClone(historicaPorUrl), structuredClone(pendienteAjena));

        const jobsComputrabajo = [
            // Duplicado por identidad
            { id: 'hist-10', title: 'Histórica actualizada?', snippet: 'Texto mucho más largo que no debe tocar el histórico', company: 'Nueva', location: 'Buenos Aires', type: 'Remoto' },
            // Duplicado por URL
            { id: 'distinto-11', href: '/ofertas-de-trabajo/oferta-de-trabajo-de-url-11', title: 'Histórica por URL', snippet: 'Otro texto que tampoco debe tocar nada', company: 'Otra', location: 'Buenos Aires', type: 'Remoto' },
            // 6 ofertas nuevas (la 6.ª debe quedar fuera por tope de 5)
            { id: 'n1', title: 'Desarrollador TypeScript Junior', snippet: 'We are looking for a junior engineer to join our team. You will work with our customers and you should have experience with TypeScript and Node.js.', company: 'Alfa', location: 'Argentina', type: 'Remoto' },
            { id: 'n2', title: 'Desarrollador Java Junior', snippet: 'Java obligatorio como lenguaje principal del puesto.', company: 'Beta', location: 'Argentina', type: 'Remoto' },
            { id: 'n3', title: 'Desarrollador Web Junior', snippet: 'Ver detalle completo del aviso en el sitio oficial.', company: 'Gamma', location: 'Argentina', type: 'Remoto' },
            { id: 'n4', title: 'QA Tester Junior', snippet: 'Pruebas manuales y automatizadas de aplicaciones web.', company: 'Delta', location: 'Argentina', type: 'Remoto' },
            { id: 'n5', title: 'Frontend Angular Junior', snippet: 'Desarrollo de interfaces con Angular y TypeScript.', company: 'Epsilon', location: 'Argentina', type: 'Remoto' },
            { id: 'n6', title: 'Backend Node Junior (6ta alta)', snippet: 'API REST con Node.js y PostgreSQL.', company: 'Zeta', location: 'Argentina', type: 'Remoto' },
        ];

        const llamadasComputrabajo = [];
        const llamadasDeepSeek = [];
        const leerCache = jest.spyOn(evaluacionCache, 'buscarCache');
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            if (esUrlComputrabajo(url)) {
                llamadasComputrabajo.push(String(url));
                return responderComputrabajo(url, jobsComputrabajo);
            }
            if (url === 'https://api.deepseek.com/v1/chat/completions') {
                const payload = JSON.parse(init.body);
                const texto = payload.messages[1].content;
                llamadasDeepSeek.push({ url, init, payload });
                if (texto.includes('Desarrollador TypeScript Junior') || texto.includes('Frontend Angular Junior')) {
                    return respuestaDeepSeekValida({
                        m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                    });
                }
                if (texto.includes('Desarrollador Java Junior')) {
                    return respuestaDeepSeekValida({
                        m: false, p: 90, r: 'Java', o: 'Java obligatorio como lenguaje principal del puesto.', c: null,
                    });
                }
                if (texto.includes('Desarrollador Web Junior')) {
                    return respuestaDeepSeekValida({
                        m: null, r: 'aviso',
                    });
                }
                if (texto.includes('QA Tester Junior')) {
                    return {
                        ok: true,
                        status: 200,
                        headers: { get: () => null },
                        json: async () => ({
                            model: 'deepseek-flash',
                            choices: [{ finish_reason: 'length', message: { content: '' } }],
                            usage: { prompt_tokens: 350, completion_tokens: 4096 },
                        }),
                    };
                }
                throw new Error(`Oferta inesperada en DeepSeek: ${texto.slice(0, 80)}`);
            }
            throw new Error(`URL externa prohibida: ${url}`);
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        // 1 listado de Computrabajo (página 1) + detalles acotados (máx. 11 peticiones, 0 Jooble)
        expect(llamadasComputrabajo.filter(esUrlListadoComputrabajo)).toEqual([
            'https://www.computrabajo.com.ar/trabajo-de-desarrollador-junior',
        ]);
        expect(llamadasComputrabajo.length).toBeLessThanOrEqual(16);
        expect(resumen.extraccion).toMatchObject({
            fuente: 'computrabajo',
            consulta: 'desarrollador junior',
            ubicacion: 'Argentina',
            recibidasCrudas: 8,
            elegibles: 8,
            descartadasIdioma: 0,
            duplicadasIntraRun: 0,
        });

        // Históricas 100% intactas (0 mutaciones)
        expect(bd.ofertas.find(o => o.id === 10)).toEqual(historicaPorId);
        expect(bd.ofertas.find(o => o.id === 11)).toEqual(historicaPorUrl);

        // Pendiente ajena (ID 50) nunca fue tocada ni evaluada
        expect(bd.ofertas.find(o => o.id === 50)).toEqual(pendienteAjena);

        // Exactamente 5 altas nuevas (la 6.ª queda omitida por tope)
        expect(resumen.guardado).toMatchObject({
            modo: 'solo_nuevas',
            duplicadasOmitidas: 2,
            historicasActualizadas: 0,
            insertadas: 5,
            omitidasPorTope: 1,
            idsInsertados: [100, 101, 102, 103, 104],
        });
        expect(bd.ofertas.some(o => o.url === urlComputrabajoDeId('n6'))).toBe(false);

        expect(llamadasDeepSeek).toHaveLength(5);
        expect(llamadasDeepSeek.every(c => c.init.redirect === 'manual')).toBe(true);
        expect(leerCache).not.toHaveBeenCalled();
        expect(resumen.limites.motivoCorte).toBeNull();

        // La respuesta HTTP exitosa del aviso no es una evaluación laboral ni un fallo técnico.
        expect(resumen.evaluacion).toMatchObject({
            loteId: 1,
            idsProcesados: [100, 101, 102, 103, 104],
            idsEvaluados: [100, 101, 104],
            aprobadas: 2,
            rechazadas: 1,
            por_confirmar: 0,
            sin_evaluar: 1,
            errores_tecnicos: 1,
            no_procesadas_por_corte: 0,
        });
        expect(resumen.evaluacion.metricas_lote).toMatchObject({
            ofertas_consultadas: 5, excluidas_locales: 0, cache_hits: 0,
        });
        expect(resumen.evaluacion.detalle.find(item => item.id === 101)).toMatchObject({
            situacion: 'rechazada', porcentaje_match: 90, error: false, cantidad_intentos_http: 1,
        });
        expect(resumen.evaluacion.detalle.find(item => item.id === 102)).toMatchObject({ estado: 'pendiente',
            situacion: 'sin_evaluar', porcentaje_match: null, error: false, codigo_error: null, cantidad_intentos_http: 1 });
        expect(bd.ofertas.find(o => o.id === 102)).toMatchObject({ estado_evaluacion: 'pendiente', porcentaje_match: null,
            firma_criterios_evaluacion: null, evaluacion_error_mensaje: 'AVISO_INSUFICIENTE' });
        const captura = await request(app).get('/api/automatizacion/tanda-acotada/captura-ciega')
            .query({ tandaId: resumen.tandaId }).expect(200);
        expect(captura.body.datos.entradas.map(entrada => entrada.ofertaId)).toEqual([100, 101, 102, 103, 104]);
        const intentosAviso = captura.body.datos.entradas.filter(entrada => entrada.ofertaId === 102);
        expect(intentosAviso).toHaveLength(1);
        expect(intentosAviso[0]).toMatchObject({ textoExactoEnviado: expect.stringContaining('Ver detalle completo') });
        expect(intentosAviso[0]).not.toHaveProperty('situacion');
        expect(intentosAviso[0]).not.toHaveProperty('porcentaje_match');

        // El fallo técnico (QA Tester, id 103) NUNCA se convierte en rechazada
        const ofertaFallo = bd.ofertas.find(o => o.id === 103);
        expect(ofertaFallo.estado_evaluacion).toBe('pendiente');
        expect(ofertaFallo.evaluacion_error_mensaje).toBeTruthy();

        // Locks liberados al terminar
        expect(bd.locksActivos.size).toBe(0);
    });

    test('S1b: con 0 ofertas nuevas termina sin hacer llamadas a DeepSeek', async () => {
        bd.ofertas.push({
            id: 10, titulo: 'Existente', url: urlComputrabajoDeId('exist'), plataforma: 'computrabajo',
            identidad_canonica: identidadComputrabajoDeId('exist'), estado_evaluacion: 'pendiente',
            fecha_extraccion: new Date().toISOString(), fecha_ultima_extraccion: new Date().toISOString(),
        });
        const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{ id: 'exist', title: 'Existente', snippet: 'Desc', company: 'X', location: 'Buenos Aires' }]);
            }
            throw new Error(`No debe llamar a DeepSeek: ${url}`);
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('deepseek'))).toBe(false);
        expect(resumen.guardado.insertadas).toBe(0);
        expect(resumen.guardado.idsInsertados).toEqual([]);
        expect(resumen.limites.solicitudesHttpUsadas).toBe(0);
        expect(resumen.estado).toBe('completada');
        expect(resumen.limites.motivoCorte).toBeNull();
        expect(resumen.limites.motivoCierre).toBe('sin_ofertas_nuevas');
    });

    test('S1d: un cierre normal sin errores deja motivoCorte en null y preserva motivoCierre completada', async () => {
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: 'limpia-1', title: 'Desarrollador TypeScript Junior',
                    snippet: 'Trabajo junior remoto con TypeScript y Node.js.',
                    company: 'Alfa', link: 'https://example.invalid/limpia-1', location: 'Remote', type: 'Remoto',
                }]);
            }
            return respuestaDeepSeekValida({
                m: true, p: 90, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(resumen.estado).toBe('completada');
        expect(resumen.limites.motivoCorte).toBeNull();
        expect(resumen.limites.motivoCierre).toBe('completada');
        expect(resumen.evaluacion.aprobadas).toBe(1);
        expect(resumen.evaluacion.errores_tecnicos).toBe(0);
        expect(resumen.pasos.every(p => p.estado === 'completada')).toBe(true);
    });

    test('W1 (S1e): ante error o guardado incierto corta al instante, conserva altas previas, señala pendientes de conciliar y no llama a DeepSeek', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const modeloOferta = require('../../src/modelos/oferta');
        const crearOriginal = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
        let intentoGuardado = 0;
        // Simulo: 1.ª oferta confirmada, 2.ª oferta persiste en BD y luego falla la respuesta (escritura incierta),
        // más 4 candidatas extra (6 en total): debe frenar en la 2.ª, no crear nunca una 6.ª fila y hacer 0 envíos IA.
        jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta) => {
            intentoGuardado += 1;
            if (intentoGuardado === 2) {
                await crearOriginal(oferta);
                throw new Error('Conexión perdida tras confirmar escritura en BD');
            }
            return crearOriginal(oferta);
        });

        let enviosIa = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [1, 2, 3, 4, 5, 6].map(n => ({
                    id: `w1-save-${n}`,
                    title: `Desarrollador TypeScript Junior ${n}`,
                    snippet: `Trabajo junior remoto con TypeScript y Node.js (${n}).`,
                    company: 'Alfa',
                    link: `https://example.invalid/w1-save-${n}`,
                    location: 'Remote',
                    type: 'Remoto',
                })));
            }
            enviosIa += 1;
            throw new Error('No debe llamar a DeepSeek tras un error o escritura incierta de guardado');
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(intentoGuardado).toBe(2);
        expect(bd.ofertas).toHaveLength(2);
        expect(enviosIa).toBe(0);
        expect(resumen.guardado).toMatchObject({
            insertadas: 1,
            erroresGuardado: 1,
            omitidasPorDetencion: 4,
            idsInsertados: [100],
        });
        expect(resumen.guardado.pendientesConciliar).toHaveLength(1);
        expect(resumen.guardado.pendientesConciliar[0]).toMatchObject({
            indice: 1,
            url: urlComputrabajoDeId('w1-save-2'),
            motivo: 'escritura_incierta_o_error',
        });
        expect(resumen.pasos.find(p => p.nombre === 'guardado')).toMatchObject({ estado: 'error', cantidad: 1 });
        expect(resumen.pasos.find(p => p.nombre === 'evaluacion')).toMatchObject({ estado: 'omitida', cantidad: 0 });
        expect(resumen.evaluacion).toMatchObject({
            loteId: null,
            estado: 'omitida',
            total: 1,
            procesadas: 0,
            evaluadas: 0,
            idsProcesados: [],
            idsEvaluados: [],
            no_procesadas_por_corte: 0,
            no_procesadas_por_cancelacion: 0,
            no_procesadas_por_error: 1,
        });
        expect(resumen.evaluacion.detalle).toHaveLength(1);
        expect(resumen.evaluacion.procesadas
            + resumen.evaluacion.no_procesadas_por_corte
            + resumen.evaluacion.no_procesadas_por_cancelacion
            + resumen.evaluacion.no_procesadas_por_error).toBe(resumen.guardado.insertadas);
        expect(resumen.estado).toBe('error');
        expect(resumen.limites.solicitudesHttpUsadas).toBe(0);
        expect(resumen.limites.motivoCorte).toBeNull();
        expect(resumen.limites.motivoCierre).toBe('error_guardado');
    });

    test('W2 (S1f): cancelar entre ofertas propaga cancelada sin corte por tope; cancelar durante espera 503 o en vuelo frena reintentos y descarta respuesta tardía', async () => {
        // Caso A: cancelación durante la espera de backoff tras HTTP 503 -> cero 2.º envío y cero aprobación persistida.
        jest.useFakeTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            let enviosBackoff = 0;
            jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                if (esUrlComputrabajo(url)) {
                    return responderComputrabajo(url, [{
                        id: 'w2-503', title: 'Desarrollador TypeScript Junior Backoff',
                        snippet: 'Trabajo junior remoto con TypeScript y Node.js.',
                        company: 'Alfa', link: 'https://example.invalid/w2-503', location: 'Remote', type: 'Remoto',
                    }]);
                }
                enviosBackoff += 1;
                if (enviosBackoff === 1) {
                    return { ok: false, status: 503, headers: { get: () => '5' } };
                }
                throw new Error('NO DEBE REINTENTAR DESPUÉS DE CANCELAR');
            });

            const preparadaA = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
            const promesaA = servicioTanda.ejecutarTandaAcotada(preparadaA);
            await Promise.resolve();
            await jest.advanceTimersByTimeAsync(100);
            const resCancel = await servicioEvaluacion.cancelarEvaluacionPendiente();
            expect(resCancel.cancelada).toBe(true);
            await jest.runAllTimersAsync();
            const resumenA = await promesaA;

            expect(enviosBackoff).toBe(1);
            expect(resumenA.estado).toBe('cancelada');
            expect(resumenA.limites.solicitudesHttpUsadas).toBe(1);
            expect(resumenA.limites.costoReservadoNanoUsd).toBeGreaterThan(0);
            expect(resumenA.limites.motivoCorte).toBeNull();
            expect(resumenA.limites.motivoCierre).toBe('cancelada');
            expect(resumenA.evaluacion).toMatchObject({
                estado: 'cancelado',
                aprobadas: 0,
                rechazadas: 0,
                no_procesadas_por_corte: 0,
                no_procesadas_por_cancelacion: 1,
            });
            expect(bd.ofertas.find(o => o.id === 100).estado_evaluacion).toBe('pendiente');
        } finally {
            jest.useRealTimers();
        }

        // Caso B: cancelación mientras una respuesta válida está en vuelo y resuelve tarde -> descarta aprobación tardía y conserva reserva.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        let soltarTardia;
        const esperaTardia = new Promise(resolve => { soltarTardia = resolve; });
        let enviosTardia = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [
                    {
                        id: 'w2-tardia-1', title: 'Desarrollador TypeScript Junior 1',
                        snippet: 'Trabajo junior remoto con TypeScript y Node.js.',
                        company: 'Alfa', link: 'https://example.invalid/w2-tardia-1', location: 'Remote', type: 'Remoto',
                    },
                    {
                        id: 'w2-tardia-2', title: 'Frontend Angular Junior 2',
                        snippet: 'Trabajo junior remoto con Angular y TypeScript.',
                        company: 'Beta', link: 'https://example.invalid/w2-tardia-2', location: 'Remote', type: 'Remoto',
                    },
                ]);
            }
            enviosTardia += 1;
            await esperaTardia;
            return respuestaDeepSeekValida({
                m: true, p: 90, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const preparadaB = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const promesaB = servicioTanda.ejecutarTandaAcotada(preparadaB);
        await new Promise(resolve => setTimeout(resolve, 25));
        await servicioEvaluacion.cancelarEvaluacionPendiente();
        soltarTardia();
        const resumenB = await promesaB;

        expect(enviosTardia).toBe(1);
        expect(resumenB.estado).toBe('cancelada');
        expect(resumenB.limites.solicitudesHttpUsadas).toBe(1);
        expect(resumenB.limites.costoReservadoNanoUsd).toBeGreaterThan(0);
        expect(resumenB.limites.motivoCorte).toBeNull();
        expect(resumenB.limites.motivoCierre).toBe('cancelada');
        expect(resumenB.evaluacion).toMatchObject({
            estado: 'cancelado',
            aprobadas: 0,
            idsEvaluados: [],
            no_procesadas_por_corte: 0,
            no_procesadas_por_cancelacion: 2,
        });
        expect(bd.ofertas.find(o => o.id === 100).estado_evaluacion).toBe('pendiente');
        expect(bd.ofertas.find(o => o.id === 101).estado_evaluacion).toBe('pendiente');
        const pendiente = resumenB.evaluacion.detalle.find(item => item.id === 101);
        expect(pendiente).toMatchObject({ estado: 'pendiente', codigo_error: 'EVALUACION_CANCELADA' });
        expect(pendiente.razon).toMatch(/cancelada/i);
        expect(pendiente.razon).not.toMatch(/tope/i);
    });

    test('S1g: contabiliza en el resumen un rechazo válido con 35% por alcance del rol', async () => {
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: 'sin-desglose-1', title: 'Soporte de hardware Junior',
                    snippet: 'Soporte de hardware presencial en planta industrial.',
                    company: 'Industria SA', link: 'https://example.invalid/sin-desglose-1', location: 'Argentina', type: 'Presencial',
                }]);
            }
            return respuestaDeepSeekValida({
                m: false, p: 35, r: 'Soporte de hardware', o: 'Soporte de hardware presencial en planta industrial.', c: null,
            });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(bd.ofertas.find(o => o.id === 100)).toMatchObject({
            estado_evaluacion: 'rechazada',
            porcentaje_match: 35,
        });
        expect(resumen.estado).toBe('completada');
        expect(resumen.limites.motivoCorte).toBeNull();
        expect(resumen.limites.motivoCierre).toBe('completada');
        expect(resumen.evaluacion).toMatchObject({
            estado: 'completado',
            total: 1,
            procesadas: 1,
            evaluadas: 1,
            aprobadas: 0,
            rechazadas: 1,
            por_confirmar: 0,
            errores_tecnicos: 0,
        });
        expect(resumen.evaluacion.detalle[0]).toMatchObject({
            id: 100,
            estado: 'rechazada',
            situacion: 'rechazada',
            error: false,
        });
    });

    test('S1h: contabiliza evaluaciones supersedidas por edición concurrente y cierra la tanda como parcial', async () => {
        const modeloOferta = require('../../src/modelos/oferta');
        jest.spyOn(modeloOferta, 'actualizarEvaluacion').mockResolvedValueOnce(null);

        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: 'sup-1', title: 'Desarrollador TypeScript Junior Editado',
                    snippet: 'Trabajo junior remoto con TypeScript y Angular.',
                    company: 'Alfa', link: 'https://example.invalid/sup-1', location: 'Remote', type: 'Remoto',
                }]);
            }
            return respuestaDeepSeekValida({
                m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(resumen.estado).toBe('parcial');
        expect(resumen.limites.motivoCorte).toBeNull();
        expect(resumen.limites.motivoCierre).toBe('completada_con_supersedidas');
        expect(resumen.pasos.find(p => p.nombre === 'evaluacion')).toMatchObject({
            estado: 'parcial',
            cantidad: 1,
            motivo: '1 evaluación(es) supersedida(s) por edición concurrente.',
        });
        expect(resumen.evaluacion).toMatchObject({
            estado: 'parcial',
            total: 1,
            procesadas: 1,
            evaluadas: 0,
            aprobadas: 0,
            rechazadas: 0,
            por_confirmar: 0,
            errores_tecnicos: 0,
            supersedidas: 1,
        });
        expect(resumen.evaluacion.detalle[0]).toMatchObject({
            id: 100,
            estado: 'supersedida_concurrencia',
            situacion: 'supersedida_concurrencia',
            supersedida: true,
            error: false,
        });
        expect(bd.ofertas.find(o => o.id === 100).estado_evaluacion).toBe('pendiente');
    });

    test.each([
        ['TAN-02a', 'falta de descripción', '', []],
        ['TAN-02b', 'información insuficiente', 'Ver detalle completo', []],
        ['TAN-02c', 'perfil por confirmar', '', ['Oracle obligatorio.']],
        ['TAN-02d', 'perfil por confirmar', '', ['Flutter obligatorio.']],
    ])('S1i / #194 %s: una oferta sin evaluar por %s cierra como parcial, sin rechazo ni error técnico', async (_id, motivo, descripcion, requisitos) => {
        const extraer = jest.spyOn(servicioScraping, 'ejecutarScrapingComputrabajo').mockResolvedValue([{
            titulo: 'Desarrollador Web Junior', descripcion, datos_crudos: { requisitos },
            empresa: 'Alfa', url: urlComputrabajoDeId('sin-desc-1'), plataforma: 'computrabajo', modalidad: 'remoto',
        }]);
        const enviosIa = [];
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
            enviosIa.push(JSON.parse(init.body).messages[1].content);
            return respuestaDeepSeekValida({ m: null, r: requisitos.length ? 'perfil' : 'aviso' });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(extraer).toHaveBeenCalledTimes(1);
        expect(enviosIa).toHaveLength(Number(Boolean(descripcion || requisitos.length)));
        if (requisitos.length) expect(enviosIa[0]).toContain(requisitos[0]);
        expect(resumen.estado).toBe('parcial');
        expect(resumen.limites.motivoCorte).toBeNull();
        expect(resumen.limites.motivoCierre).toBe('completada_con_sin_evaluar');
        expect(resumen.pasos.find(p => p.nombre === 'evaluacion')).toMatchObject({
            estado: 'parcial',
            cantidad: 1,
            motivo: `1 oferta(s) sin evaluar por ${motivo}.`,
        });
        expect(resumen.evaluacion).toMatchObject({
            estado: 'parcial',
            total: 1,
            procesadas: 1,
            evaluadas: 0,
            aprobadas: 0,
            rechazadas: 0,
            por_confirmar: 0,
            errores_tecnicos: 0,
            supersedidas: 0,
            sin_evaluar: 1,
        });
        expect(resumen.evaluacion.metricas_lote).toMatchObject({
            ofertas_procesadas: 1, ofertas_consultadas: enviosIa.length, avisos_insuficientes: requisitos.length ? 0 : 1,
        });
        expect(resumen.evaluacion.detalle).toEqual([expect.objectContaining({
            id: 100,
            estado: 'pendiente',
            situacion: 'sin_evaluar',
            error: false,
            cantidad_intentos_http: enviosIa.length,
        })]);
        if (requisitos.length) {
            expect(resumen.evaluacion.perfiles_por_confirmar).toBe(1);
            expect(resumen.evaluacion.detalle[0].ultimo_intento_evaluacion).toBe('perfil_por_confirmar');
            expect(resumen.evaluacion.idsEvaluados).toEqual([]);
        }
        expect(bd.ofertas.find(o => o.id === 100)).toMatchObject({
            estado_evaluacion: 'pendiente', porcentaje_match: null, firma_criterios_evaluacion: null,
            evaluacion_error_mensaje: requisitos.length ? 'PERFIL_POR_CONFIRMAR' : 'AVISO_INSUFICIENTE',
        });
    });

    test('#194: el cierre mixto cuenta cada pendiente una vez y separa el motivo del perfil', async () => {
        jest.spyOn(servicioScraping, 'ejecutarScrapingComputrabajo').mockResolvedValue([
            ['Sin descripción', '', []],
            ['Aviso insuficiente', 'Ver detalle completo', []],
            ['Perfil pendiente', '', ['Flutter obligatorio.']],
        ].map(([titulo, descripcion, requisitos], indice) => ({
            titulo: `Desarrollador Junior · ${titulo}`, descripcion, datos_crudos: { requisitos },
            empresa: 'Alfa', url: urlComputrabajoDeId(`cierre-mixto-${indice}`), plataforma: 'computrabajo', modalidad: 'remoto',
        })));
        const consultar = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
            const mensaje = JSON.parse(init.body).messages[1].content;
            return respuestaDeepSeekValida({ m: null, r: mensaje.includes('Flutter obligatorio.') ? 'perfil' : 'aviso' });
        });
        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(consultar).toHaveBeenCalledTimes(2);
        expect(resumen.estado).toBe('parcial');
        expect(resumen.limites.motivoCierre).toBe('completada_con_sin_evaluar');
        expect(resumen.evaluacion).toMatchObject({ total: 3, procesadas: 3, evaluadas: 0, idsEvaluados: [],
            sin_evaluar: 3, perfiles_por_confirmar: 1, errores_tecnicos: 0, aprobadas: 0, rechazadas: 0 });
        expect(resumen.evaluacion.detalle.filter(item => item.ultimo_intento_evaluacion)).toEqual([
            expect.objectContaining({ titulo: 'Desarrollador Junior · Perfil pendiente', situacion: 'sin_evaluar',
                ultimo_intento_evaluacion: 'perfil_por_confirmar', codigo_error: null, error: false }),
        ]);
        expect(resumen.pasos.find(p => p.nombre === 'evaluacion')).toMatchObject({ estado: 'parcial', cantidad: 3,
            motivo: '1 oferta(s) sin evaluar por falta de descripción. 1 oferta(s) sin evaluar por información insuficiente. 1 oferta(s) sin evaluar por perfil por confirmar.' });
    });

    test('S1c: un ID ajeno inyectado directamente en evaluarOfertasPendientes nunca se evalúa', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch');
        const ofertaAjena = {
            id: 999,
            titulo: 'Ajena',
            descripcion: 'Desarrollo web TypeScript junior.',
            estado_evaluacion: 'pendiente',
        };
        await expect(
            servicioEvaluacion.evaluarOfertasPendientes([ofertaAjena], undefined, {
                idsPermitidos: new Set([100, 101]),
                soloLecturaPreferencias: true,
            })
        ).rejects.toThrow(/ID ajeno|no pertenece/i);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    test.each([['aprobada', false], ['con fallo HTTP 503', true]])('S2a / #194 TAN-03: 6.º HTTP bloqueado, quinta solicitud %s', async (_caso, falloQuinto) => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const jobs = [1, 2, 3].map(n => ({
            id: `r${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `Trabajo remoto junior con TypeScript ${n}.`,
            company: 'Acme', link: `https://example.invalid/r${n}`, location: 'Remote', type: 'Remoto',
        }));

        let intentosIa = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            intentosIa++;
            // Oferta 1 consume 4 intentos; la segunda usa el quinto y puede quedar sin margen para reintentar.
            if (intentosIa <= 4 || (intentosIa === 5 && falloQuinto)) {
                return { ok: false, status: 503, headers: { get: () => '0' } };
            }
            if (intentosIa === 5) {
                return respuestaDeepSeekValida({
                    m: true, p: 85, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                });
            }
            throw new Error('NO DEBE ENVIARSE LA 6TA SOLICITUD HTTP');
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(intentosIa).toBe(5);
        expect(resumen.limites.solicitudesHttpUsadas).toBe(5);
        expect(resumen.limites.motivoCorte).toBe('limite_solicitudes_ia');
        expect(resumen.limites.motivoCierre).toBe('limite_solicitudes_ia');
        // Ninguna oferta con fallo o cortada por tope pasó a rechazada
        expect(resumen.guardado.idsInsertados).toEqual([100, 101, 102]);
        expect(resumen.evaluacion).toMatchObject({
            total: 3, procesadas: 2, idsProcesados: [100, 101], idsEvaluados: falloQuinto ? [] : [101],
            aprobadas: falloQuinto ? 0 : 1, rechazadas: 0, errores_tecnicos: falloQuinto ? 2 : 1, no_procesadas_por_corte: 1,
            no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 0,
            metricas_lote: {
                ofertas_procesadas: 2, no_procesadas: 1, ofertas_consultadas: 2, intentos_http: 5,
            },
        });
        const metricas = resumen.evaluacion.metricas_lote;
        expect(metricas.fallos_por_intento_por_causa).toEqual({ HTTP_503: falloQuinto ? 5 : 4 });
        expect(metricas.fallos_finales_por_causa).toEqual(falloQuinto ? { HTTP_503: 1, LIMITE_SOLICITUDES_IA: 1 } : { HTTP_503: 1 });
        expect(metricas.cortes_reintento_por_causa).toEqual(falloQuinto ? { LIMITE_SOLICITUDES_IA: 1 } : {});
        expect(resumen.evaluacion.detalle).toEqual([
            expect.objectContaining({ id: 100, cantidad_intentos_http: 4, error: true, codigo_error: 'HTTP_503' }),
            expect.objectContaining({ id: 101, cantidad_intentos_http: 1, error: falloQuinto,
                codigo_error: falloQuinto ? 'LIMITE_SOLICITUDES_IA' : null }),
            expect.objectContaining({ id: 102, cantidad_intentos_http: 0, estado: 'pendiente', error: false,
                codigo_error: 'CORTADA_POR_TOPE', razon: 'No procesada tras alcanzar el tope de la tanda acotada; permanece pendiente.' }),
        ]);
        expect(bd.ofertas.find(o => o.id === 102)).toMatchObject({
            estado_evaluacion: 'pendiente', razon_evaluacion: null, evaluacion_error_mensaje: null, firma_criterios_evaluacion: null,
        });
        expect(bd.ofertas.filter(o => o.estado_evaluacion === 'rechazada')).toHaveLength(0);
    });

    test('S2a-sec: una llamada secundaria a consultarDeepSeek mientras corre la tanda se bloquea sin sumar HTTP fuera del tope', async () => {
        const guardia = guardiaMod.crearGuardiaTandaAcotada({ modelo: 'deepseek-flash', maxTokens: 4096 });
        guardiaMod.registrarGuardiaActiva(guardia);
        const fetchSpy = jest.spyOn(global, 'fetch');
        try {
            await expect(consultarDeepSeek('sys', 'user', 'deepseek-flash')).rejects.toMatchObject({
                codigo: 'LIMITE_TANDA_CONCURRENTE',
            });
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            guardia.cerrar('fin_test');
            guardiaMod.liberarGuardiaActiva(guardia);
        }
    });

    test('S2b: agotar el presupuesto de USD 0,25 corta ANTES de enviar sin transformar fallos en rechazos', async () => {
        // Pro y texto largo: dos reservas con 8192 tokens caben en 250M NanoUSD; tres no.
        bd.setPreferencias({
            id: 1,
            terminos_busqueda: ['desarrollador junior'],
            stack_tecnologico: ['TypeScript'],
            nivel_experiencia: 'junior',
            perfil_profesional: 'Perfil técnico junior.',
            zonas_preferidas: [],
            reglas_exclusion: ['Java'],
            modelo_ia_evaluacion: 'deepseek-v4-pro',
        });
        const relleno = 'TypeScript Node.js desarrollo web junior remoto. '.repeat(1100);
        const jobs = [1, 2, 3].map(n => ({
            id: `p${n}`, title: `Dev TypeScript ${n}`, snippet: relleno,
            company: 'Acme', link: `https://example.invalid/p${n}`, location: 'Remote',
        }));

        let enviosIa = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            enviosIa++;
            return respuestaDeepSeekValida({
                m: true, p: 84, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            }, { prompt_tokens: 400, completion_tokens: 120 }, 'deepseek-v4-pro');
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(enviosIa).toBe(2);
        expect(resumen.limites.costoReservadoNanoUsd).toBeLessThanOrEqual(250_000_000);
        expect(resumen.limites.motivoCorte).toBe('limite_presupuesto');
        expect(resumen.limites.motivoCierre).toBe('limite_presupuesto');
        expect(resumen.evaluacion).toMatchObject({
            total: 3, procesadas: 2, idsProcesados: [100, 101], idsEvaluados: [100, 101],
            aprobadas: 2, rechazadas: 0, errores_tecnicos: 0, no_procesadas_por_corte: 1,
            metricas_lote: { ofertas_procesadas: 2, no_procesadas: 1, ofertas_consultadas: 2, intentos_http: 2 },
        });
        expect(resumen.evaluacion.detalle[2]).toMatchObject({
            id: 102, estado: 'pendiente', error: false, codigo_error: 'CORTADA_POR_TOPE', cantidad_intentos_http: 0,
        });
        expect(bd.ofertas.find(o => o.id === 102)).toMatchObject({ estado_evaluacion: 'pendiente', evaluacion_error_mensaje: null });
        expect(bd.ofertas.filter(o => o.estado_evaluacion === 'rechazada')).toHaveLength(0);
    });

    test('el preflight admite hasta 8192 tokens de salida, no 8193', () => {
        const opciones = { modelo: 'deepseek-flash', computrabajoActiva: true, deepseekConfigurada: true };
        expect(guardiaMod.verificarLimitesEfectivos(opciones)).toMatchObject({ ok: true });
        expect(guardiaMod.verificarLimitesEfectivos({ ...opciones, maxTokens: 4096 })).toMatchObject({ ok: true });
        expect(guardiaMod.verificarLimitesEfectivos({ ...opciones, maxTokens: 8192 })).toMatchObject({ ok: true });
        expect(() => guardiaMod.verificarLimitesEfectivos({ ...opciones, maxTokens: 8193 })).toThrow(expect.objectContaining({
            codigo: 'PRESUPUESTO_NO_VERIFICABLE',
            message: 'No puedo verificar el tope de tokens de salida para presupuestar la tanda acotada.',
        }));
    });

    test.each([
        [undefined, 8192],
        [4096, 4096],
        [8193, 8192],
    ])('la guardia con máximo configurado %s admite hasta %i sin contabilizar el exceso', (maxTokens, tope) => {
        const modelo = 'deepseek-flash';
        const guardia = guardiaMod.crearGuardiaTandaAcotada({ modelo, maxTokens, ahoraMs: () => 0 });
        const solicitud = { url: 'https://api.deepseek.com/v1/chat/completions', modelo };
        try {
            const antes = guardia.resumen();
            expect(() => guardia.reservarSolicitudHttp({
                ...solicitud, maxTokens: tope + 1, payloadJson: JSON.stringify({ max_tokens: tope + 1 }),
            })).toThrow(expect.objectContaining({
                codigo: 'PRESUPUESTO_NO_VERIFICABLE',
                message: 'No puedo calcular una cota de costo verificable antes de enviar a DeepSeek.',
            }));
            expect(guardia.resumen()).toEqual(antes);
            const reserva = guardia.reservarSolicitudHttp({
                ...solicitud, maxTokens: tope, payloadJson: JSON.stringify({ max_tokens: tope }),
            });
            expect(reserva.registro.maxSalidaTokens).toBe(tope);
            expect(guardia.resumen().solicitudesHttpUsadas).toBe(1);
        } finally {
            guardia.cerrar('fin_test');
        }
    });

    test('el costo adicional de reservar 8192 tokens para Pro corta antes del segundo fetch', async () => {
        const modelo = 'deepseek-v4-pro';
        const presupuesto = 50_000_000;
        const guardia = guardiaMod.crearGuardiaTandaAcotada({
            modelo, limites: { ...guardiaMod.LIMITES_TANDA_ACOTADA, maxPresupuestoNanoUsd: presupuesto },
        });
        const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(
            respuestaDeepSeekValida({}, { prompt_tokens: 400, completion_tokens: 120 }, modelo)
        );
        const consultar = () => consultarDeepSeek('sys', 'user', modelo, { guardiaIa: guardia });
        try {
            await expect(consultar()).resolves.toBe('{}');
            const antes = guardia.resumen();
            await expect(consultar()).rejects.toMatchObject({
                codigo: 'LIMITE_PRESUPUESTO_IA',
                message: 'Se alcanzó el tope de presupuesto de USD 0,25 antes de enviar la solicitud.',
            });
            expect(fetch).toHaveBeenCalledTimes(1);
            const cuerpo = fetch.mock.calls[0][1].body;
            expect(JSON.parse(cuerpo).max_tokens).toBe(8192);
            const entrada = (Buffer.byteLength(cuerpo, 'utf8') + 1024) * 1320;
            const reservaAnterior = entrada + 4096 * 3960;
            const reservaActual = reservaAnterior + 16_220_160;
            expect(antes.costoReservadoNanoUsd).toBe(reservaActual);
            expect(antes.intentosHttp[0]).toMatchObject({ maxSalidaTokens: 8192, reservaNanoUsd: reservaActual });
            expect(reservaAnterior * 2).toBeLessThanOrEqual(presupuesto);
            expect(reservaActual * 2).toBeGreaterThan(presupuesto);
            expect(guardia.resumen()).toMatchObject({
                motivoCorte: 'limite_presupuesto', solicitudesHttpUsadas: 1,
                costoReservadoNanoUsd: reservaActual, intentosHttp: antes.intentosHttp,
            });
        } finally {
            guardia.cerrar('fin_test');
        }
    });

    test('S2c: agotar los 10 minutos monotónicos corta ANTES de enviar sin transformar fallos en rechazos', async () => {
        let relojMs = 0;
        const jobs = [1, 2].map(n => ({
            id: `t${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `Trabajo remoto junior con TypeScript y Node.js en equipo de producto ${n}.`,
            company: 'Acme', link: `https://example.invalid/t${n}`, location: 'Remote', type: 'Remoto',
        }));

        let enviosIa = 0;
        const modeloOferta = require('../../src/modelos/oferta');
        const actualizarOriginal = modeloOferta.actualizarEvaluacion;
        jest.spyOn(modeloOferta, 'actualizarEvaluacion').mockImplementationOnce(async (...args) => {
            const guardada = await actualizarOriginal(...args);
            relojMs = 600_000; // El plazo vence al confirmar el primer resultado, antes de la segunda oferta.
            return guardada;
        });
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            enviosIa++;
            return respuestaDeepSeekValida({
                m: true, p: 86, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => relojMs });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(enviosIa).toBe(1);
        expect(resumen.limites.motivoCorte).toBe('tiempo_agotado');
        expect(resumen.limites.motivoCierre).toBe('tiempo_agotado');
        expect(resumen.evaluacion.aprobadas).toBe(1);
        expect(resumen.evaluacion.rechazadas).toBe(0);
        expect(resumen.evaluacion.no_procesadas_por_corte).toBe(1);
        expect(bd.ofertas.filter(o => o.estado_evaluacion === 'rechazada')).toHaveLength(0);
    });

    test.each([
        ['HTTP 302', { ok: false, status: 302, headers: { get: () => null } }],
        ['opaqueredirect', { ok: false, status: 0, type: 'opaqueredirect', headers: { get: () => null } }],
    ])('S2d-redirect: una redirección %s en DeepSeek corta en el primer intento sin reintentar ni marcar rechazada', async (_caso, respuestaRedir) => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const jobs = [1, 2].map(n => ({
            id: `redir${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `Trabajo remoto junior con TypeScript y Node.js ${n}.`,
            company: 'Acme', link: `https://example.invalid/redir${n}`, location: 'Remote', type: 'Remoto',
        }));
        let intentosIa = 0;
        let redirectUsado = null;
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            intentosIa++;
            redirectUsado = init.redirect;
            return respuestaRedir;
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(redirectUsado).toBe('manual');
        expect(intentosIa).toBe(1);
        expect(resumen.estado).toBe('cortada');
        expect(resumen.limites.solicitudesHttpUsadas).toBe(1);
        expect(resumen.limites.motivoCorte).toBe('acceso_o_redireccion');
        expect(resumen.limites.motivoCierre).toBe('acceso_o_redireccion');
        expect(resumen.evaluacion.rechazadas).toBe(0);
        expect(resumen.evaluacion.errores_tecnicos).toBe(1);
        expect(resumen.evaluacion.no_procesadas_por_corte).toBe(1);
        expect(bd.ofertas.filter(o => o.estado_evaluacion === 'rechazada')).toHaveLength(0);
    });

    test.each([401, 403, 429])('S2d: HTTP %s en DeepSeek corta sin reintentar ni convertir fallo en rechazo', async status => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const jobs = [1, 2].map(n => ({
            id: `auth${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `Trabajo remoto junior con TypeScript y Node.js ${n}.`,
            company: 'Acme', link: `https://example.invalid/auth${n}`, location: 'Remote', type: 'Remoto',
        }));
        let intentosIa = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            intentosIa++;
            return { ok: false, status, headers: { get: () => '0' } };
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(intentosIa).toBe(1);
        expect(resumen.limites.solicitudesHttpUsadas).toBe(1);
        expect(resumen.evaluacion.rechazadas).toBe(0);
        expect(resumen.evaluacion.errores_tecnicos).toBe(1);
        expect(resumen.evaluacion.no_procesadas_por_corte).toBe(1);
        expect(bd.ofertas.filter(o => o.estado_evaluacion === 'rechazada')).toHaveLength(0);
    });

    test.each([
        ['HTTP 302', { ok: false, status: 302, headers: { get: () => null } }],
        ['opaqueredirect', { ok: false, status: 0, type: 'opaqueredirect', headers: { get: () => null } }],
    ])('S2d-redirect: una redirección %s en DeepSeek corta en el primer intento sin reintentar ni marcar rechazada', async (_caso, respuestaRedir) => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const jobs = [1, 2].map(n => ({
            id: `redir${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `Trabajo remoto junior con TypeScript y Node.js ${n}.`,
            company: 'Acme', link: `https://example.invalid/redir${n}`, location: 'Remote', type: 'Remoto',
        }));
        let intentosIa = 0;
        let redirectUsado = null;
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            intentosIa++;
            redirectUsado = init.redirect;
            return respuestaRedir;
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(redirectUsado).toBe('manual');
        expect(intentosIa).toBe(1);
        expect(resumen.estado).toBe('cortada');
        expect(resumen.limites.solicitudesHttpUsadas).toBe(1);
        expect(resumen.limites.motivoCorte).toBe('acceso_o_redireccion');
        expect(resumen.limites.motivoCierre).toBe('acceso_o_redireccion');
        expect(resumen.evaluacion.rechazadas).toBe(0);
        expect(resumen.evaluacion.errores_tecnicos).toBe(1);
        expect(resumen.evaluacion.no_procesadas_por_corte).toBe(1);
        expect(bd.ofertas.filter(o => o.estado_evaluacion === 'rechazada')).toHaveLength(0);
    });

    test('S2e: un timeout o error incierto conserva la reserva de presupuesto sin reembolsarla', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const guardia = guardiaMod.crearGuardiaTandaAcotada({ modelo: 'deepseek-flash', maxTokens: 8192 });
        try {
            jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Fallo de red incierto'));
            const promesa = expect(consultarDeepSeek('sys', 'user', 'deepseek-flash', { guardiaIa: guardia })).rejects.toMatchObject({ codigo: 'ERROR_TRANSPORTE', detenerLote: true });
            await jest.runAllTimersAsync();
            await promesa;
            const r = guardia.resumen();
            expect(r.solicitudesHttpUsadas).toBe(1);
            expect(r.motivoCorte).toBe('presupuesto_no_verificable');
            expect(r.costoReservadoNanoUsd).toBeGreaterThan(0);
            expect(r.costoUsoEstimadoNanoUsd).toBeNull();
            expect(r.costoUsoEstimadoUsd).toBeNull();
            expect(r.intentosSinUso).toBe(1);
            expect(r.estadoCostoUso).toBe('desconocido');
        } finally {
            guardia.cerrar('fin_test');
            jest.useRealTimers();
        }
    });

    test('Una cancelación que aborta fetch conserva su motivo y no se convierte en un corte contable', async () => {
        const guardia = guardiaMod.crearGuardiaTandaAcotada({ modelo: 'deepseek-flash' });
        const llego = Promise.withResolvers();
        const fetch = jest.spyOn(global, 'fetch').mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Cancelada', 'AbortError')), { once: true });
            llego.resolve();
        }));
        const consulta = expect(consultarDeepSeek('sys', 'user', 'deepseek-flash', { guardiaIa: guardia })).rejects.toMatchObject({ codigo: 'CANCELADA' });
        await llego.promise;
        guardia.cerrar('cancelada');
        await consulta;
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(guardia.resumen()).toMatchObject({ motivoCorte: null, costoUsoEstimadoUsd: null });
        expect(guardia.cancelada).toBe(true);
    });

    test.each([500, 502, 504])('Un HTTP %i no verifica el consumo y no habilita otro intento acotado', async status => {
        jest.useFakeTimers();
        const guardia = guardiaMod.crearGuardiaTandaAcotada({ modelo: 'deepseek-flash' });
        try {
            const fetch = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status, headers: { get: () => '0' } });
            const consulta = expect(consultarDeepSeek('sys', 'user', 'deepseek-flash', { guardiaIa: guardia })).rejects.toMatchObject({ codigo: `HTTP_${status}` });
            await jest.runAllTimersAsync();
            await consulta;
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(guardia.resumen()).toMatchObject({ motivoCorte: 'presupuesto_no_verificable', costoUsoEstimadoUsd: null, solicitudesHttpUsadas: 1 });
        } finally {
            guardia.cerrar('fin_test');
            jest.useRealTimers();
        }
    });

    test('W3: congela el modelo validado, corta si usage contradice la reserva/presupuesto y distingue consumo desconocido de cero', async () => {
        // Subcaso 1: cambiar preferencias a deepseek-v4-pro tras prepararTandaAcotada NO cambia el modelo enviado (sigue deepseek-flash).
        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        bd.setPreferencias({
            id: 1,
            terminos_busqueda: ['desarrollador junior'],
            stack_tecnologico: ['TypeScript'],
            nivel_experiencia: 'junior',
            perfil_profesional: 'Perfil mutado después del preflight.',
            zonas_preferidas: [],
            reglas_exclusion: ['Java'],
            modelo_ia_evaluacion: 'deepseek-v4-pro',
        });

        const modelosEnviados = [];
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [
                    { id: 'w3-1', title: 'Dev TypeScript Junior 1', snippet: 'TypeScript y Node.js remoto.', company: 'A', link: 'https://example.invalid/w3-1', location: 'Remote', type: 'Remoto' },
                    { id: 'w3-2', title: 'Dev Angular Junior 2', snippet: 'Angular y TypeScript remoto.', company: 'B', link: 'https://example.invalid/w3-2', location: 'Remote', type: 'Remoto' },
                ]);
            }
            const body = JSON.parse(init.body);
            modelosEnviados.push(body.model);
            // Subcaso 2: usage deliberadamente incoherente (~USD 0,27012 > reserva y > USD 0,25) debe frenar el 2.º envío.
            return respuestaDeepSeekValida(
                {
                    m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                },
                { prompt_tokens: 900_000, completion_tokens: 100 }
            );
        });

        const resumenIncoherente = await servicioTanda.ejecutarTandaAcotada(preparada);
        expect(modelosEnviados).toEqual(['deepseek-flash']);
        expect(resumenIncoherente.estado).toBe('cortada');
        expect(resumenIncoherente.limites.modeloEfectivo).toBe('deepseek-flash');
        expect(resumenIncoherente.limites.motivoCorte).toBe('contabilidad_inconsistente');
        expect(resumenIncoherente.limites.motivoCierre).toBe('contabilidad_inconsistente');
        expect(resumenIncoherente.evaluacion.no_procesadas_por_corte).toBe(1);

        // Subcaso 3: respuesta 200 válida SIN usage reporta costoUsoEstimadoUsd = null ('desconocido'), nunca USD 0.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [1, 2].map(n => ({
                    id: `w3-nousage-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `TypeScript remoto junior (${n}).`,
                    company: 'A', location: 'Remote', type: 'Remoto',
                })));
            }
            return {
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => ({
                    model: 'deepseek-flash',
                    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
                        m: true, p: 86, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                    }) } }],
                }),
            };
        });

        const preparadaSinUso = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumenSinUso = await servicioTanda.ejecutarTandaAcotada(preparadaSinUso);
        expect(resumenSinUso.limites.solicitudesHttpUsadas).toBe(1);
        expect(resumenSinUso.limites.motivoCierre).toBe('presupuesto_no_verificable');
        expect(resumenSinUso.evaluacion.no_procesadas_por_corte).toBe(1);
        expect(resumenSinUso.evaluacion.rechazadas).toBe(0);
        expect(resumenSinUso.limites.costoUsoEstimadoUsd).toBeNull();
        expect(resumenSinUso.limites.costoUsoEstimadoNanoUsd).toBeNull();
        expect(resumenSinUso.limites.intentosSinUso).toBe(1);
        expect(resumenSinUso.limites.estadoCostoUso).toBe('desconocido');

        // Subcaso 4 (W3 P1): respuesta HTTP 200 válida pero de un modelo divergente (deepseek-v4-pro cuando se pidió deepseek-flash)
        // se rechaza antes de firmar/persistir/cachear, deja pendiente con error técnico, preserva reserva, marca costo no verificable y frena 2.º envío.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const cacheEval = require('../../src/modelos/evaluacion-cache');
        const spyGuardarCache = jest.spyOn(cacheEval, 'guardarCache');
        let enviosDivergente = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [
                    { id: 'w3-div-1', title: 'Dev TypeScript Junior 1', snippet: 'TypeScript remoto.', company: 'A', link: 'https://example.invalid/w3-div-1', location: 'Remote', type: 'Remoto' },
                    { id: 'w3-div-2', title: 'Dev Angular Junior 2', snippet: 'Angular remoto.', company: 'B', link: 'https://example.invalid/w3-div-2', location: 'Remote', type: 'Remoto' },
                ]);
            }
            enviosDivergente += 1;
            return respuestaDeepSeekValida(
                {
                    m: true, p: 92, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                },
                { prompt_tokens: 300, completion_tokens: 90 },
                'deepseek-v4-pro'
            );
        });

        const preparadaDiv = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumenDiv = await servicioTanda.ejecutarTandaAcotada(preparadaDiv);

        expect(enviosDivergente).toBe(1);
        expect(spyGuardarCache).not.toHaveBeenCalled();
        expect(bd.queries.some(q => /INSERT INTO evaluaciones_cache/i.test(q.sql))).toBe(false);
        expect(bd.ofertas[0].estado_evaluacion).toBe('pendiente');
        expect(bd.ofertas[0].firma_criterios_evaluacion).toBeNull();
        expect(bd.ofertas[0].evaluacion_error_mensaje).toMatch(/modelo distinto/i);
        expect(bd.ofertas[1].estado_evaluacion).toBe('pendiente');
        expect(resumenDiv.estado).toBe('cortada');
        expect(resumenDiv.evaluacion).toMatchObject({
            total: 2,
            procesadas: 1,
            evaluadas: 0,
            aprobadas: 0,
            rechazadas: 0,
            por_confirmar: 0,
            errores_tecnicos: 1,
            no_procesadas_por_corte: 1,
            no_procesadas_por_error: 0,
            idsProcesados: [100],
            idsEvaluados: [],
        });
        expect(resumenDiv.evaluacion.detalle[0]).toMatchObject({ id: 100, estado: 'pendiente', error: true, codigo_error: 'MODELO_DIVERGENTE' });
        expect(resumenDiv.limites).toMatchObject({
            solicitudesHttpUsadas: 1,
            motivoCorte: 'modelo_divergente',
            motivoCierre: 'modelo_divergente',
            costoUsoEstimadoUsd: null,
            costoUsoEstimadoNanoUsd: null,
            intentosSinUso: 1,
            estadoCostoUso: 'desconocido',
        });
        expect(resumenDiv.limites.costoReservadoNanoUsd).toBeGreaterThan(0);
    });

    test('W4: vencer los 10 minutos durante la primera inserción frena nuevas escrituras, acota timeout en BD y mantiene locks hasta concluir una escritura pendiente', async () => {
        let relojMs = 0;
        const modeloOferta = require('../../src/modelos/oferta');
        const crearOriginal = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
        let escrituras = 0;
        const timeoutsRecibidos = [];
        jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
            escrituras += 1;
            timeoutsRecibidos.push(opciones?.timeoutMs);
            const res = await crearOriginal(oferta, opciones);
            relojMs = 600_001;
            return res;
        });

        let enviosIa = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [1, 2, 3].map(n => ({
                    id: `w4-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `TypeScript remoto (${n}).`,
                    company: 'Acme', link: `https://example.invalid/w4-${n}`, location: 'Remote', type: 'Remoto',
                })));
            }
            enviosIa += 1;
            throw new Error('No debe llamar a DeepSeek tras vencer el plazo en guardado');
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => relojMs });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(escrituras).toBe(1);
        expect(timeoutsRecibidos).toEqual([15_000]);
        expect(bd.queries.some(q => /SELECT set_config\('statement_timeout'/i.test(q.sql))).toBe(true);
        expect(bd.ofertas).toHaveLength(1);
        expect(enviosIa).toBe(0);
        expect(resumen.guardado).toMatchObject({ insertadas: 1, omitidasPorDetencion: 2, idsInsertados: [100] });
        expect(resumen.evaluacion).toMatchObject({
            loteId: null,
            estado: 'omitida',
            total: 1,
            procesadas: 0,
            evaluadas: 0,
            idsProcesados: [],
            idsEvaluados: [],
            no_procesadas_por_corte: 1,
            no_procesadas_por_cancelacion: 0,
            no_procesadas_por_error: 0,
        });
        expect(resumen.evaluacion.detalle).toHaveLength(1);
        expect(resumen.estado).toBe('cortada');
        expect(resumen.limites.motivoCorte).toBe('tiempo_agotado');
        expect(resumen.limites.motivoCierre).toBe('tiempo_agotado');

        // Subcaso 2 (W4 P2): escritura que SIGUE PENDIENTE al vencer el plazo global de 600 s retiene locks y activo=true hasta concluir.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        let relojPend = 0;
        let resolverEscrituraLenta;
        let intentoPend = 0;
        const crearOrig2 = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
        jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
            intentoPend += 1;
            if (intentoPend === 1) {
                const res = await crearOrig2(oferta, opciones);
                relojPend = 599_970; // Escritura 1 demoró 10 ms; quedan 30 ms del plazo global de 600 s (< 15 s individual).
                return res;
            }
            relojPend = 600_005;
            return new Promise((_resolve, reject) => {
                resolverEscrituraLenta = () => reject(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
            });
        });
        let enviosIaPend = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                if (esUrlListadoComputrabajo(url)) relojPend = 599_960; // Extracción dejó 40 ms del plazo global de 600 s.
                return responderComputrabajo(url, [1, 2, 3].map(n => ({
                    id: `w4p-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `TypeScript remoto (${n}).`,
                    company: 'Acme', link: `https://example.invalid/w4p-${n}`, location: 'Remote', type: 'Remoto',
                })));
            }
            enviosIaPend += 1;
            throw new Error('No debe llamar a DeepSeek');
        });

        const preparadaPend = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => relojPend });
        const ejecPend = servicioTanda.ejecutarTandaAcotada(preparadaPend);

        // Esperamos a que dispare el vencimiento global mientras la 2.ª escritura sigue sin concluir.
        for (let i = 0; i < 30 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
            await new Promise(r => setTimeout(r, 15));
        }
        const estadoMientrasEspera = servicioTanda.obtenerProgresoTandaAcotada();
        expect(estadoMientrasEspera.activo).toBe(true);
        expect(estadoMientrasEspera.estado).toBe('esperando_confirmacion_guardado');
        expect(servicioTanda.tandaAcotadaEnProgreso()).toBe(true);
        expect(bd.locksActivos.size).toBe(2);
        await expect(servicioTanda.prepararTandaAcotada({})).rejects.toMatchObject({ statusCode: 409 });

        // Al concluir/cancelarse la consulta en BD, recién se cierra la tanda y se liberan los locks.
        resolverEscrituraLenta();
        const resumenPend = await ejecPend;
        expect(enviosIaPend).toBe(0);
        expect(bd.locksActivos.size).toBe(0);
        expect(resumenPend.activo).toBe(false);
        expect(resumenPend.estado).toBe('cortada');
        expect(resumenPend.limites.motivoCorte).toBe('tiempo_agotado');
        expect(resumenPend.limites.motivoCierre).toBe('tiempo_agotado');
        expect(resumenPend.guardado.insertadas).toBe(1);
        expect(resumenPend.guardado.omitidasPorDetencion).toBe(1);
        expect(resumenPend.guardado.pendientesConciliar[0]).toMatchObject({
            motivo: 'escritura_incierta_tiempo_agotado',
            confirmacionPendiente: false,
            resultadoTardio: 'rechazada_en_bd',
        });
        expect(resumenPend.evaluacion).toMatchObject({
            total: 1,
            procesadas: 0,
            no_procesadas_por_corte: 1,
            no_procesadas_por_error: 0,
        });

        // Subcaso 3 (W4 P2): distinguir timeout individual de escritura (15 s) del límite global de 600 s.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        let resolverTimeoutIndiv;
        let intentoIndiv = 0;
        const crearOrig3 = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
        jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
            intentoIndiv += 1;
            if (intentoIndiv === 1) return crearOrig3(oferta, opciones);
            return new Promise((_resolve, reject) => {
                resolverTimeoutIndiv = () => reject(Object.assign(new Error('statement timeout'), { code: '57014' }));
            });
        });
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [1, 2, 3].map(n => ({
                    id: `w4i-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `TypeScript remoto (${n}).`,
                    company: 'Acme', link: `https://example.invalid/w4i-${n}`, location: 'Remote', type: 'Remoto',
                })));
            }
            throw new Error('No debe llamar a DeepSeek tras timeout individual de escritura');
        });

        // Reloj en 0 (quedan 600 s globales), pero timeout individual de escritura configurado en 25 ms para el ensayo.
        const preparadaIndiv = await servicioTanda.prepararTandaAcotada(
            { termino: 'desarrollador junior' },
            { ahoraMs: () => 0, timeoutEscrituraMs: 25 }
        );
        const ejecIndiv = servicioTanda.ejecutarTandaAcotada(preparadaIndiv);
        for (let i = 0; i < 30 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
            await new Promise(r => setTimeout(r, 15));
        }
        expect(bd.locksActivos.size).toBe(2);
        resolverTimeoutIndiv();
        const resumenIndiv = await ejecIndiv;

        expect(bd.locksActivos.size).toBe(0);
        expect(resumenIndiv.estado).toBe('error');
        expect(resumenIndiv.limites.motivoCorte).toBeNull();
        expect(resumenIndiv.limites.motivoCierre).toBe('timeout_escritura');
        expect(resumenIndiv.guardado.pendientesConciliar[0]).toMatchObject({
            motivo: 'escritura_incierta_timeout_escritura',
            confirmacionPendiente: false,
            resultadoTardio: 'rechazada_en_bd',
        });
        expect(resumenIndiv.evaluacion).toMatchObject({
            total: 1,
            procesadas: 0,
            no_procesadas_por_corte: 0,
            no_procesadas_por_error: 1,
        });

        // Subcaso 4 (W4 P2): conexión demorada que vence los 600 s ANTES del INSERT -> 0 INSERTs, 0 IA, locks retenidos hasta limpieza.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        let relojConn = 0;
        let resolverConnect;
        const releaseConn = jest.fn();
        const queryClienteConn = jest.fn((sql, params) => bd.query(sql, params));
        const connectOrig = bd.connect;
        let connectsCount = 0;
        bd.connect = jest.fn(async () => {
            connectsCount += 1;
            // Los 2 primeros connects son los advisory locks; el 3.º corresponde a crearOfertaSoloNueva.
            if (connectsCount <= 2) return connectOrig();
            return new Promise(resolve => {
                resolverConnect = () => {
                    relojConn = 600_010; // Ya venció el plazo global antes de abrir BEGIN/INSERT.
                    resolve({ query: queryClienteConn, release: releaseConn });
                };
            });
        });
        let enviosIaConn = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                if (esUrlListadoComputrabajo(url)) relojConn = 599_975; // Al terminar extracción quedan 25 ms del plazo global de 600 s.
                return responderComputrabajo(url, [1, 2].map(n => ({
                    id: `w4c-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `TypeScript remoto (${n}).`,
                    company: 'Acme', link: `https://example.invalid/w4c-${n}`, location: 'Remote', type: 'Remoto',
                })));
            }
            enviosIaConn += 1;
            throw new Error('No debe llamar a DeepSeek');
        });
        try {
            const preparadaConn = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => relojConn });
            const ejecConn = servicioTanda.ejecutarTandaAcotada(preparadaConn);
            for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                await new Promise(r => setTimeout(r, 15));
            }
            expect(servicioTanda.obtenerProgresoTandaAcotada().activo).toBe(true);
            expect(servicioTanda.obtenerProgresoTandaAcotada().estado).toBe('esperando_confirmacion_guardado');
            expect(bd.locksActivos.size).toBe(2);
            await expect(servicioTanda.prepararTandaAcotada({})).rejects.toMatchObject({ statusCode: 409 });

            resolverConnect();
            const resumenConn = await ejecConn;
            expect(releaseConn).toHaveBeenCalledTimes(1);
            expect(queryClienteConn).not.toHaveBeenCalled();
            expect(bd.queries.some(q => /INSERT INTO ofertas/i.test(q.sql))).toBe(false);
            expect(bd.ofertas).toHaveLength(0);
            expect(enviosIaConn).toBe(0);
            expect(bd.locksActivos.size).toBe(0);
            expect(resumenConn.estado).toBe('cortada');
            expect(resumenConn.limites.motivoCierre).toBe('tiempo_agotado');
            expect(resumenConn.guardado).toMatchObject({
                insertadas: 0,
                duplicadasOmitidas: 0,
                omitidasPorDetencion: 2,
                erroresGuardado: 0,
                pendientesConciliar: [],
                idsInsertados: [],
            });
            expect(resumenConn.evaluacion).toMatchObject({
                total: 0,
                procesadas: 0,
                no_procesadas_por_corte: 0,
                no_procesadas_por_error: 0,
            });
        } finally {
            bd.connect = connectOrig;
        }

        // Subcaso 5 (W4/W5 P2): confirmación tardía EXITOSA de INSERT tras vencer el plazo -> balance reconciliado (2 altas en BD/GET, 0 inciertas, 0 IA).
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        let relojTardia = 0;
        let confirmarAltaTardia;
        let intentoTardia = 0;
        const crearOrig4 = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
        jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
            intentoTardia += 1;
            if (intentoTardia === 1) {
                const res1 = await crearOrig4(oferta, opciones);
                relojTardia = 599_975; // Escritura 1 demoró 15 ms; quedan 25 ms del plazo global de 600 s.
                return res1;
            }
            const res2 = await crearOrig4(oferta); // Persistida en BD pero respuesta llega tarde tras vencer el plazo.
            relojTardia = 600_005;
            return new Promise(resolve => { confirmarAltaTardia = () => resolve(res2); });
        });
        let enviosIaTardia = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                if (esUrlListadoComputrabajo(url)) relojTardia = 599_960; // Extracción dejó 40 ms del plazo global de 600 s.
                return responderComputrabajo(url, [1, 2, 3].map(n => ({
                    id: `w4t-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `TypeScript remoto (${n}).`,
                    company: 'Acme', link: `https://example.invalid/w4t-${n}`, location: 'Remote', type: 'Remoto',
                })));
            }
            enviosIaTardia += 1;
            throw new Error('No debe llamar a DeepSeek tras corte de guardado');
        });
        const preparadaTardia = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => relojTardia });
        const ejecTardia = servicioTanda.ejecutarTandaAcotada(preparadaTardia);
        for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
            await new Promise(r => setTimeout(r, 15));
        }
        expect(bd.locksActivos.size).toBe(2);
        confirmarAltaTardia();
        const resumenTardia = await ejecTardia;
        expect(enviosIaTardia).toBe(0);
        expect(bd.locksActivos.size).toBe(0);
        expect(bd.ofertas.map(o => o.id)).toEqual([100, 101]);
        expect(resumenTardia.estado).toBe('cortada');
        expect(resumenTardia.limites.motivoCierre).toBe('tiempo_agotado');
        expect(resumenTardia.guardado).toMatchObject({
            insertadas: 2,
            duplicadasOmitidas: 0,
            omitidasPorDetencion: 1,
            erroresGuardado: 0,
            pendientesConciliar: [],
            idsInsertados: [100, 101],
        });
        expect(resumenTardia.evaluacion).toMatchObject({
            loteId: null,
            estado: 'omitida',
            total: 2,
            procesadas: 0,
            evaluadas: 0,
            idsProcesados: [],
            idsEvaluados: [],
            no_procesadas_por_corte: 2,
            no_procesadas_por_cancelacion: 0,
            no_procesadas_por_error: 0,
        });
        expect(resumenTardia.evaluacion.detalle.map(d => d.id)).toEqual([100, 101]);

        // Subcaso 6 (W4/W5 P2): confirmación tardía de DUPLICADO histórico tras timeout individual -> 1 alta, 1 duplicada, 0 inciertas, 0 IA.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        bd.ofertas.push({
            id: 90,
            titulo: 'Histórica Previa W4',
            url: urlComputrabajoDeId('w4d-dup'),
            plataforma: 'computrabajo',
            identidad_canonica: identidadComputrabajoDeId('w4d-dup'),
            estado_evaluacion: 'rechazada',
        });
        let confirmarDupTardio;
        let intentoDup = 0;
        const crearOrig5 = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
        jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
            intentoDup += 1;
            if (intentoDup === 1) return crearOrig5(oferta, opciones);
            const resDup = await crearOrig5(oferta); // Colisiona con fila histórica 90 -> omitida_duplicada, entregada tarde.
            return new Promise(resolve => { confirmarDupTardio = () => resolve(resDup); });
        });
        let enviosIaDup = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [
                    { id: 'w4d-1', title: 'Dev TypeScript Junior 1', snippet: 'TypeScript remoto.', company: 'Acme', link: 'https://example.invalid/w4d-1', location: 'Remote', type: 'Remoto' },
                    { id: 'w4d-dup', title: 'Dev TypeScript Junior dup', snippet: 'TypeScript remoto.', company: 'Acme', link: 'https://example.invalid/w4d-dup', location: 'Remote', type: 'Remoto' },
                    { id: 'w4d-3', title: 'Dev TypeScript Junior 3', snippet: 'TypeScript remoto.', company: 'Acme', link: 'https://example.invalid/w4d-3', location: 'Remote', type: 'Remoto' },
                ]);
            }
            enviosIaDup += 1;
            throw new Error('No debe llamar a DeepSeek');
        });
        const preparadaDup = await servicioTanda.prepararTandaAcotada(
            { termino: 'desarrollador junior' },
            { ahoraMs: () => 0, timeoutEscrituraMs: 25 }
        );
        const ejecDup = servicioTanda.ejecutarTandaAcotada(preparadaDup);
        for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
            await new Promise(r => setTimeout(r, 15));
        }
        expect(bd.locksActivos.size).toBe(2);
        confirmarDupTardio();
        const resumenDup = await ejecDup;
        expect(enviosIaDup).toBe(0);
        expect(bd.locksActivos.size).toBe(0);
        expect(bd.ofertas.map(o => o.id)).toEqual([90, 100]);
        expect(resumenDup.estado).toBe('error');
        expect(resumenDup.limites.motivoCorte).toBeNull();
        expect(resumenDup.limites.motivoCierre).toBe('timeout_escritura');
        expect(resumenDup.guardado).toMatchObject({
            insertadas: 1,
            duplicadasOmitidas: 1,
            omitidasPorDetencion: 1,
            erroresGuardado: 0,
            pendientesConciliar: [],
            idsInsertados: [100],
        });
        expect(resumenDup.evaluacion).toMatchObject({
            loteId: null,
            estado: 'omitida',
            total: 1,
            procesadas: 0,
            evaluadas: 0,
            no_procesadas_por_corte: 0,
            no_procesadas_por_cancelacion: 0,
            no_procesadas_por_error: 1,
        });
        expect(resumenDup.evaluacion.detalle.map(d => d.id)).toEqual([100]);
    });

    test('W4-orden: timeout individual (15 s) produce el mismo cierre y balance sin IA tanto si gana la continuación de BD como el temporizador, antes del INSERT y al confirmar', async () => {
        const modeloOferta = require('../../src/modelos/oferta');
        const servicioEvaluacion = require('../../src/servicios/servicio-evaluacion');
        const ofertasTres = [1, 2, 3].map(n => ({
            id: `w4ord-${n}`,
            title: `Dev TypeScript Junior ${n}`,
            snippet: `TypeScript remoto (${n}).`,
            company: 'Acme',
            link: `https://example.invalid/w4ord-${n}`,
            location: 'Remote',
            type: 'Remoto',
        }));

        // Caso 1: Antes del INSERT, continuación de BD se procesa primero a los 15 001 ms (584 999 ms globales disponibles).
        {
            bd.reset();
            servicioTanda._resetearEstado();
            jest.restoreAllMocks();
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
            let reloj = 0;
            const connectOrig = bd.connect;
            let nConnect = 0;
            const release2 = jest.fn();
            const query2 = jest.fn((sql, params) => bd.query(sql, params));
            bd.connect = jest.fn(async () => {
                nConnect += 1;
                // 1-2: advisory locks, 3: 1.ª oferta OK, 4: 2.ª oferta demora 15 001 ms antes de BEGIN/INSERT.
                if (nConnect <= 3) return connectOrig();
                reloj = 15_001;
                return { query: query2, release: release2 };
            });
            jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                if (esUrlComputrabajo(url)) return responderComputrabajo(url, ofertasTres);
                throw new Error('No debe llamar a DeepSeek');
            });
            try {
                const prep = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => reloj });
                const res = await servicioTanda.ejecutarTandaAcotada(prep);
                expect(release2).toHaveBeenCalledTimes(1);
                expect(query2).not.toHaveBeenCalled();
                expect(spyEval).not.toHaveBeenCalled();
                expect(bd.ofertas.map(o => o.id)).toEqual([100]);
                expect(bd.locksActivos.size).toBe(0);
                expect(res.estado).toBe('error');
                expect(res.limites.motivoCorte).toBeNull();
                expect(res.limites.motivoCierre).toBe('timeout_escritura');
                expect(res.guardado).toMatchObject({
                    insertadas: 1, duplicadasOmitidas: 0, omitidasPorDetencion: 2,
                    erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100],
                });
                expect(res.evaluacion).toMatchObject({
                    loteId: null, estado: 'omitida', total: 1, procesadas: 0, evaluadas: 0,
                    no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 1,
                });
            } finally {
                bd.connect = connectOrig;
            }
        }

        // Caso 2: Antes del INSERT, temporizador individual (25 ms) gana primero y la conexión demorada entrega después -> mismo resultado exacto.
        {
            bd.reset();
            servicioTanda._resetearEstado();
            jest.restoreAllMocks();
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
            const connectOrig = bd.connect;
            let nConnect = 0;
            let liberarConnect;
            const release2 = jest.fn();
            const query2 = jest.fn((sql, params) => bd.query(sql, params));
            bd.connect = jest.fn(async () => {
                nConnect += 1;
                if (nConnect <= 3) return connectOrig();
                return new Promise(resolve => { liberarConnect = () => resolve({ query: query2, release: release2 }); });
            });
            jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                if (esUrlComputrabajo(url)) return responderComputrabajo(url, ofertasTres);
                throw new Error('No debe llamar a DeepSeek');
            });
            try {
                const prep = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => 0, timeoutEscrituraMs: 25 });
                const ejec = servicioTanda.ejecutarTandaAcotada(prep);
                for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                    await new Promise(r => setTimeout(r, 15));
                }
                expect(bd.locksActivos.size).toBe(2);
                liberarConnect();
                const res = await ejec;
                expect(release2).toHaveBeenCalledTimes(1);
                expect(query2).not.toHaveBeenCalled();
                expect(spyEval).not.toHaveBeenCalled();
                expect(bd.ofertas.map(o => o.id)).toEqual([100]);
                expect(bd.locksActivos.size).toBe(0);
                expect(res.estado).toBe('error');
                expect(res.limites.motivoCorte).toBeNull();
                expect(res.limites.motivoCierre).toBe('timeout_escritura');
                expect(res.guardado).toMatchObject({
                    insertadas: 1, duplicadasOmitidas: 0, omitidasPorDetencion: 2,
                    erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100],
                });
                expect(res.evaluacion).toMatchObject({
                    loteId: null, estado: 'omitida', total: 1, procesadas: 0, evaluadas: 0,
                    no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 1,
                });
            } finally {
                bd.connect = connectOrig;
            }
        }

        // Caso 3: Al confirmar alta, continuación de BD se procesa primero a los 15 001 ms (584 999 ms globales disponibles) -> 2 altas, 0 tercer INSERT, 0 IA.
        {
            bd.reset();
            servicioTanda._resetearEstado();
            jest.restoreAllMocks();
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
            let reloj = 0;
            let nInsert = 0;
            const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
            jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                nInsert += 1;
                const r = await crearOrig(oferta, opciones);
                if (nInsert === 2) reloj = 15_001; // La 2.ª confirmación llega vencido el plazo individual pero antes del temporizador.
                return r;
            });
            jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                if (esUrlComputrabajo(url)) return responderComputrabajo(url, ofertasTres);
                throw new Error('No debe llamar a DeepSeek');
            });
            const prep = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => reloj });
            const res = await servicioTanda.ejecutarTandaAcotada(prep);
            expect(nInsert).toBe(2);
            expect(spyEval).not.toHaveBeenCalled();
            expect(bd.ofertas.map(o => o.id)).toEqual([100, 101]);
            expect(bd.locksActivos.size).toBe(0);
            expect(res.estado).toBe('error');
            expect(res.limites.motivoCorte).toBeNull();
            expect(res.limites.motivoCierre).toBe('timeout_escritura');
            expect(res.guardado).toMatchObject({
                insertadas: 2, duplicadasOmitidas: 0, omitidasPorDetencion: 1,
                erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100, 101],
            });
            expect(res.evaluacion).toMatchObject({
                loteId: null, estado: 'omitida', total: 2, procesadas: 0, evaluadas: 0,
                no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 2,
            });
            expect(res.evaluacion.detalle.map(d => d.id)).toEqual([100, 101]);
        }

        // Caso 4: Al confirmar alta, temporizador individual (25 ms) gana primero y confirmación llega después -> mismo resultado exacto que Caso 3.
        {
            bd.reset();
            servicioTanda._resetearEstado();
            jest.restoreAllMocks();
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
            let nInsert = 0;
            let confirmar2;
            const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
            jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                nInsert += 1;
                if (nInsert === 1) return crearOrig(oferta, opciones);
                const r2 = await crearOrig(oferta);
                return new Promise(resolve => { confirmar2 = () => resolve(r2); });
            });
            jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                if (esUrlComputrabajo(url)) return responderComputrabajo(url, ofertasTres);
                throw new Error('No debe llamar a DeepSeek');
            });
            const prep = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => 0, timeoutEscrituraMs: 25 });
            const ejec = servicioTanda.ejecutarTandaAcotada(prep);
            for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                await new Promise(r => setTimeout(r, 15));
            }
            expect(bd.locksActivos.size).toBe(2);
            confirmar2();
            const res = await ejec;
            expect(nInsert).toBe(2);
            expect(spyEval).not.toHaveBeenCalled();
            expect(bd.ofertas.map(o => o.id)).toEqual([100, 101]);
            expect(bd.locksActivos.size).toBe(0);
            expect(res.estado).toBe('error');
            expect(res.limites.motivoCorte).toBeNull();
            expect(res.limites.motivoCierre).toBe('timeout_escritura');
            expect(res.guardado).toMatchObject({
                insertadas: 2, duplicadasOmitidas: 0, omitidasPorDetencion: 1,
                erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100, 101],
            });
            expect(res.evaluacion).toMatchObject({
                loteId: null, estado: 'omitida', total: 2, procesadas: 0, evaluadas: 0,
                no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 2,
            });
            expect(res.evaluacion.detalle.map(d => d.id)).toEqual([100, 101]);
        }

        // Caso 5: Al confirmar duplicado, continuación de BD primero a los 15 001 ms -> 1 alta, 1 duplicada, 1 detenida, 0 IA.
        {
            bd.reset();
            servicioTanda._resetearEstado();
            jest.restoreAllMocks();
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
            bd.ofertas.push({
                id: 90, titulo: 'Histórica Previa Orden', url: urlComputrabajoDeId('w4ord-2'),
                plataforma: 'computrabajo', identidad_canonica: identidadComputrabajoDeId('w4ord-2'), estado_evaluacion: 'rechazada',
            });
            let reloj = 0;
            let nInsert = 0;
            const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
            jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                nInsert += 1;
                const r = await crearOrig(oferta, opciones);
                if (nInsert === 2) reloj = 15_001;
                return r;
            });
            jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                if (esUrlComputrabajo(url)) return responderComputrabajo(url, ofertasTres);
                throw new Error('No debe llamar a DeepSeek');
            });
            const prep = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' }, { ahoraMs: () => reloj });
            const res = await servicioTanda.ejecutarTandaAcotada(prep);
            expect(nInsert).toBe(2);
            expect(spyEval).not.toHaveBeenCalled();
            expect(bd.ofertas.map(o => o.id)).toEqual([90, 100]);
            expect(bd.locksActivos.size).toBe(0);
            expect(res.estado).toBe('error');
            expect(res.limites.motivoCorte).toBeNull();
            expect(res.limites.motivoCierre).toBe('timeout_escritura');
            expect(res.guardado).toMatchObject({
                insertadas: 1, duplicadasOmitidas: 1, omitidasPorDetencion: 1,
                erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100],
            });
            expect(res.evaluacion).toMatchObject({
                loteId: null, estado: 'omitida', total: 1, procesadas: 0, evaluadas: 0,
                no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 1,
            });
        }

        // Helper para comparar el diagnóstico completo que recibe el operador (retorno y GET progreso).
        const proyectarDiagnostico = (r) => {
            const pasoGuardado = r.pasos.find(p => p.nombre === 'guardado');
            const pasoEvaluacion = r.pasos.find(p => p.nombre === 'evaluacion');
            expect(pasoGuardado).toBeDefined();
            expect(pasoEvaluacion).toBeDefined();
            return {
                estado: r.estado,
                error: r.error,
                motivoCorte: r.limites.motivoCorte,
                motivoCierre: r.limites.motivoCierre,
                guardado: {
                    insertadas: r.guardado.insertadas,
                    duplicadasOmitidas: r.guardado.duplicadasOmitidas,
                    omitidasPorDetencion: r.guardado.omitidasPorDetencion,
                    erroresGuardado: r.guardado.erroresGuardado,
                    pendientesMotivos: (r.guardado.pendientesConciliar || []).map(p => p.motivo),
                    idsInsertados: r.guardado.idsInsertados,
                },
                evaluacion: {
                    loteId: r.evaluacion.loteId,
                    estado: r.evaluacion.estado,
                    total: r.evaluacion.total,
                    procesadas: r.evaluacion.procesadas,
                    evaluadas: r.evaluacion.evaluadas,
                    no_procesadas_por_corte: r.evaluacion.no_procesadas_por_corte,
                    no_procesadas_por_cancelacion: r.evaluacion.no_procesadas_por_cancelacion,
                    no_procesadas_por_error: r.evaluacion.no_procesadas_por_error,
                    detalleCodigos: (r.evaluacion.detalle || []).map(d => ({ id: d.id, codigo_error: d.codigo_error, razon: d.razon })),
                },
                pasoGuardado,
                pasoEvaluacion,
            };
        };

        // Caso 6 (cruce de ambos plazos — alta confirmada): 2.ª escritura arranca en 584 999 ms, vence individual en 599 999 ms y confirma en 600 002 ms.
        // En ambos órdenes (BD primero tras ambos vencimientos vs temporizador individual primero y vencimiento global durante la conciliación)
        // prevalece el corte global (estado 'cortada', motivoCorte/motivoCierre 'tiempo_agotado', 2 pendientes por corte, 0 por error, 0 IA).
        {
            const correrCruceAlta = async (orden) => {
                bd.reset();
                servicioTanda._resetearEstado();
                jest.restoreAllMocks();
                jest.spyOn(console, 'warn').mockImplementation(() => {});
                const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
                let reloj = 0;
                let nInsert = 0;
                let confirmar2;
                const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
                jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                    nInsert += 1;
                    if (nInsert === 1) {
                        const r1 = await crearOrig(oferta, opciones);
                        reloj = 584_999; // 1.ª escritura toma 9 ms (584 990 → 584 999); la 2.ª arranca con 15 001 ms globales.
                        return r1;
                    }
                    const r2 = await crearOrig(oferta);
                    if (orden === 'bd_primero') {
                        reloj = 600_002; // Ambos plazos vencieron al procesar la confirmación.
                        return r2;
                    }
                    return new Promise(resolve => { confirmar2 = () => { reloj = 600_002; resolve(r2); }; });
                });
                jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                    if (esUrlComputrabajo(url)) {
                        if (esUrlListadoComputrabajo(url)) reloj = 584_990;
                        return responderComputrabajo(url, ofertasTres);
                    }
                    throw new Error('No debe llamar a DeepSeek');
                });
                const prep = await servicioTanda.prepararTandaAcotada(
                    { termino: 'desarrollador junior' },
                    { ahoraMs: () => reloj, ...(orden === 'timer_primero' ? { timeoutEscrituraMs: 25 } : {}) }
                );
                const ejec = servicioTanda.ejecutarTandaAcotada(prep);
                if (orden === 'timer_primero') {
                    for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                        await new Promise(r => setTimeout(r, 15));
                    }
                    expect(bd.locksActivos.size).toBe(2);
                    // Simulo el disparo del watchdog global durante la espera y el avance del reloj a 600 002 ms.
                    reloj = 600_002;
                    prep.guardia.cerrar('tiempo_agotado');
                    confirmar2();
                }
                const res = await ejec;
                expect(nInsert).toBe(2);
                expect(spyEval).not.toHaveBeenCalled();
                expect(bd.ofertas.map(o => o.id)).toEqual([100, 101]);
                expect(bd.locksActivos.size).toBe(0);
                expect(proyectarDiagnostico(servicioTanda.obtenerProgresoTandaAcotada())).toEqual(proyectarDiagnostico(res));
                return res;
            };

            const resBd = await correrCruceAlta('bd_primero');
            const resTimer = await correrCruceAlta('timer_primero');
            expect(proyectarDiagnostico(resTimer)).toEqual(proyectarDiagnostico(resBd));
            expect(resTimer.estado).toBe('cortada');
            expect(resTimer.error).toBeNull();
            expect(resTimer.limites.motivoCorte).toBe('tiempo_agotado');
            expect(resTimer.limites.motivoCierre).toBe('tiempo_agotado');
            expect(resTimer.guardado).toMatchObject({
                insertadas: 2, duplicadasOmitidas: 0, omitidasPorDetencion: 1,
                erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100, 101],
            });
            expect(resTimer.evaluacion).toMatchObject({
                total: 2, procesadas: 0, evaluadas: 0,
                no_procesadas_por_corte: 2, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 0,
            });
            expect(resTimer.evaluacion.detalle.every(d => d.codigo_error === 'CORTADA_POR_TOPE')).toBe(true);
        }

        // Caso 7 (cruce de ambos plazos — duplicado confirmado y también sólo reloj vencido sin watchdog): mismo cierre global en ambos órdenes.
        {
            const correrCruceDuplicado = async (orden) => {
                bd.reset();
                servicioTanda._resetearEstado();
                jest.restoreAllMocks();
                jest.spyOn(console, 'warn').mockImplementation(() => {});
                bd.ofertas.push({
                    id: 90, titulo: 'Histórica Cruce', url: urlComputrabajoDeId('w4ord-2'),
                    plataforma: 'computrabajo', identidad_canonica: identidadComputrabajoDeId('w4ord-2'), estado_evaluacion: 'rechazada',
                });
                const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
                let reloj = 0;
                let nInsert = 0;
                let confirmar2;
                const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
                jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                    nInsert += 1;
                    if (nInsert === 1) {
                        const r1 = await crearOrig(oferta, opciones);
                        reloj = 584_999;
                        return r1;
                    }
                    const r2 = await crearOrig(oferta);
                    if (orden === 'bd_primero') {
                        reloj = 600_002;
                        return r2;
                    }
                    return new Promise(resolve => { confirmar2 = () => { reloj = 600_002; resolve(r2); }; });
                });
                jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                    if (esUrlComputrabajo(url)) {
                        if (esUrlListadoComputrabajo(url)) reloj = 584_990;
                        return responderComputrabajo(url, ofertasTres);
                    }
                    throw new Error('No debe llamar a DeepSeek');
                });
                const prep = await servicioTanda.prepararTandaAcotada(
                    { termino: 'desarrollador junior' },
                    { ahoraMs: () => reloj, ...(orden === 'timer_primero' ? { timeoutEscrituraMs: 25 } : {}) }
                );
                const ejec = servicioTanda.ejecutarTandaAcotada(prep);
                if (orden === 'timer_primero') {
                    for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                        await new Promise(r => setTimeout(r, 15));
                    }
                    expect(bd.locksActivos.size).toBe(2);
                    // Sin disparar watchdog explícito: basta con que el reloj global ya haya superado 600 s al resolver.
                    confirmar2();
                }
                const res = await ejec;
                expect(nInsert).toBe(2);
                expect(spyEval).not.toHaveBeenCalled();
                expect(bd.ofertas.map(o => o.id)).toEqual([90, 100]);
                expect(bd.locksActivos.size).toBe(0);
                return res;
            };

            const resBd = await correrCruceDuplicado('bd_primero');
            const resTimer = await correrCruceDuplicado('timer_primero');
            expect(proyectarDiagnostico(resTimer)).toEqual(proyectarDiagnostico(resBd));
            expect(resTimer.estado).toBe('cortada');
            expect(resTimer.limites.motivoCorte).toBe('tiempo_agotado');
            expect(resTimer.limites.motivoCierre).toBe('tiempo_agotado');
            expect(resTimer.guardado).toMatchObject({
                insertadas: 1, duplicadasOmitidas: 1, omitidasPorDetencion: 1,
                erroresGuardado: 0, pendientesConciliar: [], idsInsertados: [100],
            });
            expect(resTimer.evaluacion).toMatchObject({
                total: 1, no_procesadas_por_corte: 1, no_procesadas_por_error: 0,
            });
        }

        // Caso 8 (cruce de ambos plazos — abandono pre-INSERT y fallo post-INSERT en BD): mismo cierre global en ambos órdenes.
        {
            const correrCruceRechazo = async (orden, antesDeInsert) => {
                bd.reset();
                servicioTanda._resetearEstado();
                jest.restoreAllMocks();
                jest.spyOn(console, 'warn').mockImplementation(() => {});
                const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
                let reloj = 0;
                let nInsert = 0;
                let rechazar2;
                const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
                jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                    nInsert += 1;
                    if (nInsert === 1) {
                        const r1 = await crearOrig(oferta, opciones);
                        reloj = 584_999;
                        return r1;
                    }
                    const err = Object.assign(
                        new Error(antesDeInsert ? 'Timeout individual antes del INSERT' : 'canceling statement due to statement timeout'),
                        antesDeInsert
                            ? { codigo: 'TIMEOUT_ESCRITURA_INDIVIDUAL', esLimiteGlobal: false, antesDeInsert: true }
                            : { code: '57014' }
                    );
                    if (orden === 'bd_primero') {
                        reloj = 600_002;
                        throw err;
                    }
                    return new Promise((_res, rej) => { rechazar2 = () => { reloj = 600_002; rej(err); }; });
                });
                jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                    if (esUrlComputrabajo(url)) {
                        if (esUrlListadoComputrabajo(url)) reloj = 584_990;
                        return responderComputrabajo(url, ofertasTres);
                    }
                    throw new Error('No debe llamar a DeepSeek');
                });
                const prep = await servicioTanda.prepararTandaAcotada(
                    { termino: 'desarrollador junior' },
                    { ahoraMs: () => reloj, ...(orden === 'timer_primero' ? { timeoutEscrituraMs: 25 } : {}) }
                );
                const ejec = servicioTanda.ejecutarTandaAcotada(prep);
                if (orden === 'timer_primero') {
                    for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                        await new Promise(r => setTimeout(r, 15));
                    }
                    expect(bd.locksActivos.size).toBe(2);
                    rechazar2();
                }
                const res = await ejec;
                expect(nInsert).toBe(2);
                expect(spyEval).not.toHaveBeenCalled();
                expect(bd.ofertas.map(o => o.id)).toEqual([100]);
                expect(bd.locksActivos.size).toBe(0);
                return res;
            };

            const preBd = await correrCruceRechazo('bd_primero', true);
            const preTimer = await correrCruceRechazo('timer_primero', true);
            expect(proyectarDiagnostico(preTimer)).toEqual(proyectarDiagnostico(preBd));
            expect(preTimer.estado).toBe('cortada');
            expect(preTimer.guardado).toMatchObject({ insertadas: 1, omitidasPorDetencion: 2, erroresGuardado: 0, pendientesConciliar: [] });
            expect(preTimer.evaluacion).toMatchObject({ total: 1, no_procesadas_por_corte: 1, no_procesadas_por_error: 0 });

            const postBd = await correrCruceRechazo('bd_primero', false);
            const postTimer = await correrCruceRechazo('timer_primero', false);
            expect(proyectarDiagnostico(postTimer)).toEqual(proyectarDiagnostico(postBd));
            expect(postTimer.estado).toBe('cortada');
            expect(postTimer.guardado).toMatchObject({ insertadas: 1, omitidasPorDetencion: 1, erroresGuardado: 1 });
            expect(postTimer.guardado.pendientesConciliar[0].motivo).toBe('escritura_incierta_tiempo_agotado');
            expect(postTimer.evaluacion).toMatchObject({ total: 1, no_procesadas_por_corte: 1, no_procesadas_por_error: 0 });
        }

        // Caso 9 (margen global disponible al confirmar en 599 995 ms): preserva timeout_escritura en ambos órdenes.
        {
            const correrConMargen = async (orden) => {
                bd.reset();
                servicioTanda._resetearEstado();
                jest.restoreAllMocks();
                jest.spyOn(console, 'warn').mockImplementation(() => {});
                const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
                let reloj = 0;
                let nInsert = 0;
                let confirmar2;
                const crearOrig = modeloOferta.crearOfertaSoloNueva.bind(modeloOferta);
                jest.spyOn(modeloOferta, 'crearOfertaSoloNueva').mockImplementation(async (oferta, opciones) => {
                    nInsert += 1;
                    if (nInsert === 1) {
                        const r1 = await crearOrig(oferta, opciones);
                        reloj = 584_990; // 1.ª escritura toma 10 ms (584 980 → 584 990); quedan 15 010 ms globales.
                        return r1;
                    }
                    const r2 = await crearOrig(oferta);
                    if (orden === 'bd_primero') {
                        reloj = 599_995; // Venció el individual (+5 ms), todavía quedan 5 ms globales.
                        return r2;
                    }
                    return new Promise(resolve => { confirmar2 = () => { reloj = 599_995; resolve(r2); }; });
                });
                jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
                    if (esUrlComputrabajo(url)) {
                        if (esUrlListadoComputrabajo(url)) reloj = 584_980;
                        return responderComputrabajo(url, ofertasTres);
                    }
                    throw new Error('No debe llamar a DeepSeek');
                });
                const prep = await servicioTanda.prepararTandaAcotada(
                    { termino: 'desarrollador junior' },
                    { ahoraMs: () => reloj, ...(orden === 'timer_primero' ? { timeoutEscrituraMs: 25 } : {}) }
                );
                const ejec = servicioTanda.ejecutarTandaAcotada(prep);
                if (orden === 'timer_primero') {
                    for (let i = 0; i < 40 && servicioTanda.obtenerProgresoTandaAcotada().estado !== 'esperando_confirmacion_guardado'; i++) {
                        await new Promise(r => setTimeout(r, 15));
                    }
                    expect(bd.locksActivos.size).toBe(2);
                    confirmar2();
                }
                const res = await ejec;
                expect(nInsert).toBe(2);
                expect(spyEval).not.toHaveBeenCalled();
                expect(bd.locksActivos.size).toBe(0);
                return res;
            };

            const resBd = await correrConMargen('bd_primero');
            const resTimer = await correrConMargen('timer_primero');
            expect(proyectarDiagnostico(resTimer)).toEqual(proyectarDiagnostico(resBd));
            expect(resTimer.estado).toBe('error');
            expect(resTimer.limites.motivoCorte).toBeNull();
            expect(resTimer.limites.motivoCierre).toBe('timeout_escritura');
            expect(resTimer.evaluacion).toMatchObject({
                total: 2, no_procesadas_por_corte: 0, no_procesadas_por_error: 2,
            });
        }
    });

    test('W5: expone reserva viva en vuelo, separa idsEvaluados de idsProcesados, exige lote persistido y preserva parciales ante fallo de UPDATE', async () => {
        // Subcaso 1 + 2: progreso vivo durante 1.ª solicitud en vuelo (solicitudesHttpUsadas === 1 + ofertaId + loteId) y 429 con idsEvaluados === [].
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        let progresoEnVuelo = null;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [
                    { id: 'w5-1', title: 'Dev TypeScript Junior 1', snippet: 'TypeScript remoto.', company: 'A', link: 'https://example.invalid/w5-1', location: 'Remote', type: 'Remoto' },
                    { id: 'w5-2', title: 'Dev Angular Junior 2', snippet: 'Angular remoto.', company: 'B', link: 'https://example.invalid/w5-2', location: 'Remote', type: 'Remoto' },
                ]);
            }
            progresoEnVuelo = servicioTanda.obtenerProgresoTandaAcotada();
            return { ok: false, status: 429, headers: { get: () => '0' } };
        });

        const preparada1 = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen429 = await servicioTanda.ejecutarTandaAcotada(preparada1);

        expect(progresoEnVuelo.limites.solicitudesHttpUsadas).toBe(1);
        expect(progresoEnVuelo.limites.costoReservadoNanoUsd).toBeGreaterThan(0);
        expect(progresoEnVuelo.limites.intentosHttp[0]).toMatchObject({ intento: 1, ofertaId: 100 });
        expect(progresoEnVuelo.evaluacion.loteId).toBe(1);
        expect(resumen429.evaluacion).toMatchObject({
            loteId: 1,
            procesadas: 1,
            evaluadas: 0,
            idsProcesados: [100],
            idsEvaluados: [],
            errores_tecnicos: 1,
            no_procesadas_por_corte: 1,
        });
        expect(resumen429.evaluacion.detalle.find(i => i.id === 100)).toMatchObject({ cantidad_intentos_http: 1, intentos_http: [1] });
        expect(resumen429.evaluacion.detalle.find(i => i.id === 101)).toMatchObject({ cantidad_intentos_http: 0, intentos_http: [] });

        // Subcaso 3: fallo al crear lote en evaluacion_lotes corta antes de llamar a DeepSeek.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        const modeloLote = require('../../src/modelos/evaluacion-lote');
        jest.spyOn(modeloLote, 'crearLote').mockRejectedValueOnce(new Error('Fallo SQL creando lote'));
        let enviosSinLote = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{ id: 'w5-lote', title: 'Dev TypeScript Junior', snippet: 'TypeScript remoto.', company: 'A', link: 'https://example.invalid/w5-lote', location: 'Remote', type: 'Remoto' }]);
            }
            enviosSinLote += 1;
            throw new Error('No debe llamar a DeepSeek si falló crearLote');
        });

        const preparadaSinLote = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        await expect(servicioTanda.ejecutarTandaAcotada(preparadaSinLote)).rejects.toThrow(/lote/i);
        expect(enviosSinLote).toBe(0);
        const estadoSinLote = servicioTanda.obtenerProgresoTandaAcotada();
        expect(estadoSinLote.estado).toBe('error');
        expect(estadoSinLote.limites.motivoCierre).toBe('error_registro_lote');
        expect(estadoSinLote.evaluacion).toMatchObject({
            loteId: null,
            total: 1,
            procesadas: 0,
            evaluadas: 0,
            no_procesadas_por_error: 1,
        });

        // Subcaso 4: si falla el 2.º UPDATE de evaluación, el resumen conserva la 1.ª aprobación y el detalle completo.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        const modeloOferta = require('../../src/modelos/oferta');
        const actualizarOriginal = modeloOferta.actualizarEvaluacion.bind(modeloOferta);
        let nActualizaciones = 0;
        jest.spyOn(modeloOferta, 'actualizarEvaluacion').mockImplementation(async (...args) => {
            nActualizaciones += 1;
            if (nActualizaciones === 2) throw new Error('Fallo SQL en 2do UPDATE');
            return actualizarOriginal(...args);
        });
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [
                    { id: 'w5-upd-1', title: 'Dev TypeScript Junior 1', snippet: 'TypeScript remoto.', company: 'A', link: 'https://example.invalid/w5-upd-1', location: 'Remote', type: 'Remoto' },
                    { id: 'w5-upd-2', title: 'Dev Angular Junior 2', snippet: 'Angular remoto.', company: 'B', link: 'https://example.invalid/w5-upd-2', location: 'Remote', type: 'Remoto' },
                ]);
            }
            return respuestaDeepSeekValida({
                m: true, p: 89, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const preparadaUpd = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        await expect(servicioTanda.ejecutarTandaAcotada(preparadaUpd)).rejects.toThrow(/2do UPDATE/i);
        const estadoParcial = servicioTanda.obtenerProgresoTandaAcotada();
        expect(estadoParcial.estado).toBe('error');
        expect(estadoParcial.evaluacion).toMatchObject({
            loteId: 1,
            total: 2,
            procesadas: 1,
            evaluadas: 1,
            aprobadas: 1,
            no_procesadas_por_corte: 0,
            no_procesadas_por_cancelacion: 0,
            no_procesadas_por_error: 1,
            idsProcesados: [100],
            idsEvaluados: [100],
        });
        expect(estadoParcial.evaluacion.procesadas
            + estadoParcial.evaluacion.no_procesadas_por_corte
            + estadoParcial.evaluacion.no_procesadas_por_cancelacion
            + estadoParcial.evaluacion.no_procesadas_por_error).toBe(estadoParcial.guardado.insertadas);
        expect(estadoParcial.evaluacion.detalle).toHaveLength(2);
        expect(estadoParcial.evaluacion.detalle[0]).toMatchObject({ id: 100, estado: 'aprobada', cantidad_intentos_http: 1 });
        expect(estadoParcial.evaluacion.detalle[1]).toMatchObject({ id: 101, estado: 'pendiente', cantidad_intentos_http: 1 });
    });

    test.each([
        ['respuesta', false, 600_000], ['guardado', false, 600_000],
        ['guardado', true, 599_999], ['guardado', true, 600_000],
    ])('Conciliación con %s en curso, cancelación=%s y reloj a %i ms', async (fase, cancelar, finMs) => {
        let relojMs = 0;
        const llegada = Promise.withResolvers();
        const liberar = Promise.withResolvers();
        const modeloOferta = require('../../src/modelos/oferta');
        const actualizarOriginal = modeloOferta.actualizarEvaluacion;
        const actualizacion = jest.spyOn(modeloOferta, 'actualizarEvaluacion').mockImplementation(async (...args) => {
            if (fase === 'guardado') {
                llegada.resolve();
                await liberar.promise;
            }
            return actualizarOriginal(...args);
        });
        const cache = jest.spyOn(require('../../src/modelos/evaluacion-cache'), 'guardarCache');
        const modeloLote = require('../../src/modelos/evaluacion-lote');
        const progresoLote = jest.spyOn(modeloLote, 'actualizarProgreso');
        const cierreLote = jest.spyOn(modeloLote, 'finalizarLote');
        const fetch = jest.spyOn(global, 'fetch').mockImplementation(async url => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, [1, 2].map(n => ({
                id: `vencimiento-${n}`, title: `Dev TypeScript Junior ${n}`, snippet: `Trabajo remoto junior con TypeScript ${n}.`,
                company: 'Acme', location: 'Remote', type: 'Remoto',
            })));
            relojMs = 599_999;
            if (fase === 'respuesta') {
                llegada.resolve();
                await liberar.promise;
            }
            return respuestaDeepSeekValida({ m: true, p: 85, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'] });
        });
        const preparada = await servicioTanda.prepararTandaAcotada({}, { ahoraMs: () => relojMs });
        const ejecucion = servicioTanda.ejecutarTandaAcotada(preparada);
        try {
            await Promise.race([llegada.promise, ejecucion.then(() => { throw new Error('Cerró antes de alcanzar la fase simulada'); })]);
            if (cancelar) {
                const cancelada = await request(app).post('/api/evaluacion/cancelar');
                expect(cancelada.status).toBe(200);
                expect(cancelada.body).toEqual({ exito: true, activa: true, mensaje: 'Se solicitó la cancelación de la evaluación activa en curso.' });
            }
            relojMs = finMs;
            const antes = await request(app).get('/api/automatizacion/tanda-acotada');
            expect(antes.status).toBe(200);
            expect(antes.body.datos).toMatchObject({ activo: true, estado: fase === 'guardado' && finMs === 600_000 ? 'esperando_confirmacion_guardado' : 'en_curso' });
            const nuevo = await request(app).post('/api/automatizacion/tanda-acotada').send({});
            expect(nuevo.status).toBe(409);
            expect(bd.locksActivos.size).toBe(2);
        } finally {
            liberar.resolve();
            await ejecucion;
        }
        const conciliado = await request(app).get('/api/automatizacion/tanda-acotada');
        expect(conciliado.status).toBe(200);
        const vencida = finMs === 600_000;
        expect(conciliado.body.datos).toMatchObject({ activo: false, estado: cancelar ? 'cancelada' : 'cortada',
            limites: { motivoCierre: cancelar ? 'cancelada' : 'tiempo_agotado', motivoCorte: cancelar ? null : 'tiempo_agotado', solicitudesHttpUsadas: 1 },
            evaluacion: {
                cierreLoteConfirmado: !vencida, idsProcesados: fase === 'guardado' ? [100] : [], rechazadas: 0,
                no_procesadas_por_corte: cancelar ? 0 : fase === 'guardado' ? 1 : 2,
                no_procesadas_por_cancelacion: cancelar ? 1 : 0,
            },
            error: vencida ? expect.stringMatching(/no se confirm[oó] el cierre persistente/i) : null,
        });
        expect(actualizacion).toHaveBeenCalledTimes(fase === 'guardado' ? 1 : 0);
        expect(fetch).toHaveBeenCalledTimes(4); // Listado, dos detalles y un intento de IA.
        if (vencida) expect(cache).not.toHaveBeenCalled();
        expect(progresoLote).toHaveBeenCalledTimes(vencida ? 0 : 1);
        expect(cierreLote).toHaveBeenCalledTimes(vencida ? 0 : 1);
        expect(bd.locksActivos.size).toBe(0);
    });

    test.each([
        ['fila', false], ['sin filas', false], ['excepción', false],
        ['fila', true], ['sin filas', true], ['excepción', true],
    ])('Cierre del lote con %s, cruza el plazo=%s', async (resultado, cruzaPlazo) => {
        let relojMs = 0;
        const cierre = jest.spyOn(require('../../src/modelos/evaluacion-lote'), 'finalizarLote').mockImplementation(async () => {
            if (cruzaPlazo) relojMs = 600_000;
            if (resultado === 'excepción') throw new Error('Escritura de cierre fallida');
            return resultado === 'fila' ? { id: 1, estado: 'completado' } : null;
        });
        const fetch = jest.spyOn(global, 'fetch').mockImplementation(async url => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, [{
                id: 'cierre-lote', title: 'Dev TypeScript Junior', snippet: 'Trabajo remoto junior con TypeScript.',
                company: 'Acme', location: 'Remote', type: 'Remoto',
            }]);
            return respuestaDeepSeekValida({ m: true, p: 85, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'] });
        });
        const preparada = await servicioTanda.prepararTandaAcotada({}, { ahoraMs: () => relojMs });
        const ejecucion = servicioTanda.ejecutarTandaAcotada(preparada);
        if (resultado === 'excepción') await expect(ejecucion).rejects.toThrow('Escritura de cierre fallida');
        else await ejecucion;
        const respuesta = await request(app).get('/api/automatizacion/tanda-acotada');
        expect(respuesta.status).toBe(200);
        expect(respuesta.body.datos).toMatchObject({
            activo: false,
            estado: resultado === 'excepción' ? 'error' : cruzaPlazo ? 'cortada' : resultado === 'sin filas' ? 'parcial' : 'completada',
            evaluacion: { cierreLoteConfirmado: resultado === 'fila', idsProcesados: [100], aprobadas: 1, rechazadas: 0 },
            error: resultado === 'fila' ? null : expect.stringMatching(/no se confirm[oó] el cierre persistente/i),
        });
        if (resultado === 'excepción') expect(respuesta.body.datos.error).toContain('Escritura de cierre fallida');
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(cierre).toHaveBeenCalledTimes(resultado === 'excepción' && !cruzaPlazo ? 2 : 1);
        expect(bd.locksActivos.size).toBe(0);
    });

    test('S2f: el vencimiento de 10 minutos aborta una solicitud en vuelo sin marcarla rechazada', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        let relojMs = 0;
        const guardia = guardiaMod.crearGuardiaTandaAcotada({
            modelo: 'deepseek-flash',
            maxTokens: 8192,
            limites: { ...guardiaMod.LIMITES_TANDA_ACOTADA, maxDuracionMs: 5000 },
            ahoraMs: () => relojMs,
        });
        try {
            jest.spyOn(global, 'fetch').mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(Object.assign(new Error('Abortado por plazo'), { name: 'AbortError' })));
            }));
            const promesa = expect(consultarDeepSeek('sys', 'user', 'deepseek-flash', { guardiaIa: guardia })).rejects.toMatchObject({
                codigo: 'LIMITE_TIEMPO',
            });
            relojMs = 5000;
            await jest.advanceTimersByTimeAsync(5000);
            await promesa;
            expect(guardia.resumen().solicitudesHttpUsadas).toBe(1);
            expect(guardia.resumen().motivoCorte).toBe('tiempo_agotado');
        } finally {
            guardia.cerrar('fin_test');
            jest.useRealTimers();
        }
    });

    test('S3-cron: un disparo concurrente de cron no ejecuta ciclo ni suma llamadas mientras corre la tanda', async () => {
        const cron = require('node-cron');
        const servicioAuto = require('../../src/servicios/servicio-automatizacion');
        servicioAuto._resetearEstado();
        await servicioAuto.programarCron({ expresionCron: '0 20 * * 2' }).catch(() => {});
        const guardia = guardiaMod.crearGuardiaTandaAcotada({ modelo: 'deepseek-flash', maxTokens: 4096 });
        guardiaMod.registrarGuardiaActiva(guardia);
        try {
            await expect(servicioAuto.prepararCiclo({})).rejects.toMatchObject({ statusCode: 409 });
            expect(cron.validate).toHaveBeenCalled();
        } finally {
            guardia.cerrar('fin_test');
            guardiaMod.liberarGuardiaActiva(guardia);
            servicioAuto._resetearEstado();
        }
    });

    test('S2-failclosed: si el modelo no tiene tarifa verificable o faltan preferencias, no habilita la corrida', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch');
        bd.setPreferencias(null);
        await expect(servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' })).rejects.toThrow(/preferencias|perfil|límite/i);

        bd.setPreferencias({
            id: 1, terminos_busqueda: ['desarrollador junior'], modelo_ia_evaluacion: 'modelo-desconocido-sin-tarifa',
        });
        await expect(servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' })).rejects.toThrow(/tarifa|modelo|límite/i);

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(bd.locksActivos.size).toBe(0);
    });

    test('S3: mientras corre una tanda, bloquea segunda tanda, scraping individual, ciclo global, evaluación e importación de CV (HTTP 409)', async () => {
        let soltarExtraccion;
        const pausaExtraccion = new Promise(resolve => { soltarExtraccion = resolve; });

        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                if (esUrlListadoComputrabajo(url)) await pausaExtraccion;
                return responderComputrabajo(url, []);
            }
            throw new Error(`No esperado: ${url}`);
        });

        try {
            const inicio = await request(app).post('/api/automatizacion/tanda-acotada').send({ termino: 'desarrollador junior' });
            expect(inicio.status).toBe(202);
            expect(inicio.body.exito).toBe(true);
            expect(inicio.body.datos.tandaId).toBeTruthy();

            // Segunda tanda acotada -> 409
            const segunda = await request(app).post('/api/automatizacion/tanda-acotada').send({ termino: 'desarrollador junior' });
            expect(segunda.status).toBe(409);

            // Scraping individual concurrente en fuente activa -> 409
            const scraping = await request(app).post('/api/scraping/computrabajo').send({});
            expect(scraping.status).toBe(409);

            // Ciclo global concurrente -> 409
            const ciclo = await request(app).post('/api/automatizacion/ejecutar').send({});
            expect(ciclo.status).toBe(409);

            // Evaluación manual concurrente -> 409
            const evalManual = await request(app).post('/api/evaluacion/ejecutar').send({});
            expect(evalManual.status).toBe(409);

            // Importación de CV concurrente -> 409
            const cv = await request(app)
                .post('/api/preferencias/importar-cv/analizar')
                .attach('cv', Buffer.from('# CV sintético'), { filename: 'cv.md', contentType: 'text/markdown' });
            expect(cv.status).toBe(409);
        } finally {
            soltarExtraccion();
        }
        await new Promise(resolve => setTimeout(resolve, 40));

        const estadoFinal = await request(app).get('/api/automatizacion/tanda-acotada');
        expect(estadoFinal.status).toBe(200);
        expect(estadoFinal.body.exito).toBe(true);
        expect(estadoFinal.body.datos.activo).toBe(false);
        expect(estadoFinal.body.datos.limites.motivoCierre).toBe('sin_ofertas_nuevas');
        expect(bd.locksActivos.size).toBe(0);
    });

    test('Computrabajo acotado rechaza término inutilizable (###) con HTTP 400 sin llamadas externas', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch');
        const res = await request(app).post('/api/automatizacion/tanda-acotada').send({ termino: '###' });
        expect(res.status).toBe(400);
        expect(res.body.exito).toBe(false);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(bd.locksActivos.size).toBe(0);
    });

    test('Computrabajo acotado: extrae de computrabajo.com.ar (Argentina, sin Apify ni JOOBLE_API_KEY) y Jooble queda deshabilitado', async () => {
        const htmlListado = `
            <html><body>
                <article class="box_offer">
                    <h2><a class="js-o-link" href="/ofertas-de-trabajo/oferta-de-trabajo-de-programador-junior-00000000000000000000000000000001">Programador Junior</a></h2>
                    <p class="fs16 fc_base mt5">Empresa AR <span class="mr10">Buenos Aires</span></p>
                    <p class="fs13 fc_aux mt15">Hace 1 día</p>
                </article>
            </body></html>
        `;
        const htmlDetalle = `
            <html><body>
                <p class="mbB">Buscamos programador junior con TypeScript, Node.js y Angular en Argentina.</p>
                <div class="mbB"><span class="tag base mb10">Remoto</span></div>
            </body></html>
        `;
        const urlsConsultadas = [];
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            const u = String(url);
            urlsConsultadas.push(u);
            if (u.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
                return { ok: true, status: 200, text: async () => htmlListado };
            }
            if (u.startsWith('https://ar.computrabajo.com/ofertas-de-trabajo/')) {
                return { ok: true, status: 200, text: async () => htmlDetalle };
            }
            if (u === 'https://api.deepseek.com/v1/chat/completions') {
                return respuestaDeepSeekValida({
                    m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                });
            }
            throw new Error(`URL no esperada: ${u}`);
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(resumen.extraccion).toMatchObject({
            fuente: 'computrabajo',
            consulta: 'programador',
            ubicacion: 'Argentina',
            elegibles: 1,
        });
        expect(resumen.pasos[0].nombre).toBe('computrabajo');
        expect(urlsConsultadas.some(u => u.includes('jooble.org'))).toBe(false);
        expect(urlsConsultadas[0]).toBe('https://www.computrabajo.com.ar/trabajo-de-programador');
        expect(resumen.guardado.insertadas).toBe(1);
        expect(resumen.evaluacion.aprobadas).toBe(1);
        expect(resumen.limites).toMatchObject({
            maxTerminosComputrabajo: 1,
            maxPaginasComputrabajo: 1,
            maxPeticionesComputrabajo: 11,
            maxDetallesComputrabajo: 10,
            maxOfertasNuevas: 5,
            maxSolicitudesHttpIa: 5,
            maxPresupuestoUsd: 0.25,
        });
    });

    test('Computrabajo acotado: si el primer término guardado no es utilizable en Computrabajo, elige el siguiente válido sin mutar preferencias', async () => {
        bd.setPreferencias({
            id: 1,
            terminos_busqueda: ['###', 'programador'],
            stack_tecnologico: ['TypeScript', 'Node.js', 'Angular'],
            nivel_experiencia: 'junior',
            perfil_profesional: 'Desarrollador web junior con TypeScript, Node.js y Angular.',
            zonas_preferidas: [],
            reglas_exclusion: ['Java'],
            modelo_ia_evaluacion: 'deepseek-flash',
        });
        const preparada = await servicioTanda.prepararTandaAcotada({});
        try {
            expect(preparada.terminoUnico).toBe('programador');
        } finally {
            preparada.guardia.cerrar('test_cleanup');
            jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, text: async () => '<html></html>' }));
            await servicioTanda.ejecutarTandaAcotada(preparada);
        }
    });

    test('Computrabajo acotado: falla cerrado en verificarLimitesEfectivos, acota 20 tarjetas a 11 peticiones y cierra en error ante HTTP 500 del listado', async () => {
        const { verificarLimitesEfectivos, LIMITES_TANDA_ACOTADA } = require('../../src/utils/guardia-tanda-acotada');
        expect(() => verificarLimitesEfectivos({
            modelo: 'deepseek-flash',
            maxTokens: 4096,
            computrabajoActiva: false,
            deepseekConfigurada: true,
            limites: LIMITES_TANDA_ACOTADA,
        })).toThrow(/Computrabajo no está habilitado/);
        expect(() => verificarLimitesEfectivos({
            modelo: 'deepseek-flash',
            maxTokens: 4096,
            computrabajoActiva: true,
            deepseekConfigurada: true,
            limites: { ...LIMITES_TANDA_ACOTADA, maxPeticionesComputrabajo: undefined },
        })).toThrow(/límites efectivos/);

        // Listado con 20 tarjetas: 11 peticiones (1 listado + 10 detalles) y hasta 5 altas.
        const veinteOfertas = Array.from({ length: 20 }, (_, i) => ({
            id: `c20-${i + 1}`,
            title: `Desarrollador TypeScript Junior ${i + 1}`,
            snippet: 'Buscamos perfil junior TypeScript y Node.js en Argentina.',
            company: `Empresa ${i + 1}`,
            location: 'Buenos Aires',
            type: 'Remoto',
        }));
        const urls20 = [];
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            const u = String(url);
            if (esUrlComputrabajo(u)) {
                urls20.push(u);
                return responderComputrabajo(u, veinteOfertas);
            }
            return respuestaDeepSeekValida({
                m: true, p: 85, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });
        const prep20 = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const res20 = await servicioTanda.ejecutarTandaAcotada(prep20);
        expect(urls20).toHaveLength(11);
        expect(res20.extraccion.peticiones).toBe(11);
        expect(res20.extraccion.elegibles).toBe(10);
        expect(res20.guardado.insertadas).toBe(5);
        expect(res20.guardado.omitidasPorTope).toBe(5);
        expect(res20.limites.solicitudesHttpUsadas).toBe(5);

        // Fallo HTTP 500 en listado de Computrabajo: cierra con error_extraccion y 0 llamadas a DeepSeek.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return { ok: false, status: 500, body: { cancel: async () => {} } };
            }
            throw new Error('No debe llamar a DeepSeek ante error de extracción');
        });
        const prep500 = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const res500 = await servicioTanda.ejecutarTandaAcotada(prep500);
        expect(res500.estado).toBe('error');
        expect(res500.limites.motivoCierre).toBe('error_extraccion');
        expect(res500.guardado.insertadas).toBe(0);
        expect(spyEval).not.toHaveBeenCalled();
    });

    test('Computrabajo y DeepSeek: con redirecciones y reintentos no se envía la solicitud 17 ni se siguen hosts ajenos', async () => {
        // Caso 1: el listado redirige una vez, dos detalles redirigen y DeepSeek responde 503 antes de aprobar.
        const veinteOfertas = Array.from({ length: 20 }, (_, i) => ({
            id: `r20-${i + 1}`,
            title: `Desarrollador TypeScript Junior R${i + 1}`,
            snippet: `Trabajo remoto junior con TypeScript ${i + 1}.`,
            company: `Empresa ${i + 1}`,
            location: 'Remote',
            type: 'Remoto',
        }));
        const llamadasComputrabajo = [];
        let intentosIa = 0;
        const urlDetalleRedir1 = urlComputrabajoDeId('r20-1');
        const urlDetalleRedir2 = urlComputrabajoDeId('r20-2');
        const fetchTotal = jest.spyOn(global, 'fetch').mockImplementation(async (url, init = {}) => {
            const u = String(url);
            if (esUrlComputrabajo(u) || u === 'https://ar.computrabajo.com/trabajo-de-programador') {
                expect(init.redirect).toBe('manual');
                llamadasComputrabajo.push(u);
                if (u === 'https://www.computrabajo.com.ar/trabajo-de-programador') {
                    return {
                        ok: false,
                        status: 301,
                        headers: { get: (h) => h.toLowerCase() === 'location' ? 'https://ar.computrabajo.com/trabajo-de-programador' : null },
                        body: { cancel: async () => {} },
                    };
                }
                if (u === 'https://ar.computrabajo.com/trabajo-de-programador') {
                    return responderComputrabajo('https://www.computrabajo.com.ar/trabajo-de-programador', veinteOfertas);
                }
                if (u === urlDetalleRedir1 || u === urlDetalleRedir2) {
                    const destino = `${u}?canon=1`;
                    return {
                        ok: false,
                        status: 302,
                        headers: { get: (h) => h.toLowerCase() === 'location' ? destino : null },
                        body: { cancel: async () => {} },
                    };
                }
                if (u.includes('?canon=1')) {
                    return responderComputrabajo(u.replace('?canon=1', ''), veinteOfertas);
                }
                return responderComputrabajo(u, veinteOfertas);
            }
            expect(u).toBe('https://api.deepseek.com/v1/chat/completions');
            expect(init.redirect).toBe('manual');
            intentosIa++;
            if (intentosIa <= 4) return { ok: false, status: 503, headers: { get: () => '0' } };
            return respuestaDeepSeekValida({
                m: true, p: 86, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const prepRedir = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const resRedir = await servicioTanda.ejecutarTandaAcotada(prepRedir);
        expect(fetchTotal).toHaveBeenCalledTimes(16);
        expect(llamadasComputrabajo).toHaveLength(11);
        expect(resRedir.extraccion.peticiones).toBe(11);
        expect(resRedir.extraccion.elegibles).toBe(7);
        expect(llamadasComputrabajo[0]).toBe('https://www.computrabajo.com.ar/trabajo-de-programador');
        expect(llamadasComputrabajo[1]).toBe('https://ar.computrabajo.com/trabajo-de-programador');
        expect(llamadasComputrabajo).toEqual(expect.arrayContaining([
            `${urlDetalleRedir1}?canon=1`, `${urlDetalleRedir2}?canon=1`,
        ]));
        expect(resRedir.guardado.insertadas).toBe(5);
        expect(intentosIa).toBe(5);
        expect(resRedir.limites.solicitudesHttpUsadas).toBe(5);
        expect(resRedir.limites.motivoCorte).toBe('limite_solicitudes_ia');
        expect(resRedir.evaluacion.aprobadas).toBe(1);
        expect(resRedir.evaluacion.rechazadas).toBe(0);

        // Caso 2: redirección del listado hacia un host ajeno se bloquea sin seguirla y cierra en error_extraccion con 0 IA.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
        const llamadasHostAjeno = [];
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init = {}) => {
            const u = String(url);
            llamadasHostAjeno.push(u);
            if (u.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
                expect(init.redirect).toBe('manual');
                return {
                    ok: false,
                    status: 302,
                    headers: { get: (h) => h.toLowerCase() === 'location' ? 'https://externo.invalid/trampa' : null },
                    body: { cancel: async () => {} },
                };
            }
            throw new Error(`No debe seguir redirección a host ajeno: ${u}`);
        });
        const prepAjeno = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const resAjeno = await servicioTanda.ejecutarTandaAcotada(prepAjeno);
        expect(llamadasHostAjeno).toEqual(['https://www.computrabajo.com.ar/trabajo-de-programador']);
        expect(resAjeno.estado).toBe('error');
        expect(resAjeno.limites.motivoCierre).toBe('error_extraccion');
        expect(resAjeno.extraccion.peticiones).toBe(1);
        expect(spyEval).not.toHaveBeenCalled();
    });

    test.each([401, 403, 429])('Work P1: corte de proveedor HTTP %i en detalle #1 con concurrencia frena lote #2 (#6), concilia en curso y cierra sin guardado ni IA', async (codigoCorte) => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const diezOfertas = Array.from({ length: 10 }, (_, i) => ({
            id: `w-corte-${codigoCorte}-${i + 1}`,
            title: `Desarrollador TypeScript Junior C${i + 1}`,
            snippet: 'Perfil junior TypeScript y Node.js en Argentina.',
            company: `Empresa ${i + 1}`,
            location: 'Buenos Aires',
            type: 'Remoto',
        }));
        const url1 = urlComputrabajoDeId(`w-corte-${codigoCorte}-1`);
        const url6 = urlComputrabajoDeId(`w-corte-${codigoCorte}-6`);
        const modeloOfertaLocal = require('../../src/modelos/oferta');
        const spyEval = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
        const spyGuardar = jest.spyOn(modeloOfertaLocal, 'crearOfertaSoloNueva');
        const llamadas = [];

        jest.spyOn(global, 'fetch').mockImplementation(async (url, init = {}) => {
            const u = String(url);
            if (esUrlComputrabajo(u)) {
                expect(init.redirect).toBe('manual');
                llamadas.push(u);
                if (u === url1) {
                    return { ok: false, status: codigoCorte, headers: { get: () => null }, body: { cancel: async () => {} } };
                }
                return responderComputrabajo(u, diezOfertas);
            }
            throw new Error(`No debe llamar a DeepSeek ante corte HTTP ${codigoCorte}`);
        });

        const prep = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const res = await servicioTanda.ejecutarTandaAcotada(prep);

        // Quedaba presupuesto para el lote 2; se detiene por la respuesta del proveedor.
        expect(llamadas).toContain(url1);
        expect(llamadas).not.toContain(url6);
        expect(llamadas.length).toBeLessThanOrEqual(6);
        expect(res.extraccion.peticiones).toBe(llamadas.length);
        expect(res.estado).toBe('error');
        expect(res.limites.motivoCierre).toBe(`corte_proveedor_${codigoCorte}`);
        expect(res.guardado.insertadas).toBe(0);
        expect(res.guardado.idsInsertados).toEqual([]);
        expect(spyGuardar).not.toHaveBeenCalled();
        expect(spyEval).not.toHaveBeenCalled();
        expect(bd.ofertas).toEqual([]);
        expect(bd.locksActivos.size).toBe(0);
    });

    test('Work P1: valida protocolo HTTPS y allowlist en el destino inicial de cada detalle y descarta enlaces no verificables sin enviar fetch', async () => {
        const { crearEjecucionFuente } = require('../../src/utils/ejecucion-fuente');
        const fetchDirecto = jest.spyOn(global, 'fetch').mockImplementation(async () => {
            throw new Error('Jamás debe invocar fetch para destinos iniciales inválidos');
        });
        const ejec = crearEjecucionFuente('computrabajo', {
            controlRedireccion: {
                hostsPermitidos: ['www.computrabajo.com.ar', 'ar.computrabajo.com'],
                maxPeticionesHttp: 16,
                maxSaltosPorSolicitud: 3,
            },
        });
        for (const urlMala of [
            'https://evil.invalid/oferta-1',
            'https://ar.computrabajo.com@evil.invalid/oferta-2',
            'https://ar.computrabajo.com.evil.invalid/oferta-3',
            'http://ar.computrabajo.com/ofertas-de-trabajo/oferta-4',
            'javascript:alert(1)',
        ]) {
            const resp = await ejec.solicitar(urlMala, {}, 'https://www.computrabajo.com.ar/trabajo-de-programador', 'text');
            expect(resp.ok).toBe(false);
            expect(resp.destinoInvalido).toBe(true);
        }
        expect(fetchDirecto).not.toHaveBeenCalled();
        expect(ejec.peticionesUsadas()).toBe(0);

        // En el listado de Computrabajo: 5 tarjetas con hrefs manipulados + 1 tarjeta legítima.
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const rutaLegitima = rutaComputrabajoDeId('dest-ok-1');
        const urlLegitima = urlComputrabajoDeId('dest-ok-1');
        const htmlMalicioso = `<html><body>
            <article class="box_offer"><h2><a class="js-o-link" href="@evil.invalid/trampa-1">Trampa 1</a></h2><p class="fs16 fc_base mt5">X <span class="mr10">CABA</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article>
            <article class="box_offer"><h2><a class="js-o-link" href=".evil.invalid/trampa-2">Trampa 2</a></h2><p class="fs16 fc_base mt5">X <span class="mr10">CABA</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article>
            <article class="box_offer"><h2><a class="js-o-link" href="//evil.invalid/trampa-3">Trampa 3</a></h2><p class="fs16 fc_base mt5">X <span class="mr10">CABA</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article>
            <article class="box_offer"><h2><a class="js-o-link" href="https://evil.invalid/trampa-4">Trampa 4</a></h2><p class="fs16 fc_base mt5">X <span class="mr10">CABA</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article>
            <article class="box_offer"><h2><a class="js-o-link" href="http://ar.computrabajo.com/ofertas-de-trabajo/http-5">Trampa 5</a></h2><p class="fs16 fc_base mt5">X <span class="mr10">CABA</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article>
            <article class="box_offer"><h2><a class="js-o-link" href="${rutaLegitima}">Desarrollador Junior Legítimo</a></h2><p class="fs16 fc_base mt5">Empresa AR <span class="mr10">Buenos Aires</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article>
        </body></html>`;
        const urlsEnviadas = [];
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init = {}) => {
            const u = String(url);
            urlsEnviadas.push(u);
            if (u === 'https://www.computrabajo.com.ar/trabajo-de-programador') {
                expect(init.redirect).toBe('manual');
                return { ok: true, status: 200, headers: { get: () => null }, text: async () => htmlMalicioso };
            }
            if (u === urlLegitima) {
                expect(init.redirect).toBe('manual');
                return { ok: true, status: 200, headers: { get: () => null }, text: async () => '<html><body><p class="mbB">TypeScript y Node.js junior en Argentina.</p><div class="mbB"><span class="tag base mb10">Remoto</span></div></body></html>' };
            }
            if (u === 'https://api.deepseek.com/v1/chat/completions') {
                return respuestaDeepSeekValida({
                    m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
                });
            }
            throw new Error(`Destino inesperado o no permitido: ${u}`);
        });

        const prep = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const res = await servicioTanda.ejecutarTandaAcotada(prep);
        expect(urlsEnviadas.filter(u => !u.includes('deepseek.com'))).toEqual([
            'https://www.computrabajo.com.ar/trabajo-de-programador',
            urlLegitima,
        ]);
        expect(res.guardado.insertadas).toBe(1);
        expect(res.evaluacion.aprobadas).toBe(1);
    });

    test('Work P2: extracción parcial (HTTP 503 en un detalle) cierra en parcial con 5 altas aprobadas y también con 0 altas nuevas', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        // Caso A: 6 ofertas, detalle #6 devuelve 503, 5 altas se insertan y aprueban -> estado final 'parcial', NO 'completada'.
        const seisOfertas = Array.from({ length: 6 }, (_, i) => ({
            id: `w-503-${i + 1}`,
            title: `Desarrollador TypeScript Junior P${i + 1}`,
            snippet: 'Buscamos desarrollador junior con experiencia en TypeScript, Node.js y Angular para trabajar en Argentina.',
            company: `Empresa ${i + 1}`,
            location: 'Buenos Aires',
            type: 'Remoto',
        }));
        const url6 = urlComputrabajoDeId('w-503-6');
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            const u = String(url);
            if (esUrlComputrabajo(u)) {
                if (u === url6) return { ok: false, status: 503, headers: { get: () => null }, body: { cancel: async () => {} } };
                return responderComputrabajo(u, seisOfertas);
            }
            return respuestaDeepSeekValida({
                m: true, p: 87, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const prepA = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const resA = await servicioTanda.ejecutarTandaAcotada(prepA);
        expect(resA.extraccion.estado).toBe('parcial');
        expect(resA.extraccion.errores).toEqual(expect.arrayContaining([expect.objectContaining({ tipo: 'http', codigoHttp: 503 })]));
        expect(resA.pasos[0].estado).toBe('parcial');
        expect(resA.guardado.insertadas).toBe(5);
        expect(resA.evaluacion.aprobadas).toBe(5);
        expect(resA.estado).toBe('parcial');
        expect(resA.limites.motivoCierre).toBe('completada_con_extraccion_parcial');

        // Caso B: 2 ofertas ya existentes (duplicadas), detalle #2 devuelve 503, 0 altas, 0 IA -> también cierra 'parcial'.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const dosOfertas = [
            { id: 'w-dup-1', title: 'Histórica 1', snippet: 'TypeScript junior.', company: 'A', location: 'CABA', type: 'Remoto' },
            { id: 'w-dup-2', title: 'Histórica 2', snippet: 'Node junior.', company: 'B', location: 'CABA', type: 'Remoto' },
        ];
        for (let i = 0; i < dosOfertas.length; i++) {
            bd.ofertas.push({
                id: 80 + i, titulo: dosOfertas[i].title, url: urlComputrabajoDeId(dosOfertas[i].id),
                plataforma: 'computrabajo', identidad_canonica: identidadComputrabajoDeId(dosOfertas[i].id), estado_evaluacion: 'aprobada',
            });
        }
        const spyEvalB = jest.spyOn(servicioEvaluacion, 'evaluarOfertasPendientes');
        const urlDup2 = urlComputrabajoDeId('w-dup-2');
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            const u = String(url);
            if (esUrlComputrabajo(u)) {
                if (u === urlDup2) return { ok: false, status: 503, headers: { get: () => null }, body: { cancel: async () => {} } };
                return responderComputrabajo(u, dosOfertas);
            }
            throw new Error('Con 0 altas no debe llamar a DeepSeek');
        });
        const prepB = await servicioTanda.prepararTandaAcotada({ termino: 'programador' });
        const resB = await servicioTanda.ejecutarTandaAcotada(prepB);
        expect(resB.extraccion.estado).toBe('parcial');
        expect(resB.guardado.insertadas).toBe(0);
        expect(spyEvalB).not.toHaveBeenCalled();
        expect(resB.estado).toBe('parcial');
        expect(resB.limites.motivoCierre).toBe('sin_ofertas_nuevas_extraccion_parcial');
    });

    test('Captura ciega #171: coincide con el payload entregado a fetch por ID e intento (con reintento 503) y omite predicciones, headers, polling y logs', async () => {
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const marcaUnica1 = 'MARCA_CAPTURA_CIEGA_OFERTA_1_UNICA';
        const marcaUnicaJava = 'MARCA_CAPTURA_CIEGA_JAVA_OFERTA_2_UNICA';
        const marcaUnica3 = 'MARCA_CAPTURA_CIEGA_OFERTA_3_UNICA';
        const jobs = [
            { id: 'cc-1', title: 'Desarrollador TypeScript Junior CC1', snippet: `${marcaUnica1} Trabajo remoto junior con TypeScript y Node.js.`, company: 'Alfa', location: 'Argentina', type: 'Remoto' },
            { id: 'cc-2', title: 'Desarrollador Java Junior CC2', snippet: `${marcaUnicaJava} Java obligatorio como lenguaje principal.`, company: 'Beta', location: 'Argentina', type: 'Remoto' },
            { id: 'cc-3', title: 'Frontend Angular Junior CC3', snippet: `${marcaUnica3} Desarrollo Angular y TypeScript junior remoto.`, company: 'Gamma', location: 'Argentina', type: 'Remoto' },
        ];

        const payloadsAlTransporte = [];
        let intentosIa = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, jobs);
            intentosIa += 1;
            payloadsAlTransporte.push(init.body);
            if (intentosIa === 1) {
                return { ok: false, status: 503, headers: { get: () => '0' } };
            }
            return respuestaDeepSeekValida({
                m: true, p: 89, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        // El polling común no debe contener el texto exacto enviado ni el bloque de captura ciega.
        const polling = await request(app).get('/api/automatizacion/tanda-acotada');
        expect(polling.status).toBe(200);
        const pollingSerializado = JSON.stringify(polling.body);
        expect(pollingSerializado).not.toContain(marcaUnica1);
        expect(pollingSerializado).not.toContain(marcaUnicaJava);
        expect(pollingSerializado).not.toContain(marcaUnica3);
        expect(pollingSerializado).not.toContain('textoExactoEnviado');
        expect(pollingSerializado).not.toContain('capturaCiega');

        // Los logs de consola tampoco pueden volcar el texto del aviso.
        const salidaLogs = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errSpy.mock.calls]
            .flat()
            .map(v => (typeof v === 'string' ? v : JSON.stringify(v)))
            .join('\n');
        expect(salidaLogs).not.toContain(marcaUnica1);
        expect(salidaLogs).not.toContain(marcaUnicaJava);
        expect(salidaLogs).not.toContain(marcaUnica3);

        // Descarga de captura ciega: sin caché, por ID e intento, bit a bit igual al payload de fetch.
        const respCaptura = await request(app).get(`/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(resumen.tandaId)}`);
        expect(respCaptura.status).toBe(200);
        expect(respCaptura.headers['cache-control']).toMatch(/no-store/i);
        expect(respCaptura.body.exito).toBe(true);

        const datos = respCaptura.body.datos;
        expect(datos).toMatchObject({
            capturaDisponible: true,
            tandaId: resumen.tandaId,
            activa: false,
            modeloSolicitado: 'deepseek-flash',
            maxEntradas: 5,
            intentosHttpIaEsperados: 4,
            cantidadCapturadas: 4,
            cantidadOfertasUnicas: 3,
        });
        expect(datos.finalizadaEn).toBeTruthy();
        expect(datos.instanciaId).toBeTruthy();
        expect(datos.versionContratoEvaluacion).toMatch(/^evaluacion-v\d+$/);
        expect(datos.firmaCriteriosEvaluacion).toMatch(/^[a-f0-9]{64}$/);
        expect(datos.entradas).toHaveLength(4);
        expect(payloadsAlTransporte).toHaveLength(4);

        expect(datos.entradas.map(e => e.ofertaId)).toEqual([100, 100, 101, 102]);
        expect(datos.entradas.map(e => e.intento)).toEqual([1, 2, 3, 4]);
        expect(datos.entradas[2].textoExactoEnviado).toContain(marcaUnicaJava);

        const sha256 = texto => createHash('sha256').update(texto, 'utf8').digest('hex');
        for (let i = 0; i < payloadsAlTransporte.length; i++) {
            const cuerpoReal = JSON.parse(payloadsAlTransporte[i]);
            const entrada = datos.entradas[i];
            expect(entrada.textoExactoEnviado).toBe(cuerpoReal.messages[1].content);
            expect(entrada.huellaTextoOferta).toBe(sha256(cuerpoReal.messages[1].content));
            expect(entrada.huellaPayload).toBe(sha256(payloadsAlTransporte[i]));
            expect(entrada.huellaInstruccionesSistema).toBe(sha256(cuerpoReal.messages[0].content));
            expect(entrada.bytesPayload).toBe(Buffer.byteLength(payloadsAlTransporte[i], 'utf8'));
            expect(entrada.bytesTextoOferta).toBe(Buffer.byteLength(cuerpoReal.messages[1].content, 'utf8'));
            expect(Date.parse(entrada.capturadoEn)).not.toBeNaN();
        }
        expect(datos.huellaInstruccionesSistema).toBe(datos.entradas[0].huellaInstruccionesSistema);

        // La vista ciega nunca expone predicciones, razones, porcentajes, decisiones ni credenciales/headers.
        const clavesProhibidas = new Set([
            'porcentaje', 'porcentaje_match', 'razon', 'razon_evaluacion', 'decision', 'match',
            'estado_evaluacion', 'situacion', 'aprobadas', 'rechazadas', 'por_confirmar',
            'errores_tecnicos', 'explicacion', 'statusHttp', 'respuesta', 'headers', 'authorization',
        ]);
        const recolectarClaves = obj => {
            if (!obj || typeof obj !== 'object') return [];
            return Object.entries(obj).flatMap(([k, v]) => [k, ...recolectarClaves(v)]);
        };
        const todasLasClaves = recolectarClaves(respCaptura.body);
        expect(todasLasClaves.filter(k => clavesProhibidas.has(k))).toEqual([]);
        const serializadoCiego = JSON.stringify(respCaptura.body);
        expect(bd.ofertas.some(o => o.razon_evaluacion === 'Compatibilidad: «TypeScript».')).toBe(true);
        expect(serializadoCiego).not.toContain('Compatibilidad: «TypeScript».');
        expect(serializadoCiego).not.toContain('clave-deepseek-sintetica');
        expect(serializadoCiego).not.toContain('Bearer');
    });

    test('Captura ciega #171: sólo aplica a tanda acotada, sobrevive rechazos 400, distingue 0 envíos y deja claro pérdida por reinicio o tanda distinta', async () => {
        // 1. Llamar a consultarDeepSeek fuera de una tanda acotada NO crea captura ciega.
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(respuestaDeepSeekValida({
            match: true, porcentaje: 80, razon: 'Fuera de tanda.',
        }));
        await consultarDeepSeek('sistema ordinario', 'usuario ordinario', 'deepseek-flash');
        const sinTanda = await request(app).get('/api/automatizacion/tanda-acotada/captura-ciega');
        expect(sinTanda.status).toBe(404);
        expect(sinTanda.headers['cache-control']).toMatch(/no-store/i);
        expect(sinTanda.body).toMatchObject({
            exito: false,
            codigo: 'CAPTURA_NO_DISPONIBLE',
            datos: { capturaDisponible: false, motivo: 'sin_tanda_o_reinicio' },
        });

        // 2. Tanda con 0 ofertas nuevas (0 envíos IA) sí distingue captura disponible con 0 entradas (no reinicio).
        jest.restoreAllMocks();
        jest.spyOn(global, 'fetch').mockImplementation(async url => {
            if (esUrlComputrabajo(url)) return responderComputrabajo(url, []);
            throw new Error(`No debe llamar a DeepSeek: ${url}`);
        });
        const prepCero = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resCero = await servicioTanda.ejecutarTandaAcotada(prepCero);
        const capCero = await request(app).get(`/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(resCero.tandaId)}`);
        expect(capCero.status).toBe(200);
        expect(capCero.body.datos).toMatchObject({
            capturaDisponible: true,
            tandaId: resCero.tandaId,
            activa: false,
            intentosHttpIaEsperados: 0,
            cantidadCapturadas: 0,
            cantidadOfertasUnicas: 0,
            entradas: [],
            huellaInstruccionesSistema: null,
        });
        expect(capCero.body.datos.finalizadaEn).toBeTruthy();

        // 2b. Mientras una tanda está en curso, GET directo a /captura-ciega se rechaza con 409 (no entrega instantánea activa).
        jest.restoreAllMocks();
        let soltarConsulta;
        const esperaEnCurso = new Promise(resolve => { soltarConsulta = resolve; });
        jest.spyOn(global, 'fetch').mockImplementation(async url => {
            if (esUrlComputrabajo(url)) {
                await esperaEnCurso;
                return responderComputrabajo(url, []);
            }
            throw new Error(`No debe llamar a DeepSeek: ${url}`);
        });
        const prepActiva = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const ejecActiva = servicioTanda.ejecutarTandaAcotada(prepActiva);
        const capActiva = await request(app).get(`/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(prepActiva.tandaId)}`);
        expect(capActiva.status).toBe(409);
        expect(capActiva.headers['cache-control']).toMatch(/no-store/i);
        expect(capActiva.body).toMatchObject({
            exito: false,
            codigo: 'TANDA_EN_CURSO',
            datos: { capturaDisponible: false, motivo: 'tanda_en_curso', activa: true, tandaId: prepActiva.tandaId },
        });
        soltarConsulta();
        const resActiva = await ejecActiva;
        const capFinalizada = await request(app).get(`/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(resActiva.tandaId)}`);
        expect(capFinalizada.status).toBe(200);
        expect(capFinalizada.body.datos).toMatchObject({
            capturaDisponible: true,
            tandaId: resActiva.tandaId,
            activa: false,
            intentosHttpIaEsperados: 0,
            cantidadCapturadas: 0,
            cantidadOfertasUnicas: 0,
        });

        // Reasigno referencia para comprobar retención ante 400 y reinicio con la última tanda finalizada.
        const ultimaTandaId = resActiva.tandaId;

        // 3. Una solicitud rechazada con 400 (término inválido) NO borra la captura previa ni la sobrescribe.
        const rechazo = await request(app).post('/api/automatizacion/tanda-acotada').send({ termino: '###' });
        expect(rechazo.status).toBe(400);
        const sigueDisponible = await request(app).get(`/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(ultimaTandaId)}`);
        expect(sigueDisponible.status).toBe(200);
        expect(sigueDisponible.body.datos.tandaId).toBe(ultimaTandaId);

        // 4. Parámetro tandaId distinto -> 404 TANDA_NO_COINCIDE; inválido/vacío -> 400 TANDA_ID_INVALIDO.
        const distinta = await request(app).get('/api/automatizacion/tanda-acotada/captura-ciega?tandaId=otra-tanda-999');
        expect(distinta.status).toBe(404);
        expect(distinta.body).toMatchObject({
            exito: false,
            codigo: 'TANDA_NO_COINCIDE',
            datos: { capturaDisponible: false, motivo: 'tanda_reemplazada_o_distinta', tandaIdSolicitada: 'otra-tanda-999' },
        });
        const invalida = await request(app).get('/api/automatizacion/tanda-acotada/captura-ciega?tandaId=../malo');
        expect(invalida.status).toBe(400);
        expect(invalida.body.codigo).toBe('TANDA_ID_INVALIDO');
        const vacia = await request(app).get('/api/automatizacion/tanda-acotada/captura-ciega?tandaId=');
        expect(vacia.status).toBe(400);
        expect(vacia.body.codigo).toBe('TANDA_ID_INVALIDO');

        // 5. Simular reinicio del proceso -> 404 claro indicando pérdida y no reconstruir.
        servicioTanda._resetearEstado();
        const trasReinicio = await request(app).get(`/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(ultimaTandaId)}`);
        expect(trasReinicio.status).toBe(404);
        expect(trasReinicio.body).toMatchObject({
            exito: false,
            codigo: 'CAPTURA_PERDIDA_O_REINICIO',
            datos: { capturaDisponible: false, motivo: 'sin_tanda_o_reinicio', tandaIdSolicitada: ultimaTandaId },
        });
        expect(trasReinicio.body.error).toMatch(/no capturado/i);
    });

    test('Work P2 ronda 4 (#171): correlaciona solicitudId opaco en POST/GET y marca tandaIniciada:false en rechazos previos de preparación (400/503)', async () => {
        const rutaCorr = `/ofertas-de-trabajo/oferta-de-trabajo-de-dev-ts-corr-${'cc01'.padStart(32, '0')}`;
        const htmlListado = `
            <html><body>
                <article class="box_offer">
                    <h2><a class="js-o-link" href="${rutaCorr}">Dev TS Correlacion</a></h2>
                    <p class="fs16 fc_base mt5">CorrSA</p>
                    <p class="fs16 fc_base mt5"><span class="mr10">Buenos Aires</span></p>
                </article>
            </body></html>
        `;
        const htmlDetalle = '<html><body><p class="mbB">Buscamos junior TypeScript.</p></body></html>';
        global.fetch = jest.fn(async (url) => {
            const destino = String(url);
            if (destino.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
                return { ok: true, status: 200, text: async () => htmlListado, headers: { get: () => null } };
            }
            if (destino.includes('/ofertas-de-trabajo/')) {
                return { ok: true, status: 200, text: async () => htmlDetalle, headers: { get: () => null } };
            }
            return respuestaDeepSeekValida({
                m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        // 1. solicitudId inválido -> 400 con tandaIniciada: false sin iniciar tanda.
        const invalido = await request(app)
            .post('/api/automatizacion/tanda-acotada')
            .send({ termino: 'desarrollador junior', solicitudId: '../no-valido' });
        expect(invalido.status).toBe(400);
        expect(invalido.body).toMatchObject({
            exito: false,
            tandaIniciada: false,
            codigo: 'SOLICITUD_ID_INVALIDO',
        });

        // 2. Fallo de preparación 503 (ej. perfil no verificable en modo solo lectura) -> 503 con exito: false y tandaIniciada: false.
        bd.setPreferencias(null);
        try {
            const rechazo503 = await request(app)
                .post('/api/automatizacion/tanda-acotada')
                .send({ termino: 'desarrollador junior', solicitudId: 'sol-rechazo-503' });
            expect(rechazo503.status).toBe(503);
            expect(rechazo503.body).toMatchObject({
                exito: false,
                tandaIniciada: false,
            });
            expect(servicioTanda.obtenerProgresoTandaAcotada().tandaId).toBeNull();
        } finally {
            bd.reset();
        }

        // 3. POST con solicitudId opaco válido -> se conserva en 202 y en GET /api/automatizacion/tanda-acotada tras cierre.
        const solicitudId = 'sol-correlacion-171-r4';
        const inicio = await request(app)
            .post('/api/automatizacion/tanda-acotada')
            .send({ termino: 'desarrollador junior', solicitudId });
        expect(inicio.status).toBe(202);
        expect(inicio.body.datos.solicitudId).toBe(solicitudId);

        // Esperamos a que finalice en background y verificamos GET.
        for (let i = 0; i < 40; i++) {
            if (!servicioTanda.tandaAcotadaEnProgreso()) break;
            await new Promise(r => setTimeout(r, 25));
        }
        const progreso = await request(app).get('/api/automatizacion/tanda-acotada');
        expect(progreso.status).toBe(200);
        expect(progreso.body.datos.tandaId).toBe(inicio.body.datos.tandaId);
        expect(progreso.body.datos.solicitudId).toBe(solicitudId);
        expect(progreso.body.datos.activo).toBe(false);
    });

    test('Issue #193: stop + JSON_INVALIDO se recupera en 1 único intento correctivo dentro de topes y queda en captura ciega', async () => {
        let envios = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: '193-recup', title: 'Desarrollador TypeScript Junior',
                    snippet: 'Trabajo junior remoto con TypeScript y Node.js.',
                    company: 'Alfa', location: 'Argentina', type: 'Remoto',
                }]);
            }
            envios += 1;
            if (envios === 1) {
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: '{' } }],
                        usage: { prompt_tokens: 300, completion_tokens: 20 },
                    }),
                };
            }
            return respuestaDeepSeekValida({
                m: true, p: 86, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            }, { prompt_tokens: 300, completion_tokens: 90 });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(envios).toBe(2);
        expect(resumen.estado).toBe('completada');
        expect(resumen.limites.solicitudesHttpUsadas).toBe(2);
        expect(resumen.limites.intentosHttp.map(i => i.codigo)).toEqual(['JSON_INVALIDO', null]);
        expect(resumen.evaluacion.aprobadas).toBe(1);
        expect(resumen.evaluacion.errores_tecnicos).toBe(0);
        expect(resumen.evaluacion.metricas_lote).toMatchObject({
            ofertas_consultadas: 1,
            intentos_http: 2,
            recuperados: 1,
            recuperados_correctivo: 1,
            fallos_iniciales_por_causa: { JSON_INVALIDO: 1 },
            fallos_finales_por_causa: {},
        });
        const captura = await request(app).get('/api/automatizacion/tanda-acotada/captura-ciega')
            .query({ tandaId: resumen.tandaId }).expect(200);
        expect(captura.body.datos.cantidadCapturadas).toBe(2);
        expect(captura.body.datos.cantidadOfertasUnicas).toBe(1);
    });

    test('Issue #193: stop + JSON_INVALIDO sin margen (5.ª solicitud o sin usage) NO envía intento correctivo', async () => {
        // Subcaso A: 5.ª solicitud HTTP en la tanda -> sin margen de solicitudes.
        let enviosA = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [1, 2, 3, 4, 5].map(n => ({
                    id: `193-tope-${n}`, title: `Desarrollador TypeScript Junior ${n}`,
                    snippet: `Oferta junior TypeScript ${n}.`,
                    company: 'Alfa', location: 'Argentina', type: 'Remoto',
                })));
            }
            enviosA += 1;
            if (enviosA === 5) {
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: '{' } }],
                        usage: { prompt_tokens: 300, completion_tokens: 20 },
                    }),
                };
            }
            return respuestaDeepSeekValida({
                m: true, p: 80, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            });
        });

        const prepA = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resA = await servicioTanda.ejecutarTandaAcotada(prepA);
        expect(enviosA).toBe(5);
        expect(resA.limites.solicitudesHttpUsadas).toBe(5);
        expect(resA.limites.motivoCorte).toBeNull();
        expect(resA.evaluacion.aprobadas).toBe(4);
        expect(resA.evaluacion.errores_tecnicos).toBe(1);
        expect(resA.evaluacion.detalle.find(d => d.codigo_error === 'JSON_INVALIDO')).toBeTruthy();

        // Subcaso B: respuesta HTTP 200 stop + JSON_INVALIDO sin usage -> presupuesto_no_verificable cierra guardia -> 0 correctivo.
        bd.reset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
        let enviosB = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: '193-sin-usage', title: 'Desarrollador TypeScript Junior',
                    snippet: 'Oferta junior TypeScript.',
                    company: 'Alfa', location: 'Argentina', type: 'Remoto',
                }]);
            }
            enviosB += 1;
            return {
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => ({
                    model: 'deepseek-flash',
                    choices: [{ finish_reason: 'stop', message: { content: '{' } }],
                }),
            };
        });
        const prepB = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resB = await servicioTanda.ejecutarTandaAcotada(prepB);
        expect(enviosB).toBe(1);
        expect(resB.limites.motivoCorte).toBe('presupuesto_no_verificable');
        expect(resB.evaluacion.errores_tecnicos).toBe(1);
    });

    test('Issue #193: HTTP 402 cierra guardia con cuota_agotada, 0 reintentos y detiene el lote', async () => {
        let envios = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [1, 2].map(n => ({
                    id: `193-402-${n}`, title: `Desarrollador TypeScript Junior ${n}`,
                    snippet: `Oferta junior TypeScript ${n}.`,
                    company: 'Alfa', location: 'Argentina', type: 'Remoto',
                })));
            }
            envios += 1;
            return {
                ok: false,
                status: 402,
                headers: { get: () => '0' },
                json: async () => ({ error: { code: 'insufficient_balance' } }),
                text: async () => 'SALDO_PRIVADO',
            };
        });
        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);

        expect(envios).toBe(1);
        expect(resumen.estado).toBe('cortada');
        expect(resumen.limites.motivoCorte).toBe('cuota_agotada');
        expect(resumen.evaluacion.errores_tecnicos).toBe(1);
        expect(resumen.evaluacion.no_procesadas_por_corte).toBe(1);
        expect(bd.ofertas.every(o => o.estado_evaluacion === 'pendiente')).toBe(true);
    });

    test('Issue #193 (Codex P2): cancelación durante consulta en vuelo en #170 acumula intentos_http y uso_disponible sin persistir decisión', async () => {
        let soltar;
        const espera = new Promise(resolve => { soltar = resolve; });
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: '193-cancel-vuelo', title: 'Desarrollador TypeScript Junior',
                    snippet: 'Oferta junior TypeScript.',
                    company: 'Alfa', location: 'Argentina', type: 'Remoto',
                }]);
            }
            await espera;
            return respuestaDeepSeekValida({
                m: true, p: 90, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            }, { prompt_tokens: 250, completion_tokens: 60, completion_tokens_details: { reasoning_tokens: 12 } });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const promesa = servicioTanda.ejecutarTandaAcotada(preparada);
        await new Promise(resolve => setTimeout(resolve, 25));
        await servicioEvaluacion.cancelarEvaluacionPendiente();
        soltar();
        const resumen = await promesa;

        expect(resumen.estado).toBe('cancelada');
        expect(resumen.evaluacion.aprobadas).toBe(0);
        expect(resumen.evaluacion.metricas_lote).toMatchObject({
            ofertas_procesadas: 0,
            ofertas_consultadas: 1,
            consultas_iniciales: 1,
            intentos_http: 1,
            decisiones_validas: 0,
            no_procesadas: 1,
            uso_disponible: {
                tokens_entrada: 250,
                tokens_salida: 60,
                tokens_razonamiento: 12,
                intentos_con_uso: 1,
                intentos_sin_uso: 0,
            },
        });
        expect(bd.ofertas.every(o => o.estado_evaluacion === 'pendiente')).toBe(true);
    });

    test('Issue #193 (Codex P2): fallo de persistencia en UPDATE durante #170 preserva telemetría en resumenParcial.metricas_lote', async () => {
        const modeloOferta = require('../../src/modelos/oferta');
        jest.spyOn(modeloOferta, 'actualizarEvaluacion').mockRejectedValueOnce(new Error('DB_UPDATE_CAIDA'));
        jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
            if (esUrlComputrabajo(url)) {
                return responderComputrabajo(url, [{
                    id: '193-db-fail', title: 'Desarrollador TypeScript Junior',
                    snippet: 'Oferta junior TypeScript.',
                    company: 'Alfa', location: 'Argentina', type: 'Remoto',
                }]);
            }
            return respuestaDeepSeekValida({
                m: true, p: 88, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'],
            }, { prompt_tokens: 180, completion_tokens: 45 });
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        await expect(servicioTanda.ejecutarTandaAcotada(preparada)).rejects.toThrow('DB_UPDATE_CAIDA');
        const progreso = servicioTanda.obtenerProgresoTandaAcotada();
        expect(progreso.evaluacion.metricas_lote).toMatchObject({
            ofertas_procesadas: 0,
            ofertas_consultadas: 1,
            intentos_http: 1,
            decisiones_validas: 0,
            no_procesadas: 1,
            uso_disponible: {
                tokens_entrada: 180,
                tokens_salida: 45,
                intentos_con_uso: 1,
                intentos_sin_uso: 0,
            },
        });
    });
});
