'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'),
    consultarDeepSeek: jest.fn(),
}));
jest.mock('../../src/utils/bloqueo-concurrente', () => ({
    CLAVES: { EVALUACION_OFERTAS: 'evaluacion_ofertas' },
    intentarAdquirirLock: jest.fn(),
    liberarBloqueoSeguro: jest.fn(),
}));

const pool = require('../../src/config/base-datos');
const deepseek = require('../../src/config/deepseek');
const bloqueo = require('../../src/utils/bloqueo-concurrente');
const modeloOferta = require('../../src/modelos/oferta');
const modeloPreferencia = require('../../src/modelos/preferencia');
const evaluacionCache = require('../../src/modelos/evaluacion-cache');
const evaluacionLote = require('../../src/modelos/evaluacion-lote');
const controladorOfertas = require('../../src/controladores/controlador-ofertas');
const controladorEvaluacion = require('../../src/controladores/controlador-evaluacion');
const servicioEvaluacion = require('../../src/servicios/servicio-evaluacion');
const { ordenarOfertasPorPrioridadIa } = require('../../src/servicios/servicio-ranking-ofertas');
const { normalizarOfertaGoogleJobs } = require('../../src/servicios/servicio-normalizacion');
const { construirInstruccionesDesdePreferencias, construirPromptEvaluacion } = require('../../src/servicios/evaluacion/entradas-evaluacion');
const { construirIdentidadEvaluacion, crearFirmaCriterios, crearHash, construirEntradaOferta, VERSION_CONTRATO_EVALUACION } = require('../../src/servicios/evaluacion/identidad-evaluacion');
const { AVISO_INSUFICIENTE, REEVALUACION_SOLICITADA, obtenerSituacionEvaluacion, obtenerUltimoIntentoEvaluacion } = require('../../src/servicios/evaluacion/situacion-evaluacion');
const {
    PERFIL_BASE_SINTETICO,
    RUBRICA_ENTREGA_2_177,
    simularDeepSeekPorMensajes,
    clasificarResultadoEvaluacion,
    calcularMetricasRubrica,
} = require('../fixtures/rubrica-entrega-2-177');

let filas;
let cache;
let lotes;
let prefs;

function crearRes() {
    const res = {
        statusCode: 200,
        body: null,
        status: jest.fn(code => { res.statusCode = code; return res; }),
        json: jest.fn(payload => { res.body = payload; return res; }),
    };
    return res;
}

function instalarPoolSintetico() {
    pool.connect.mockImplementation(async () => ({
        query: jest.fn(async (sql, params) => pool.query(sql, params)),
        release: jest.fn(),
    }));

    pool.query.mockImplementation(async (sql, params = []) => {
        if (sql.includes('SELECT * FROM preferencias') || sql.includes('FROM preferencias')) {
            return { rows: [structuredClone(prefs)] };
        }
        if (sql.includes('SELECT resultado FROM evaluaciones_cache')) {
            const [hashOferta, hashPrefs, modelo] = params;
            const entry = cache.get(`${hashOferta}|${hashPrefs}|${modelo}`);
            return { rows: entry ? [{ resultado: structuredClone(entry) }] : [] };
        }
        if (sql.includes('INSERT INTO evaluaciones_cache')) {
            const [hashOferta, hashPrefs, modelo, resultadoJson] = params;
            cache.set(`${hashOferta}|${hashPrefs}|${modelo}`, JSON.parse(resultadoJson));
            return { rows: [] };
        }
        if (sql.includes('INSERT INTO evaluacion_lotes')) {
            const lote = { id: lotes.length + 1, total: params[0], evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0, estado: 'activo' };
            lotes.push(lote);
            return { rows: [structuredClone(lote)] };
        }
        if (sql.includes('UPDATE evaluacion_lotes') && sql.includes('SET evaluadas')) {
            return { rows: [{ id: lotes.at(-1)?.id || 1 }] };
        }
        if (sql.includes('UPDATE evaluacion_lotes') && sql.includes('SET estado')) {
            const lote = lotes.find(item => item.id === params[1]);
            if (lote) lote.estado = params[0];
            return { rows: lote ? [structuredClone(lote)] : [] };
        }
        if (sql.includes('SELECT') && sql.includes('FROM evaluacion_lotes')) {
            return { rows: lotes.length ? [structuredClone(lotes.at(-1))] : [] };
        }
        if (sql.includes('FROM ofertas') && sql.includes("estado_evaluacion = 'pendiente'") && sql.includes('evaluacion_error_mensaje IS DISTINCT FROM')) {
            const excluye = params[0];
            return {
                rows: filas
                    .filter(o => o.estado_evaluacion === 'pendiente' && o.evaluacion_error_mensaje !== excluye)
                    .map(o => structuredClone(o)),
            };
        }
        if (sql.includes('FROM ofertas') && sql.includes("BTRIM(evaluacion_error_mensaje")) {
            return {
                rows: filas.filter(o => {
                    const msg = typeof o.evaluacion_error_mensaje === 'string' ? o.evaluacion_error_mensaje.trim() : '';
                    return o.estado_evaluacion === 'pendiente'
                        && msg !== ''
                        && msg !== 'REEVALUACION_SOLICITADA'
                        && msg !== 'AVISO_INSUFICIENTE'
                        && o.firma_criterios_evaluacion == null
                        && o.porcentaje_match == null
                        && o.estado_postulacion === 'no_postulado'
                        && o.fecha_postulacion == null
                        && o.nota_postulacion == null;
                }).map(o => structuredClone(o)),
            };
        }
        if (sql.includes('WHERE id = ANY($1::bigint[])')) {
            const ids = params[0];
            return { rows: filas.filter(o => ids.includes(o.id)).map(o => structuredClone(o)) };
        }
        if (sql.includes('UPDATE ofertas') && sql.includes('SET estado_evaluacion = $1')) {
            const [estado, razon, porcentaje, id, errorMensaje, prioridadIa, puntajePrioridad, evidencias, versionPrioridad, firma, explicacion] = params;
            const fila = filas.find(o => o.id === id);
            if (!fila) return { rows: [] };
            Object.assign(fila, {
                estado_evaluacion: estado,
                razon_evaluacion: razon,
                porcentaje_match: porcentaje,
                fecha_evaluacion: new Date().toISOString(),
                evaluacion_error_mensaje: errorMensaje,
                prioridad_ia: prioridadIa,
                puntaje_prioridad_ia: puntajePrioridad,
                evidencias_prioridad_ia: JSON.parse(evidencias),
                version_prioridad_ia: versionPrioridad,
                firma_criterios_evaluacion: errorMensaje ? null : firma,
                explicacion_evaluacion: explicacion ? JSON.parse(explicacion) : null,
            });
            return { rows: [structuredClone(fila)] };
        }
        if (sql.includes('UPDATE ofertas SET evaluacion_error_mensaje = $1')) {
            const [mensaje, id] = params;
            const fila = filas.find(o => o.id === id);
            if (!fila) return { rows: [] };
            fila.evaluacion_error_mensaje = mensaje;
            return { rows: [structuredClone(fila)] };
        }
        if (sql.includes('SELECT COUNT(*)::integer AS total FROM ofertas')) {
            return { rows: [{ total: filas.length }] };
        }
        if (sql.includes('GROUP BY estado_evaluacion')) {
            const counts = new Map();
            for (const o of filas) {
                counts.set(o.estado_evaluacion, (counts.get(o.estado_evaluacion) || 0) + 1);
            }
            return {
                rows: [...counts.entries()].map(([estado_evaluacion, cantidad]) => ({ estado_evaluacion, cantidad })),
            };
        }
        if (sql.includes('SELECT *,') && sql.includes('FROM ofertas') && sql.includes('WHERE id = $1')) {
            const fila = filas.find(o => o.id === params[0]);
            return { rows: fila ? [structuredClone(fila)] : [] };
        }
        if (sql.includes('SELECT *,') && sql.includes('FROM ofertas')) {
            let resultado = filas.map(o => structuredClone(o));
            if (sql.includes('ORDER BY porcentaje_match DESC')) {
                resultado.sort((a, b) => (b.porcentaje_match ?? -1) - (a.porcentaje_match ?? -1));
            } else if (sql.includes('ORDER BY porcentaje_match ASC')) {
                resultado.sort((a, b) => (a.porcentaje_match ?? 999) - (b.porcentaje_match ?? 999));
            }
            return { rows: resultado };
        }
        throw new Error(`SQL no simulado: ${sql}`);
    });
}

function crearFilaOferta(id, overrides = {}) {
    return {
        id,
        titulo: `Oferta sintética ${id}`,
        empresa: 'Empresa Sintética',
        ubicacion: 'CABA',
        modalidad: 'remoto',
        plataforma: 'linkedin',
        descripcion: 'Desarrollo web con Angular y TypeScript.',
        descripcion_completitud: 'completa',
        estado_evaluacion: 'pendiente',
        razon_evaluacion: null,
        porcentaje_match: null,
        fecha_evaluacion: null,
        evaluacion_error_mensaje: null,
        firma_criterios_evaluacion: null,
        explicacion_evaluacion: null,
        estado_postulacion: 'no_postulado',
        fecha_postulacion: null,
        nota_postulacion: null,
        fecha_extraccion: new Date().toISOString(),
        fecha_ultima_extraccion: new Date().toISOString(),
        prioridad_ia: false,
        puntaje_prioridad_ia: 0,
        evidencias_prioridad_ia: [],
        version_prioridad_ia: null,
        ...overrides,
    };
}

