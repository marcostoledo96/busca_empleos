import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';

const requireNode = createRequire(__filename);
const Module = requireNode('node:module');

function crearSemaforo() {
    let abrir!: () => void;
    const espera = new Promise<void>(resolve => { abrir = resolve; });
    return { espera, abrir };
}

function textoPlano(html: string): string {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// Stub determinista y sin dependencias externas de cheerio.load para ejecutar
// ejecutarScrapingComputrabajo en CI de frontend donde backend/node_modules no existe.
function crearCheerioStub() {
    const load = (html: string) => {
        const $ = (entrada: string) => {
            if (entrada === 'article.box_offer') {
                const articulos = [...html.matchAll(/<article[^>]*class="[^"]*box_offer[^"]*"[^>]*>([\s\S]*?)<\/article>/gi)]
                    .map(m => m[1]);
                return {
                    each: (cb: (_i: number, el: string) => unknown) => {
                        for (let i = 0; i < articulos.length; i++) {
                            if (cb(i, articulos[i]) === false) break;
                        }
                    },
                };
            }
            if (entrada === 'p.mbB') {
                const m = html.match(/<p[^>]*class="[^"]*\bmbB\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
                const valor = m ? textoPlano(m[1]) : '';
                return {
                    first: () => ({ text: () => valor }),
                    text: () => valor,
                };
            }
            if (entrada === 'div.mbB span.tag.base.mb10') {
                const bloque = html.match(/<div[^>]*class="[^"]*\bmbB\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
                const tags = [...bloque.matchAll(/<span[^>]*class="[^"]*tag[^"]*base[^"]*mb10[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)]
                    .map(m => textoPlano(m[1]));
                return {
                    each: (cb: (_i: number, tag: string) => unknown) => {
                        for (let i = 0; i < tags.length; i++) {
                            if (cb(i, tags[i]) === false) break;
                        }
                    },
                };
            }
            // Invocación con elemento o tag extraído en .each()
            const fragmento = String(entrada || '');
            return {
                text: () => textoPlano(fragmento),
                find: (selector: string) => {
                    if (selector === 'h2 a.js-o-link') {
                        const m = fragmento.match(/<h2[^>]*>[\s\S]*?<a[^>]*class="[^"]*js-o-link[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i)
                            || fragmento.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]*)"[^>]*class="[^"]*js-o-link[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
                        return {
                            attr: (nombre: string) => (nombre === 'href' && m ? m[1] : undefined),
                            text: () => (m ? textoPlano(m[2]) : ''),
                        };
                    }
                    if (selector === 'p.fs13.fc_aux.mt15') {
                        const m = fragmento.match(/<p[^>]*class="[^"]*fs13[^"]*fc_aux[^"]*mt15[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
                        return { text: () => (m ? textoPlano(m[1]) : '') };
                    }
                    if (selector === 'p.fs16.fc_base.mt5') {
                        const m = fragmento.match(/<p[^>]*class="[^"]*fs16[^"]*fc_base[^"]*mt5[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
                        const valor = m ? textoPlano(m[1]) : '';
                        return {
                            first: () => ({ text: () => valor }),
                            text: () => valor,
                        };
                    }
                    if (selector === 'p.fs16.fc_base.mt5 span.mr10') {
                        const m = fragmento.match(/<p[^>]*class="[^"]*fs16[^"]*fc_base[^"]*mt5[^"]*"[^>]*>(?:(?!<\/p>)[\s\S])*?<span[^>]*class="[^"]*mr10[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
                        return { text: () => (m ? textoPlano(m[1]) : '') };
                    }
                    return { first: () => ({ text: () => '' }), text: () => '', attr: () => undefined };
                },
            };
        };
        return $;
    };
    return { load };
}

test('tanda acotada Computrabajo recorre extracción → guardado → progreso IA → resultados sin mutar históricos ni evaluar ajenos @tanda170', async ({ page, context }) => {
    test.setTimeout(45000);

    // Entorno estrictamente loopback con proveedores y BD simulados en memoria (sin JOOBLE_API_KEY ni Apify).
    process.env['NODE_ENV'] = 'test';
    delete process.env['JOOBLE_API_KEY'];
    process.env['DEEPSEEK_API_KEY'] = 'clave-deepseek-sintetica-e2e';

    const citaHistorica = '2025-01-15T12:00:00.000Z';
    const citaReciente = new Date().toISOString();
    const hexId = (sufijo: string) => sufijo.padStart(32, '0');
    const rutaOferta = (slug: string, sufijo: string) => `/ofertas-de-trabajo/oferta-de-trabajo-de-${slug}-${hexId(sufijo)}`;
    const urlOferta = (slug: string, sufijo: string) => `https://ar.computrabajo.com${rutaOferta(slug, sufijo)}`;

    const historicaOriginal = Object.freeze({
        id: 10,
        titulo: 'Desarrollador Histórico Computrabajo',
        empresa: 'Histórica SA',
        ubicacion: 'Buenos Aires',
        modalidad: 'remoto',
        descripcion: 'Descripción histórica original intacta.',
        url: urlOferta('desarrollador-historico', '10'),
        plataforma: 'computrabajo',
        nivel_requerido: 'junior',
        identidad_canonica: `computrabajo:${hexId('10')}`,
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
            if (/UPDATE evaluacion_lotes/i.test(sql) && /RETURNING \*/i.test(sql) && params[1] === 88) {
                return { rows: [{ id: 88, estado: params[0] }] };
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
        cheerio: crearCheerioStub(),
        '../config/base-datos': bdMemoria,
        './servicio-notificacion-email': { enviarResumenCiclo: async () => { throw new Error('Correo prohibido en E2E #170'); } },
        '../modelos/ejecucion-busqueda': { listar: async () => [], iniciar: async () => ({ id: 1 }), finalizar: async () => {} },
        '../modelos/configuracion-cron': { obtener: async () => null, guardar: async () => {} },
    };

    const loadOriginal = Module._load;
    let servicioTanda: any;
    let servicioEvaluacion: any;
    let proyeccion: any;
    let deepseekModulo: any;
    try {
        for (const k of Object.keys(requireNode.cache)) {
            if (k.includes('/backend/src/')) delete requireNode.cache[k];
        }
        Module._load = function (id: string, parent: any, ...args: any[]) {
            if (parent?.filename?.includes('/backend/src/') && Object.prototype.hasOwnProperty.call(mocksModulo, id)) {
                return mocksModulo[id];
            }
            return loadOriginal.call(this, id, parent, ...args);
        };
        servicioTanda = requireNode('../../backend/src/servicios/servicio-tanda-acotada.js');
        servicioEvaluacion = requireNode('../../backend/src/servicios/servicio-evaluacion.js');
        proyeccion = requireNode('../../backend/src/servicios/evaluacion/situacion-evaluacion.js');
        deepseekModulo = requireNode('../../backend/src/config/deepseek.js');
    } finally {
        Module._load = loadOriginal;
    }
    servicioTanda._resetearEstado();

    const continuarEvaluacion = crearSemaforo();
    const requisitoJava = 'Java obligatorio como tecnología excluyente del equipo.';
    const avisosComputrabajo = [
        // Duplicado histórico de ID 10 con texto más largo (NO debe mutar ID 10)
        { slug: 'desarrollador-historico', sufijo: '10', titulo: 'Desarrollador Histórico Computrabajo', empresa: 'Otra', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Texto largo nuevo que jamás debe actualizar la oferta histórica.' },
        // 6 nuevas: se insertan 5 y la 6.ª queda omitida por tope
        { slug: 'ts-junior-e1', sufijo: 'e1', titulo: 'Desarrollador TypeScript Junior E1', empresa: 'Alfa', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Buscamos persona junior con TypeScript y Node.js para trabajo remoto en Argentina.' },
        { slug: 'java-junior-e2', sufijo: 'e2', titulo: 'Desarrollador Java Junior E2', empresa: 'Beta', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: requisitoJava },
        { slug: 'web-junior-e3', sufijo: 'e3', titulo: 'Desarrollador Web Junior E3', empresa: 'Gamma', ubicacion: 'Córdoba', modalidad: 'Híbrido', descripcion: 'Consultar el detalle completo en la entrevista técnica.' },
        { slug: 'qa-junior-e4', sufijo: 'e4', titulo: 'QA Tester Junior E4', empresa: 'Delta', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Pruebas manuales y automatizadas de aplicaciones web.' },
        { slug: 'angular-junior-e5', sufijo: 'e5', titulo: 'Frontend Angular Junior E5', empresa: 'Epsilon', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Desarrollo de interfaces modernas con Angular y TypeScript.' },
        { slug: 'node-junior-e6', sufijo: 'e6', titulo: 'Backend Node Junior E6 (6ta alta)', empresa: 'Zeta', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'API REST con Node.js y PostgreSQL para perfil junior.' },
    ];

    const htmlListadoComputrabajo = `<html><body>${avisosComputrabajo.map(a => `
        <article class="box_offer">
            <h2><a class="js-o-link" href="${rutaOferta(a.slug, a.sufijo)}">${a.titulo}</a></h2>
            <p class="fs16 fc_base mt5">${a.empresa}</p>
            <p class="fs16 fc_base mt5"><span class="mr10">${a.ubicacion}</span></p>
            <p class="fs13 fc_aux mt15">Hace 1 día</p>
        </article>
    `).join('')}</body></html>`;

    const detallePorUrl = new Map(avisosComputrabajo.map(a => [
        urlOferta(a.slug, a.sufijo),
        `<html><body><p class="mbB">${a.descripcion}</p><div class="mbB"><span class="tag base mb10">${a.modalidad}</span></div></body></html>`,
    ]));

    const llamadasComputrabajo: string[] = [];
    const llamadasDeepSeek: string[] = [];
    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
        const destino = String(url);
        if (destino.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
            expect(init.redirect).toBe('manual');
            llamadasComputrabajo.push(destino);
            return {
                ok: true, status: 200, headers: { get: () => null },
                text: async () => htmlListadoComputrabajo,
            } as any;
        }
        if (detallePorUrl.has(destino)) {
            expect(init.redirect).toBe('manual');
            llamadasComputrabajo.push(destino);
            return {
                ok: true, status: 200, headers: { get: () => null },
                text: async () => detallePorUrl.get(destino)!,
            } as any;
        }
        if (destino === deepseekModulo.DEEPSEEK_URL) {
            expect(init.redirect).toBe('manual');
            const texto = JSON.parse(init.body).messages[1].content as string;
            llamadasDeepSeek.push(texto);
            if (texto.includes('E5')) await continuarEvaluacion.espera;
            if (texto.includes('E2') && texto.includes(requisitoJava)) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
                            m: false, p: 90, r: 'Java', o: requisitoJava, c: null,
                        }) } }],
                        usage: { prompt_tokens: 410, completion_tokens: 120 },
                    }),
                } as any;
            }
            if (texto.includes('E1') || texto.includes('E5')) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
                            m: true, p: 88, r: 'TypeScript',
                            o: texto.includes('E5') ? 'Desarrollo de interfaces modernas con Angular y TypeScript.'
                                : 'Buscamos persona junior con TypeScript y Node.js para trabajo remoto en Argentina.',
                            c: ['stack_tecnologico', 'TypeScript'],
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
                            m: null, r: 'aviso',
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
                    case '/api/automatizacion/tanda-acotada/captura-ciega': {
                        const tandaParam = url.searchParams.get('tandaId');
                        const cap = servicioTanda.obtenerCapturaCiegaTandaAcotada(tandaParam);
                        return route.fulfill({
                            status: cap.statusCode,
                            headers: { ...headersCors, 'cache-control': 'no-store' },
                            json: cap.disponible
                                ? { exito: true, datos: cap.datos }
                                : { exito: false, codigo: cap.codigo, error: cap.error, datos: cap.datos },
                        });
                    }
                    case '/api/automatizacion/progreso':
                        return responder({ activo: false, porcentaje: 0, pasos: [] });
                    case '/api/automatizacion/estado':
                        return responder({ activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null });
                    case '/api/automatizacion/historial':
                        return responder([]);
                    case '/api/evaluacion/progreso':
                        return responder(servicioEvaluacion.obtenerProgresoEvaluacion());
                    case '/api/scraping/previsualizacion':
                        return responder({
                            plataformas: [{
                                plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: true,
                                terminos: ['desarrollador junior'], ubicacion: ['Argentina'], ventanaDias: 30,
                                maxResultados: 50, filtros: {}, advertencias: [],
                                origen: { terminos: 'preferencias', ubicacion: 'fijo' },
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

        // Jooble deshabilitado no aparece como botón activo de scraping
        await expect(page.getByRole('button', { name: 'Scrapear Jooble', exact: true })).toHaveCount(0);

        // Entrada real del usuario en Panel de control
        const botonTanda = page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' });
        await expect(botonTanda).toBeEnabled();
        await botonTanda.click();

        // Esperamos a estar en medio de la etapa de IA y comprobamos el overlay real de progreso
        await expect.poll(() => llamadasDeepSeek.some(texto => texto.includes('E5')), {
            message: 'La quinta oferta debe llegar a DeepSeek antes de agotar el cupo',
            timeout: 10000,
        }).toBe(true);
        const modal = page.getByRole('dialog', { name: 'Tanda acotada Computrabajo en progreso' });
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

        // Antes de revelar resultados: el resumen operativo está visible pero NO revela decisiones laborales ni refresca el tablero.
        const resumen = page.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' });
        await expect(resumen).toBeVisible({ timeout: 8000 });
        await expect(resumen).toContainText('consulta «desarrollador junior» (Argentina) · 8 peticiones · 7 crudas · 7 elegibles');
        await expect(resumen).toContainText('5 alta(s) confirmada(s)');
        await expect(resumen).toContainText('1 duplicada(s) omitida(s) sin tocar históricos');
        await expect(resumen).toContainText('1 omitida(s) por tope');
        await expect(resumen).toContainText('Evaluación IA (Lote: #88): procesadas 5/5 · resultados laborales ocultos para etiquetado ciego');
        await expect(resumen).not.toContainText('aprobada(s)');
        await expect(resumen).not.toContainText('rechazada(s)');
        await expect(resumen).not.toContainText('por confirmar');
        await expect(resumen).toContainText('5/5 HTTP');
        await expect(resumen).not.toContainText('No se confirmó el cierre persistente del lote de evaluación.');
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Aprobadas 2', exact: true })).toHaveCount(0);

        // La descarga anterior a la revelación incluye los cinco envíos y omite predicciones.
        const esperaDescarga = page.waitForEvent('download');
        await resumen.getByRole('button', { name: 'Descargar captura ciega de la tanda acotada' }).click();
        const descarga = await esperaDescarga;
        expect(descarga.suggestedFilename()).toMatch(/^captura-ciega-tanda-.+\.json$/);
        const rutaArchivo = await descarga.path();
        const fs = requireNode('node:fs');
        const capturaDescargada = JSON.parse(fs.readFileSync(rutaArchivo, 'utf8'));
        expect(capturaDescargada.capturaDisponible).toBe(true);
        expect(capturaDescargada.activa).toBe(false);
        expect(capturaDescargada.intentosHttpIaEsperados).toBe(5);
        expect(capturaDescargada.cantidadCapturadas).toBe(5);
        expect(capturaDescargada.cantidadOfertasUnicas).toBe(5);
        expect(capturaDescargada.entradas.map((e: any) => e.textoExactoEnviado)).toEqual(llamadasDeepSeek);
        expect(JSON.stringify(capturaDescargada)).not.toMatch(/"(porcentaje|porcentaje_match|razon|razon_evaluacion|decision|match|estado_evaluacion)"/);
        await expect(resumen).toContainText('Descarga iniciada de captura ciega (5 intento(s) en 5 oferta(s) única(s), sin predicciones). Verificá el archivo guardado antes de revelar resultados.');

        // Al revelar explícitamente, aparecen el balance completo de #175 y el refresco del dashboard.
        await resumen.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero' }).click();
        await expect(resumen).toContainText('5 alta(s) confirmada(s) (IDs: 2001, 2002, 2003, 2004, 2005)');
        await expect(resumen).toContainText('Evaluación IA (Lote: #88): procesadas 5/5 (IDs procesados: 2001, 2002, 2003, 2004, 2005) · evaluadas 3 (IDs evaluados: 2001, 2002, 2005)');
        await expect(resumen).toContainText('2 aprobada(s) · 1 rechazada(s) · 1 error(es) técnico(s) · 1 sin evaluar');
        expect(ofertasDb.find(o => o['id'] === 2003)).toMatchObject({
            estado_evaluacion: 'pendiente', porcentaje_match: null, firma_criterios_evaluacion: null,
            evaluacion_error_mensaje: 'AVISO_INSUFICIENTE',
        });

        // Dashboard actualizado con grupos separados (errores técnicos nunca mezclados en rechazadas)
        await expect(page.getByRole('button', { name: 'Aprobadas 2', exact: true })).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('button', { name: 'Rechazadas 1', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Con fallo técnico 1', exact: true })).toBeVisible();

        // Invariantes estrictas en BD y transporte simulados
        expect(llamadasComputrabajo).toHaveLength(8); // 1 listado + 7 detalles
        expect(llamadasComputrabajo[0]).toBe('https://www.computrabajo.com.ar/trabajo-de-desarrollador-junior');
        expect(llamadasComputrabajo.some(u => u.includes('jooble.org'))).toBe(false);
        expect(llamadasDeepSeek.map(texto => texto.match(/\bE[1-5]\b/)?.[0])).toEqual(['E1', 'E2', 'E3', 'E4', 'E5']);
        expect(ofertasDb.find(o => o['id'] === 2002)).toMatchObject({
            estado_evaluacion: 'rechazada', porcentaje_match: 90, razon_evaluacion: 'Política obligatoria: «Java».',
        });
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
        for (const k of Object.keys(requireNode.cache)) {
            if (k.includes('/backend/src/')) delete requireNode.cache[k];
        }
    }
});

test('Work P2 ronda 2 #171: conserva recorrido ciego ante recarga y salida/vuelta durante evaluación y tras cierre (1 alta y balance uniforme) @tanda170', async ({ page }) => {
    test.setTimeout(45000);
    const fs = requireNode('node:fs');
    process.env['NODE_ENV'] = 'test';
    delete process.env['JOOBLE_API_KEY'];
    process.env['DEEPSEEK_API_KEY'] = 'clave-e2e-sintetica';

    const locksActivos = new Set<number>();
    const ofertasDb: Array<Record<string, any>> = [];
    let siguienteId = 2001;
    let loteActual = 100;

    const preferencias = {
        id: 1,
        terminos_busqueda: ['desarrollador junior'],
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
            if (/^(?:BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rows: [] };
            if (/SELECT set_config\('statement_timeout'/i.test(sql)) return { rows: [{ set_config: params[0] }] };
            if (/SELECT pg_try_advisory_lock\(\$1\)/i.test(sql)) {
                if (locksActivos.has(params[0])) return { rows: [{ ok: false }] };
                locksActivos.add(params[0]);
                return { rows: [{ ok: true }] };
            }
            if (/SELECT pg_advisory_unlock\(\$1\)/i.test(sql)) {
                locksActivos.delete(params[0]);
                return { rows: [{ pg_advisory_unlock: true }] };
            }
            if (/SELECT \* FROM preferencias/i.test(sql)) return { rows: [{ ...preferencias }] };
            if (/INSERT INTO ofertas[\s\S]*ON CONFLICT DO NOTHING[\s\S]*RETURNING \*/i.test(sql)) {
                const urlCanonica = params[5];
                const identidad = params[15];
                if (ofertasDb.some(o => o['identidad_canonica'] === identidad || o['url'] === urlCanonica)) return { rows: [] };
                const nueva = {
                    id: siguienteId++,
                    titulo: params[0], empresa: params[1], ubicacion: params[2], modalidad: params[3],
                    descripcion: params[4], url: urlCanonica, plataforma: params[6], nivel_requerido: params[7],
                    salario_min: params[8], salario_max: params[9], moneda: params[10], fecha_publicacion: params[11],
                    datos_crudos: params[12] ? JSON.parse(params[12]) : null,
                    origen_descripcion: params[13], descripcion_completitud: params[14], identidad_canonica: identidad,
                    estado_evaluacion: 'pendiente', estado_postulacion: 'no_postulado',
                    razon_evaluacion: null, porcentaje_match: null, evaluacion_error_mensaje: null,
                    firma_criterios_evaluacion: null, explicacion_evaluacion: null,
                    fecha_extraccion: new Date().toISOString(), fecha_ultima_extraccion: new Date().toISOString(),
                    descripcion_modificada_en: null,
                };
                ofertasDb.push(nueva);
                return { rows: [{ ...nueva }] };
            }
            if (/INSERT INTO evaluacion_lotes/i.test(sql)) {
                loteActual += 1;
                return { rows: [{ id: loteActual, total: params[0], modelo_ia: params[1], estado: 'activo' }] };
            }
            if (/UPDATE evaluacion_lotes/i.test(sql) && /RETURNING \*/i.test(sql)) {
                return { rows: [{ id: params[1], estado: params[0] }] };
            }
            if (/UPDATE evaluacion_lotes|SELECT resultado FROM evaluaciones_cache|INSERT INTO evaluaciones_cache/i.test(sql)) {
                return { rows: [] };
            }
            if (/UPDATE ofertas\s+SET estado_evaluacion/i.test(sql)) {
                const fila = ofertasDb.find(o => o['id'] === params[3]);
                if (!fila) return { rows: [] };
                Object.assign(fila, {
                    estado_evaluacion: params[0], razon_evaluacion: params[1], porcentaje_match: params[2],
                    evaluacion_error_mensaje: params[4], prioridad_ia: params[5], puntaje_prioridad_ia: params[6],
                    evidencias_prioridad_ia: params[7] ? JSON.parse(params[7]) : null, version_prioridad_ia: params[8],
                    firma_criterios_evaluacion: params[9], explicacion_evaluacion: params[10] ? JSON.parse(params[10]) : null,
                    fecha_evaluacion: new Date().toISOString(),
                });
                return { rows: [{ ...fila }] };
            }
            throw new Error(`SQL inesperado en E2E #171: ${sql}`);
        },
        connect: async () => ({ query: bdMemoria.query, release: () => {} }),
    };

    const mocksModulo: Record<string, any> = {
        dotenv: { config: () => ({}) },
        'node-cron': { validate: () => true, createTask: () => { throw new Error('Cron prohibido'); } },
        'apify-client': { ApifyClient: class { actor() { throw new Error('Apify prohibido'); } dataset() { throw new Error('Apify prohibido'); } } },
        cheerio: crearCheerioStub(),
        '../config/base-datos': bdMemoria,
        './servicio-notificacion-email': { enviarResumenCiclo: async () => { throw new Error('Correo prohibido'); } },
        '../modelos/ejecucion-busqueda': { listar: async () => [], iniciar: async () => ({ id: 1 }), finalizar: async () => {} },
        '../modelos/configuracion-cron': { obtener: async () => null, guardar: async () => {} },
    };

    const loadOriginal = Module._load;
    let servicioTanda: any;
    let servicioEvaluacion: any;
    let proyeccion: any;
    let deepseekModulo: any;
    try {
        for (const k of Object.keys(requireNode.cache)) {
            if (k.includes('/backend/src/')) delete requireNode.cache[k];
        }
        Module._load = function (id: string, parent: any, ...args: any[]) {
            if (parent?.filename?.includes('/backend/src/') && Object.prototype.hasOwnProperty.call(mocksModulo, id)) {
                return mocksModulo[id];
            }
            return loadOriginal.call(this, id, parent, ...args);
        };
        servicioTanda = requireNode('../../backend/src/servicios/servicio-tanda-acotada.js');
        servicioEvaluacion = requireNode('../../backend/src/servicios/servicio-evaluacion.js');
        proyeccion = requireNode('../../backend/src/servicios/evaluacion/situacion-evaluacion.js');
        deepseekModulo = requireNode('../../backend/src/config/deepseek.js');
    } finally {
        Module._load = loadOriginal;
    }
    servicioTanda._resetearEstado();

    const hexId = (sufijo: string) => sufijo.padStart(32, '0');
    const rutaOferta = (slug: string, sufijo: string) => `/ofertas-de-trabajo/oferta-de-trabajo-de-${slug}-${hexId(sufijo)}`;
    const urlOferta = (slug: string, sufijo: string) => `https://ar.computrabajo.com${rutaOferta(slug, sufijo)}`;

    let avisosActivos: Array<{ slug: string; sufijo: string; titulo: string; empresa: string; ubicacion: string; modalidad: string; descripcion: string }> = [
        { slug: 'ts-unica-a1', sufijo: 'a1', titulo: 'Desarrollador TypeScript Unica U1', empresa: 'UnoSA', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Buscamos persona junior con TypeScript y Node.js para trabajo remoto en Argentina.' },
    ];
    let enEvaluacion = crearSemaforo();
    let continuarEvaluacion = crearSemaforo();
    let pausarEnDeepSeek = true;
    let llamadasDeepSeek: string[] = [];
    let ejecucionPromesa: Promise<any> | null = null;
    const postsTanda: number[] = [];

    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
        const destino = String(url);
        if (destino.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
            const html = `<html><body>${avisosActivos.map(a => `
                <article class="box_offer">
                    <h2><a class="js-o-link" href="${rutaOferta(a.slug, a.sufijo)}">${a.titulo}</a></h2>
                    <p class="fs16 fc_base mt5">${a.empresa}</p>
                    <p class="fs16 fc_base mt5"><span class="mr10">${a.ubicacion}</span></p>
                    <p class="fs13 fc_aux mt15">Hace 1 día</p>
                </article>
            `).join('')}</body></html>`;
            return { ok: true, status: 200, text: async () => html, headers: { get: () => null } } as any;
        }
        const avisoDetalle = avisosActivos.find(a => urlOferta(a.slug, a.sufijo) === destino || destino.endsWith(rutaOferta(a.slug, a.sufijo)));
        if (avisoDetalle) {
            const html = `<html><body><p class="mbB">${avisoDetalle.descripcion}</p><div class="mbB"><span class="tag base mb10">${avisoDetalle.modalidad}</span></div></body></html>`;
            return { ok: true, status: 200, text: async () => html, headers: { get: () => null } } as any;
        }
        if (destino === deepseekModulo.DEEPSEEK_URL) {
            const cuerpo = JSON.parse(init.body);
            const textoUsuario = cuerpo.messages?.[1]?.content || '';
            llamadasDeepSeek.push(textoUsuario);
            if (pausarEnDeepSeek) {
                enEvaluacion.abrir();
                await continuarEvaluacion.espera;
            }
            return {
                ok: true, status: 200, headers: { get: () => null },
                json: async () => ({
                    model: 'deepseek-flash',
                    usage: { prompt_tokens: 280, completion_tokens: 90 },
                    choices: [{
                        finish_reason: 'stop',
                        message: {
                            content: JSON.stringify({
                                m: true, p: 90, r: 'TypeScript',
                                o: 'Buscamos persona junior con TypeScript',
                                c: ['stack_tecnologico', 'TypeScript'],
                            }),
                        },
                    }],
                }),
            } as any;
        }
        throw new Error(`Fetch externo bloqueado en E2E #171: ${destino}`);
    }) as any;

    const proyectarOfertas = () => ofertasDb.map(o => ({
        ...o,
        situacion_evaluacion: proyeccion.obtenerSituacionEvaluacion(o),
        ultimo_intento_evaluacion: proyeccion.obtenerUltimoIntentoEvaluacion(o),
        vigencia_evaluacion: 'vigente',
    }));

    try {
        await page.route('**/*', async route => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.origin === 'http://127.0.0.1:4350') return route.continue();
            if (url.hostname !== 'localhost' || url.port !== '3000') return route.abort();

            const headersCors = {
                'access-control-allow-origin': 'http://127.0.0.1:4350',
                'access-control-allow-methods': 'GET, POST, OPTIONS',
                'access-control-allow-headers': 'content-type, authorization',
            };
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: headersCors });
            const responder = (datos: any, status = 200, extra: Record<string, any> = {}) =>
                route.fulfill({ status, headers: headersCors, json: { exito: true, datos, ...extra } });

            if (req.method() === 'POST' && url.pathname === '/api/automatizacion/tanda-acotada') {
                postsTanda.push(Date.now());
                const preparada = await servicioTanda.prepararTandaAcotada(req.postDataJSON() || {});
                const inicial = servicioTanda.obtenerProgresoTandaAcotada();
                ejecucionPromesa = servicioTanda.ejecutarTandaAcotada(preparada);
                return route.fulfill({ status: 202, headers: headersCors, json: { exito: true, mensaje: 'Tanda acotada iniciada.', datos: inicial } });
            }
            if (req.method() === 'GET') {
                switch (url.pathname) {
                    case '/api/automatizacion/tanda-acotada':
                        return responder(servicioTanda.obtenerProgresoTandaAcotada());
                    case '/api/automatizacion/tanda-acotada/captura-ciega': {
                        const cap = servicioTanda.obtenerCapturaCiegaTandaAcotada(url.searchParams.get('tandaId'));
                        return route.fulfill({
                            status: cap.statusCode,
                            headers: { ...headersCors, 'cache-control': 'no-store' },
                            json: cap.disponible
                                ? { exito: true, datos: cap.datos }
                                : { exito: false, codigo: cap.codigo, error: cap.error, datos: cap.datos },
                        });
                    }
                    case '/api/automatizacion/progreso':
                        return responder({ activo: false, porcentaje: 0, pasos: [] });
                    case '/api/automatizacion/estado':
                        return responder({ activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null });
                    case '/api/automatizacion/historial':
                        return responder([]);
                    case '/api/evaluacion/progreso':
                        return responder(servicioEvaluacion.obtenerProgresoEvaluacion());
                    case '/api/scraping/previsualizacion':
                        return responder({
                            plataformas: [{
                                plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: true,
                                terminos: ['desarrollador junior'], ubicacion: ['Argentina'], ventanaDias: 30,
                                maxResultados: 50, filtros: {}, advertencias: [],
                                origen: { terminos: 'preferencias', ubicacion: 'fijo' },
                            }],
                        });
                    case '/api/ofertas/sincronizacion': {
                        const visibles = proyectarOfertas();
                        return responder(visibles, 200, {
                            total: visibles.length, total_inicial: visibles.length,
                            max_id: Math.max(0, ...visibles.map(o => o.id)),
                            fecha_corte: new Date().toISOString(), cursor_siguiente: null, completada: true,
                        });
                    }
                    case '/api/ofertas':
                        return responder(proyectarOfertas());
                    case '/api/preferencias':
                        return responder({ priorizar_ofertas_ia: false, bonus_maximo_prioridad_ia: 0 });
                }
            }
            return route.abort();
        });

        // ── Escenario A: 1 sola alta aprobada — recarga durante evaluación + salida/vuelta y recarga tras cierre ──
        await page.goto('/?laboratorio=1');
        await expect(page.getByText('Estado de sincronización: completada.', { exact: true })).toBeVisible({ timeout: 10000 });
        await page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' }).click();
        await enEvaluacion.espera;

        // Recargamos EN MEDIO de la evaluación (con /api/evaluacion/progreso activo): no repite POST ni reengancha el progreso general.
        await page.reload();
        const modal = page.getByRole('dialog', { name: 'Tanda acotada Computrabajo en progreso' });
        await expect(modal).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(page.getByText('Total general')).toHaveCount(0);
        await expect(page.getByText('Desarrollador TypeScript Unica U1')).toHaveCount(0);
        expect(postsTanda).toHaveLength(1);

        // Soltamos evaluación y esperamos el cierre completo.
        continuarEvaluacion.abrir();
        await ejecucionPromesa;
        await expect(modal).toBeHidden({ timeout: 8000 });

        // Salida a otra ruta (/salida) y vuelta al dashboard, más una recarga completa tras el cierre: sigue 100 % ciego.
        await page.goto('/salida');
        await page.goto('/?laboratorio=1');
        await page.reload();

        const resumenA = page.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' });
        await expect(resumenA).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(resumenA).toContainText('1 alta(s) confirmada(s)');
        await expect(resumenA).toContainText('resultados laborales ocultos para etiquetado ciego');
        await expect(resumenA).not.toContainText('aprobada(s)');
        await expect(resumenA).not.toContainText('2001');
        await expect(page.getByRole('button', { name: 'Aprobadas 1', exact: true })).toHaveCount(0);
        await expect(page.getByText('Total general')).toHaveCount(0);
        await expect(page.getByText('Seleccionar ofertas para reevaluar')).toHaveCount(0);
        await expect(page.getByText('Desarrollador TypeScript Unica U1')).toHaveCount(0);
        expect(postsTanda).toHaveLength(1);

        // Descarga ciega tras recarga/vuelta sin haber revelado la decisión única.
        const esperaDescargaA = page.waitForEvent('download');
        await resumenA.getByRole('button', { name: 'Descargar captura ciega de la tanda acotada' }).click();
        const descargaA = await esperaDescargaA;
        const capturaA = JSON.parse(fs.readFileSync(await descargaA.path(), 'utf8'));
        expect(capturaA.cantidadCapturadas).toBe(1);
        expect(capturaA.cantidadOfertasUnicas).toBe(1);
        expect(capturaA.entradas.map((e: any) => e.textoExactoEnviado)).toEqual(llamadasDeepSeek);
        expect(JSON.stringify(capturaA)).not.toMatch(/"(porcentaje|porcentaje_match|razon|razon_evaluacion|decision|match|estado_evaluacion)"/);

        // Recién al revelar se muestra el balance de #175 y se actualiza el dashboard.
        await resumenA.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero' }).click();
        await expect(resumenA).toContainText('1 alta(s) confirmada(s) (IDs: 2001)');
        await expect(resumenA).toContainText('1 aprobada(s) · 0 rechazada(s) · 0 error(es) técnico(s)');
        await expect(page.getByRole('button', { name: 'Aprobadas 1', exact: true })).toBeVisible({ timeout: 8000 });
        await expect(page.getByText('Desarrollador TypeScript Unica U1').first()).toBeVisible();

        // ── Escenario B: balance uniforme (2 altas, ambas aprobadas) — recarga tras cierre no revela el grupo ──
        ofertasDb.length = 0;
        llamadasDeepSeek = [];
        pausarEnDeepSeek = false;
        avisosActivos = [
            { slug: 'uniforme-1', sufijo: 'b1', titulo: 'Frontend TypeScript Uniforme B1', empresa: 'Uni1', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Buscamos persona junior con TypeScript y Angular para trabajo remoto en Argentina.' },
            { slug: 'uniforme-2', sufijo: 'b2', titulo: 'Backend Node Uniforme B2', empresa: 'Uni2', ubicacion: 'Buenos Aires', modalidad: 'Remoto', descripcion: 'Buscamos persona junior con TypeScript y Node.js para trabajo remoto en Argentina.' },
        ];
        await page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' }).click();
        await expect(page.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' })).toContainText('2 alta(s) confirmada(s)', { timeout: 10000 });
        await ejecucionPromesa;

        // Recargamos tras el cierre del balance uniforme: ningún contador ni fila revela que 2/2 fueron aprobadas.
        await page.reload();
        const resumenB = page.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' });
        await expect(resumenB).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(resumenB).not.toContainText('aprobada(s)');
        await expect(page.getByRole('button', { name: 'Aprobadas 2', exact: true })).toHaveCount(0);
        await expect(page.getByText('Frontend TypeScript Uniforme B1')).toHaveCount(0);
        await expect(page.getByText('Backend Node Uniforme B2')).toHaveCount(0);
        expect(postsTanda).toHaveLength(2);

        const esperaDescargaB = page.waitForEvent('download');
        await resumenB.getByRole('button', { name: 'Descargar captura ciega de la tanda acotada' }).click();
        const descargaB = await esperaDescargaB;
        const capturaB = JSON.parse(fs.readFileSync(await descargaB.path(), 'utf8'));
        expect(capturaB.cantidadCapturadas).toBe(2);
        expect(capturaB.cantidadOfertasUnicas).toBe(2);
        expect(capturaB.entradas.map((e: any) => e.textoExactoEnviado)).toEqual(llamadasDeepSeek);

        await resumenB.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero' }).click();
        await expect(resumenB).toContainText('2 aprobada(s) · 0 rechazada(s) · 0 error(es) técnico(s)');
        await expect(page.getByRole('button', { name: 'Aprobadas 2', exact: true })).toBeVisible({ timeout: 8000 });
    } finally {
        continuarEvaluacion.abrir();
        globalThis.fetch = fetchOriginal;
        servicioTanda._resetearEstado();
        for (const k of Object.keys(requireNode.cache)) {
            if (k.includes('/backend/src/')) delete requireNode.cache[k];
        }
    }
});

test('Work P2 #171: pérdida del 202, dos pestañas previas, recarga y revelación reinician desde el bloque 1 @tanda170', async ({ page, context }) => {
    test.setTimeout(45000);
    const fs = requireNode('node:fs');
    process.env['NODE_ENV'] = 'test';
    delete process.env['JOOBLE_API_KEY'];
    process.env['DEEPSEEK_API_KEY'] = 'clave-e2e-sintetica';

    const locksActivos = new Set<number>();
    const ofertaPrevia1 = {
        id: 10, titulo: 'Oferta Previa Pagina 1', empresa: 'Prev1', ubicacion: 'Buenos Aires', modalidad: 'Remoto',
        descripcion: 'Oferta previa en pagina 1.', url: 'https://example.invalid/prev-10', plataforma: 'linkedin',
        nivel_requerido: 'junior', identidad_canonica: 'linkedin:prev-10', estado_evaluacion: 'aprobada',
        estado_postulacion: 'no_postulado', razon_evaluacion: 'OK', porcentaje_match: 80, evaluacion_error_mensaje: null,
        firma_criterios_evaluacion: 'f1',
        explicacion_evaluacion: {
            cumplidos: [{ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript', evidencia_perfil: 'TypeScript', explicacion: 'Cumple' }],
            no_cumplidos: [],
            exclusiones: [],
            por_confirmar: [],
        },
        fecha_evaluacion: new Date().toISOString(),
        fecha_extraccion: new Date().toISOString(), fecha_ultima_extraccion: new Date().toISOString(), descripcion_modificada_en: null,
    };
    const ofertaPrevia2 = {
        ...ofertaPrevia1, id: 11, titulo: 'Oferta Previa Pagina 2', empresa: 'Prev2',
        url: 'https://example.invalid/prev-11', identidad_canonica: 'linkedin:prev-11',
    };
    const ofertasDb: Array<Record<string, any>> = [structuredClone(ofertaPrevia1), structuredClone(ofertaPrevia2)];
    let siguienteId = 2001;
    let loteActual = 200;

    const preferencias = {
        id: 1,
        terminos_busqueda: ['desarrollador junior'],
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
            if (/^(?:BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rows: [] };
            if (/SELECT set_config\('statement_timeout'/i.test(sql)) return { rows: [{ set_config: params[0] }] };
            if (/SELECT pg_try_advisory_lock\(\$1\)/i.test(sql)) {
                if (locksActivos.has(params[0])) return { rows: [{ ok: false }] };
                locksActivos.add(params[0]);
                return { rows: [{ ok: true }] };
            }
            if (/SELECT pg_advisory_unlock\(\$1\)/i.test(sql)) {
                locksActivos.delete(params[0]);
                return { rows: [{ pg_advisory_unlock: true }] };
            }
            if (/SELECT \* FROM preferencias/i.test(sql)) return { rows: [{ ...preferencias }] };
            if (/INSERT INTO ofertas[\s\S]*ON CONFLICT DO NOTHING[\s\S]*RETURNING \*/i.test(sql)) {
                const urlCanonica = params[5];
                const identidad = params[15];
                if (ofertasDb.some(o => o['identidad_canonica'] === identidad || o['url'] === urlCanonica)) return { rows: [] };
                const nueva = {
                    id: siguienteId++, titulo: params[0], empresa: params[1], ubicacion: params[2], modalidad: params[3],
                    descripcion: params[4], url: urlCanonica, plataforma: params[6], nivel_requerido: params[7],
                    salario_min: params[8], salario_max: params[9], moneda: params[10], fecha_publicacion: params[11],
                    datos_crudos: params[12] ? JSON.parse(params[12]) : null,
                    origen_descripcion: params[13], descripcion_completitud: params[14], identidad_canonica: identidad,
                    estado_evaluacion: 'pendiente', estado_postulacion: 'no_postulado',
                    razon_evaluacion: null, porcentaje_match: null, evaluacion_error_mensaje: null,
                    firma_criterios_evaluacion: null, explicacion_evaluacion: null,
                    fecha_extraccion: new Date().toISOString(), fecha_ultima_extraccion: new Date().toISOString(),
                    descripcion_modificada_en: null,
                };
                ofertasDb.push(nueva);
                return { rows: [{ ...nueva }] };
            }
            if (/INSERT INTO evaluacion_lotes/i.test(sql)) {
                loteActual += 1;
                return { rows: [{ id: loteActual, total: params[0], modelo_ia: params[1], estado: 'activo' }] };
            }
            if (/UPDATE evaluacion_lotes/i.test(sql) && /RETURNING \*/i.test(sql)) {
                return { rows: [{ id: params[1], estado: params[0] }] };
            }
            if (/UPDATE evaluacion_lotes|SELECT resultado FROM evaluaciones_cache|INSERT INTO evaluaciones_cache/i.test(sql)) {
                return { rows: [] };
            }
            if (/UPDATE ofertas\s+SET estado_evaluacion/i.test(sql)) {
                const fila = ofertasDb.find(o => o['id'] === params[3]);
                if (!fila) return { rows: [] };
                Object.assign(fila, {
                    estado_evaluacion: params[0], razon_evaluacion: params[1], porcentaje_match: params[2],
                    evaluacion_error_mensaje: params[4], prioridad_ia: params[5], puntaje_prioridad_ia: params[6],
                    evidencias_prioridad_ia: params[7] ? JSON.parse(params[7]) : null, version_prioridad_ia: params[8],
                    firma_criterios_evaluacion: params[9], explicacion_evaluacion: params[10] ? JSON.parse(params[10]) : null,
                    fecha_evaluacion: new Date().toISOString(),
                });
                return { rows: [{ ...fila }] };
            }
            throw new Error(`SQL inesperado en E2E #171 ronda 3: ${sql}`);
        },
        connect: async () => ({ query: bdMemoria.query, release: () => {} }),
    };

    const mocksModulo: Record<string, any> = {
        dotenv: { config: () => ({}) },
        'node-cron': { validate: () => true, createTask: () => { throw new Error('Cron prohibido'); } },
        'apify-client': { ApifyClient: class { actor() { throw new Error('Apify prohibido'); } dataset() { throw new Error('Apify prohibido'); } } },
        cheerio: crearCheerioStub(),
        '../config/base-datos': bdMemoria,
        './servicio-notificacion-email': { enviarResumenCiclo: async () => { throw new Error('Correo prohibido'); } },
        '../modelos/ejecucion-busqueda': { listar: async () => [], iniciar: async () => ({ id: 1 }), finalizar: async () => {} },
        '../modelos/configuracion-cron': { obtener: async () => null, guardar: async () => {} },
    };

    const loadOriginal = Module._load;
    let servicioTanda: any;
    let servicioEvaluacion: any;
    let proyeccion: any;
    let deepseekModulo: any;
    try {
        for (const k of Object.keys(requireNode.cache)) {
            if (k.includes('/backend/src/')) delete requireNode.cache[k];
        }
        Module._load = function (id: string, parent: any, ...args: any[]) {
            if (parent?.filename?.includes('/backend/src/') && Object.prototype.hasOwnProperty.call(mocksModulo, id)) {
                return mocksModulo[id];
            }
            return loadOriginal.call(this, id, parent, ...args);
        };
        servicioTanda = requireNode('../../backend/src/servicios/servicio-tanda-acotada.js');
        servicioEvaluacion = requireNode('../../backend/src/servicios/servicio-evaluacion.js');
        proyeccion = requireNode('../../backend/src/servicios/evaluacion/situacion-evaluacion.js');
        deepseekModulo = requireNode('../../backend/src/config/deepseek.js');
    } finally {
        Module._load = loadOriginal;
    }
    servicioTanda._resetearEstado();

    const hexId = (sufijo: string) => sufijo.padStart(32, '0');
    const rutaOferta = (slug: string, sufijo: string) => `/ofertas-de-trabajo/oferta-de-trabajo-de-${slug}-${hexId(sufijo)}`;
    const urlOferta = (slug: string, sufijo: string) => `https://ar.computrabajo.com${rutaOferta(slug, sufijo)}`;
    let aviso = {
        slug: 'ts-post-corte-c1', sufijo: 'c1', titulo: 'Desarrollador TypeScript PostCorte C1',
        empresa: 'PostCorteSA', ubicacion: 'Buenos Aires', modalidad: 'Remoto',
        descripcion: 'Buscamos persona junior con TypeScript y Node.js para trabajo remoto en Argentina.',
    };
    let llamadasDeepSeek: string[] = [];
    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
        const destino = String(url);
        if (destino.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
            const html = `<html><body><article class="box_offer"><h2><a class="js-o-link" href="${rutaOferta(aviso.slug, aviso.sufijo)}">${aviso.titulo}</a></h2><p class="fs16 fc_base mt5">${aviso.empresa}</p><p class="fs16 fc_base mt5"><span class="mr10">${aviso.ubicacion}</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article></body></html>`;
            return { ok: true, status: 200, text: async () => html, headers: { get: () => null } } as any;
        }
        if (destino === urlOferta(aviso.slug, aviso.sufijo) || destino.endsWith(rutaOferta(aviso.slug, aviso.sufijo))) {
            const html = `<html><body><p class="mbB">${aviso.descripcion}</p><div class="mbB"><span class="tag base mb10">${aviso.modalidad}</span></div></body></html>`;
            return { ok: true, status: 200, text: async () => html, headers: { get: () => null } } as any;
        }
        if (destino === deepseekModulo.DEEPSEEK_URL) {
            const cuerpo = JSON.parse(init.body);
            llamadasDeepSeek.push(cuerpo.messages?.[1]?.content || '');
            return {
                ok: true, status: 200, headers: { get: () => null },
                json: async () => ({
                    model: 'deepseek-flash',
                    usage: { prompt_tokens: 280, completion_tokens: 90 },
                    choices: [{
                        finish_reason: 'stop',
                        message: {
                            content: JSON.stringify({
                                m: true, p: 90, r: 'TypeScript',
                                o: 'Buscamos persona junior con TypeScript',
                                c: ['stack_tecnologico', 'TypeScript'],
                            }),
                        },
                    }],
                }),
            } as any;
        }
        throw new Error(`Fetch externo bloqueado en E2E #171 ronda 3: ${destino}`);
    }) as any;

    const proyectar = (lista: Array<Record<string, any>>) => lista.map(o => ({
        ...o,
        situacion_evaluacion: proyeccion.obtenerSituacionEvaluacion(o),
        ultimo_intento_evaluacion: proyeccion.obtenerUltimoIntentoEvaluacion(o),
        vigencia_evaluacion: 'vigente',
    }));

    const pagina2Semaforo = crearSemaforo();
    const pagina2Solicitada = crearSemaforo();
    const getRecargaSemaforo = crearSemaforo();
    const getRecargaSolicitado = crearSemaforo();
    const cursoresSync: Array<string | null> = [];
    const pagina2ParSolicitada = crearSemaforo();
    const pagina2ParContestada = crearSemaforo();
    const previsualizacionParSolicitada = crearSemaforo();
    const previsualizacionParSemaforo = crearSemaforo();
    const previsualizacionParContestada = crearSemaforo();
    const cursoresPar: Array<string | null> = [];
    let retenerPrevisualizacionPar = false;
    const par = await context.newPage();
    const postsTanda: number[] = [];
    let ejecucionPromesa: Promise<any> | null = null;
    let bloquearPagina2 = true;
    let retenerGetRecarga = false;

    try {
        await context.route('**/*', async route => {
            const req = route.request();
            const esPar = req.frame().page() === par;
            const url = new URL(req.url());
            if (url.origin === 'http://127.0.0.1:4350') return route.continue();
            if (url.hostname !== 'localhost' || url.port !== '3000') return route.abort();

            const headersCors = {
                'access-control-allow-origin': 'http://127.0.0.1:4350',
                'access-control-allow-methods': 'GET, POST, OPTIONS',
                'access-control-allow-headers': 'content-type, authorization',
            };
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: headersCors });
            const responder = (datos: any, status = 200, extra: Record<string, any> = {}) =>
                route.fulfill({ status, headers: headersCors, json: { exito: true, datos, ...extra } });

            if (req.method() === 'POST' && url.pathname === '/api/automatizacion/tanda-acotada') {
                postsTanda.push(Date.now());
                const preparada = await servicioTanda.prepararTandaAcotada(req.postDataJSON() || {});
                ejecucionPromesa = servicioTanda.ejecutarTandaAcotada(preparada);
                // Simulamos pérdida de la respuesta 202 cuando el servidor YA aceptó y lanzó la tanda.
                return route.abort('failed');
            }
            if (req.method() === 'GET') {
                switch (url.pathname) {
                    case '/api/automatizacion/tanda-acotada':
                        if (retenerGetRecarga) {
                            retenerGetRecarga = false;
                            getRecargaSolicitado.abrir();
                            await getRecargaSemaforo.espera;
                        }
                        return responder(servicioTanda.obtenerProgresoTandaAcotada());
                    case '/api/automatizacion/tanda-acotada/captura-ciega': {
                        const cap = servicioTanda.obtenerCapturaCiegaTandaAcotada(url.searchParams.get('tandaId'));
                        return route.fulfill({
                            status: cap.statusCode,
                            headers: { ...headersCors, 'cache-control': 'no-store' },
                            json: cap.disponible
                                ? { exito: true, datos: cap.datos }
                                : { exito: false, codigo: cap.codigo, error: cap.error, datos: cap.datos },
                        });
                    }
                    case '/api/automatizacion/progreso':
                        return responder({ activo: false, porcentaje: 0, pasos: [] });
                    case '/api/automatizacion/estado':
                        return responder({ activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null });
                    case '/api/automatizacion/historial':
                        return responder([]);
                    case '/api/evaluacion/progreso':
                        return responder(servicioEvaluacion.obtenerProgresoEvaluacion());
                    case '/api/scraping/previsualizacion': {
                        const retener = esPar && retenerPrevisualizacionPar;
                        if (retener) {
                            retenerPrevisualizacionPar = false;
                            previsualizacionParSolicitada.abrir();
                            await previsualizacionParSemaforo.espera;
                        }
                        await responder({
                            plataformas: [{
                                plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: true,
                                terminos: ['desarrollador junior'], ubicacion: ['Argentina'], ventanaDias: 30,
                                maxResultados: 50, filtros: {}, advertencias: [],
                                origen: { terminos: 'preferencias', ubicacion: 'fijo' },
                            }],
                        });
                        if (retener) previsualizacionParContestada.abrir();
                        return;
                    }
                    case '/api/ofertas/sincronizacion': {
                        const cursor = url.searchParams.get('cursor');
                        (esPar ? cursoresPar : cursoresSync).push(cursor);
                        if (bloquearPagina2 && !cursor) {
                            return responder(proyectar([ofertaPrevia1]), 200, {
                                total: 1, total_inicial: 2, max_id: 11,
                                fecha_corte: '2026-12-18T10:00:00.000Z',
                                cursor_siguiente: 'cursor-corte-max-11',
                                completada: false,
                            });
                        }
                        if (cursor === 'cursor-corte-max-11') {
                            (esPar ? pagina2ParSolicitada : pagina2Solicitada).abrir();
                            await pagina2Semaforo.espera;
                            // Un servidor real con cursor-corte-max-11 sólo devolvería hasta max_id=11 (omitiendo ID 2001).
                            await responder(proyectar([ofertaPrevia2]), 200, {
                                total: 1, total_inicial: 2, max_id: 11,
                                fecha_corte: '2026-12-18T10:00:00.000Z',
                                cursor_siguiente: null,
                                completada: true,
                            }).finally(() => { if (esPar) pagina2ParContestada.abrir(); });
                            return;
                        }
                        const todas = proyectar(ofertasDb);
                        return responder(todas, 200, {
                            total: todas.length, total_inicial: todas.length,
                            max_id: Math.max(0, ...todas.map(o => o.id)),
                            fecha_corte: new Date().toISOString(),
                            cursor_siguiente: null,
                            completada: true,
                        });
                    }
                    case '/api/ofertas':
                        return responder(proyectar(ofertasDb));
                    case '/api/preferencias':
                        return responder({ priorizar_ofertas_ia: false, bonus_maximo_prioridad_ia: 0 });
                }
            }
            return route.abort();
        });

        await page.goto('/?laboratorio=1');
        // Esperamos a que el bloque 1 haya llegado y el bloque 2 (con cursor-corte-max-11) esté en vuelo.
        await pagina2Solicitada.espera;
        expect(cursoresSync).toEqual([null, 'cursor-corte-max-11']);

        await par.goto('/?laboratorio=1');
        await pagina2ParSolicitada.espera;
        const inicioPar = par.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' });
        await expect(inicioPar).toBeEnabled();
        retenerPrevisualizacionPar = true;
        await inicioPar.click();
        await previsualizacionParSolicitada.espera;

        // Ambas pestañas pidieron iniciar; la segunda recibe la previsualización después de que la primera reservó la marca.
        await page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' }).click();
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible({ timeout: 8000 });
        await ejecucionPromesa;
        bloquearPagina2 = false;
        previsualizacionParSemaforo.abrir();
        pagina2Semaforo.abrir();
        await previsualizacionParContestada.espera;
        await pagina2ParContestada.espera;
        await expect(par.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(inicioPar).toBeDisabled();
        await expect(par.getByText('Total general', { exact: true })).toHaveCount(0);
        await expect(par.getByText('Detalle de sincronización', { exact: true })).toHaveCount(0);
        await expect(par.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' })).toHaveCount(0);
        await expect(par.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' })).toHaveCount(0);
        await expect(par.getByRole('button', { name: /^Aprobadas/ })).toHaveCount(0);
        await expect(par.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero' })).toHaveCount(0);
        await expect(par.getByText('Oferta Previa Pagina 2')).toHaveCount(0);
        await expect(par.getByText('Desarrollador TypeScript PostCorte C1')).toHaveCount(0);
        expect(postsTanda).toHaveLength(1);

        // 1) Sin recargar (misma instancia de Dashboard que tenía cursor-corte-max-11): concilia por GET, descarga y revela desde bloque 1 (cursor null).
        await page.getByRole('button', { name: 'Consultar estado de tanda acotada' }).click();
        const resumen = page.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' });
        await expect(resumen).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(resumen).toContainText('1 alta(s) confirmada(s)');
        await expect(resumen).not.toContainText('aprobada(s)');
        await expect(page.getByText('Desarrollador TypeScript PostCorte C1')).toHaveCount(0);
        expect(postsTanda).toHaveLength(1);

        const esperaDescarga = page.waitForEvent('download');
        await resumen.getByRole('button', { name: 'Descargar captura ciega de la tanda acotada' }).click();
        const descarga = await esperaDescarga;
        const captura = JSON.parse(fs.readFileSync(await descarga.path(), 'utf8'));
        expect(captura.cantidadCapturadas).toBe(1);
        expect(captura.entradas.map((e: any) => e.textoExactoEnviado)).toEqual(llamadasDeepSeek);

        // Al revelar en la misma instancia, la primera petición va SIN cursor anterior (null) y trae el alta ID 2001 posterior al corte.
        const cantidadAntesRevelar = cursoresSync.length;
        await resumen.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero' }).click();
        await expect(page.getByRole('button', { name: 'Aprobadas 3', exact: true })).toBeVisible({ timeout: 8000 });
        await expect(page.getByText('Oferta Previa Pagina 2').first()).toBeVisible();
        await expect(page.getByText('Desarrollador TypeScript PostCorte C1').first()).toBeVisible();
        expect(cursoresSync[cantidadAntesRevelar]).toBeNull();
        await expect(par.getByRole('button', { name: 'Aprobadas 3', exact: true })).toBeVisible();
        await expect(par.getByText('Desarrollador TypeScript PostCorte C1').first()).toBeVisible();
        await expect(inicioPar).toBeEnabled();
        expect(cursoresPar).toEqual([null, 'cursor-corte-max-11', null]);
        await par.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
        const ofertaPar = par.getByRole('region', { name: 'Selección para reevaluación' })
            .getByRole('row', { name: /Desarrollador TypeScript PostCorte C1/ });
        await ofertaPar.getByRole('checkbox').check();
        await expect(par.getByRole('button', { name: 'Volver a evaluar seleccionadas' })).toBeEnabled();
        expect(postsTanda).toHaveLength(1);
        await par.close();

        // 2) Pérdida del 202 seguida de recarga completa con GET retenido y previsualización resuelta: bloquea nuevo inicio mientras concilia y tras cierre sin revelar.
        llamadasDeepSeek = [];
        aviso = {
            slug: 'ts-recarga-sin-202-c2', sufijo: 'c2', titulo: 'Desarrollador TypeScript RecargaSin202 C2',
            empresa: 'Sin202SA', ubicacion: 'Buenos Aires', modalidad: 'Remoto',
            descripcion: 'Buscamos persona junior con TypeScript y Angular para trabajo remoto en Argentina.',
        };
        await page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' }).click();
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible({ timeout: 8000 });
        await ejecucionPromesa;

        retenerGetRecarga = true;
        await page.reload();
        await getRecargaSolicitado.espera;
        const botonInicio = page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' });
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible({ timeout: 8000 });
        await expect(botonInicio).toBeDisabled();
        expect(postsTanda).toHaveLength(2);

        // Soltamos el GET de rehidratación: tanda cerrada sin revelar mantiene el botón bloqueado y la captura intacta.
        getRecargaSemaforo.abrir();
        const resumen2 = page.getByRole('region', { name: 'Resumen de tanda acotada Computrabajo' });
        await expect(resumen2).toBeVisible({ timeout: 8000 });
        await expect(page.getByRole('status', { name: 'Modo etiquetado ciego activo' })).toBeVisible();
        await expect(botonInicio).toBeDisabled();
        await expect(resumen2).toContainText('1 alta(s) confirmada(s)');
        await expect(resumen2).not.toContainText('aprobada(s)');
        await expect(page.getByText('Desarrollador TypeScript RecargaSin202 C2')).toHaveCount(0);
        expect(postsTanda).toHaveLength(2);

        const esperaDescarga2 = page.waitForEvent('download');
        await resumen2.getByRole('button', { name: 'Descargar captura ciega de la tanda acotada' }).click();
        const descarga2 = await esperaDescarga2;
        const captura2 = JSON.parse(fs.readFileSync(await descarga2.path(), 'utf8'));
        expect(captura2.cantidadCapturadas).toBe(1);
        expect(captura2.entradas.map((e: any) => e.textoExactoEnviado)).toEqual(llamadasDeepSeek);

        await resumen2.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero' }).click();
        await expect(page.getByRole('button', { name: 'Aprobadas 4', exact: true })).toBeVisible({ timeout: 8000 });
        await expect(page.getByText('Desarrollador TypeScript RecargaSin202 C2').first()).toBeVisible();
        await expect(botonInicio).toBeEnabled();
    } finally {
        getRecargaSemaforo.abrir();
        pagina2Semaforo.abrir();
        previsualizacionParSemaforo.abrir();
        globalThis.fetch = fetchOriginal;
        servicioTanda._resetearEstado();
        for (const k of Object.keys(requireNode.cache)) {
            if (k.includes('/backend/src/')) delete requireNode.cache[k];
        }
    }
});

for (const aceptada of [false, true]) {
    test(`#171: una consulta manual demorada recupera la selección tras ${aceptada ? 'revelar' : 'un rechazo'} @tanda170`, async ({ page }) => {
        const manualEnVuelo = crearSemaforo();
        const entregarManual = crearSemaforo();
        const cierreEnVuelo = crearSemaforo();
        const entregarCierre = crearSemaforo();
        const oferta = {
            id: 42, titulo: 'Oferta sintética vigente', plataforma: 'computrabajo', estado_postulacion: 'no_postulado',
            estado_evaluacion: 'aprobada', situacion_evaluacion: 'aprobada', fecha_extraccion: new Date().toISOString(),
        };
        const inactivo = { activo: false, estado: 'inactivo', total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 };
        const tanda = { tandaId: 'tanda-reevaluacion', activo: false, estado: 'completada', porcentaje: 100, pasos: [] };
        const posts: string[] = [];
        let lecturasEvaluacion = 0;
        await page.route('**/*', async ruta => {
            const req = ruta.request();
            const url = new URL(req.url());
            if (url.origin === 'http://127.0.0.1:4350') return ruta.continue();
            if (url.origin !== 'http://localhost:3000') return ruta.abort();
            const headers = {
                'access-control-allow-origin': 'http://127.0.0.1:4350',
                'access-control-allow-methods': 'GET, POST, OPTIONS',
                'access-control-allow-headers': 'content-type, authorization',
            };
            if (req.method() === 'OPTIONS') return ruta.fulfill({ status: 204, headers });
            const responder = (datos: unknown, extra = {}) => ruta.fulfill({ headers, json: { exito: true, datos, ...extra } });
            const rechazar = () => ruta.fulfill({ status: 409, headers, json: { exito: false, error: 'Rechazo sintético' } });
            if (req.method() === 'POST') {
                posts.push(url.pathname);
                if (aceptada && url.pathname === '/api/automatizacion/tanda-acotada') return responder(tanda);
                return rechazar();
            }
            switch (url.pathname) {
                case '/api/evaluacion/progreso':
                    if (++lecturasEvaluacion === 2) {
                        manualEnVuelo.abrir();
                        await entregarManual.espera;
                        return responder({ ...inactivo, activo: true, estado: 'activo' });
                    }
                    return responder(inactivo);
                case '/api/ofertas/sincronizacion':
                    return responder([oferta], { total: 1, total_inicial: 1, max_id: 42, fecha_corte: oferta.fecha_extraccion, cursor_siguiente: null, completada: true });
                case '/api/scraping/previsualizacion':
                    return responder({ plataformas: [{ plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: true, advertencias: [] }] });
                case '/api/automatizacion/tanda-acotada':
                    cierreEnVuelo.abrir();
                    await entregarCierre.espera;
                    return responder(tanda);
                case '/api/automatizacion/progreso': return responder({ activo: false, porcentaje: 0, pasos: [] });
                case '/api/automatizacion/estado': return responder({ activo: false });
                case '/api/automatizacion/historial': return responder([]);
                case '/api/preferencias': return responder({ priorizar_ofertas_ia: false });
            }
            return ruta.abort();
        });

        try {
            await page.goto('/?laboratorio=1');
            const entrada = page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true });
            const modo = page.getByRole('region', { name: 'Selección para reevaluación' });
            const seleccionar = () => modo.getByRole('row', { name: /Oferta sintética vigente/ }).getByRole('checkbox');
            await entrada.click();
            await seleccionar().check();
            await modo.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
            await modo.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();

            const consultar = page.getByRole('button', { name: 'Consultar estado de evaluación', exact: true });
            await consultar.click();
            await manualEnVuelo.espera;
            await expect(consultar).toHaveText('Consultando estado…');
            await page.getByRole('button', { name: 'Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)' }).click();
            if (aceptada) {
                const modoCiego = page.getByRole('status', { name: 'Modo etiquetado ciego activo' });
                await expect(modoCiego).toBeVisible();
                const revelar = page.getByRole('button', { name: 'Revelar resultados de la tanda acotada y actualizar tablero', includeHidden: true });
                // Un POST terminal todavía debe confirmarse mediante el seguimiento de la tanda.
                await cierreEnVuelo.espera;
                await expect(revelar).toBeDisabled();
                await expect(entrada).toHaveCount(0);
                expect(lecturasEvaluacion).toBe(2);
                entregarCierre.abrir();
                await expect(revelar).toBeEnabled();
                await revelar.click();
                await expect(modoCiego).toHaveCount(0);
                await expect.poll(() => lecturasEvaluacion).toBe(3);
            } else {
                await expect(page.getByRole('alert').filter({ hasText: 'Rechazo sintético' }).first()).toBeVisible();
            }
            entregarManual.abrir();
            await expect(consultar).toHaveCount(0);
            await entrada.click();
            await expect(seleccionar()).toBeEnabled();
            expect(lecturasEvaluacion).toBe(3);
            expect(posts).toEqual(['/api/evaluacion/ejecutar', '/api/automatizacion/tanda-acotada']);
        } finally {
            entregarCierre.abrir();
            entregarManual.abrir();
        }
    });
}
