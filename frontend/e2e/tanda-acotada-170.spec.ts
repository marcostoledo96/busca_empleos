import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';

const requireNode = createRequire(__filename);
const Module = requireNode('node:module');

function crearSemaforo() {
    let abrir!: () => void;
    const espera = new Promise<void>(resolve => { abrir = resolve; });
    return { espera, abrir };
}

test('tanda acotada Jooble recorre extracción → guardado → progreso IA → resultados sin mutar históricos ni evaluar ajenos @tanda170', async ({ page, context }) => {
    test.setTimeout(45000);

    // Entorno estrictamente loopback con proveedores y BD simulados en memoria.
    process.env['NODE_ENV'] = 'test';
    process.env['JOOBLE_API_KEY'] = 'clave-jooble-sintetica-e2e';
    process.env['DEEPSEEK_API_KEY'] = 'clave-deepseek-sintetica-e2e';

    const citaHistorica = '2025-01-15T12:00:00.000Z';
    const citaReciente = new Date().toISOString();

    const historicaOriginal = Object.freeze({
        id: 10,
        titulo: 'Desarrollador Histórico Jooble',
        empresa: 'Histórica SA',
        ubicacion: 'Remote',
        modalidad: 'remoto',
        descripcion: 'Descripción histórica original intacta.',
        url: 'https://jooble.org/desc/hist-10',
        plataforma: 'jooble',
        nivel_requerido: 'junior',
        identidad_canonica: 'jooble:hist-10',
        estado_evaluacion: 'rechazada',
        estado_postulacion: 'no_postulado',
        razon_evaluacion: 'Rechazo previo histórico.',
        porcentaje_match: 15,
        evaluacion_error_mensaje: null,
        firma_criterios_evaluacion: 'firma-vieja',
        explicacion_evaluacion: null,
        fecha_extraccion: citaHistorica,
        fecha_ultima_extraccion: citaHistorica,
        descripcion_modificada_en: null,
        datos_crudos: { origen: 'historico' },
    });

    const pendienteAjenaOriginal = Object.freeze({
        id: 50,
        titulo: 'Oferta Pendiente Ajena LinkedIn',
        empresa: 'Ajena SRL',
        ubicacion: 'Argentina',
        modalidad: 'remoto',
        descripcion: 'Desarrollo web TypeScript junior de una corrida anterior.',
        url: 'https://example.invalid/linkedin-ajena-50',
        plataforma: 'linkedin',
        nivel_requerido: 'junior',
        identidad_canonica: 'linkedin:ajena-50',
        estado_evaluacion: 'pendiente',
        estado_postulacion: 'no_postulado',
        razon_evaluacion: null,
        porcentaje_match: null,
        evaluacion_error_mensaje: null,
        firma_criterios_evaluacion: null,
        explicacion_evaluacion: null,
        fecha_extraccion: citaReciente,
        fecha_ultima_extraccion: citaReciente,
        descripcion_modificada_en: null,
        datos_crudos: null,
    });

    const ofertasDb: Array<Record<string, any>> = [
        structuredClone(historicaOriginal),
        structuredClone(pendienteAjenaOriginal),
    ];
    let siguienteId = 2001;
    const locksActivos = new Set<number>();
    const preferencias = {
        id: 1,
        terminos_busqueda: ['desarrollador junior', 'qa tester junior'],
        stack_tecnologico: ['TypeScript', 'Node.js', 'Angular'],
        nivel_experiencia: 'junior',
        perfil_profesional: 'Desarrollador web junior con TypeScript, Node.js y Angular.',
        zonas_preferidas: [],
        reglas_exclusion: ['Java'],
        modelo_ia_evaluacion: 'deepseek-flash',
        priorizar_ofertas_ia: false,
        bonus_maximo_prioridad_ia: 0,
    };

    const bdMemoria = {
        query: async (sql: string, params: any[] = []) => {
            if (/^(?:BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) {
                return { rows: [] };
            }
            if (/SELECT set_config\('statement_timeout'/i.test(sql)) {
                return { rows: [{ set_config: params[0] }] };
            }
            if (/SELECT pg_try_advisory_lock\(\$1\)/i.test(sql)) {
                if (locksActivos.has(params[0])) return { rows: [{ ok: false }] };
                locksActivos.add(params[0]);
                return { rows: [{ ok: true }] };
            }
            if (/SELECT pg_advisory_unlock\(\$1\)/i.test(sql)) {
                locksActivos.delete(params[0]);
                return { rows: [{ pg_advisory_unlock: true }] };
            }
            if (/SELECT \* FROM preferencias/i.test(sql)) {
                return { rows: [{ ...preferencias }] };
            }
            if (/INSERT INTO ofertas[\s\S]*ON CONFLICT DO NOTHING[\s\S]*RETURNING \*/i.test(sql)) {
                const urlCanonica = params[5];
                const identidad = params[15];
                const urlCruda = params[16];
                const existe = ofertasDb.some(o =>
                    o['identidad_canonica'] === identidad
                    || o['url'] === urlCanonica
                    || (urlCruda && o['url'] === urlCruda)
                );
                if (existe) return { rows: [] };
                const nueva = {
                    id: siguienteId++,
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
                ofertasDb.push(nueva);
                return { rows: [{ ...nueva }] };
            }
            if (/INSERT INTO evaluacion_lotes/i.test(sql)) {
                return { rows: [{ id: 88, total: params[0], modelo_ia: params[1], estado: 'activo' }] };
            }
            if (/UPDATE evaluacion_lotes|SELECT resultado FROM evaluaciones_cache|INSERT INTO evaluaciones_cache/i.test(sql)) {
                return { rows: [] };
            }
            if (/UPDATE ofertas\s+SET estado_evaluacion/i.test(sql)) {
                const fila = ofertasDb.find(o => o['id'] === params[3]);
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
            throw new Error(`SQL inesperado en E2E #170: ${sql}`);
        },
        connect: async () => ({ query: bdMemoria.query, release: () => {} }),
    };

    const mocksModulo: Record<string, any> = {
        dotenv: { config: () => ({}) },
        'node-cron': { validate: () => true, createTask: () => { throw new Error('Cron prohibido en E2E #170'); } },
        'apify-client': {
            ApifyClient: class {
                actor() { throw new Error('Apify prohibido en E2E #170'); }
                dataset() { throw new Error('Apify prohibido en E2E #170'); }
            },
        },
        cheerio: { load: () => { throw new Error('Cheerio prohibido en E2E #170'); } },
        '../config/base-datos': bdMemoria,
        './servicio-notificacion-email': { enviarResumenCiclo: async () => { throw new Error('Correo prohibido en E2E #170'); } },
        '../modelos/ejecucion-busqueda': { listar: async () => [], iniciar: async () => ({ id: 1 }), finalizar: async () => {} },
        '../modelos/configuracion-cron': { obtener: async () => null, guardar: async () => {} },
    };

    const loadOriginal = Module._load;
    let servicioTanda: any;
    let proyeccion: any;
    let deepseekModulo: any;
    try {
        Module._load = function (id: string, parent: any, ...args: any[]) {
            if (parent?.filename?.includes('/backend/src/') && Object.prototype.hasOwnProperty.call(mocksModulo, id)) {
                return mocksModulo[id];
            }
            return loadOriginal.call(this, id, parent, ...args);
        };
        servicioTanda = requireNode('../../backend/src/servicios/servicio-tanda-acotada.js');
        proyeccion = requireNode('../../backend/src/servicios/evaluacion/situacion-evaluacion.js');
        deepseekModulo = requireNode('../../backend/src/config/deepseek.js');
    } finally {
        Module._load = loadOriginal;
    }
    servicioTanda._resetearEstado();

    const enEvaluacion = crearSemaforo();
    const continuarEvaluacion = crearSemaforo();
    const jobsJooble = [
        // Duplicado histórico de ID 10 con texto más largo (NO debe mutar ID 10)
        { id: 'hist-10', title: 'Desarrollador Histórico Jooble', snippet: 'Texto largo nuevo que jamás debe actualizar la oferta histórica.', company: 'Otra', link: 'https://jooble.org/desc/hist-10', location: 'Remote', type: 'Remoto' },
        // 6 nuevas: se insertan 5 y la 6.ª queda omitida por tope
        { id: 'e1', title: 'Desarrollador TypeScript Junior E1', snippet: 'Buscamos persona junior con TypeScript y Node.js para trabajo remoto.', company: 'Alfa', link: 'https://example.invalid/e1', location: 'Argentina', type: 'Remoto' },
        { id: 'e2', title: 'Desarrollador Java Junior E2', snippet: 'Java obligatorio como tecnología excluyente del equipo.', company: 'Beta', link: 'https://example.invalid/e2', location: 'Argentina', type: 'Remoto' },
        { id: 'e3', title: 'Desarrollador Web Junior E3', snippet: 'Consultar el detalle completo en el portal original.', company: 'Gamma', link: 'https://example.invalid/e3', location: 'Argentina', type: 'Remoto' },
        { id: 'e4', title: 'QA Tester Junior E4', snippet: 'Pruebas manuales y automatizadas de aplicaciones web.', company: 'Delta', link: 'https://example.invalid/e4', location: 'Argentina', type: 'Remoto' },
        { id: 'e5', title: 'Frontend Angular Junior E5', snippet: 'Desarrollo de interfaces modernas con Angular y TypeScript.', company: 'Epsilon', link: 'https://example.invalid/e5', location: 'Argentina', type: 'Remoto' },
        { id: 'e6', title: 'Backend Node Junior E6 (6ta alta)', snippet: 'API REST con Node.js y PostgreSQL para perfil junior.', company: 'Zeta', link: 'https://example.invalid/e6', location: 'Argentina', type: 'Remoto' },
    ];

    const llamadasJooble: any[] = [];
    const llamadasDeepSeek: string[] = [];
    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
        const destino = String(url);
        if (destino.startsWith('https://jooble.org/api/')) {
            expect(init.redirect).toBe('error');
            llamadasJooble.push(JSON.parse(init.body));
            return {
                ok: true, status: 200, headers: { get: () => null },
                json: async () => ({ totalCount: 100, jobs: jobsJooble }),
            } as any;
        }
        if (destino === deepseekModulo.DEEPSEEK_URL) {
            expect(init.redirect).toBe('manual');
            const texto = JSON.parse(init.body).messages[1].content as string;
            llamadasDeepSeek.push(texto);
            if (texto.includes('E5')) {
                enEvaluacion.abrir();
                await continuarEvaluacion.espera;
            }
            if (texto.includes('E1') || texto.includes('E5')) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
                            match: true, porcentaje: 88, razon: 'Afinidad con TypeScript y Angular junior.',
                            explicacion: { cumplidos: [{ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript', evidencia_perfil: 'TypeScript', explicacion: 'Coincide.' }], no_cumplidos: [], exclusiones: [], por_confirmar: [] },
                        }) } }],
                        usage: { prompt_tokens: 420, completion_tokens: 130 },
                    }),
                } as any;
            }
            if (texto.includes('E3')) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
                            match: false, porcentaje: 90, razon: 'El extracto de Jooble no alcanza para confirmar requisitos.',
                            explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: 'detalle completo', evidencia_perfil: 'Perfil', explicacion: 'Extracto incompleto.' }] },
                        }) } }],
                        usage: { prompt_tokens: 390, completion_tokens: 110 },
                    }),
                } as any;
            }
            if (texto.includes('E4')) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'length', message: { content: '' } }],
                        usage: { prompt_tokens: 360, completion_tokens: 4096 },
                    }),
                } as any;
            }
            throw new Error(`Oferta no esperada en DeepSeek: ${texto.slice(0, 80)}`);
        }
        throw new Error(`Red externa bloqueada en E2E #170: ${destino}`);
    }) as any;

    const proyectarOfertas = () => ofertasDb
        .filter(o => o['id'] !== 10) // ID 10 es >30 días (histórico fuera de vista visible)
        .map(o => ({
            ...o,
            situacion_evaluacion: proyeccion.obtenerSituacionEvaluacion(o),
            ultimo_intento_evaluacion: proyeccion.obtenerUltimoIntentoEvaluacion(o),
        }));

    const rutasEscritas: string[] = [];
    const bloqueosRed: string[] = [];
    let ejecucionPromesa: Promise<any> | null = null;
    let rechazoSegundaEjecucion: number | null = null;

    try {
        await context.route('**/*', async route => {
            const req = route.request();
            const url = new URL(req.url());
            const esAppLocal = url.origin === 'http://127.0.0.1:4350';
            const esApiLoopback = (esAppLocal || url.origin === 'http://localhost:3000') && url.pathname.startsWith('/api/');
            if (!esAppLocal && !esApiLoopback) {
                bloqueosRed.push(url.origin);
                return route.abort();
            }
            if (!esApiLoopback) return route.continue();

            const headersCors = {
                'access-control-allow-origin': 'http://127.0.0.1:4350',
                'access-control-allow-methods': 'GET, POST, OPTIONS',
                'access-control-allow-headers': 'content-type, authorization',
            };
            if (req.method() === 'OPTIONS') {
                return route.fulfill({ status: 204, headers: headersCors });
            }

            const responder = (datos: any, status = 200, extra: Record<string, any> = {}) =>
                route.fulfill({ status, headers: headersCors, json: { exito: true, datos, ...extra } });

            if (req.method() === 'POST' && url.pathname === '/api/automatizacion/tanda-acotada') {
                rutasEscritas.push('POST /api/automatizacion/tanda-acotada');
                try {
                    const preparada = await servicioTanda.prepararTandaAcotada(req.postDataJSON() || {});
                    const inicial = servicioTanda.obtenerProgresoTandaAcotada();
                    ejecucionPromesa = servicioTanda.ejecutarTandaAcotada(preparada);
                    return route.fulfill({ status: 202, headers: headersCors, json: { exito: true, mensaje: 'Tanda acotada iniciada.', datos: inicial } });
                } catch (err: any) {
                    return route.fulfill({ status: err.statusCode || 503, headers: headersCors, json: { exito: false, error: err.message } });
                }
            }

            if (req.method() === 'GET') {
                switch (url.pathname) {
                    case '/api/automatizacion/tanda-acotada':
                        return responder(servicioTanda.obtenerProgresoTandaAcotada());
                    case '/api/automatizacion/progreso':
                        return responder({ activo: false, porcentaje: 0, pasos: [] });
                    case '/api/automatizacion/estado':
                        return responder({ activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null });
                    case '/api/automatizacion/historial':
                        return responder([]);
                    case '/api/evaluacion/progreso':
                        return responder({ activo: false, total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 });
                    case '/api/scraping/previsualizacion':
                        return responder({
                            plataformas: [{
                                plataforma: 'jooble', nombre: 'Jooble', habilitada: true, ejecutable: true,
                                terminos: ['desarrollador junior'], ubicacion: ['Remote'], ventanaDias: 30,
                                maxResultados: 50, filtros: {}, advertencias: [],
                                origen: { terminos: 'preferencias', ubicacion: 'defecto' },
                            }],
                        });
                    case '/api/ofertas/sincronizacion': {
                        const visibles = proyectarOfertas();
                        return responder(visibles, 200, {
                            total: visibles.length,
                            total_inicial: visibles.length,
                            max_id: Math.max(0, ...visibles.map(o => o.id)),
                            fecha_corte: new Date().toISOString(),
                            cursor_siguiente: null,
                            completada: true,
                        });
                    }
                    case '/api/ofertas':
                        return responder(proyectarOfertas());
                    case '/api/preferencias':
                        return responder({ priorizar_ofertas_ia: false, bonus_maximo_prioridad_ia: 0 });
                }
            }

            rutasEscritas.push(`${req.method()} ${url.pathname}`);
            return route.abort();
        });

        await page.goto('/?laboratorio=1');
        await expect(page.getByText('Estado de sincronización: completada.', { exact: true })).toBeVisible({ timeout: 10000 });

        // Entrada real del usuario en Panel de control
        const botonTanda = page.getByRole('button', { name: 'Ejecutar tanda acotada de Jooble (hasta 5 ofertas nuevas)' });
        await expect(botonTanda).toBeEnabled();
        await botonTanda.click();

        // Esperamos a estar en medio de la etapa de IA y comprobamos el overlay real de progreso
        await enEvaluacion.espera;
        const modal = page.getByRole('dialog', { name: 'Tanda acotada Jooble en progreso' });
        await expect(modal).toBeVisible({ timeout: 5000 });
        await expect(modal.getByText(/Evaluación IA \(Lote #88\) · \d+ de 5 ofertas procesadas/)).toBeVisible({ timeout: 5000 });
        await expect(modal.getByText(/Solicitudes HTTP IA: \d+\/5/)).toBeVisible();

        // Verificamos que una segunda ejecución concurrente se bloquea con 409 mientras corre la primera
        try {
            await servicioTanda.prepararTandaAcotada({});
        } catch (err: any) {
            rechazoSegundaEjecucion = err.statusCode;
        }
        expect(rechazoSegundaEjecucion).toBe(409);

        // Liberamos la última evaluación y esperamos el cierre completo
        continuarEvaluacion.abrir();
        await ejecucionPromesa;

        await expect(modal).toBeHidden({ timeout: 8000 });

        // Resumen conciliado visible en el panel
        const resumen = page.getByRole('region', { name: 'Resumen de tanda acotada Jooble' });
        await expect(resumen).toBeVisible({ timeout: 8000 });
        await expect(resumen).toContainText('1 petición · 7 crudas · 7 elegibles');
        await expect(resumen).toContainText('5 alta(s) confirmada(s) (IDs: 2001, 2002, 2003, 2004, 2005)');
        await expect(resumen).toContainText('1 duplicada(s) omitida(s) sin tocar históricos');
        await expect(resumen).toContainText('1 omitida(s) por tope');
        await expect(resumen).toContainText('Evaluación IA (Lote: #88): procesadas 5/5 (IDs procesados: 2001, 2002, 2003, 2004, 2005) · evaluadas 4 (IDs evaluados: 2001, 2002, 2003, 2005)');
        await expect(resumen).toContainText('2 aprobada(s) · 1 rechazada(s) · 1 por confirmar · 1 error(es) técnico(s)');
        await expect(resumen).toContainText('4/5 HTTP');

        // Dashboard actualizado con grupos separados (errores técnicos nunca mezclados en rechazadas)
        await expect(page.getByRole('button', { name: 'Aprobadas 2', exact: true })).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('button', { name: 'Rechazadas 1', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Con fallo técnico 1', exact: true })).toBeVisible();

        // Invariantes estrictas en BD y transporte simulados
        expect(llamadasJooble).toEqual([{ keywords: 'desarrollador junior', location: 'Remote', page: 1 }]);
        expect(llamadasDeepSeek).toHaveLength(4); // E2 vetada localmente (Java) sin llamada HTTP
        expect(ofertasDb.find(o => o['id'] === 10)).toEqual(historicaOriginal);
        expect(ofertasDb.find(o => o['id'] === 50)).toEqual(pendienteAjenaOriginal);
        expect(ofertasDb.some(o => o['titulo']?.includes('E6'))).toBe(false);
        expect(rutasEscritas).toEqual(['POST /api/automatizacion/tanda-acotada']);
        expect(bloqueosRed.filter(o => !o.includes('fonts.googleapis.com') && !o.includes('fonts.gstatic.com'))).toEqual([]);
        expect(locksActivos.size).toBe(0);
    } finally {
        continuarEvaluacion.abrir();
        globalThis.fetch = fetchOriginal;
        servicioTanda._resetearEstado();
    }
});