beforeEach(() => {
    jest.resetAllMocks();
    servicioEvaluacion._resetearEstadoInterno();
    filas = [];
    cache = new Map();
    lotes = [];
    prefs = structuredClone(PERFIL_BASE_SINTETICO);
    instalarPoolSintetico();
    bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: { id: 'lock-1' } });
    bloqueo.liberarBloqueoSeguro.mockResolvedValue();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Issue #177 Entrega 2 — Rúbrica ciega determinista (no equivale a DeepSeek real)', () => {
    test('cumple 45/45 casos sintéticos con métricas separadas (estado, puntaje, flujo IA y rechazos falsos)', async () => {
        const resultados = [];
        for (const caso of RUBRICA_ENTREGA_2_177) {
            deepseek.consultarDeepSeek.mockReset();
            if (caso.errorIa) {
                deepseek.consultarDeepSeek.mockRejectedValue(caso.errorIa);
            } else if (caso.usarDobleMensajes) {
                deepseek.consultarDeepSeek.mockImplementation(async (sis, usr) => simularDeepSeekPorMensajes(sis, usr));
            } else {
                deepseek.consultarDeepSeek.mockResolvedValue(caso.respuestaIa);
            }
            const res = await servicioEvaluacion.evaluarOferta(caso.oferta, undefined, undefined, caso.perfil, { forzar: true });
            resultados.push({
                caso,
                observado: clasificarResultadoEvaluacion(res),
                llamadasIa: deepseek.consultarDeepSeek.mock.calls.length,
            });
        }

        const metricas = calcularMetricasRubrica(resultados);
        expect(metricas.total).toBe(45);
        expect(metricas.aciertos_totales).toBe(45);
        expect(metricas.aciertos_estado).toBe(45);
        expect(metricas.aciertos_decision_estado).toBe(36);
        expect(metricas.total_decisiones).toBe(36);
        expect(metricas.aciertos_porcentaje).toBe(16);
        expect(metricas.total_porcentajes_esperados).toBe(16);
        expect(metricas.aciertos_flujo_ia).toBe(45);
        expect(metricas.falsos_positivos).toBe(0);
        expect(metricas.falsos_negativos).toBe(0);
        expect(metricas.rechazos_falsos).toBe(0);
        expect(metricas.avisos_insuficientes).toBe(2);
        expect(metricas.avisos_insuficientes_esperados).toBe(2);
        expect(metricas.fallos_tecnicos).toBe(7);
        expect(metricas.fallos_tecnicos_esperados).toBe(7);
        expect(metricas.pendientes_inesperados).toBe(0);
        expect(metricas.llamadas_ia_unexpected).toBe(0);
    });

    test('control de discriminación: quitar proyectos, stack y ausencias del perfil reduce el puntaje en los casos que leen mensajes', async () => {
        const perfilVacio = { zonas_preferidas: ['CABA'] };
        const resultados = [];
        for (const caso of RUBRICA_ENTREGA_2_177.filter(c => c.usarDobleMensajes)) {
            deepseek.consultarDeepSeek.mockReset();
            deepseek.consultarDeepSeek.mockImplementation(async (sis, usr) => simularDeepSeekPorMensajes(sis, usr));
            const res = await servicioEvaluacion.evaluarOferta(caso.oferta, undefined, undefined, perfilVacio, { forzar: true });
            resultados.push({
                caso,
                observado: clasificarResultadoEvaluacion(res),
                llamadasIa: deepseek.consultarDeepSeek.mock.calls.length,
            });
        }
        const metricas = calcularMetricasRubrica(resultados);
        expect(metricas.total).toBe(15);
        expect(metricas.aciertos_estado).toBeLessThan(15);
        expect(metricas.falsos_negativos).toBeGreaterThan(0);
    });

    test('el prompt no contiene umbral del 60% ni rechazo automático por años y cubre Desarrollo, QA y Soporte IT', () => {
        const sistema = construirInstruccionesDesdePreferencias({
            ...PERFIL_BASE_SINTETICO,
            usar_prompt_personalizado: true,
            prompt_personalizado: 'Valorar proyectos con pruebas automatizadas.',
        });
        expect(sistema).toMatch(/Desarrollo, QA y Soporte IT/);
        expect(sistema).toMatch(/EXCLUSIVAMENTE para ordenar/);
        expect(sistema).toMatch(/no rechaces automáticamente por años de experiencia/i);
        expect(sistema).toMatch(/proyectos, experiencia práctica o portfolio/i);
        expect(sistema).toMatch(/25%/);
        expect(sistema).toMatch(/90%/);
        expect(sistema).not.toMatch(/al menos el 60%/i);
        expect(sistema).not.toMatch(/Experiencia excluyente 3\+ años/i);
        expect(sistema).toContain('CRITERIOS ADICIONALES DEL USUARIO:');
        expect(sistema).toContain('Valorar proyectos con pruebas automatizadas.');

        const usuario = construirPromptEvaluacion(crearFilaOferta(1));
        expect(usuario).toMatch(/el porcentaje sólo ordena/i);
        expect(usuario).toMatch(/Información suficiente de la oferta/);
    });
});

