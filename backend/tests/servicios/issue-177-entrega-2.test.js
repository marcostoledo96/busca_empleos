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
const { construirInstruccionesDesdePreferencias, construirPromptEvaluacion } = require('../../src/servicios/evaluacion/entradas-evaluacion');
const { construirIdentidadEvaluacion, crearFirmaCriterios, crearHash, construirEntradaOferta, VERSION_CONTRATO_EVALUACION } = require('../../src/servicios/evaluacion/identidad-evaluacion');
const { AVISO_INSUFICIENTE, obtenerSituacionEvaluacion, obtenerUltimoIntentoEvaluacion } = require('../../src/servicios/evaluacion/situacion-evaluacion');
const {
    PERFIL_BASE_SINTETICO,
    RUBRICA_ENTREGA_2_177,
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
    test('cumple 28/28 casos sintéticos con 0 FP, 0 FN, 0 pendientes inesperados y 0 fallos técnicos inesperados', async () => {
        const resultados = [];
        for (const caso of RUBRICA_ENTREGA_2_177) {
            deepseek.consultarDeepSeek.mockReset();
            if (caso.errorIa) {
                deepseek.consultarDeepSeek.mockRejectedValue(caso.errorIa);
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
        expect(metricas.total).toBe(28);
        expect(metricas.aciertos_totales).toBe(28);
        expect(metricas.aciertos_decision).toBe(19);
        expect(metricas.falsos_positivos).toBe(0);
        expect(metricas.falsos_negativos).toBe(0);
        expect(metricas.avisos_insuficientes).toBe(2);
        expect(metricas.avisos_insuficientes_esperados).toBe(2);
        expect(metricas.fallos_tecnicos).toBe(7);
        expect(metricas.fallos_tecnicos_esperados).toBe(7);
        expect(metricas.pendientes_inesperados).toBe(0);
        expect(metricas.llamadas_ia_unexpected).toBe(0);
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