describe('Issue #177 Entrega 2 — Persistencia, API, filtros, conteos, orden, recarga y reintentos', () => {
    test('persiste 25% aprobada y 90% rechazada sin desglose, ordena por puntaje sin alterar veredicto y expone API limpia', async () => {
        filas = [
            crearFilaOferta(1, { titulo: 'QA Funcional', descripcion: 'Pruebas web.' }),
            crearFilaOferta(2, { titulo: 'Soporte PHP', descripcion: 'Mantenimiento web.' }),
        ];

        deepseek.consultarDeepSeek.mockImplementation(async (_sys, prompt) => {
            if (prompt.includes('QA Funcional')) {
                return JSON.stringify({ match: true, porcentaje: 25, razon: 'Buen potencial con pruebas.' });
            }
            return JSON.stringify({ match: false, porcentaje: 90, razon: 'Alta afinidad pero no coincide en objetivo.' });
        });

        const resumen = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(resumen).toMatchObject({ total: 2, evaluadas: 2, aprobadas: 1, rechazadas: 1, errores: 0, estado: 'completado' });
        expect(filas[0].explicacion_evaluacion).toEqual({ decision_binaria: true });
        expect(filas[1].explicacion_evaluacion).toEqual({ decision_binaria: true });

        // API listado ordenado DESC por porcentaje_match
        const resLista = crearRes();
        await controladorOfertas.listarOfertas({ query: { ordenar_por: 'porcentaje_match', direccion: 'DESC' } }, resLista);
        expect(resLista.body.datos.map(o => [o.id, o.estado_evaluacion, o.situacion_evaluacion, o.porcentaje_match])).toEqual([
            [2, 'rechazada', 'rechazada', 90],
            [1, 'aprobada', 'aprobada', 25],
        ]);
        // Nunca expone marcas internas
        expect(resLista.body.datos[0].explicacion_evaluacion).toBeNull();
        expect(resLista.body.datos[1].explicacion_evaluacion).toBeNull();

        // Ordenamiento por ranking de prioridad IA tampoco altera la decisión
        const ordenadas = ordenarOfertasPorPrioridadIa(resLista.body.datos, { priorizar_ofertas_ia: true, bonus_maximo_prioridad_ia: 6 });
        expect(ordenadas.map(o => [o.id, o.estado_evaluacion])).toEqual([
            [2, 'rechazada'],
            [1, 'aprobada'],
        ]);

        // Conteos consistentes
        const resStats = crearRes();
        await controladorOfertas.obtenerEstadisticas({}, resStats);
        expect(resStats.body.datos).toEqual({ total: 2, pendientes: 0, aprobadas: 1, rechazadas: 1 });

        // Recarga individual preserva veredicto
        const resUno = crearRes();
        await controladorOfertas.obtenerOferta({ params: { id: '1' } }, resUno);
        expect(resUno.body.datos).toMatchObject({ id: 1, estado_evaluacion: 'aprobada', situacion_evaluacion: 'aprobada', porcentaje_match: 25 });
    });

    test('fallo técnico conserva veredicto previo (25% aprobada y 90% rechazada) y recupera pendientes por reintentar-errores', async () => {
        filas = [
            crearFilaOferta(10, {
                estado_evaluacion: 'aprobada',
                porcentaje_match: 25,
                razon_evaluacion: 'Aprobada por potencial.',
                fecha_evaluacion: '2026-12-01T00:00:00Z',
                firma_criterios_evaluacion: 'a'.repeat(64),
                explicacion_evaluacion: { decision_binaria: true },
            }),
            crearFilaOferta(11, {
                estado_evaluacion: 'rechazada',
                porcentaje_match: 90,
                razon_evaluacion: 'Rechazada por evidencia.',
                fecha_evaluacion: '2026-12-01T00:00:00Z',
                firma_criterios_evaluacion: 'a'.repeat(64),
                explicacion_evaluacion: { decision_binaria: true },
            }),
            crearFilaOferta(12, { titulo: 'Pendiente nueva' }),
        ];

        // Fallo técnico al reevaluar 10 y 11
        deepseek.consultarDeepSeek.mockRejectedValue(Object.assign(new Error('Timeout'), { codigo: 'TIMEOUT' }));
        await servicioEvaluacion.evaluarOfertasPendientes([filas[0], filas[1]]);

        expect(filas[0]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 25, razon_evaluacion: 'Aprobada por potencial.' });
        expect(filas[1]).toMatchObject({ estado_evaluacion: 'rechazada', porcentaje_match: 90, razon_evaluacion: 'Rechazada por evidencia.' });
        expect(obtenerUltimoIntentoEvaluacion(filas[0])).toBe('fallo_tecnico');
        expect(obtenerUltimoIntentoEvaluacion(filas[1])).toBe('fallo_tecnico');
        expect(cache.size).toBe(0);

        // Fallo técnico sobre oferta 12 (sin veredicto previo)
        await servicioEvaluacion.evaluarOfertasPendientes([filas[2]]);
        expect(filas[2]).toMatchObject({ estado_evaluacion: 'pendiente', porcentaje_match: null, firma_criterios_evaluacion: null });

        // Preview de reintentar-errores incluye sólo la 12 (no las que tienen veredicto previo)
        const resPreview = crearRes();
        await controladorEvaluacion.previsualizarErrores({}, resPreview);
        expect(resPreview.body).toEqual({ exito: true, total: 1, ids: [12] });

        // Recuperación explícita con respuesta válida
        deepseek.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 65, razon: 'Recuperada con éxito.' }));
        const candidatas = await modeloOferta.obtenerOfertasConErrores();
        await servicioEvaluacion.evaluarOfertasPendientes(candidatas);
        expect(filas[2]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 65, evaluacion_error_mensaje: null });
        expect(obtenerSituacionEvaluacion(filas[2])).toBe('aprobada');

        const resPreviewPost = crearRes();
        await controladorEvaluacion.previsualizarErrores({}, resPreviewPost);
        expect(resPreviewPost.body).toEqual({ exito: true, total: 0, ids: [] });
    });

    test('aviso insuficiente no se convierte en rechazo, sale de la cola ordinaria/errores y sí admite selección explícita', async () => {
        filas = [
            crearFilaOferta(20, { titulo: 'Sin cuerpo', descripcion: '   ' }),
            crearFilaOferta(21, { titulo: 'Fragmentaria', descripcion: 'Sumate al equipo.' }),
        ];

        deepseek.consultarDeepSeek.mockResolvedValue(JSON.stringify({
            match: false,
            porcentaje: 40,
            razon: 'Información insuficiente.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '', explicacion: 'Falta detalle.' }],
                exclusiones: [],
            },
        }));

        const resumen = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(resumen).toMatchObject({ total: 2, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, procesadas: 2 });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1); // la 20 no llamó a DeepSeek
        for (const f of filas) {
            expect(f.estado_evaluacion).toBe('pendiente');
            expect(f.porcentaje_match).toBeNull();
            expect(f.evaluacion_error_mensaje).toBe(AVISO_INSUFICIENTE);
            expect(obtenerUltimoIntentoEvaluacion(f)).toBe('aviso_insuficiente');
            expect(obtenerSituacionEvaluacion(f)).toBe('sin_evaluar');
        }
        expect(cache.size).toBe(0);

        // La API oculta el marcador interno de evaluacion_error_mensaje
        const resLista = crearRes();
        await controladorOfertas.listarOfertas({ query: {} }, resLista);
        expect(resLista.body.datos.every(o => o.evaluacion_error_mensaje === null && o.ultimo_intento_evaluacion === 'aviso_insuficiente')).toBe(true);

        // Fuera de cola ordinaria y de reintentar-errores
        expect(await modeloOferta.obtenerOfertasPendientes()).toEqual([]);
        expect(await modeloOferta.obtenerOfertasConErrores()).toEqual([]);

        // Selección explícita sí permite reevaluarla
        const seleccion = await modeloOferta.obtenerOfertasSeleccionadas([21]);
        deepseek.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 72, razon: 'Ahora con datos.' }));
        await servicioEvaluacion.evaluarOfertasPendientes(seleccion);
        expect(filas[1]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 72, evaluacion_error_mensaje: null });
    });

    test('no convierte ni reactiva históricos por_confirmar/bajo_umbral/legado al cambiar criterios o versión', async () => {
        const ofertaHist = crearFilaOferta(30, {
            estado_evaluacion: 'pendiente',
            porcentaje_match: 80,
            razon_evaluacion: 'Pendiente histórico',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs, { version: 'evaluacion-v31' }),
            explicacion_evaluacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'AD', evidencia_perfil: '' }],
                exclusiones: [],
            },
        });
        const bajoUmbralHist = crearFilaOferta(31, {
            estado_evaluacion: 'rechazada',
            porcentaje_match: 45,
            razon_evaluacion: 'Histórica bajo umbral',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: 'b'.repeat(64),
            explicacion_evaluacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [], desglose_disponible: true },
        });
        const legadoHist = crearFilaOferta(32, {
            estado_evaluacion: 'aprobada',
            porcentaje_match: 85,
            razon_evaluacion: 'Histórica sin desglose',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: 'c'.repeat(64),
            explicacion_evaluacion: null,
        });
        filas = [ofertaHist, bajoUmbralHist, legadoHist];

        // Lectura API preserva situaciones históricas
        const resLista = crearRes();
        await controladorOfertas.listarOfertas({ query: {} }, resLista);
        expect(resLista.body.datos.map(o => [o.id, o.situacion_evaluacion])).toEqual([
            [30, 'por_confirmar'],
            [31, 'bajo_umbral'],
            [32, 'legado'],
        ]);

        // Cola ordinaria no reactiva históricos por_confirmar por cambio de versión
        const resumen = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(resumen.total).toBe(0);
        expect(deepseek.consultarDeepSeek).not.toHaveBeenCalled();
    });

    test('histórico por_confirmar con hash_oferta real de v31 (nota anterior) no se reactiva intacto y sí si cambia la descripción', async () => {
        const notaHistorica = 'La evidencia del aviso no acredita cumplimiento del candidato: obligaciones de residencia, autorización laboral o titulación sin prueba en el perfil van a por_confirmar con tipo obligatorio, sin inventar equivalencia académica. Los deseables no bloquean. Si el texto es insuficiente, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio; el título y la longitud no prueban suficiencia.';
        const base = crearFilaOferta(33, {
            titulo: 'Soporte IT junior',
            descripcion: 'Active Directory obligatorio.',
            estado_evaluacion: 'pendiente',
            porcentaje_match: 80,
            razon_evaluacion: 'Pendiente histórico v31',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs, { version: 'evaluacion-v31' }),
        });
        const entradaV31 = construirEntradaOferta(base, 'evaluacion-v31');
        const idxNota = entradaV31.mensaje_usuario.lastIndexOf('\n\n');
        const hashV31 = crearHash({
            ...entradaV31,
            mensaje_usuario: `${entradaV31.mensaje_usuario.slice(0, idxNota + 2)}${notaHistorica}`,
        });
        base.explicacion_evaluacion = {
            hash_oferta: hashV31,
            cumplidos: [],
            no_cumplidos: [],
            por_confirmar: [{ requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'Active Directory obligatorio.', evidencia_perfil: '' }],
            exclusiones: [],
        };
        filas = [base];

        const intacta = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(intacta.total).toBe(0);
        expect(deepseek.consultarDeepSeek).not.toHaveBeenCalled();

        filas[0].descripcion = 'Active Directory obligatorio y SQL básico.';
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: false, porcentaje: 50, razon: 'Nueva evaluación tras cambio de texto.' }));
        const modificada = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(modificada).toMatchObject({ total: 1, evaluadas: 1, rechazadas: 1, errores: 0 });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('invalidación de caché: v31 no se reutiliza en v32 y cambiar perfil/criterio genera firma nueva', async () => {
        expect(VERSION_CONTRATO_EVALUACION).toBe('evaluacion-v32');
        const oferta = crearFilaOferta(40, { descripcion: 'TypeScript y Angular junior.' });
        const idV31 = construirIdentidadEvaluacion(oferta, prefs, { version: 'evaluacion-v31' });
        const idV32 = construirIdentidadEvaluacion(oferta, prefs);
        expect(idV32.firma_criterios_evaluacion).not.toBe(idV31.firma_criterios_evaluacion);

        // Guardar entrada legacy bajo v31
        await evaluacionCache.guardarCache(idV31.hash_oferta, idV31.firma_criterios_evaluacion, idV31.criterios.modelo, {
            match: false,
            porcentaje: 15,
            razon: 'Cache v31',
        });

        deepseek.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80, razon: 'Evaluación v32.' }));
        const primero = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(primero).toMatchObject({ match: true, porcentaje: 80, razon: 'Evaluación v32.' });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);

        // Segunda llamada reutiliza caché v32
        const segundo = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(segundo).toMatchObject({ match: true, porcentaje: 80, razon: 'Evaluación v32.' });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);

        // Cambio en el perfil invalida la caché
        const prefsNuevas = { ...prefs, perfil_profesional: `${prefs.perfil_profesional} Nuevo proyecto con React.` };
        deepseek.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 88, razon: 'Evaluación con perfil actualizado.' }));
        const tercero = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefsNuevas);
        expect(tercero).toMatchObject({ match: true, porcentaje: 88, razon: 'Evaluación con perfil actualizado.' });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(2);
    });
});

describe('Issue #177 Entrega 2 — Correcciones de auditoría independiente (Work Ronda 1)', () => {
    test('H1: Google Jobs envía requirements/requisitos separados al evaluador y distingue las tres variantes', async () => {
        const variantes = [
            { nombre: 'ausente', extra: {}, esperadoMatch: true },
            { nombre: 'deseable', extra: { requirements: 'Años previos deseables en frontend.' }, esperadoMatch: true },
            {
                nombre: 'excluyente_formal_requirements',
                extra: { requirements: 'Mínimo 5 años de experiencia laboral formal excluyente. No se admiten proyectos personales como sustituto.' },
                esperadoMatch: false,
            },
            {
                nombre: 'excluyente_formal_requisitos',
                extra: { requisitos: 'Mínimo 5 años de experiencia laboral formal excluyente. No se admiten proyectos personales como sustituto.' },
                esperadoMatch: false,
            },
        ];

        const mensajesUsuario = [];
        for (const variante of variantes) {
            const oferta = normalizarOfertaGoogleJobs({
                title: 'Desarrollador Angular',
                company_name: 'Empresa Sintética',
                location: 'CABA',
                description: 'Desarrollo de pantallas en Angular y TypeScript.',
                application_link: `https://example.com/job/${variante.nombre}`,
                job_type: 'Remote',
                ...variante.extra,
            });
            deepseek.consultarDeepSeek.mockReset();
            deepseek.consultarDeepSeek.mockImplementation(async (sis, usr) => {
                mensajesUsuario.push(usr);
                return simularDeepSeekPorMensajes(sis, usr);
            });
            const resultado = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs, { forzar: true });
            expect(resultado.match).toBe(variante.esperadoMatch);
            expect(resultado.error).not.toBe(true);
        }

        // Los tres mensajes de `requirements` deben ser distintos y el excluyente en `requisitos` también incluye el texto.
        expect(new Set(mensajesUsuario.slice(0, 3)).size).toBe(3);
        expect(mensajesUsuario[2]).toContain('Requisitos adicionales provistos por la fuente');
        expect(mensajesUsuario[2]).toContain('No se admiten proyectos personales como sustituto');
        expect(mensajesUsuario[3]).toContain('Requisitos adicionales provistos por la fuente');
        expect(mensajesUsuario[3]).toContain('No se admiten proyectos personales como sustituto');
    });

    test('H1: hash_oferta v31 creado sin requirements/requisitos en el prompt sigue protegido en históricos por_confirmar', async () => {
        const notaHistorica = 'La evidencia del aviso no acredita cumplimiento del candidato: obligaciones de residencia, autorización laboral o titulación sin prueba en el perfil van a por_confirmar con tipo obligatorio, sin inventar equivalencia académica. Los deseables no bloquean. Si el texto es insuficiente, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio; el título y la longitud no prueban suficiencia.';
        const base = crearFilaOferta(101, {
            titulo: 'Desarrollador Angular',
            descripcion: 'Desarrollo de pantallas en Angular.',
            datos_crudos: { requirements: 'Inglés básico deseable.' },
            estado_evaluacion: 'pendiente',
            porcentaje_match: 80,
            razon_evaluacion: 'Pendiente histórico v31',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs, { version: 'evaluacion-v31' }),
        });
        const entradaV31SinReq = construirEntradaOferta(base, 'evaluacion-v31');
        const msgSinReq = construirPromptEvaluacion(base, { incluirRequisitosAdicionales: false });
        const idxNota = msgSinReq.lastIndexOf('\n\n');
        const hashV31 = crearHash({
            ...entradaV31SinReq,
            mensaje_usuario: `${msgSinReq.slice(0, idxNota + 2)}${notaHistorica}`,
        });
        base.explicacion_evaluacion = {
            hash_oferta: hashV31,
            cumplidos: [],
            no_cumplidos: [],
            por_confirmar: [{ requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'AD', evidencia_perfil: '' }],
            exclusiones: [],
        };
        filas = [base];

        const intacta = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(intacta.total).toBe(0);
        expect(deepseek.consultarDeepSeek).not.toHaveBeenCalled();

        // Si cambian los requisitos de la fuente, sí se reevalúa.
        filas[0].datos_crudos = { requirements: 'Mínimo 5 años formales excluyentes.' };
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: false, porcentaje: 25, razon: 'Requisitos modificados.' }));
        const modificada = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(modificada).toMatchObject({ total: 1, evaluadas: 1, rechazadas: 1 });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('H2: PHP obligatorio con ausencia acreditada y match:true se rechaza tanto en fresco como desde caché', async () => {
        const oferta = crearFilaOferta(110, { descripcion: 'PHP obligatorio para mantener backend.' });
        const identidad = construirIdentidadEvaluacion(oferta, prefs);
        const respuestaContradictoria = {
            match: true,
            porcentaje: 85,
            razon: 'Buen perfil general.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio', evidencia_perfil: '' }],
            },
        };

        // En fresco
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuestaContradictoria));
        const fresco = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs, { forzar: true });
        expect(fresco).toMatchObject({ match: false, porcentaje: 85 });
        expect(fresco.explicacion.exclusiones).toContainEqual(expect.objectContaining({ requisito: 'PHP', tipo: 'obligatorio' }));

        // En caché contaminada (simula entrada previa con match: true)
        await evaluacionCache.guardarCache(identidad.hash_oferta, identidad.firma_criterios_evaluacion, identidad.criterios.modelo, {
            ...respuestaContradictoria,
            firma_criterios_evaluacion: identidad.firma_criterios_evaluacion,
        });
        deepseek.consultarDeepSeek.mockClear();
        const desdeCache = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(desdeCache).toMatchObject({ match: false, porcentaje: 85 });
        expect(deepseek.consultarDeepSeek).not.toHaveBeenCalled();
    });

    test('H2: Active Directory ausente con proyecto inventado en cumplidos se rechaza sin publicar la invención', async () => {
        const oferta = crearFilaOferta(111, {
            titulo: 'Soporte IT junior',
            descripcion: 'Active Directory es obligatorio para gestionar usuarios.',
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true,
            porcentaje: 82,
            razon: 'Aprobada por proyecto inventado con AD.',
            explicacion: {
                cumplidos: [{
                    requisito: 'Active Directory',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'Active Directory es obligatorio',
                    evidencia_perfil: 'Proyecto ficticio con Active Directory',
                }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }));
        const resultado = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs, { forzar: true });
        expect(resultado.match).toBe(false);
        expect(JSON.stringify(resultado.explicacion.cumplidos)).not.toContain('Proyecto ficticio');
        expect(resultado.explicacion.exclusiones).toContainEqual(expect.objectContaining({
            requisito: 'Active Directory',
            tipo: 'obligatorio',
        }));
    });

    test.each([
        ['PHP deseable', 'PHP deseable para tareas eventuales.', 'deseable'],
        ['No se requiere PHP', 'No se requiere PHP para este puesto.', 'obligatorio'],
    ])('H2: rechazo cuyo único motivo es "%s" falla como inconsistente sin reemplazar resultado previo ni cachear', async (etiqueta, descripcion, tipo) => {
        const oferta = crearFilaOferta(112, {
            descripcion: `Desarrollo web con Angular y TypeScript. ${descripcion}`,
            estado_evaluacion: 'aprobada',
            porcentaje_match: 80,
            razon_evaluacion: 'Aprobación previa válida',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: 'f'.repeat(64),
            explicacion_evaluacion: { decision_binaria: true },
        });
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 40,
            razon: `Rechazo por ${etiqueta}.`,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'PHP', tipo, evidencia_oferta: descripcion, evidencia_perfil: 'PHP' }],
            },
        }));
        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        expect(resumen).toMatchObject({ errores: 1, evaluadas: 0, rechazadas: 0 });
        expect(filas[0]).toMatchObject({
            estado_evaluacion: 'aprobada',
            porcentaje_match: 80,
            razon_evaluacion: 'Aprobación previa válida',
        });
        expect(cache.size).toBe(0);
    });

    test('H2 controles: alternativa compatible y rechazo coherente al 90 % sin desglose se conservan', async () => {
        const ofertaAlt = crearFilaOferta(113, { descripcion: 'Se requiere PHP o TypeScript para el desarrollo backend.' });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true,
            porcentaje: 78,
            razon: 'Cumple con TypeScript como alternativa válida.',
            explicacion: {
                cumplidos: [{ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript', evidencia_perfil: 'TypeScript' }],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP o TypeScript', evidencia_perfil: 'PHP' }],
                exclusiones: [],
            },
        }));
        const resAlt = await servicioEvaluacion.evaluarOferta(ofertaAlt, undefined, undefined, prefs, { forzar: true });
        expect(resAlt).toMatchObject({ match: true, porcentaje: 78 });
        expect(resAlt.error).not.toBe(true);

        const ofertaRech90 = crearFilaOferta(114, { descripcion: 'Rol de desarrollo frontend.' });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 90,
            razon: 'Rechazo coherente por evidencia general.',
        }));
        const resRech90 = await servicioEvaluacion.evaluarOferta(ofertaRech90, undefined, undefined, prefs, { forzar: true });
        expect(resRech90).toMatchObject({ match: false, porcentaje: 90 });
        expect(resRech90.error).not.toBe(true);
    });

    test.each([
        [false, false],
        [true, false],
        [false, true],
        [true, true],
    ])('H3: exclusión sin evidencia no anula aviso insuficiente (match=%s, conPrevia=%s)', async (matchIa, conPrevia) => {
        const oferta = crearFilaOferta(120, {
            descripcion: 'Sumate a nuestro equipo.',
            estado_evaluacion: conPrevia ? 'aprobada' : 'pendiente',
            porcentaje_match: conPrevia ? 25 : null,
            razon_evaluacion: conPrevia ? 'Aprobación previa al 25 %.' : null,
            fecha_evaluacion: conPrevia ? '2026-10-01T00:00:00Z' : null,
            firma_criterios_evaluacion: conPrevia ? crearFirmaCriterios(prefs) : null,
            explicacion_evaluacion: conPrevia ? { decision_binaria: true } : null,
        });
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: matchIa,
            porcentaje: 50,
            razon: 'Rótulo sin respaldo.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
            },
        }));

        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        expect(resumen).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0 });
        expect(filas[0].evaluacion_error_mensaje).toBe(AVISO_INSUFICIENTE);
        expect(cache.size).toBe(0);
        if (conPrevia) {
            expect(filas[0]).toMatchObject({
                estado_evaluacion: 'aprobada',
                porcentaje_match: 25,
                razon_evaluacion: 'Aprobación previa al 25 %.',
            });
        } else {
            expect(filas[0]).toMatchObject({
                estado_evaluacion: 'pendiente',
                porcentaje_match: null,
                firma_criterios_evaluacion: null,
            });
        }
    });

    test('H3 control: exclusión obligatoria respaldada sí prevalece sobre el marcador de insuficiencia', async () => {
        const oferta = crearFilaOferta(121, { descripcion: 'PHP obligatorio para este rol.' });
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 20,
            razon: 'Rechazo por PHP obligatorio.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: [{
                    requisito: 'PHP',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'PHP obligatorio',
                    evidencia_perfil: 'PHP',
                }],
            },
        }));
        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        expect(resumen).toMatchObject({ evaluadas: 1, rechazadas: 1, errores: 0 });
        expect(filas[0]).toMatchObject({ estado_evaluacion: 'rechazada', porcentaje_match: 20 });
    });

    test.each([
        ['Conocimientos de PHP', 'PHP obligatorio para mantener el backend.', 'PHP obligatorio para mantener el backend', ['PHP'], 'No conozco PHP.', true],
        ['Conocimientos de PHP', 'Se requiere PHP para mantener el backend.', 'PHP para mantener el backend', ['PHP'], 'No conozco PHP.', true],
        ['Conocimientos de PHP', 'PHP obligatorio para mantener el backend.', 'PHP obligatorio para mantener el frontend', ['PHP'], 'No conozco PHP.', false],
        ['Conocimientos de PHP', 'Se valora PHP para mantener el backend.', 'PHP para mantener el backend', ['PHP'], 'No conozco PHP.', false],
        ['Conocimientos de PHP', 'PHP para mantener el backend.', 'PHP para mantener el backend', ['PHP'], 'No conozco PHP.', false],
        ['Conocimientos de PHP', 'No se requiere PHP para mantener el backend.', 'PHP para mantener el backend', ['PHP'], 'No conozco PHP.', false],
        ['Conocimientos de PHP', 'Se requiere PHP o TypeScript para mantener el backend.', 'PHP o TypeScript para mantener el backend', ['PHP'], 'Desarrollé una API en TypeScript.', false],
        ['Conocimientos de PHP', 'Se requiere PHP o TypeScript para mantener el backend.', 'PHP o TypeScript para mantener el backend', ['PHP'], 'No conozco PHP ni TypeScript.', true],
        ['Conocimientos de PHP', 'Inglés básico obligatorio para el equipo de PHP.', 'PHP', ['PHP'], 'No conozco PHP.', false],
        ['Certificación oficial de PHP', 'PHP obligatorio para mantener el backend.', 'PHP obligatorio para mantener el backend', ['PHP'], 'No conozco PHP.', false],
        ['PHP', 'PHP obligatorio para mantener el backend.', 'PHP obligatorio para mantener el backend', ['PHP'], 'No conozco PHP.', true],
        ['PHP', 'Inglés básico obligatorio para el equipo de PHP.', 'PHP', ['PHP'], 'No conozco PHP.', false],
        ['PHP', 'Se requiere Python para el equipo de PHP.', 'Python', ['PHP'], 'No conozco PHP.', false],
        ['Conocimientos de PHP', 'Se requiere Python para el equipo de PHP.', 'Python', ['PHP'], 'No conozco PHP.', false],
        ['PHP', 'Requisito excluyente: PHP obligatorio para mantener el backend.', 'PHP obligatorio', ['PHP'], 'No conozco PHP.', true],
        ['Conocimientos de PHP', 'Requisito excluyente: PHP obligatorio para mantener el backend.', 'PHP obligatorio', ['PHP'], 'No conozco PHP.', true],
        ['PHP', 'Se requiere PHP o Go para APIs.', 'PHP o Go', ['PHP'], 'No conozco PHP.', false],
        ['Conocimientos de PHP', 'Se requiere PHP o Go para APIs.', 'PHP o Go', ['PHP'], 'No conozco PHP.', false],
        ['PHP', 'PHP obligatorio para mantenimiento o soporte.', 'PHP obligatorio', ['PHP'], 'No conozco PHP.', true],
        ...['PHP', 'Conocimientos de PHP'].flatMap(requisito => [
            'Requisito excluyente: PHP.',
            'Experiencia en PHP obligatoria para el backend.',
        ].flatMap(descripcion => [
            [requisito, descripcion, descripcion, ['PHP'], 'No conozco PHP.', true, false, 90],
            [requisito, descripcion, descripcion, ['PHP'], 'No conozco PHP.', true, true, 25],
            [requisito, descripcion, descripcion, ['PHP'], 'No conozco PHP.', true, true, 90],
        ])),
        ['PHP', 'Requisito excluyente: Inglés básico para el equipo de PHP.', 'PHP', ['PHP'], 'No conozco PHP.', false],
        ['PHP', 'PHP obligatorio para mantener el backend.', 'PHP obligatorio para mantener el backend', [], 'No conozco PHP, desarrollé una API en TypeScript.', true],
    ])('Codex P2 / Work veto %s: %s (cita: %s; ausencias: %j; perfil: %s; respaldado: %s)', async (requisito, descripcion, cita, ausencias, textoPerfil, respaldado, matchIa = false, porcentaje = 90) => {
        prefs = { ...prefs, tecnologias_detalle: [], conocimientos_ausentes: ausencias, perfil_profesional: textoPerfil };
        const firma = crearFirmaCriterios(prefs);
        const previa = {
            estado_evaluacion: 'aprobada',
            porcentaje_match: 25,
            razon_evaluacion: 'Aprobación previa.',
            firma_criterios_evaluacion: firma,
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            explicacion_evaluacion: { decision_binaria: true },
        };
        const oferta = crearFilaOferta(121, { descripcion, ...previa });
        const exclusion = { requisito, tipo: 'obligatorio', evidencia_oferta: cita, evidencia_perfil: 'No conozco PHP.' };
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: matchIa,
            porcentaje,
            razon: 'Evaluación sintética de PHP.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: matchIa ? [exclusion] : [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: matchIa ? [] : [exclusion],
            },
        }));

        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        if (respaldado) {
            expect(resumen).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
            expect(filas[0]).toMatchObject({
                estado_evaluacion: 'rechazada', porcentaje_match: porcentaje, firma_criterios_evaluacion: firma,
                explicacion_evaluacion: { exclusiones: [exclusion] },
            });
            expect(cache.size).toBe(1);
            const desdeCache = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
            expect(desdeCache).toMatchObject({
                match: false, porcentaje, firma_criterios_evaluacion: firma,
                explicacion: { exclusiones: [exclusion] },
            });
            expect(desdeCache.pendiente).toBeFalsy();
        } else {
            expect(resumen).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0 });
            expect(filas[0]).toMatchObject({ ...previa, evaluacion_error_mensaje: AVISO_INSUFICIENTE });
            expect(cache.size).toBe(0);
        }
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('H4: cola ordinaria preserva legado pendiente estable (0 llamadas, 0 escrituras) y sí toma nuevas, marcador, selección o texto modificado', async () => {
        const notaHistorica = 'La evidencia del aviso no acredita cumplimiento del candidato: obligaciones de residencia, autorización laboral o titulación sin prueba en el perfil van a por_confirmar con tipo obligatorio, sin inventar equivalencia académica. Los deseables no bloquean. Si el texto es insuficiente, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio; el título y la longitud no prueban suficiencia.';
        const baseLegado = crearFilaOferta(130, {
            titulo: 'Desarrollador web',
            descripcion: 'React y Node.js.',
            estado_evaluacion: 'pendiente',
            porcentaje_match: 85,
            razon_evaluacion: 'Evaluación previa legado',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs, { version: 'evaluacion-v31' }),
        });
        const entradaV31 = construirEntradaOferta(baseLegado, 'evaluacion-v31');
        const idxNota = entradaV31.mensaje_usuario.lastIndexOf('\n\n');
        const hashV31 = crearHash({
            ...entradaV31,
            mensaje_usuario: `${entradaV31.mensaje_usuario.slice(0, idxNota + 2)}${notaHistorica}`,
        });
        baseLegado.explicacion_evaluacion = {
            hash_oferta: hashV31,
            cumplidos: [],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: [],
        };
        expect(obtenerSituacionEvaluacion(baseLegado)).toBe('legado');

        const nueva = crearFilaOferta(131, { descripcion: 'Angular y TypeScript.' });
        expect(obtenerSituacionEvaluacion(nueva)).toBe('sin_evaluar');

        filas = [baseLegado, nueva];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 80, razon: 'Oferta nueva evaluada.' }));
        const resumen = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(resumen).toMatchObject({ total: 1, evaluadas: 1, aprobadas: 1 });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(filas[0]).toMatchObject({
            estado_evaluacion: 'pendiente',
            porcentaje_match: 85,
            razon_evaluacion: 'Evaluación previa legado',
        });

        // Marcador explícito sí reevalúa el legado pendiente.
        filas[0].evaluacion_error_mensaje = REEVALUACION_SOLICITADA;
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 77, razon: 'Reevaluada por marcador.' }));
        const resumenMarcador = await servicioEvaluacion.evaluarOfertasPendientes();
        expect(resumenMarcador).toMatchObject({ total: 1, evaluadas: 1, aprobadas: 1 });
        expect(filas[0]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 77 });
    });

    test('caché incompatible: descarta hit v32 con firma v31 o match textual y consulta a DeepSeek', async () => {
        const oferta = crearFilaOferta(140, { descripcion: 'Angular y TypeScript junior.' });
        const idV32 = construirIdentidadEvaluacion(oferta, prefs);

        // Caso 1: firma v31 guardada bajo clave v32
        await evaluacionCache.guardarCache(idV32.hash_oferta, idV32.firma_criterios_evaluacion, idV32.criterios.modelo, {
            match: true,
            porcentaje: 90,
            razon: 'Entrada con firma vieja',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs, { version: 'evaluacion-v31' }),
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: false, porcentaje: 35, razon: 'Consulta fresca 1.' }));
        const r1 = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(r1).toMatchObject({ match: false, porcentaje: 35, razon: 'Consulta fresca 1.' });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);

        // Caso 2: match textual ("false") bajo clave v32
        await evaluacionCache.guardarCache(idV32.hash_oferta, idV32.firma_criterios_evaluacion, idV32.criterios.modelo, {
            match: 'false',
            porcentaje: 40,
            razon: 'Entrada corrupta',
            firma_criterios_evaluacion: idV32.firma_criterios_evaluacion,
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 65, razon: 'Consulta fresca 2.' }));
        const r2 = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(r2).toMatchObject({ match: true, porcentaje: 65, razon: 'Consulta fresca 2.' });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(2);
    });

    test('Codex P2 #1: preserva identidad técnica (C# acreditado vs C++ ausente) en fresco y en caché', async () => {
        const perfilCSharp = {
            ...prefs,
            tecnologias_detalle: [
                ...prefs.tecnologias_detalle,
                { nombre: 'C#', nivel: 'intermedio', evidencia: 'API ASP.NET' },
            ],
            conocimientos_ausentes: [...prefs.conocimientos_ausentes, 'C++'],
        };
        const oferta = crearFilaOferta(150, {
            titulo: 'Desarrollador C# / .NET Junior',
            descripcion: 'C# obligatorio para desarrollo backend en ASP.NET.',
        });
        const respuesta = {
            match: true,
            porcentaje: 84,
            razon: 'C# acreditado en el perfil.',
            explicacion: {
                cumplidos: [{
                    requisito: 'C#',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'C# obligatorio',
                    evidencia_perfil: 'C#',
                }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        };
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
        const fresco = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, perfilCSharp);
        expect(fresco).toMatchObject({ match: true, porcentaje: 84 });
        expect(fresco.error).not.toBe(true);
        expect(fresco.explicacion.cumplidos).toContainEqual(expect.objectContaining({ requisito: 'C#' }));
        expect(fresco.explicacion.exclusiones).toEqual([]);

        const desdeCache = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, perfilCSharp);
        expect(desdeCache).toMatchObject({ match: true, porcentaje: 84 });
        expect(desdeCache.error).not.toBe(true);
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('Codex P2 #2: modificador deseable en otro requisito coordinado no anula obligación explícita (PHP obligatorio y TypeScript deseable)', async () => {
        const oferta = crearFilaOferta(151, {
            titulo: 'Desarrollador Backend Junior',
            descripcion: 'PHP obligatorio y TypeScript deseable.',
        });
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 35,
            razon: 'Rechazada por PHP obligatorio ausente en el perfil.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{
                    requisito: 'PHP',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'PHP obligatorio',
                    evidencia_perfil: 'PHP',
                }],
            },
        }));
        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        expect(resumen).toMatchObject({ total: 1, evaluadas: 1, rechazadas: 1, errores: 0 });
        expect(filas[0]).toMatchObject({
            estado_evaluacion: 'rechazada',
            porcentaje_match: 35,
            evaluacion_error_mensaje: null,
        });
        expect(cache.size).toBe(1);
    });

    test('Codex P2 #3: requisito disyuntivo satisfecho por alternativa compatible ("PHP o TypeScript") en cumplidos se conserva en fresco y caché', async () => {
        const oferta = crearFilaOferta(152, {
            titulo: 'Desarrollador Backend Junior',
            descripcion: 'Se requiere PHP o TypeScript para el desarrollo de APIs.',
        });
        const respuesta = {
            match: true,
            porcentaje: 82,
            razon: 'Cumple mediante TypeScript como alternativa acreditada.',
            explicacion: {
                cumplidos: [{
                    requisito: 'PHP o TypeScript',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'PHP o TypeScript',
                    evidencia_perfil: 'TypeScript',
                }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        };
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
        const fresco = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(fresco).toMatchObject({ match: true, porcentaje: 82 });
        expect(fresco.error).not.toBe(true);
        expect(fresco.explicacion.cumplidos).toContainEqual(expect.objectContaining({ requisito: 'PHP o TypeScript' }));

        const desdeCache = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(desdeCache).toMatchObject({ match: true, porcentaje: 82 });
        expect(desdeCache.error).not.toBe(true);
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('Codex P2 #4: alternativa en otro requisito coordinado ("PHP obligatorio y TypeScript o JavaScript") no anula ausencia de PHP', async () => {
        const oferta = crearFilaOferta(153, {
            titulo: 'Desarrollador Fullstack Junior',
            descripcion: 'PHP obligatorio y TypeScript o JavaScript para frontend.',
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true,
            porcentaje: 80,
            razon: 'Buen ajuste en frontend.',
            explicacion: {
                cumplidos: [{
                    requisito: 'TypeScript o JavaScript',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'TypeScript o JavaScript',
                    evidencia_perfil: 'TypeScript',
                }],
                no_cumplidos: [],
                por_confirmar: [{
                    requisito: 'PHP',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'PHP obligatorio',
                    evidencia_perfil: '',
                }],
                exclusiones: [],
            },
        }));
        const resultado = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs, { forzar: true });
        expect(resultado).toMatchObject({ match: false, porcentaje: 80 });
        expect(resultado.explicacion.exclusiones).toContainEqual(expect.objectContaining({
            requisito: 'PHP',
            tipo: 'obligatorio',
        }));
    });

    test.each([25, 90])('Work R2 H2 #1: alternativa acreditada sólo en portfolio (sin stack) se aprueba al %i%% en fresco y caché', async porcentaje => {
        const perfilSoloPortfolio = {
            nombre: 'Candidato Portfolio',
            nivel_real_seniority: 'junior',
            anios_experiencia_reales: 1,
            tecnologias_detalle: [],
            conocimientos_ausentes: ['PHP'],
            perfil_profesional: 'En mi portfolio desarrollé y publiqué una API en TypeScript con pruebas.',
            zonas_preferidas: ['CABA'],
        };
        const oferta = crearFilaOferta(160, {
            titulo: 'Desarrollador Backend Junior',
            descripcion: 'Se requiere PHP o TypeScript para el desarrollo de APIs.',
        });
        const respuesta = {
            match: true,
            porcentaje,
            razon: 'Cumple mediante API en TypeScript acreditada en portfolio.',
            explicacion: {
                cumplidos: [{
                    requisito: 'PHP o TypeScript',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'Se requiere PHP o TypeScript para el desarrollo de APIs.',
                    evidencia_perfil: 'En mi portfolio desarrollé y publiqué una API en TypeScript con pruebas.',
                }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        };
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
        const fresco = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, perfilSoloPortfolio);
        expect(fresco).toMatchObject({ match: true, porcentaje });
        expect(fresco.error).not.toBe(true);
        expect(fresco.explicacion.cumplidos).toContainEqual(expect.objectContaining({ requisito: 'PHP o TypeScript' }));

        const desdeCache = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, perfilSoloPortfolio);
        expect(desdeCache).toMatchObject({ match: true, porcentaje });
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);

        // Control: PHP obligatorio independiente sigue rechazándose en fresco y caché.
        const ofertaPhp = crearFilaOferta(161, { descripcion: 'PHP obligatorio para desarrollo de APIs.' });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true,
            porcentaje,
            razon: 'Intento de aprobación indebida.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio', evidencia_perfil: '' }],
                exclusiones: [],
            },
        }));
        const rechazoFresco = await servicioEvaluacion.evaluarOferta(ofertaPhp, undefined, undefined, perfilSoloPortfolio);
        expect(rechazoFresco).toMatchObject({ match: false, porcentaje });
        const rechazoCache = await servicioEvaluacion.evaluarOferta(ofertaPhp, undefined, undefined, perfilSoloPortfolio);
        expect(rechazoCache).toMatchObject({ match: false, porcentaje });
    });

    test('Work R2 H2 #2: comas separan requisitos y "sin experiencia previa" no niega la obligatoriedad de PHP', async () => {
        // Caso A: coma antes de alternativa de frontend no anula ausencia de PHP obligatorio.
        const ofertaComaAlt = crearFilaOferta(162, {
            descripcion: 'PHP obligatorio, TypeScript o JavaScript para frontend.',
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true,
            porcentaje: 80,
            razon: 'Buen ajuste en frontend.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio', evidencia_perfil: '' }],
                exclusiones: [],
            },
        }));
        const resComaAlt = await servicioEvaluacion.evaluarOferta(ofertaComaAlt, undefined, undefined, prefs, { forzar: true });
        expect(resComaAlt).toMatchObject({ match: false, porcentaje: 80 });

        // Caso B: "PHP obligatorio, TypeScript deseable" conserva rechazo válido (no fallo técnico).
        const ofertaComaDes = crearFilaOferta(163, {
            descripcion: 'PHP obligatorio, TypeScript deseable.',
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 35,
            razon: 'Rechazada por PHP obligatorio.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio', evidencia_perfil: 'PHP' }],
            },
        }));
        const resComaDes = await servicioEvaluacion.evaluarOferta(ofertaComaDes, undefined, undefined, prefs, { forzar: true });
        expect(resComaDes).toMatchObject({ match: false, porcentaje: 35 });
        expect(resComaDes.error).not.toBe(true);

        // Caso C: "PHP obligatorio sin experiencia previa" conserva rechazo válido (no negación).
        const ofertaSinExp = crearFilaOferta(164, {
            descripcion: 'PHP obligatorio sin experiencia previa.',
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 30,
            razon: 'Rechazada por ausencia de PHP.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio', evidencia_perfil: 'PHP' }],
            },
        }));
        const resSinExp = await servicioEvaluacion.evaluarOferta(ofertaSinExp, undefined, undefined, prefs, { forzar: true });
        expect(resSinExp).toMatchObject({ match: false, porcentaje: 30 });
        expect(resSinExp.error).not.toBe(true);
    });

    test.each([
        ['TypeScript obligatorio', 'TypeScript obligatorio para el puesto.', 'No conoce TypeScript'],
        ['PHP o TypeScript', 'Se requiere PHP o TypeScript para el desarrollo de APIs.', 'No conoce PHP'],
    ])('Work R2 H3: veto contradicho por el perfil ("%s") no anula aviso_insuficiente ni reemplaza la aprobación al 25%%', async (requisito, descripcion, evidenciaPerfil) => {
        const oferta = crearFilaOferta(165, {
            descripcion,
            estado_evaluacion: 'aprobada',
            porcentaje_match: 25,
            razon_evaluacion: 'Aprobación previa al 25 %.',
            fecha_evaluacion: '2026-10-01T00:00:00Z',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs),
            explicacion_evaluacion: { decision_binaria: true },
        });
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 90,
            razon: 'Exclusión contradictoria con el perfil.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: [{
                    requisito,
                    tipo: 'obligatorio',
                    evidencia_oferta: requisito,
                    evidencia_perfil: evidenciaPerfil,
                }],
            },
        }));
        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        expect(resumen).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0 });
        expect(filas[0]).toMatchObject({
            estado_evaluacion: 'aprobada',
            porcentaje_match: 25,
            razon_evaluacion: 'Aprobación previa al 25 %.',
            evaluacion_error_mensaje: AVISO_INSUFICIENTE,
        });
        expect(cache.size).toBe(0);
    });

    test('Work R2 H1: deduplicación de requirements/requisitos conserva "C" frente a "C#" y descarta repeticiones idénticas', () => {
        const base = crearFilaOferta(166, { descripcion: 'Desarrollo de aplicaciones en C#', datos_crudos: {} });
        const conCReq = crearFilaOferta(166, { descripcion: 'Desarrollo de aplicaciones en C#', datos_crudos: { requirements: ['C'] } });
        const conCEs = crearFilaOferta(166, { descripcion: 'Desarrollo de aplicaciones en C#', datos_crudos: { requisitos: 'C' } });
        const repetida = crearFilaOferta(166, { descripcion: 'Desarrollo de aplicaciones en C#', datos_crudos: { requirements: ['Desarrollo de aplicaciones en C#'] } });

        const promptBase = construirPromptEvaluacion(base);
        const promptCReq = construirPromptEvaluacion(conCReq);
        const promptCEs = construirPromptEvaluacion(conCEs);
        const promptRep = construirPromptEvaluacion(repetida);

        expect(promptCReq).not.toBe(promptBase);
        expect(promptCReq).toContain('Requisitos adicionales provistos por la fuente');
        expect(promptCEs).toContain('Requisitos adicionales provistos por la fuente');
        expect(promptRep).toBe(promptBase);
    });

    test('Work R2 Caché: descarta hit precargado con firma null o pendiente:true y consulta a DeepSeek', async () => {
        const oferta = crearFilaOferta(167, { descripcion: 'Angular y TypeScript junior.' });
        const idV32 = construirIdentidadEvaluacion(oferta, prefs);

        await evaluacionCache.guardarCache(idV32.hash_oferta, idV32.firma_criterios_evaluacion, idV32.criterios.modelo, {
            match: true,
            porcentaje: 80,
            razon: 'Sin firma',
            firma_criterios_evaluacion: null,
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 72, razon: 'Consulta fresca sin firma.' }));
        const r1 = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(r1).toMatchObject({ match: true, porcentaje: 72, razon: 'Consulta fresca sin firma.' });

        await evaluacionCache.guardarCache(idV32.hash_oferta, idV32.firma_criterios_evaluacion, idV32.criterios.modelo, {
            match: true,
            porcentaje: 80,
            razon: 'Pendiente corrupto',
            pendiente: true,
            firma_criterios_evaluacion: idV32.firma_criterios_evaluacion,
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: false, porcentaje: 40, razon: 'Consulta fresca pendiente.' }));
        const r2 = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(r2).toMatchObject({ match: false, porcentaje: 40, razon: 'Consulta fresca pendiente.' });
        expect(r2.pendiente).toBeFalsy();
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(2);
    });

    test.each([
        ['En mi portfolio desarrollé y publiqué una API en TypeScript con pruebas.', true, 25],
        ['En mi portfolio desarrollé y publiqué una API en TypeScript con pruebas.', true, 90],
        ['No conozco TypeScript.', false, 25],
        ['No conozco TypeScript.', false, 90],
        ['No sé TypeScript.', false, 25],
        ['No sé TypeScript.', false, 90],
        ['No tengo portfolio ni proyectos publicados; todavía no implementé una API en TypeScript', false, 25],
        ['No tengo portfolio ni proyectos publicados; todavía no implementé una API en TypeScript', false, 90],
        ['No conozco PHP, desarrollé una API en TypeScript', true, 25],
        ['No conozco PHP, desarrollé una API en TypeScript', true, 90],
        ['No conozco PHP, TypeScript ni JavaScript.', false, 90],
        ['No conozco PHP, React o TypeScript.', false, 90],
        ['No conozco PHP, todavía no desarrollé una API en TypeScript.', false, 90],
        ['No conozco PHP, pero desarrollé una API en TypeScript.', true, 25],
        ['No conozco PHP, pero tampoco TypeScript.', false, 90],
        ['No conozco PHP, desarrollé una API en Python, no en TypeScript.', false, 25],
        ['No conozco PHP, desarrollé una API sin usar TypeScript.', false, 25],
        ['No conozco PHP, en mi portfolio desarrollé una API en TypeScript.', true, 25],
        ['Desarrollé una API en TypeScript, no conozco PHP.', true, 25],
        ['No conozco PHP. Desarrollé una API en TypeScript.', true, 25],
        ['No usé TypeScript.', false, 25],
        ['No usé TypeScript.', false, 90],
        ['No utilicé TypeScript.', false, 25],
        ['No utilicé TypeScript.', false, 90],
        ['No conozco PHP y desarrollé una API en TypeScript.', true, 25],
        ['No conozco PHP y desarrollé una API en TypeScript.', true, 90],
        ['No conozco PHP y TypeScript.', false, 90],
        ['No desarrollé y publiqué una API en TypeScript.', false, 90],
        ['En mi portfolio desarrollé y publiqué una API en Go con pruebas.', true, 25, 'Go'],
        ['En mi portfolio desarrollé y publiqué una API en Go con pruebas.', true, 90, 'Go'],
        ['En mi portfolio desarrollé y publiqué una API en Go con pruebas.', true, 25, 'Go', [{ nombre: 'Go', nivel: 'intermedio' }]],
        ['Desarrollé una API en Rust con pruebas.', true, 25, 'Rust'],
        ['Desarrollé una API en Python y Go.', true, 25, 'Go'],
        ['No usé PHP y TypeScript.', false, 90],
        ['No conozco PHP y usé TypeScript.', true, 25],
        ['Desarrollé una API en Ruby con pruebas.', true, 25, 'Ruby'],
        ['Desarrollé una API en C con pruebas.', true, 25, 'C'],
        ['No utilicé Go.', false, 90, 'Go'],
    ])('Work R3/R4 H2: "%s" -> aprobada=%s al %i%% (fresco y caché, sin guardar negación como cumplimiento)', async (textoPerfil, esperadoMatch, porcentaje, tecnologia = 'TypeScript', stack = []) => {
        const perfilCaso = {
            nombre: 'Candidato Sintético R3',
            nivel_real_seniority: 'junior',
            anios_experiencia_reales: 1,
            tecnologias_detalle: stack,
            conocimientos_ausentes: ['PHP'],
            perfil_profesional: textoPerfil,
            zonas_preferidas: ['CABA'],
        };
        const disyuncion = `PHP o ${tecnologia}`;
        const oferta = crearFilaOferta(170, {
            titulo: 'Desarrollador Backend Junior',
            descripcion: `Se requiere ${disyuncion} para el desarrollo de APIs.`,
        });
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true,
            porcentaje,
            razon: 'Evaluación sintética R3/R4.',
            explicacion: {
                cumplidos: [{
                    requisito: disyuncion,
                    tipo: 'obligatorio',
                    evidencia_oferta: disyuncion,
                    evidencia_perfil: textoPerfil,
                }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }));

        const fresco = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, perfilCaso);
        const desdeCache = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, perfilCaso);
        for (const resultado of [fresco, desdeCache]) {
            expect(resultado).toMatchObject({
                match: esperadoMatch, porcentaje, firma_criterios_evaluacion: crearFirmaCriterios(perfilCaso),
            });
            expect(resultado.explicacion.cumplidos).toEqual(esperadoMatch ? [expect.objectContaining({
                requisito: disyuncion, evidencia_perfil: textoPerfil,
            })] : []);
            expect(resultado.explicacion.exclusiones).toEqual(esperadoMatch ? [] : [expect.objectContaining({ requisito: 'PHP' })]);
        }
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('Work R4 H2: una rama no acreditada ni negada no convierte el OR en rechazo firmado', async () => {
        prefs = { ...prefs, tecnologias_detalle: [], conocimientos_ausentes: ['PHP'], perfil_profesional: 'No conozco PHP.' };
        const previa = {
            estado_evaluacion: 'aprobada', porcentaje_match: 25, razon_evaluacion: 'Aprobación previa.',
            firma_criterios_evaluacion: crearFirmaCriterios(prefs), fecha_evaluacion: '2026-10-01T00:00:00Z',
            explicacion_evaluacion: { decision_binaria: true },
        };
        const oferta = crearFilaOferta(173, { descripcion: 'Se requiere PHP o Go para el desarrollo de APIs.', ...previa });
        filas = [oferta];
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true, porcentaje: 90, razon: 'Supuesto cumplimiento.',
            explicacion: {
                cumplidos: [{ requisito: 'PHP o Go', tipo: 'obligatorio', evidencia_oferta: 'PHP o Go', evidencia_perfil: 'No conozco PHP.' }],
            },
        }));

        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 1 });
        expect(filas[0]).toMatchObject({ ...previa, evaluacion_error_mensaje: expect.stringContaining('Inconsistencia') });
        expect(cache.size).toBe(0);
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['TypeScript', 25, false], ['TypeScript', 90, false], ['Go', 25, false], ['Go', 90, false],
        ['TypeScript', 25, true], ['Go', 25, true],
    ])('Work R5 H2: %s al %i%% sólo se acredita con práctica=%s, no con intención', async (tecnologia, porcentaje, practica) => {
        const evidencia = practica ? `Desarrollé una API en ${tecnologia}.` : `Quiero aprender ${tecnologia}.`;
        const disyuncion = `PHP o ${tecnologia}`;
        prefs = {
            ...prefs, tecnologias_detalle: [], conocimientos_ausentes: ['PHP'],
            perfil_profesional: `Desarrollé una API en Python. ${evidencia}`,
        };
        const firma = crearFirmaCriterios(prefs);
        const previa = {
            estado_evaluacion: 'rechazada', porcentaje_match: 90, razon_evaluacion: 'Rechazo previo.',
            firma_criterios_evaluacion: firma, fecha_evaluacion: '2026-10-01T00:00:00Z',
            explicacion_evaluacion: { decision_binaria: true },
        };
        const oferta = crearFilaOferta(174, { descripcion: `Se requiere ${disyuncion} para el desarrollo de APIs.`, ...previa });
        filas = [oferta];
        const cumplido = { requisito: disyuncion, tipo: 'obligatorio', evidencia_oferta: disyuncion, evidencia_perfil: evidencia };
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: true, porcentaje, razon: 'Evaluación sintética R5.', explicacion: { cumplidos: [cumplido] },
        }));

        const resumen = await servicioEvaluacion.evaluarOfertasPendientes([oferta]);
        if (practica) {
            expect(resumen).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
            expect(filas[0]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: porcentaje, firma_criterios_evaluacion: firma });
            expect(cache.size).toBe(1);
            const cacheado = await servicioEvaluacion.evaluarOferta(oferta, undefined, undefined, prefs);
            expect(cacheado).toMatchObject({ match: true, porcentaje, firma_criterios_evaluacion: firma, explicacion: { cumplidos: [cumplido] } });
        } else {
            expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 1 });
            expect(filas[0]).toMatchObject({ ...previa, evaluacion_error_mensaje: expect.stringContaining('Inconsistencia') });
            expect(cache.size).toBe(0);
        }
        expect(deepseek.consultarDeepSeek).toHaveBeenCalledTimes(1);
    });

    test('Work R3 H3: "No sé TypeScript." y "1 año laboral formal" NO anulan vetos respaldados frente a aviso_insuficiente', async () => {
        // Caso 1: "No sé TypeScript." con veto explícito respaldado
        const perfilNoSe = {
            nombre: 'Candidato No Sé TS',
            nivel_real_seniority: 'junior',
            anios_experiencia_reales: 1,
            tecnologias_detalle: [],
            conocimientos_ausentes: [],
            perfil_profesional: 'No sé TypeScript.',
            zonas_preferidas: ['CABA'],
        };
        const ofertaTs = crearFilaOferta(171, { descripcion: 'TypeScript obligatorio.' });
        filas = [ofertaTs];
        prefs = perfilNoSe;
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 25,
            razon: 'Rechazo por TypeScript obligatorio ausente.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: [{
                    requisito: 'TypeScript obligatorio',
                    tipo: 'obligatorio',
                    evidencia_oferta: 'TypeScript obligatorio',
                    evidencia_perfil: 'No sé TypeScript.',
                }],
            },
        }));
        const resTs = await servicioEvaluacion.evaluarOfertasPendientes([ofertaTs]);
        expect(resTs).toMatchObject({ evaluadas: 1, rechazadas: 1, errores: 0 });
        expect(filas[0]).toMatchObject({ estado_evaluacion: 'rechazada', porcentaje_match: 25 });

        // Caso 2: "Cuento con 1 año de experiencia laboral formal" no anula veto de 3 años excluyentes sin sustitución por proyectos
        const perfilUnAnio = {
            nombre: 'Candidato 1 Año Formal',
            nivel_real_seniority: 'junior',
            anios_experiencia_reales: 1,
            tecnologias_detalle: [],
            conocimientos_ausentes: [],
            perfil_profesional: 'Cuento con 1 año de experiencia laboral formal.',
            zonas_preferidas: ['CABA'],
        };
        const ofertaAnios = crearFilaOferta(172, {
            descripcion: '3 años de experiencia laboral formal excluyente. No se admiten proyectos personales como sustituto.',
        });
        filas = [ofertaAnios];
        prefs = perfilUnAnio;
        deepseek.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            match: false,
            porcentaje: 20,
            razon: 'Exige 3 años formales sin admitir proyectos personales.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: [{
                    requisito: '3 años de experiencia laboral formal excluyente',
                    tipo: 'obligatorio',
                    evidencia_oferta: '3 años de experiencia laboral formal excluyente',
                    evidencia_perfil: '1 año formal',
                }],
            },
        }));
        const resAnios = await servicioEvaluacion.evaluarOfertasPendientes([ofertaAnios]);
        expect(resAnios).toMatchObject({ evaluadas: 1, rechazadas: 1, errores: 0 });
        expect(filas[0]).toMatchObject({ estado_evaluacion: 'rechazada', porcentaje_match: 20 });
    });
});
